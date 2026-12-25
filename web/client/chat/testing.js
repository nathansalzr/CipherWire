// Helpers for tests only: a relay and a browser's storage, both in memory.
import { nativeX25519 } from '../crypto/x25519.js';
import { createRoomSecret } from '../crypto/room.js';
import { CLOSE } from '../../shared/relay-messages.js';
import { Contacts } from '../trust/contacts.js';
import { loadIdentity } from '../trust/identity.js';
import { Conversation } from './conversation.js';

export const x25519 = nativeX25519();
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check, what = check) {
  for (let i = 0; i < 400; i += 1) {
    if (check()) return;
    await sleep(5);
  }
  throw new Error(`waited too long for: ${what}`);
}

// Does what trust/store.js does, for one tab. One change at a time.
export function memoryStore() {
  const data = { identity: new Map(), rooms: new Map() };
  let queue = Promise.resolve();
  return {
    get: async (name, key) => data[name].get(key),
    entries: async (name) => [...data[name]],
    change(_names, work) {
      const done = queue.then(() => work({
        get: async (name, key) => data[name].get(key),
        put: async (name, key, value) => { data[name].set(key, value); },
        clear: async (name) => data[name].clear(),
      }));
      queue = done.catch(() => {});
      return done;
    },
    clear() { for (const map of Object.values(data)) map.clear(); },
  };
}

// Joins two links as the real relay does. `attack` may be set to a function that gets
// (frame, from, deliver) and decides what the other side receives. from: 0 waited, 1 started.
export class MemoryRelay {
  #waiting = null;
  joins = 0;
  refuseWith = null; // a close code for every join
  attack = null;
  seen = []; // every frame that passed
  lines = []; // the two links of every pair

  openLink = (_roomId, handlers) => {
    const link = { handlers, other: null, open: true };
    // As with a real socket, what was sent before the end still arrives before it.
    link.tell = (name, ...args) => link.open && setTimeout(() => handlers[name](...args), 0);
    link.end = (code) => {
      if (!link.open) return;
      link.open = false;
      if (this.#waiting === link) this.#waiting = null;
      setTimeout(() => handlers.onClose(code), 0);
      link.other?.end(CLOSE.PEER_LEFT);
    };
    setTimeout(() => { if (link.open) this.#join(link); }, 0);
    return {
      send: (frame) => {
        if (!link.open) return;
        this.seen.push(frame);
        const deliver = (bytes) => link.other?.tell('onFrame', bytes);
        if (this.attack) this.attack(frame, link.index, deliver, link);
        else deliver(frame);
      },
      close: () => link.end(1005),
    };
  };

  #join(link) {
    this.joins += 1;
    if (this.refuseWith) return link.end(this.refuseWith);
    if (!this.#waiting) {
      this.#waiting = link;
      return link.tell('onWaiting');
    }
    const first = this.#waiting;
    this.#waiting = null;
    [link.other, first.other, first.index, link.index] = [first, link, 0, 1];
    this.lines.push([first, link]);
    first.tell('onPaired', false);
    return link.tell('onPaired', true);
  }

  // Ends the latest pair's connections, as when the network fails.
  cut(code = 1006) {
    for (const link of this.lines.at(-1)) {
      link.other = null;
      link.end(code);
    }
  }
}

const TIMES = { retry: [5, 10, 20], steadyMs: 30, handshakeMs: 1500, arrivalMs: 3000, confirmMs: 5 };

// One person's browser: its storage, identity and chats.
export async function person() {
  const store = memoryStore();
  const contacts = new Contacts(store);
  return {
    store,
    contacts,
    async chat(relay, secret, options) {
      const identity = await loadIdentity(store, x25519);
      const room = await contacts.saveRoom(secret);
      const chat = new Conversation({
        room, about: await contacts.about(room.id), identity, x25519, contacts, openLink: relay.openLink, times: { ...TIMES, ...options?.times }, limits: options?.limits,
      });
      chat.start();
      return chat;
    },
  };
}

export async function twoPeople(relay, { secret = createRoomSecret(), ...options } = {}) {
  const [alice, bob] = [await person(), await person()];
  const [a, b] = [await alice.chat(relay, secret, options), await bob.chat(relay, secret, options)];
  return { alice, bob, a, b, secret };
}

export async function bothOpen(relay, options) {
  const all = await twoPeople(relay, options);
  await until(() => all.a.state.status === 'open' && all.b.state.status === 'open', 'both open');
  return all;
}
