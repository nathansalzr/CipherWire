// The relay: puts two connections that name the same room together and passes bytes between
// them. It can't read those bytes, keeps nothing, and knows no names.
//
// Everything a visitor can use up has a limit (limits.js), and every way a connection can end
// goes through end() and then release(), so nothing stays counted that is gone.
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { MAX_FRAME_BYTES } from '../shared/limits.js';
import { CLOSE, HANDSHAKE_FRAMES, ROOM_ID } from '../shared/relay-messages.js';
import { Addresses, Allowance } from './addresses.js';
import { LIMITS } from './limits.js';
import { securityHeaders, siteHandler } from './site.js';

function readJoin(data) {
  try {
    const { join } = JSON.parse(data);
    return typeof join === 'string' && ROOM_ID.test(join) ? join : null;
  } catch {
    return null;
  }
}

export function createRelay({ publicOrigin, trustProxy, files, limits: overrides }) {
  const limits = { ...LIMITS, ...overrides };
  const publicHost = new URL(publicOrigin).host;
  const addresses = new Addresses(limits.joinsPerMinute);
  const connections = new Set();
  const visits = new Map(); // every open socket -> the timer that ends it, unless it is a live connection
  const rooms = new Map(); // room id -> { members, handshakeBy, quietBy }
  // Plain totals, the only thing ever logged. No ids, addresses or contents.
  const totals = { accepted: 0, paired: 0, frames: 0, errors: 0, refused: 0, ended: {} };

  const headers = securityHeaders(publicOrigin);
  const site = siteHandler({ files, headers, publicOrigin });
  const server = http.createServer(
    {
      headersTimeout: limits.requestMs,
      requestTimeout: limits.requestMs,
      connectionsCheckingInterval: Math.min(limits.requestMs, limits.tickMs),
      maxHeaderSize: 8 * 1024,
    },
    site,
  );
  server.maxConnections = limits.sockets;
  const sockets = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    maxPayload: MAX_FRAME_BYTES,
    maxFragments: 16,
    maxBufferedChunks: limits.piecesPerMessage,
    perMessageDeflate: false, // compressed sizes can give away content
  });

  // --- endings ---

  function leaveRoom(connection) {
    const room = rooms.get(connection.roomId);
    connection.roomId = null;
    if (!room) return;
    rooms.delete(room.id);
    // The other side starts again too: a new partner needs a new handshake, and this way
    // nothing meant for the old one can reach the new one.
    for (const other of room.members) if (other !== connection) end(other, 'PEER_LEFT');
  }

  // The place in the room is free at once; the connection still counts until it is closed.
  function end(connection, reason) {
    if (connection.ended) return;
    connection.ended = true;
    totals.ended[reason] = (totals.ended[reason] ?? 0) + 1;
    leaveRoom(connection);
    // Nobody can be told anything over a line that is stuck or gone.
    if (reason === 'STALLED' || reason === 'LOST') return connection.socket.terminate();
    connection.socket.close(CLOSE[reason]);
    // Our own timer: ws starts none if the other side has already half closed the line.
    connection.goodbye = setTimeout(() => connection.socket.terminate(), limits.closeMs);
    return undefined;
  }

  function release(connection) {
    if (!connections.delete(connection)) return;
    connection.giveBack();
    end(connection, 'LOST');
    clearTimeout(connection.goodbye);
  }

  // --- a connection's life ---

  function send(connection, data, options) {
    connection.socket.send(data, options);
    if (connection.socket.bufferedAmount > limits.unsentBytes) end(connection, 'STALLED');
  }

  const notify = (connection, notice) => send(connection, JSON.stringify(notice));

  function join(connection, roomId) {
    if (!addresses.get(connection.address).joins.take()) return end(connection, 'TOO_MANY');
    const now = performance.now();
    const room = rooms.get(roomId);
    if (!room) {
      connection.roomId = roomId;
      rooms.set(roomId, { id: roomId, members: [connection], handshakeBy: Infinity, quietBy: now + limits.quietMs });
      return notify(connection, { type: 'waiting' });
    }
    if (room.members.length === 2) return end(connection, 'ROOM_FULL');
    connection.roomId = roomId;
    room.members.push(connection);
    room.handshakeBy = now + limits.handshakeMs;
    room.quietBy = now + limits.quietMs;
    totals.paired += 1;
    // The one who waited may have gone without a word. If so, sending finds out.
    room.members.forEach((member, i) => notify(member, { type: 'paired', initiator: i === 1 }));
  }

  function forward(connection, data) {
    const room = rooms.get(connection.roomId);
    if (room?.members.length !== 2) return end(connection, 'BAD_MESSAGE');
    room.quietBy = performance.now() + limits.quietMs;
    connection.frames += 1;
    if (room.members.every((member) => member.frames >= HANDSHAKE_FRAMES)) room.handshakeBy = Infinity;
    totals.frames += 1;
    send(room.members.find((member) => member !== connection), data, { binary: true });
  }

  function receive(connection, data, isBinary) {
    if (isBinary) return forward(connection, data);
    const roomId = connection.roomId ? null : readJoin(data);
    if (!roomId) return end(connection, 'BAD_MESSAGE');
    return join(connection, roomId);
  }

  function accept(socket, address) {
    const connection = {
      socket,
      address,
      giveBack: addresses.take(address, 'connections'),
      goodbye: undefined, // the timer after end()
      roomId: null,
      frames: 0,
      ended: false,
      answered: true, // the last ping
      joinBy: performance.now() + limits.joinMs,
      messages: new Allowance(limits.messagesPerSecond, limits.messageBurst),
    };
    connections.add(connection);
    totals.accepted += 1;
    // One connection's trouble stays its own.
    const on = (event, handle) =>
      socket.on(event, (...args) => {
        try {
          handle(...args);
        } catch {
          totals.errors += 1;
          socket.terminate();
        }
      });
    const counted = (handle) => (...args) => {
      if (connection.ended) return;
      if (connection.messages.take()) handle(...args);
      else end(connection, 'TOO_MANY');
    };
    on('close', () => release(connection));
    on('error', () => {}); // a broken frame; ws closes the connection itself
    on('message', counted((data, isBinary) => receive(connection, data, isBinary)));
    on('ping', counted(() => {})); // ws has answered it
    on('pong', counted(() => { connection.answered = true; }));
  }

  // --- the door ---

  // Counted from the first byte, so a visitor who never asks for anything is limited as well.
  server.on('connection', (socket) => {
    visits.set(socket, setTimeout(() => socket.destroy(), limits.visitMs));
    socket.once('close', () => {
      clearTimeout(visits.get(socket));
      visits.delete(socket);
    });
    if (trustProxy) return;
    socket.once('close', addresses.take(socket.remoteAddress, 'sockets'));
    const using = addresses.using(socket.remoteAddress, 'sockets');
    if (using.address > limits.socketsPerAddress || using.network > limits.socketsPerNetwork) socket.destroy();
  });

  function refusal(request, address) {
    if (request.url !== '/ws') return '404 Not Found';
    // Browsers always send Origin here, and a page can't fake it. This keeps other sites from
    // using a visitor's browser to connect.
    if (request.headers.host !== publicHost || request.headers.origin !== publicOrigin) return '403 Forbidden';
    if (connections.size >= limits.connections) return '503 Service Unavailable';
    const using = addresses.using(address, 'connections');
    if (using.address >= limits.connectionsPerAddress || using.network >= limits.connectionsPerNetwork) return '429 Too Many Requests';
    return null;
  }

  // For answers outside the normal request path. They carry the same headers as all others.
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join('');
  function refuse(socket, status) {
    totals.refused += 1;
    // Never in the middle of another answer.
    if (!socket.writable || socket.bytesWritten > 0) return socket.destroy();
    socket.once('finish', () => socket.destroy());
    return socket.end(`HTTP/1.1 ${status}\r\n${lines}Connection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  const BROKEN = { ERR_HTTP_REQUEST_TIMEOUT: '408 Request Timeout', HPE_HEADER_OVERFLOW: '431 Request Header Fields Too Large' };
  server.on('clientError', (error, socket) => refuse(socket, BROKEN[error.code] ?? '400 Bad Request'));
  sockets.on('wsClientError', (_, socket) => refuse(socket, '400 Bad Request'));
  server.on('checkExpectation', site); // there is nothing to expect here: answer as usual

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    try {
      const address = trustProxy ? request.headers['x-real-ip'] : socket.remoteAddress;
      const status = refusal(request, address);
      if (status) return refuse(socket, status);
      return sockets.handleUpgrade(request, socket, head, (accepted) => {
        clearTimeout(visits.get(socket)); // from here on the limits of a connection apply
        accept(accepted, address);
      });
    } catch {
      totals.errors += 1;
      return socket.destroy();
    }
  });

  // Also raised when accepting one connection fails. The server keeps listening.
  server.on('error', () => { totals.errors += 1; });

  // --- time ---

  const ticking = setInterval(() => {
    const now = performance.now();
    for (const connection of connections) if (!connection.roomId && now > connection.joinBy) end(connection, 'TOO_SLOW');
    for (const room of rooms.values()) {
      const reason = now > room.handshakeBy ? 'TOO_SLOW' : now > room.quietBy ? 'QUIET' : null;
      if (!reason) continue;
      rooms.delete(room.id); // first, so that both hear the real reason
      for (const member of room.members) end(member, reason);
    }
    addresses.sweep();
  }, limits.tickMs);

  const pinging = setInterval(() => {
    for (const connection of connections) {
      if (connection.ended) continue;
      if (connection.answered) {
        connection.answered = false;
        connection.socket.ping();
      } else end(connection, 'LOST');
    }
  }, limits.pingMs);

  return {
    server,
    totals,
    counts: () => ({ connections: connections.size, rooms: rooms.size, addresses: addresses.connected, remembered: addresses.remembered, errors: totals.errors }),
    async close() {
      clearInterval(ticking);
      clearInterval(pinging);
      const closed = new Promise((resolve) => { server.close(resolve); });
      for (const connection of connections) end(connection, 'GOING_AWAY');
      server.closeAllConnections();
      const enough = setTimeout(() => { for (const socket of visits.keys()) socket.destroy(); }, limits.closeMs);
      await closed;
      clearTimeout(enough);
    },
  };
}
