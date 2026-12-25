import { afterEach, describe, expect, test, vi } from 'vitest';
import { CLOSE } from '../../shared/relay-messages.js';
import { Channel } from '../crypto/channel.js';
import { flipBit } from '../crypto/testing.js';
import { createRoomSecret } from '../crypto/room.js';
import { safetyNumber } from '../trust/safety-number.js';
import { MemoryRelay, bothOpen, person, sleep, twoPeople, until } from './testing.js';

const texts = (chat, from) => chat.state.log.filter((entry) => entry.from === from).map((entry) => entry.text);
const notices = (chat) => chat.state.log.filter((entry) => entry.from === 'notice').map((entry) => entry.notice);
const marks = (chat) => chat.state.log.filter((entry) => entry.from === 'me').map((entry) => entry.mark);

const running = [];
const track = (all) => {
  running.push(all.a, all.b);
  return all;
};
const open = async (relay, options) => track(await bothOpen(relay, options));
afterEach(() => vi.restoreAllMocks());
afterEach(() => running.splice(0).forEach((chat) => chat?.stop('left')));

// Ends Bob's side and puts someone else with the same link in his place.
async function replaceBob(relay, all) {
  all.b.stop('left');
  await until(() => all.a.state.status === 'waiting', 'waiting for Bob');
  const other = await person();
  const chat = await other.chat(relay, all.secret);
  running.push(chat);
  await until(() => all.a.state.status === 'open' && chat.state.status === 'open', 'the other person');
  return chat;
}

describe('an ordinary chat', () => {
  test('waits alone, then opens and says it is not verified', async () => {
    const relay = new MemoryRelay();
    const [alice, secret] = [await person(), createRoomSecret()];
    const a = await alice.chat(relay, secret);
    await until(() => a.state.status === 'waiting');
    await expect(a.send('hello?')).rejects.toThrow('not open');
    const b = await (await person()).chat(relay, secret);
    running.push(a, b);
    await until(() => a.state.status === 'open' && b.state.status === 'open');
    expect([a.state.trust, b.state.trust]).toEqual(['unverified', 'unverified']);
  });

  test('texts go both ways in order, and are marked once the other side has shown them', async () => {
    const { a, b } = await open(new MemoryRelay());
    await Promise.all(['one', 'two', 'three'].map((text) => a.send(text)));
    await b.send('hi');
    await until(() => texts(b, 'them').length === 3 && texts(a, 'them').length === 1);
    expect(texts(b, 'them')).toEqual(['one', 'two', 'three']);
    expect(texts(a, 'me')).toEqual(['one', 'two', 'three']);
    await until(() => marks(a).every((mark) => mark === 'shown'), 'the marks');
  });

  test('the relay sees no text', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay);
    await a.send('meet me at the clock');
    await until(() => texts(b, 'them').length === 1);
    expect(relay.seen.some((frame) => Buffer.from(frame).toString('latin1').includes('clock'))).toBe(false);
  });

  test('both see the same safety number, and it is made from the two keys', async () => {
    const { a, b } = await open(new MemoryRelay());
    expect(a.state.compare.number).toBe(b.state.compare.number);
    expect(a.state.compare.number).toBe(await safetyNumber(a.state.compare.ownKey, a.state.compare.peerKey));
  });

  test('a text that can not be sent is reported and nothing is added', async () => {
    const { a } = await open(new MemoryRelay());
    await expect(a.send('x'.repeat(4001))).rejects.toThrow('too long');
    await expect(a.send('\ud83d')).rejects.toThrow('must be text');
    expect(texts(a, 'me')).toEqual([]);
    expect(a.state.status).toBe('open');
  });

  test('only the newest entries are kept', async () => {
    const { a, b } = await open(new MemoryRelay(), { limits: { log: 5 } });
    for (let i = 0; i < 8; i += 1) await a.send(`${i}`);
    await until(() => texts(b, 'them').at(-1) === '7');
    expect(texts(b, 'them').length).toBeLessThanOrEqual(5);
    await until(() => marks(a).at(-1) === 'shown');
  });
});

describe('losing and finding each other', () => {
  test('after a cut both come back with new keys and the texts are still there', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay);
    await a.send('before');
    await until(() => texts(b, 'them').length === 1);
    relay.cut();
    await until(() => relay.lines.length === 2 && a.state.status === 'open' && b.state.status === 'open', 'reconnect');
    await a.send('after');
    await until(() => texts(b, 'them').length === 2);
    expect(texts(b, 'them')).toEqual(['before', 'after']);
    expect(a.state.trust).toBe('unverified'); // the same key as before is no alarm
  });

  test('the last text before the other side leaves is still shown', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay);
    relay.attack = (frame, _from, deliver, link) => {
      relay.attack = null;
      deliver(frame);
      link.end(1006);
    };
    await a.send('goodbye');
    await until(() => texts(b, 'them').length === 1, 'the last text');
  });

  test('a text whose arrival was never confirmed says so', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay);
    relay.attack = () => {}; // nothing arrives any more
    await a.send('lost');
    expect(marks(a)).toEqual(['sent']);
    relay.cut();
    await until(() => marks(a)[0] === 'unknown');
    expect(texts(b, 'them')).toEqual([]);
  });

  test('waits longer between tries that keep failing', async () => {
    const relay = new MemoryRelay();
    relay.refuseWith = 1006;
    const { a, b } = track(await twoPeople(relay, { times: { retry: [5, 10_000] } }));
    await until(() => relay.joins === 4);
    await sleep(60);
    expect(relay.joins).toBe(4);
    expect(a.state.status).toBe('lost');
    relay.refuseWith = null;
    a.retry();
    b.retry();
    await until(() => a.state.status === 'open' && b.state.status === 'open', 'retry by hand');
  });

  test('a connection that keeps ending soon after it opened does not start the waiting over', async () => {
    const relay = new MemoryRelay();
    const { a } = await open(relay, { times: { retry: [5, 5, 10_000], steadyMs: 5000 } });
    for (let i = 0; i < 3; i += 1) {
      await until(() => a.state.status === 'open');
      relay.cut();
      await until(() => a.state.status !== 'open');
    }
    await sleep(60);
    expect(a.state.status).toBe('lost');
  });

  test('a third person hears the line is busy and stops trying', async () => {
    const relay = new MemoryRelay();
    const { secret } = await open(relay);
    relay.refuseWith = CLOSE.ROOM_FULL;
    const third = await (await person()).chat(relay, secret);
    await until(() => third.state.status === 'stopped');
    expect(third.state.why).toBe('busy');
    const { joins } = relay;
    await sleep(40);
    expect(relay.joins).toBe(joins);
  });

  test('someone who was in the chat keeps trying: the place may be held by their own old connection', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay);
    relay.refuseWith = CLOSE.ROOM_FULL;
    relay.cut();
    await until(() => a.state.why === 'busy');
    relay.refuseWith = null;
    await until(() => a.state.status === 'open' && b.state.status === 'open', 'back in');
  });

  test('that also goes for someone who was in the chat before a reload', async () => {
    const relay = new MemoryRelay();
    const { a, alice, secret } = await open(relay);
    a.stop('left');
    relay.refuseWith = CLOSE.ROOM_FULL;
    const again = await alice.chat(relay, secret);
    running.push(again);
    await until(() => again.state.why === 'busy');
    expect(again.state.status).not.toBe('stopped');
    relay.refuseWith = null;
    await until(() => again.state.status === 'open');
  });

  test('a long silence ends it until someone wants it back', async () => {
    const relay = new MemoryRelay();
    const { a } = await open(relay);
    relay.cut(CLOSE.QUIET);
    await until(() => a.state.status === 'stopped');
    expect(a.state.why).toBe('quiet');
  });

  test('stop() is final and the other side sees them gone', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay);
    a.stop('ended');
    await until(() => b.state.status === 'waiting');
    expect([a.state.status, a.state.why]).toEqual(['stopped', 'ended']);
    await expect(a.send('still here')).rejects.toThrow('not open');
  });
});

describe('a changed key', () => {
  test('blocks sending, and holds back what the other side says', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    const { a } = all;
    const before = a.state.compare;
    const mallory = await replaceBob(relay, all);
    expect(a.state.trust).toBe('changed');
    expect(a.state.compare).not.toBe(before);
    await expect(a.send('secret')).rejects.toThrow('compare');
    await mallory.send('it is me, Bob');
    await until(() => a.state.held === 1);
    expect(texts(a, 'them')).toEqual([]);
    await sleep(30);
    expect(marks(mallory)).toEqual(['arrived']); // and does not claim it was shown
  });

  test('comparing accepts exactly the key on screen, then shows what was held back', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    const { a } = all;
    const b = await replaceBob(relay, all);
    await b.send('new laptop');
    await until(() => a.state.held === 1);
    expect(await a.confirm(a.state.compare)).toBe(true);
    expect([a.state.trust, a.state.held]).toEqual(['verified', 0]);
    expect(texts(a, 'them')).toEqual(['new laptop']);
    await until(() => marks(b)[0] === 'shown');
    await a.send('hello again');
    await until(() => texts(b, 'them').length === 1);
  });

  test('what an earlier key said is set apart from what the accepted one says', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    const { a } = all;
    await all.b.send('send me the money');
    await until(() => texts(a, 'them').length === 1);
    const b = await replaceBob(relay, all);
    await b.send('hi, the real one');
    await until(() => a.state.held === 1);
    await a.confirm(a.state.compare);
    expect(a.state.log.map(({ text, notice }) => text ?? notice).slice(-3)).toEqual(['send me the money', 'newKey', 'hi, the real one']);
  });

  test('a key that changes while the number is on screen is not accepted', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    const { a } = all;
    const onScreen = a.state.compare;
    await replaceBob(relay, all);
    expect(await a.confirm(onScreen)).toBe(false);
    expect(a.state.trust).toBe('changed');
  });

  test('the one who is held back is not cut off for it', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay, { times: { arrivalMs: 40 } });
    const b = await replaceBob(relay, all);
    await b.send('it is me');
    await until(() => marks(b)[0] === 'arrived');
    await sleep(100);
    expect([b.state.status, all.a.state.held]).toEqual(['open', 1]);
  });

  test('what was held back is gone when that connection ends', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    const { a } = all;
    const mallory = await replaceBob(relay, all);
    await mallory.send('hello');
    await until(() => a.state.held === 1);
    mallory.stop('left');
    await until(() => a.state.status === 'waiting');
    expect(a.state.held).toBe(0);
    expect(texts(a, 'them')).toEqual([]);
  });

  test('someone with a changed key can not fill the memory', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay, { limits: { held: 3 } });
    const mallory = await replaceBob(relay, all);
    for (let i = 0; i < 4; i += 1) await mallory.send(`${i}`).catch(() => {});
    await until(() => notices(all.a).includes('flood'));
    expect(notices(all.a)).not.toContain('failed'); // nothing was tampered with
    expect(all.a.state.held).toBe(0);
  });

  test('stays through a reconnect', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    const mallory = await replaceBob(relay, all);
    const { compare } = all.a.state;
    relay.cut();
    await until(() => relay.lines.length === 3 && all.a.state.status === 'open' && mallory.state.status === 'open');
    expect(all.a.state.trust).toBe('changed');
    expect(all.a.state.compare).toBe(compare); // the same number: an open verify screen may stay
  });
});

describe('the alarm about a stranger', () => {
  test('stays when the stranger leaves, after a reload, and when the right person is back', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    const { a, alice, bob, secret } = all;
    await a.confirm(a.state.compare);
    expect(a.state.stranger).toBe(false);
    const mallory = await replaceBob(relay, all);
    expect(a.state.stranger).toBe(true);
    mallory.stop('left');
    await until(() => a.state.status === 'waiting');
    expect(a.state.stranger).toBe(true);
    a.stop('left');
    const [again, b] = [await alice.chat(relay, secret), await bob.chat(relay, secret)];
    running.push(again, b);
    expect(again.state.stranger).toBe(true); // before anyone is there
    await until(() => again.state.status === 'open');
    expect([again.state.trust, again.state.stranger]).toEqual(['verified', true]);
    expect((await alice.contacts.list())[0]).toMatchObject({ trust: 'verified', stranger: true });
    await again.dismissStranger();
    expect(again.state.stranger).toBe(false);
    expect(await alice.contacts.about(again.roomId)).toMatchObject({ stranger: false });
  });

  test('comparing numbers settles it', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    await replaceBob(relay, all);
    await all.a.confirm(all.a.state.compare);
    expect(all.a.state.stranger).toBe(false);
    expect(await all.alice.contacts.about(all.a.roomId)).toMatchObject({ stranger: false });
  });

  test('is raised again when the same stranger comes back', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    const { a, b, alice, secret } = all;
    b.stop('left');
    await until(() => a.state.status === 'waiting');
    const mallory = await person();
    for (let visit = 0; visit < 2; visit += 1) {
      const chat = await mallory.chat(relay, secret);
      await until(() => a.state.trust === 'changed');
      expect(await alice.contacts.about(a.roomId)).toMatchObject({ stranger: true });
      chat.stop('left');
      await until(() => a.state.status === 'waiting');
      expect((await alice.contacts.list())[0].trust).toBe('changed');
      await a.dismissStranger();
      expect((await alice.contacts.list())[0]).toMatchObject({ trust: 'unverified', stranger: false }); // about the right person
    }
  });

  test('can not be put away while the stranger is there', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    const mallory = await replaceBob(relay, all);
    await expect(all.a.dismissStranger()).rejects.toThrow('compare');
    mallory.stop('left');
    await until(() => all.a.state.status === 'waiting');
    await all.a.dismissStranger();
    await (await person()).chat(relay, all.secret).then((chat) => running.push(chat));
    await until(() => all.a.state.status === 'open');
    expect([all.a.state.trust, all.a.state.stranger]).toEqual(['changed', true]); // the next one counts again
  });
});

describe('verified', () => {
  test('comes back after a reconnect, and only on the side that compared', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay);
    expect(await a.confirm(a.state.compare)).toBe(true);
    relay.cut();
    await until(() => relay.lines.length === 2 && a.state.status === 'open' && b.state.status === 'open');
    expect([a.state.trust, b.state.trust]).toEqual(['verified', 'unverified']);
  });

  test('comparing also counts while the other side is away', async () => {
    const relay = new MemoryRelay();
    const { a, b, bob, secret } = await open(relay);
    b.stop('left');
    await until(() => a.state.status === 'waiting');
    expect(await a.confirm(a.state.compare)).toBe(true);
    expect(a.state.trust).toBe(null); // nobody is there to be verified
    running.push(await bob.chat(relay, secret));
    await until(() => a.state.status === 'open');
    expect(a.state.trust).toBe('verified');
  });
});

describe('a hostile relay', () => {
  // What it does with the frames of an open chat: nothing it changes is ever shown.
  test.each([
    ['alters a text', (frame, deliver) => deliver(flipBit(frame, 20))],
    ['repeats a text', (frame, deliver) => { deliver(frame); deliver(frame); }],
    ['cuts a text short', (frame, deliver) => deliver(frame.subarray(0, 100))],
    ['makes up a frame', (_frame, deliver) => deliver(new Uint8Array(272))],
    ['sends an empty frame', (_frame, deliver) => deliver(new Uint8Array())],
  ])('%s: the chat ends with a warning and starts over', async (label, attack) => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay);
    let done = false;
    relay.attack = (frame, from, deliver) => {
      if (done) return deliver(frame);
      done = true;
      return attack(frame, deliver);
    };
    await a.send('pay 100');
    await until(() => notices(b).includes('failed'), 'the warning');
    expect(texts(b, 'them')).toEqual(label === 'repeats a text' ? ['pay 100'] : []);
    await until(() => relay.lines.length === 2 && a.state.status === 'open' && b.state.status === 'open', 'a new start');
    expect(b.state.trust).toBe('unverified');
  });

  test('leaving out a text is noticed at the next one', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay);
    let count = 0;
    relay.attack = (frame, _from, deliver) => { count += 1; if (count > 1) deliver(frame); };
    await a.send('do not pay');
    await a.send('him');
    await until(() => notices(b).includes('failed'));
    expect(texts(b, 'them')).toEqual([]);
    await until(() => marks(a).every((mark) => mark === 'unknown'));
  });

  test('holding back everything is noticed within a short time', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay, { times: { arrivalMs: 40 } });
    relay.attack = () => {};
    await a.send('anyone there?');
    await until(() => notices(a).includes('silent'));
    expect(marks(a)).toEqual(['unknown']);
    relay.attack = null;
    await until(() => relay.lines.length === 2 && a.state.status === 'open' && b.state.status === 'open', 'a new start');
  });

  test('holding back a later text is noticed too', async () => {
    const relay = new MemoryRelay();
    const { a } = await open(relay, { times: { arrivalMs: 60 } });
    await a.send('one');
    await until(() => marks(a)[0] === 'shown');
    relay.attack = () => {};
    await a.send('two');
    await until(() => notices(a).includes('silent'));
    expect(marks(a)).toEqual(['shown', 'unknown']);
  });

  test('so is holding back only the last of several texts', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay, { times: { arrivalMs: 60 } });
    let fromAlice = 0;
    relay.attack = (frame, _from, deliver, link) => {
      const isAlice = link === aliceLink;
      if (isAlice) fromAlice += 1;
      if (!isAlice || fromAlice === 1) deliver(frame);
    };
    const aliceLink = relay.lines[0][0]; // she came first
    await Promise.all([a.send('one'), a.send('two')]);
    await until(() => notices(a).includes('silent'));
    expect(texts(b, 'them')).toEqual(['one']);
    expect(marks(a)).toEqual(['shown', 'unknown']);
  });

  test('a chat whose texts arrive is not cut off', async () => {
    const { a, b } = await open(new MemoryRelay(), { times: { arrivalMs: 150 } });
    await a.send('one');
    await a.send('two');
    await until(() => marks(a).at(-1) === 'shown');
    await sleep(250);
    expect([a.state.status, notices(a), notices(b)]).toEqual(['open', [], []]);
  });

  test('arrivals are confirmed even if the browser holds up the timers of a tab in the background', async () => {
    const { a, b } = await open(new MemoryRelay(), { times: { confirmMs: 400 } });
    const original = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((run, ms) => (ms > 200 && ms <= 400 ? 1 : original(run, ms)));
    await a.send('one');
    await a.send('two');
    await sleep(450);
    await a.send('three');
    await until(() => texts(b, 'them').length === 3);
    await until(() => marks(a).every((mark) => mark === 'shown'), 'the marks');
  });

  test('swapping two texts is noticed', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay);
    let first;
    relay.attack = (frame, _from, deliver) => {
      if (!first) { first = frame; return; }
      deliver(frame);
      deliver(first);
    };
    await a.send('1');
    await a.send('2');
    await until(() => notices(b).includes('failed'));
    expect(texts(b, 'them')).toEqual([]);
  });

  test('swapping keys in the handshake never opens a chat', async () => {
    const relay = new MemoryRelay();
    // The first 32 bytes of the first two frames are the short-lived public keys.
    relay.attack = async (frame, _from, deliver) => {
      const fake = crypto.getRandomValues(new Uint8Array(32));
      deliver(Uint8Array.from(frame, (byte, i) => fake[i] ?? byte));
    };
    const { a, b } = track(await twoPeople(relay));
    await until(() => relay.lines.length >= 3, 'several tries');
    for (const chat of [a, b]) {
      expect(chat.state.trust).toBe(null);
      expect(chat.state.compare).toBe(null);
      await expect(chat.send('hello')).rejects.toThrow('not open');
    }
    expect([...notices(a), ...notices(b)]).toContain('handshake');
  });

  test('a stuck handshake is given up', async () => {
    const relay = new MemoryRelay();
    relay.attack = () => {};
    const { a } = track(await twoPeople(relay, { times: { handshakeMs: 30 } }));
    await until(() => relay.lines.length >= 2, 'a second try');
    expect(a.state.trust).toBe(null);
  });

  test.each([
    ['a second partner', (link) => link.handlers.onPaired(true)],
    ['a wait', (link) => link.handlers.onWaiting()],
  ])('telling an open chat about %s ends it', async (_label, attack) => {
    const relay = new MemoryRelay();
    const { a } = await open(relay);
    attack(relay.lines[0][0]);
    await until(() => notices(a).includes('failed'));
  });

  test('bytes before there is a partner end the connection', async () => {
    const relay = new MemoryRelay();
    const a = await (await person()).chat({ openLink: (id, handlers) => {
      const link = relay.openLink(id, handlers);
      if (relay.joins < 2) setTimeout(() => handlers.onFrame(new Uint8Array(48)), 5);
      return link;
    } }, createRoomSecret());
    running.push(a);
    await until(() => notices(a).includes('handshake'));
  });

  test('repeated warnings do not flood the chat', async () => {
    const relay = new MemoryRelay();
    relay.attack = (_frame, _from, deliver) => deliver(new Uint8Array(3));
    const { a, b } = track(await twoPeople(relay));
    await until(() => relay.lines.length >= 6);
    expect(notices(a).length + notices(b).length).toBeLessThanOrEqual(2);
  });
});

// The link's secret does not help here, so comparing numbers has to.
test('someone in the middle who has the link gives the two sides different numbers', async () => {
  const [left, right] = [new MemoryRelay(), new MemoryRelay()];
  const secret = createRoomSecret();
  const [alice, bob, mallory] = [await person(), await person(), await person()];
  const [a, b] = [await alice.chat(left, secret), await bob.chat(right, secret)];
  running.push(a, b, await mallory.chat(left, secret), await mallory.chat(right, secret));
  await until(() => a.state.status === 'open' && b.state.status === 'open');
  expect(a.state.compare.number).not.toBe(b.state.compare.number);
});

describe('when this browser forgets', () => {
  test('a chat ends when its room is gone', async () => {
    const { a, alice } = await open(new MemoryRelay());
    alice.store.clear();
    await a.recheck();
    expect([a.state.status, a.state.why]).toEqual(['stopped', 'forgotten']);
    a.stop('storage');
    expect(a.state.why).toBe('forgotten'); // the first reason is the real one
  });

  test('its messages are removed with it', async () => {
    const { a, b, alice } = await open(new MemoryRelay());
    await b.send('remember this');
    await until(() => texts(a, 'them').length === 1);
    alice.store.clear();
    await a.recheck();
    expect(a.state.log).toEqual([]);
  });

  test('also a chat that had stopped, and its messages go', async () => {
    const relay = new MemoryRelay();
    const { a, b, alice } = await open(relay);
    await b.send('remember this');
    await until(() => texts(a, 'them').length === 1);
    relay.cut(CLOSE.QUIET);
    await until(() => a.state.status === 'stopped');
    alice.store.clear();
    await a.recheck();
    expect([a.state.why, a.state.log]).toEqual(['forgotten', []]);
  });

  test('numbers that did not match stay the reason, whatever other tabs do', async () => {
    const { a, alice } = await open(new MemoryRelay());
    a.stop('mismatch');
    alice.store.clear();
    await a.recheck();
    expect(a.state.why).toBe('mismatch');
  });

  test('putting an alarm away in a forgotten room says the room is gone', async () => {
    const { a, alice } = await open(new MemoryRelay());
    alice.store.clear();
    await a.dismissStranger();
    expect([a.state.status, a.state.why]).toEqual(['stopped', 'forgotten']);
  });

  test('a chat goes on when something else changed', async () => {
    const { a, alice } = await open(new MemoryRelay());
    await alice.contacts.saveRoom(createRoomSecret());
    await a.recheck();
    expect(a.state.status).toBe('open');
  });

  test('a new connection never opens in a forgotten room', async () => {
    const relay = new MemoryRelay();
    const { a, alice } = await open(relay);
    alice.store.clear();
    relay.cut();
    await until(() => a.state.status === 'stopped');
    expect(a.state.why).toBe('forgotten');
  });

  test('an ended room can not be opened again, not even with the link', async () => {
    const { a, alice, secret } = await open(new MemoryRelay());
    a.stop('ended');
    await alice.contacts.endRoom(a.roomId);
    await expect(alice.contacts.openRoom(a.roomId)).rejects.toThrow('ended');
    await expect(alice.contacts.saveRoom(secret)).rejects.toThrow('ended');
    expect(await alice.store.get('rooms', a.roomId)).toEqual({ ended: true }); // no secret, no key
  });
});

describe('awkward moments', () => {
  // Lets a test decide when a call to the saved contacts goes on.
  function pause(contacts, method, when) {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const original = contacts[method].bind(contacts);
    contacts[method] = async (...args) => {
      if (when === 'before') await gate;
      const result = await original(...args);
      if (when === 'after') await gate;
      return result;
    };
    return release;
  }

  test('an alarm that is just being raised can not be put away with the one before', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    const { a, alice, secret } = all;
    const first = await replaceBob(relay, all);
    first.stop('left');
    await until(() => a.state.status === 'waiting');
    const release = pause(alice.contacts, 'meet', 'after');
    running.push(await (await person()).chat(relay, secret));
    await until(() => a.state.status === 'securing');
    await sleep(50);
    await a.dismissStranger();
    release();
    await until(() => a.state.status === 'open');
    expect(await alice.contacts.about(a.roomId)).toMatchObject({ stranger: true });
  });

  test('a key that changes while the comparison is being saved is not shown as verified', async () => {
    const relay = new MemoryRelay();
    const all = await open(relay);
    const { a, alice } = all;
    const release = pause(alice.contacts, 'confirmCompared', 'after');
    const confirming = a.confirm(a.state.compare);
    await sleep(10);
    await replaceBob(relay, all);
    release();
    await confirming;
    expect(a.state.trust).toBe('changed');
  });

  test('the chat is not open until it is known whose key this is', async () => {
    const relay = new MemoryRelay();
    const { a, b, alice } = track(await twoPeople(relay));
    const release = pause(alice.contacts, 'meet', 'before');
    await until(() => b.state.status === 'open');
    await sleep(30);
    expect([a.state.status, a.state.trust]).toEqual(['securing', null]);
    release();
    await until(() => a.state.status === 'open');
  });

  test('an open chat outlives the time allowed for the handshake', async () => {
    const relay = new MemoryRelay();
    const { a, b } = await open(relay, { times: { handshakeMs: 200 } });
    await sleep(300);
    expect([a.state.status, b.state.status, relay.lines.length]).toEqual(['open', 'open', 1]);
  });

  test('someone who has waited still gives up on a stuck handshake', async () => {
    let links = 0;
    const openLink = (_id, handlers) => {
      links += 1;
      setTimeout(() => { handlers.onWaiting(); handlers.onPaired(true); }, 0);
      return { send() {}, close() {} };
    };
    running.push(await (await person()).chat({ openLink }, createRoomSecret(), { times: { handshakeMs: 30 } }));
    await until(() => links >= 2, 'a second try');
  });

  test('stop() also stops the next try', async () => {
    const relay = new MemoryRelay();
    const { a } = await open(relay, { times: { retry: [30] } });
    relay.cut();
    await until(() => a.state.status === 'lost');
    a.stop('ended');
    const { joins } = relay;
    await sleep(80);
    expect(relay.joins).toBeLessThanOrEqual(joins + 1); // Bob's
    expect(a.state.status).toBe('stopped');
  });

  test('a refused text does not hold up the next one', async () => {
    const { a, b } = await open(new MemoryRelay());
    await a.send('x'.repeat(4001)).catch(() => {});
    await a.send('fine');
    await until(() => texts(b, 'them').length === 1);
  });

  test('texts leave in order even if encrypting the first takes longer', async () => {
    const { a, b } = await open(new MemoryRelay());
    const original = Channel.prototype.sendText;
    vi.spyOn(Channel.prototype, 'sendText').mockImplementationOnce(async function (text) {
      const frame = await original.call(this, text);
      await sleep(30);
      return frame;
    });
    await Promise.all([a.send('1'), a.send('2')]);
    await until(() => texts(b, 'them').length === 2);
    expect(texts(b, 'them')).toEqual(['1', '2']);
  });

  test('comparing in a forgotten room ends the chat', async () => {
    const { a, alice } = await open(new MemoryRelay());
    alice.store.clear();
    await expect(a.confirm(a.state.compare)).rejects.toThrow('unknown room');
    expect([a.state.status, a.state.why]).toEqual(['stopped', 'forgotten']);
  });

  test('a chat ends when this browser has a new identity, even if the room is still there', async () => {
    const { a, alice } = await open(new MemoryRelay());
    await alice.store.change(['identity'], (tx) => tx.clear('identity'));
    await a.recheck();
    expect([a.state.status, a.state.why]).toEqual(['stopped', 'forgotten']);
  });
});
