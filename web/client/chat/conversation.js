// One chat in one room: connects, reconnects, decides what may be sent and shown. It knows
// nothing about the page, which reads `state` and is told when that changes.
//
// Each connection to the relay is a new `line` with its own channel and keys. Everything a
// line does checks that it is still the current one after every wait, so nothing from an
// ended connection can touch the next.
import { CLOSE } from '../../shared/relay-messages.js';
import { sameBytes } from '../crypto/bytes.js';
import { Channel } from '../crypto/channel.js';
import { KeyChanged, RoomGone } from '../trust/contacts.js';
import { safetyNumber } from '../trust/safety-number.js';

const TIMES = {
  retry: [300, 1000, 2000, 4000, 8000, 15_000, 30_000], // before the next try; the last one repeats
  steadyMs: 20_000, // a connection that lasted this long was good: the waiting starts over
  handshakeMs: 20_000, // for the relay to answer, and then for the handshake
  arrivalMs: 15_000, // for the other side to confirm that a text arrived
  confirmMs: 200, // between two confirmations of ours, to stay well within the relay's limits
};
const LIMITS = { log: 1000, held: 100 };

const WHY = { [CLOSE.PEER_LEFT]: 'left', [CLOSE.ROOM_FULL]: 'busy', [CLOSE.QUIET]: 'quiet' };

export const CAN_RETRY = ['busy', 'quiet']; // after these stops

export class Conversation {
  #room;
  #identity;
  #x25519;
  #contacts;
  #openLink;
  #onChange;
  #times;
  #limits;

  #line = null;
  #retryTimer;
  #failures = 0;
  #known; // whether the other person has been here before, also before a reload
  #telling = false;

  #status = 'connecting'; // 'waiting', 'securing', 'open', 'lost' (will try again) or 'stopped'
  #why = null; // for 'lost' and 'stopped'
  #trust = null; // only while open: 'unverified', 'verified' or 'changed'
  #stranger; // another key was here. Stays, whoever is there now, until the person has dealt with it
  #compare = null; // { peerKey, ownKey, number }: one object for as long as the keys stay the same
  #held = []; // texts from a changed key, not shown until the numbers are compared
  #talkedWith = null; // the key the texts in the log came from and went to
  #log = []; // { from: 'me', text, mark } or { from: 'them', text } or { from: 'notice', notice }

  constructor({ room, about, identity, x25519, contacts, openLink, onChange = () => {}, times, limits }) {
    this.#room = room;
    this.#known = about.known;
    this.#stranger = about.stranger;
    this.#identity = identity;
    this.#x25519 = x25519;
    this.#contacts = contacts;
    this.#openLink = openLink;
    this.#onChange = onChange;
    this.#times = { ...TIMES, ...times };
    this.#limits = { ...LIMITS, ...limits };
  }

  get roomId() {
    return this.#room.id;
  }

  get state() {
    return {
      status: this.#status,
      why: this.#why,
      trust: this.#trust,
      stranger: this.#stranger,
      compare: this.#compare,
      held: this.#held.length,
      log: this.#log,
    };
  }

  // Stopped, and not just until the person connects again.
  get #isOver() {
    return this.#status === 'stopped' && !CAN_RETRY.includes(this.#why);
  }

  start() {
    this.#connect();
  }

  // Now instead of later, or again after it stopped.
  retry() {
    if (this.#line) return;
    this.#failures = 0;
    this.#connect();
  }

  // For good, unless the person asks for retry(). The first reason is the one that counts.
  stop(why) {
    if (this.#isOver) return;
    this.#drop();
    clearTimeout(this.#retryTimer);
    if (why === 'forgotten') this.#log = [];
    this.#set('stopped', why);
  }

  // Resolves once the text is on its way. Until its mark is 'shown' it may not have arrived.
  async send(text) {
    const line = this.#line;
    if (this.#status !== 'open') throw new Error('the chat is not open');
    if (this.#trust === 'changed') throw new Error('compare the safety numbers first');
    await this.#write(line, () => line.channel.sendText(text), () => {
      const entry = { from: 'me', text, mark: 'sent' };
      line.texts.push(entry);
      line.arrivalTimer ??= this.#expectArrival(line);
      this.#add(entry);
    });
  }

  // For when the person says the numbers match. `compare` is the one that was on screen.
  // -> false if the key has changed since then. In that case nothing is accepted.
  async confirm(compare) {
    try {
      await this.#contacts.confirmCompared(this.#room.id, compare);
    } catch (error) {
      if (error instanceof KeyChanged) return false;
      if (error instanceof RoomGone) this.stop('forgotten');
      throw error;
    }
    if (this.#compare !== compare) return true; // saved, but someone else is there by now
    this.#stranger = false;
    this.#markNewKey();
    if (this.#status === 'open') {
      this.#trust = 'verified';
      this.#held.splice(0).forEach((text) => this.#show(this.#line, text));
    }
    this.#tell();
    return true;
  }

  // For when the person has read that a stranger was here.
  async dismissStranger() {
    if (this.#trust === 'changed') throw new Error('compare the safety numbers first');
    // Someone is just coming in, and it is being saved whether they are a stranger too.
    if (this.#status === 'securing') return;
    try {
      await this.#contacts.dismissStranger(this.#room.id);
    } catch (error) {
      this.stop(error instanceof RoomGone ? 'forgotten' : 'storage');
      return;
    }
    if (this.#trust !== 'changed') this.#stranger = false;
    this.#tell();
  }

  // Call when another tab has changed what is saved.
  async recheck() {
    if (this.#isOver) return;
    try {
      await this.#contacts.check(this.#room.id, this.#identity.publicKey);
    } catch (error) {
      this.stop(error instanceof RoomGone ? 'forgotten' : 'storage');
    }
  }

  // --- connecting ---

  #connect() {
    clearTimeout(this.#retryTimer);
    const line = {
      channel: null,
      goodSince: null,
      reading: Promise.resolve(), // what comes in, one at a time
      writing: Promise.resolve(), // what goes out: encrypted and sent in the same order
      texts: [], // ours, in this channel
      seen: 0, // how many of those were shown over there
      arrivalTimer: null,
      shown: 0, // how many of theirs were shown here
      confirmedAt: -Infinity,
      confirmTimer: null,
      deadline: null,
    };
    this.#line = line;
    this.#set('connecting');
    this.#startDeadline(line);
    line.link = this.#openLink(this.#room.id, {
      onWaiting: () => this.#read(line, () => this.#waiting(line)),
      onPaired: (initiator) => this.#read(line, () => this.#paired(line, initiator)),
      onFrame: (frame) => this.#read(line, () => this.#frame(line, frame)),
      // In the same queue, so that what arrived just before is still read.
      onClose: (code) => this.#read(line, () => this.#lost(line, WHY[code] ?? 'lost')),
    });
  }

  #startDeadline(line) {
    clearTimeout(line.deadline);
    line.deadline = setTimeout(() => { if (this.#line === line) this.#lost(line, 'lost'); }, this.#times.handshakeMs);
  }

  #waiting(line) {
    if (line.channel) throw new Error('out of place');
    clearTimeout(line.deadline);
    line.goodSince ??= performance.now();
    this.#set('waiting');
  }

  async #paired(line, initiator) {
    if (line.channel) throw new Error('out of place');
    this.#startDeadline(line);
    this.#set('securing');
    line.channel = await Channel.create({ x25519: this.#x25519, initiator, identity: this.#identity, room: this.#room });
    if (!initiator) return;
    const first = await line.channel.start();
    if (this.#line === line) line.link.send(first);
  }

  async #frame(line, frame) {
    if (!line.channel) throw new Error('out of place');
    const { reply, event } = await line.channel.receive(frame);
    if (this.#line !== line) return;
    if (reply) line.link.send(reply);
    if (event?.type === 'open') await this.#open(line, event.peerKey);
    if (event?.type === 'text') this.#received(line, event.text);
    if (event?.type === 'confirmed') this.#confirmed(line, event);
  }

  async #open(line, peerKey) {
    const keys = { peerKey, ownKey: this.#identity.publicKey };
    const again = this.#compare && sameBytes(this.#compare.peerKey, peerKey); // the number takes a moment to make
    const number = again ? this.#compare.number : await safetyNumber(keys.peerKey, keys.ownKey);
    let trust;
    try {
      trust = await this.#contacts.meet(this.#room.id, keys);
    } catch (error) {
      // Without knowing whose key belongs here, there is no safe way to go on.
      if (this.#line === line) this.stop(error instanceof RoomGone ? 'forgotten' : 'storage');
      return;
    }
    if (this.#line !== line) return;
    clearTimeout(line.deadline);
    line.goodSince ??= performance.now();
    this.#known = true;
    if (!this.#compare || !sameBytes(this.#compare.peerKey, peerKey)) this.#compare = Object.freeze({ ...keys, number });
    this.#trust = trust;
    this.#stranger ||= trust === 'changed';
    if (trust !== 'changed') this.#markNewKey();
    this.#set('open');
  }

  // --- texts ---

  #received(line, text) {
    if (this.#trust !== 'changed') return this.#show(line, text);
    if (this.#held.length >= this.#limits.held) return this.#lost(line, 'lost', 'flood');
    this.#held.push(text);
    this.#confirm(line);
    return this.#tell();
  }

  // What was said with an earlier key must not look as if it came from the one accepted now.
  #markNewKey() {
    const { peerKey } = this.#compare;
    if (this.#talkedWith && !sameBytes(this.#talkedWith, peerKey)) this.#add({ from: 'notice', notice: 'newKey' });
    this.#talkedWith = peerKey;
  }

  #show(line, text) {
    this.#add({ from: 'them', text });
    line.shown += 1;
    this.#confirm(line);
  }

  // Goes by the clock, not only by a timer: browsers slow those down in a tab in the background,
  // and the other side does not wait for ever.
  #confirm(line) {
    const wait = line.confirmedAt + this.#times.confirmMs - performance.now();
    if (wait > 0) {
      line.confirmTimer ??= setTimeout(() => {
        line.confirmTimer = null;
        this.#confirm(line);
      }, wait);
      return;
    }
    clearTimeout(line.confirmTimer);
    line.confirmTimer = null;
    line.confirmedAt = performance.now();
    this.#write(line, () => line.channel.confirm(line.shown)).catch(() => {}); // the line is gone, or all is said
  }

  #confirmed(line, { arrived, shown }) {
    line.texts.slice(line.seen, arrived).forEach((entry, i) => { entry.mark = line.seen + i < shown ? 'shown' : 'arrived'; });
    line.seen = shown;
    clearTimeout(line.arrivalTimer);
    line.arrivalTimer = arrived < line.texts.length ? this.#expectArrival(line) : null;
    this.#tell();
  }

  // A relay that holds everything back, or a dead network, would otherwise look like a chat
  // that works. Someone whose texts are held back over there does get the arrival confirmed.
  #expectArrival(line) {
    return setTimeout(() => { if (this.#line === line) this.#lost(line, 'lost', 'silent'); }, this.#times.arrivalMs);
  }

  #add(entry) {
    this.#log.push(entry);
    if (this.#log.length > this.#limits.log) this.#log.shift();
    this.#tell();
  }

  // --- one thing at a time ---

  #read(line, work) {
    line.reading = line.reading.then(async () => {
      if (this.#line !== line) return;
      const wasOpen = this.#status === 'open';
      try {
        await work();
      } catch {
        // Whatever it was, this line can't be trusted to go on.
        if (this.#line === line) this.#lost(line, 'lost', wasOpen ? 'failed' : 'handshake');
      }
    });
  }

  #write(line, make, sent = () => {}) {
    const done = line.writing.then(async () => {
      const frame = this.#line === line && await make();
      if (this.#line !== line) throw new Error('the chat is not open');
      line.link.send(frame);
      sent();
    });
    line.writing = done.catch(() => {});
    return done;
  }

  // --- endings ---

  #drop() {
    const line = this.#line;
    if (!line) return;
    this.#line = null;
    clearTimeout(line.deadline);
    clearTimeout(line.confirmTimer);
    clearTimeout(line.arrivalTimer);
    line.channel?.close();
    line.link.close();
    for (const entry of line.texts.slice(line.seen)) entry.mark = 'unknown';
    this.#held = []; // the sender was never told they were shown
    this.#trust = null;
  }

  #lost(line, why, notice) {
    this.#drop();
    if (notice && this.#log.at(-1)?.notice !== notice) this.#add({ from: 'notice', notice });
    // A stranger to a full room stops. Someone who was in it may be waiting for the relay to
    // notice that their own old connection is dead.
    if (why === 'quiet' || (why === 'busy' && !this.#known)) return this.#set('stopped', why);
    if (line.goodSince !== null && performance.now() - line.goodSince >= this.#times.steadyMs) this.#failures = 0;
    const { retry } = this.#times;
    const wait = retry[Math.min(this.#failures, retry.length - 1)] * (0.75 + Math.random() / 2); // not all at once
    this.#failures += 1;
    this.#retryTimer = setTimeout(() => this.#connect(), wait);
    return this.#set('lost', why);
  }

  #set(status, why = null) {
    this.#status = status;
    this.#why = why;
    this.#tell();
  }

  // Once for everything that changed in one go, and outside the queues above: a mistake in the
  // page's own code must not look like an attack.
  #tell() {
    if (this.#telling) return;
    this.#telling = true;
    queueMicrotask(() => {
      this.#telling = false;
      this.#onChange();
    });
  }
}
