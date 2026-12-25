import { expect, test } from 'vitest';
import { alarmText, otherTag } from './words.js';

const state = { status: 'open', why: null, trust: 'verified', stranger: false, held: 0 };

test('no alarm in an ordinary chat', () => {
  expect(alarmText(state)).toBeNull();
  expect(alarmText({ ...state, status: 'stopped', why: 'quiet', trust: null })).toBeNull();
});

// The relay chooses when a connection ends and with which code.
test.each([
  ['open', null], ['waiting', null], ['lost', 'left'], ['lost', 'lost'], ['stopped', 'quiet'], ['stopped', 'busy'],
])('a stranger is mentioned while %s (%s)', (status, why) => {
  expect(alarmText({ ...state, status, why, trust: null, stranger: true })).toContain('Someone else was in this chat');
});

test('a name is never shown beside a key that is not known to be theirs', () => {
  expect(otherTag({ status: 'open', trust: 'verified' }, 'Sam')).toBe('Sam');
  expect(otherTag({ status: 'open', trust: 'changed' }, 'Sam')).not.toContain('Sam');
  expect(otherTag({ status: 'stopped', trust: null }, null, false)).toBe('Them');
  expect(otherTag({ status: 'waiting', trust: null }, null, false)).toBe('Nobody yet');
  expect(otherTag({ status: 'waiting', trust: null }, null, true)).toBe('Them');
  expect(alarmText({ ...state, trust: 'changed' }, { name: 'Sam' })).toContain('Sam\'s key has changed');
});
