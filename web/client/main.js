// Until there is a chat: two people, both played by this page, meet in a random room and one
// sends the other a message. Everything on the way is the real thing.
import { Channel } from './crypto/channel.js';
import { createRoomSecret, deriveRoom } from './crypto/room.js';
import { loadX25519 } from './crypto/x25519.js';
import { openLink } from './relay-link.js';

const MESSAGE = 'Hello from CipherWire';

// Resolves with the text it receives. `greeting` is sent as soon as the channel is open.
function meet({ x25519, room, greeting, signal }) {
  return new Promise((resolve, reject) => {
    let channel;
    const link = openLink(room.id, {
      onPaired: (initiator) => {
        channel = x25519.generateKeyPair().then((identity) => Channel.create({ x25519, initiator, identity, room }));
        if (initiator) channel.then(async (c) => link.send(await c.start())).catch(reject);
      },
      onFrame: async (frame) => {
        try {
          const open = await channel;
          const { reply, event } = await open.receive(frame);
          if (reply) link.send(reply);
          if (event?.type === 'open') link.send(await open.sendText(greeting));
          if (event?.type === 'text') resolve(event.text);
        } catch (error) {
          reject(error);
        }
      },
      onClose: (code) => reject(new Error(`the connection closed (${code})`)),
    });
    signal.addEventListener('abort', () => link.close());
  });
}

async function selfTest() {
  const finished = new AbortController();
  try {
    const [x25519, room] = await Promise.all([loadX25519(), deriveRoom(createRoomSecret())]);
    const person = () => meet({ x25519, room, greeting: MESSAGE, signal: finished.signal });
    const received = await Promise.all([person(), person()]);
    if (!received.every((text) => text === MESSAGE)) throw new Error('the message came out different');
    return 'It works: a message went through the relay encrypted and came out right.';
  } catch (error) {
    return `The test failed: ${error.message}.`;
  } finally {
    finished.abort();
  }
}

document.querySelector('[role=status]').textContent = await selfTest();
