import { expect, test } from 'vitest';
import { alarmText } from './words.js';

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
