// One connection to the relay, for one try in one room. The relay's notices are described in
// shared/relay-messages.js. When it closes, the way on is a new link and a new channel.
import { MAX_FRAME_BYTES } from '../shared/limits.js';

function readNotice(data) {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

export function openLink(roomId, { onPaired, onFrame, onClose, onWaiting }) {
  const address = new URL('/ws', location.href);
  address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(address);
  socket.binaryType = 'arraybuffer';
  socket.onopen = () => socket.send(JSON.stringify({ join: roomId }));
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string') return onFrame(new Uint8Array(data));
    const notice = readNotice(data);
    if (notice?.type === 'waiting') return onWaiting();
    if (notice?.type === 'paired') return onPaired(notice.initiator === true);
    // Not our relay's language. As good as broken bytes from the other side.
    return onFrame(new Uint8Array());
  };
  socket.onclose = ({ code }) => onClose(code);
  return {
    send(frame) {
      if (frame.length > MAX_FRAME_BYTES) throw new Error('frame is too big');
      socket.send(frame);
    },
    close: () => socket.close(),
  };
}
