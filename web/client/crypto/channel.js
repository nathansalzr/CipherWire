// One encrypted connection between two people in a room. Bytes in, bytes and events out: it
// knows nothing about the network or the page. Whatever goes wrong with an incoming frame
// closes it, and the way on is a new channel. There is no weaker mode to fall back to.
import { MAX_FRAME_BYTES, MAX_TEXT_CHARS } from '../../shared/limits.js';
import { PROTOCOL } from '../../shared/protocol.js';
import { sameBytes, utf8 } from './bytes.js';
import { Handshake } from './noise.js';

const CONFIRM = 0; // the responder's first message: proves to the initiator it knows the secret
const TEXT = 1;
const CONFIRMED = 2; // two 32-bit numbers: how many texts have arrived here, and how many were shown
const HEADER_BYTES = 3; // the kind, then the length of the content as a 16-bit number
const BLOCK_BYTES = 256; // sizes on the wire only come in these steps
const EMPTY = new Uint8Array();

function pack(kind, content) {
  const length = HEADER_BYTES + content.length;
  const padded = new Uint8Array(Math.ceil(length / BLOCK_BYTES) * BLOCK_BYTES);
  padded.set([kind, content.length >> 8, content.length & 0xff]);
  padded.set(content, HEADER_BYTES);
  return padded;
}

function unpack(padded) {
  if (padded.length < HEADER_BYTES) throw new Error('malformed message');
  const end = HEADER_BYTES + ((padded[1] << 8) | padded[2]);
  if (end > padded.length) throw new Error('malformed message');
  return { kind: padded[0], content: padded.slice(HEADER_BYTES, end) };
}

export class Channel {
  #handshake;
  #initiator;
  #ownKey;
  #started = false;
  #sentSecond = false;
  #session = null;
  #state = 'handshake'; // then 'open', and 'closed' for good
  #queue = Promise.resolve();
  // Texts in this channel, and what the reader has last confirmed about them.
  #sent = { texts: 0, arrived: 0, shown: 0 };
  #received = { texts: 0, arrived: 0, shown: 0 };

  static async create({ x25519, initiator, identity, room }) {
    const channel = new Channel();
    channel.#initiator = initiator;
    channel.#ownKey = identity.publicKey.slice();
    channel.#handshake = await Handshake.create({
      x25519,
      initiator,
      // both sides must agree on the version and the room, or the first message fails
      prologue: utf8(`${PROTOCOL}|${room.id}`),
      psk: room.key,
      staticKeys: identity,
    });
    return channel;
  }

  get isOpen() {
    return this.#state === 'open';
  }

  // The initiator's first frame, once.
  async start() {
    if (!this.#initiator || this.#started || this.#state !== 'handshake') throw new Error('cannot start here');
    this.#started = true;
    return this.#handshake.write(EMPTY);
  }

  close() {
    this.#state = 'closed';
    this.#handshake = this.#session = null;
  }

  // -> { reply?: bytes to send back, event?: one of these }
  //    { type: 'open', peerKey }, { type: 'text', text }, { type: 'confirmed', arrived, shown }
  receive(frame) {
    const run = this.#queue.then(async () => {
      if (this.#state === 'closed') throw new Error('channel is closed');
      try {
        if (!(frame instanceof Uint8Array) || frame.length > MAX_FRAME_BYTES) throw new Error('malformed frame');
        const result = await (this.#session ? this.#readMessage(frame) : this.#readHandshake(frame));
        // open only now, so a close() in the meantime wins, for texts as well
        if (this.#state === 'closed') throw new Error('channel is closed');
        if (result.event?.type === 'open') this.#state = 'open';
        return result;
      } catch (error) {
        const closedMeanwhile = this.#state === 'closed';
        this.close();
        throw closedMeanwhile ? new Error('channel is closed') : error;
      }
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  async sendText(text) {
    if (!this.isOpen) throw new Error('channel is not open');
    // An unpaired half of an emoji can't be sent as it is, and would arrive as something else.
    if (typeof text !== 'string' || !text.isWellFormed()) throw new Error('message must be text');
    if (text.length > MAX_TEXT_CHARS) throw new Error('message is too long');
    this.#sent.texts += 1;
    return this.#session.send.encrypt(pack(TEXT, utf8(text)));
  }

  // Tells the other side how many of its texts have arrived, and that the first `shown` were
  // shown. Without this, a relay could hold back the last text and its sender would never know.
  async confirm(shown) {
    if (!this.isOpen) throw new Error('channel is not open');
    const { texts: arrived, ...before } = this.#received;
    const news = arrived > before.arrived || shown > before.shown;
    if (!Number.isInteger(shown) || shown < before.shown || shown > arrived || !news) throw new Error('cannot confirm that');
    Object.assign(this.#received, { arrived, shown });
    const content = new Uint8Array(8);
    const view = new DataView(content.buffer);
    view.setUint32(0, arrived);
    view.setUint32(4, shown);
    return this.#session.send.encrypt(pack(CONFIRMED, content));
  }

  async #readHandshake(frame) {
    // The first message is readable by anyone, so nothing is ever put in these payloads.
    if ((await this.#handshake.read(frame)).length !== 0) throw new Error('malformed handshake');
    if (this.#initiator) {
      const reply = await this.#handshake.write(EMPTY);
      await this.#finishHandshake();
      return { reply }; // not open yet: the other side has not proved it knows the secret
    }
    if (!this.#sentSecond) {
      this.#sentSecond = true;
      return { reply: await this.#handshake.write(EMPTY) };
    }
    await this.#finishHandshake();
    const reply = await this.#session.send.encrypt(pack(CONFIRM, EMPTY));
    return { reply, event: this.#openEvent() };
  }

  async #finishHandshake() {
    const session = await this.#handshake.split();
    // Our own link in a second tab, or a relay joining two of our connections. Letting it open
    // would save our own key as the contact's, and raise a false alarm about the real one.
    if (sameBytes(session.peerKey, this.#ownKey)) throw new Error('the other side has your own key');
    this.#session = session;
    this.#handshake = null;
  }

  #openEvent() {
    return { type: 'open', peerKey: this.#session.peerKey };
  }

  async #readMessage(frame) {
    const { kind, content } = unpack(await this.#session.receive.decrypt(frame));
    if (!this.isOpen) {
      if (kind !== CONFIRM) throw new Error('malformed message');
      return { event: this.#openEvent() };
    }
    if (kind === CONFIRMED) return { event: { type: 'confirmed', ...this.#readConfirmed(content) } };
    if (kind !== TEXT) throw new Error('malformed message');
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
    if (text.length > MAX_TEXT_CHARS) throw new Error('malformed message');
    this.#received.texts += 1;
    return { event: { type: 'text', text } };
  }

  #readConfirmed(content) {
    if (content.length !== 8) throw new Error('malformed message');
    const view = new DataView(content.buffer);
    const [arrived, shown] = [view.getUint32(0), view.getUint32(4)];
    const before = this.#sent;
    const possible = shown <= arrived && arrived <= before.texts && arrived >= before.arrived && shown >= before.shown;
    if (!possible || (arrived === before.arrived && shown === before.shown)) throw new Error('malformed message');
    Object.assign(this.#sent, { arrived, shown });
    return { arrived, shown };
  }
}
