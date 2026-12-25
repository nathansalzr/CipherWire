// How much the relay puts up with. The size of a frame is in shared/limits.js. Changing a
// number here is safe: nothing else depends on the exact values.
export const LIMITS = {
  // Sockets are counted from the moment they connect, live connections once they are accepted.
  sockets: 600,
  socketsPerAddress: 40, // not used behind a proxy, where every socket is the proxy's
  socketsPerNetwork: 200, // IPv6 only, like connectionsPerNetwork
  connections: 500,
  connectionsPerAddress: 20, // a campus or a family can share one address
  connectionsPerNetwork: 100, // IPv6 only: the /48 around it, which one customer can own
  joinsPerMinute: 30, // per address
  messagesPerSecond: 10,
  messageBurst: 20,
  unsentBytes: 64 * 1024, // waiting for one slow reader
  piecesPerMessage: 128, // each is stored at a cost far above its size
  // Time, in milliseconds.
  visitMs: 60_000, // any socket that is not a live connection, however busy
  requestMs: 10_000, // to send a whole page request
  joinMs: 10_000,
  handshakeMs: 15_000,
  quietMs: 60 * 60_000,
  pingMs: 20_000, // a dead line is noticed after two of these at most
  closeMs: 1000, // to answer our goodbye
  tickMs: 1000, // how often all of these are checked
};
