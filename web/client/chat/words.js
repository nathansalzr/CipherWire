// What the page says about each state of a conversation. Kept apart from the code so that the
// claims it makes can be read, and checked, in one place.
const OPEN = {
  unverified: 'Connected, not verified. Compare safety numbers to be sure who this is.',
  verified: 'Connected, verified',
  changed: 'Blocked until you compare safety numbers',
};

const LOST = {
  left: 'The other person left. Connecting again…',
  busy: 'Line busy. It may be your own old connection, which ends within a minute, or someone else with your link. Trying again…',
  lost: 'No connection. Trying again…',
};

const STOPPED = {
  busy: 'Line busy: two people are already in this chat.',
  quiet: 'Disconnected, because nothing was said for an hour.',
};

export function statusText({ status, why, trust }) {
  switch (status) {
    case 'connecting': return 'Connecting…';
    case 'waiting': return 'Waiting for the other person. Both of you need to have the page open.';
    case 'securing': return 'Setting up the encryption…';
    case 'open': return OPEN[trust];
    case 'lost': return LOST[why];
    default: return STOPPED[why] ?? 'Not connected';
  }
}

const STRANGER = 'Someone else was in this chat, with a different key from the one remembered here. Nothing was sent to them during that visit. If it was not the other person in another browser, your link has leaked: end this chat and send a new link another way. If you have never compared numbers, the key remembered here may be the wrong one.';

// Reasons to stop that need more than a status line.
export const ALARMS = {
  mismatch: 'The numbers did not match, so someone may be between you. This chat has ended. Tell the other person outside of it, then start a new chat and send the new link another way.',
  forgotten: 'This chat is no longer saved in this browser. It was ended, or everything was removed, in another tab.',
  storage: 'This browser could not save or read what it knows about the other person, so the chat was stopped.',
};

export function alarmText({ status, why, trust, stranger, held }, changedWhileComparing) {
  if (status === 'stopped' && ALARMS[why]) return ALARMS[why];
  const parts = [];
  if (changedWhileComparing) parts.push('The key changed while you were comparing. Nothing was accepted. Compare the numbers from the start.');
  if (trust === 'changed') {
    parts.push('The other person\'s key has changed. It may be a new browser or cleared data. It may also be someone else with your link. Ask them outside of this chat, and compare the numbers before you go on.');
    if (held > 0) parts.push(`${held} ${held === 1 ? 'message is' : 'messages are'} held back until then.`);
  }
  if (stranger && trust !== 'changed') parts.push(STRANGER);
  return parts.join('\n') || null;
}

export const NOTICES = {
  failed: 'Something arrived that was altered, repeated, incomplete or out of order. It was not shown, and the connection was ended.',
  silent: 'The other side did not confirm your last message in time, so the connection was ended. It may be the network, or something in between is holding messages back.',
  flood: 'Too many messages came in while the chat was blocked. They were thrown away and the connection was ended.',
  handshake: 'An encrypted connection could not be set up. The other side does not have this link, runs another version, or something in between is interfering.',
};

export const MARKS = {
  sent: 'Sent',
  arrived: 'Arrived, but held back until they compare safety numbers',
  shown: 'Delivered',
  unknown: 'May not have been delivered',
};

export const TRUST = {
  nobody: 'nobody has joined yet',
  unverified: 'not verified',
  verified: 'verified',
  changed: 'key changed, compare numbers',
};
export const STRANGER_LISTED = 'someone else was here';
