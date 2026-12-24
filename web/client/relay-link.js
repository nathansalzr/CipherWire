// One connection to the relay, for one try in one room. The relay's notices are described in
// shared/relay-messages.js. When it closes, the way on is a new link and a new channel.
import { MAX_FRAME_BYTES } from '../shared/limits.js';

export function openLink(roomId, { onPaired, onFrame, onClose, onWaiting = () => {} }) {
  const address = new URL('/ws', location.href);
  address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(address);
  socket.binaryType = 'arraybuffer';
  socket.onopen = () => socket.send(JSON.stringify({ join: roomId }));
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string') return onFrame(new Uint8Array(data));
    const notice = JSON.parse(data);
    return notice.type === 'paired' ? onPaired(notice.initiator) : onWaiting();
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
