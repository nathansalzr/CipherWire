// What the page and the relay say to each other, besides the encrypted frames.
//
// The page connects to /ws and sends { join: roomId } as text. The relay answers with text
// notices: { type: 'waiting' }, then { type: 'paired', initiator }. From there on everything
// is bytes, passed to the other side as they are. Whatever ends it, ends the connection, with
// one of these codes; for a new try the page connects again.
export const CLOSE = {
  GOING_AWAY: 1001, // the relay is stopping
  PEER_LEFT: 4000,
  ROOM_FULL: 4001,
  BAD_MESSAGE: 4002,
  TOO_MANY: 4003, // messages or joins
  TOO_SLOW: 4004, // to join, or to finish the handshake
  QUIET: 4005, // nothing said for a long time
};

export const ROOM_ID = /^[0-9a-f]{32}$/;

// In the handshake both sides send two frames. The relay can't read them, but it can count.
export const HANDSHAKE_FRAMES = 2;
