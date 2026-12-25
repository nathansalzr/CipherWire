// What the page says about each state of a conversation. Kept apart from the code so that the
// claims it makes can be read, and checked, in one place. In statuses and alarms each line is
// a paragraph, and the first one says the most.
const OPEN = {
  unverified: 'Connected, not verified\nCompare safety numbers to be sure who this is.',
  verified: 'Connected, verified',
  changed: 'Blocked until you compare safety numbers',
};

const LOST = {
  left: 'The other person left\nConnecting again…',
  busy: 'Line busy\nIt may be your own old connection, which ends within a minute, or someone else with your link. Trying again…',
  lost: 'No connection\nTrying again…',
};

const STOPPED = {
  busy: 'Line busy\nTwo people are already in this chat.',
  quiet: 'Disconnected\nNothing was said for an hour.',
};

export function statusText({ status, why, trust }) {
  switch (status) {
    case 'connecting': return 'Connecting…';
    case 'waiting': return 'Waiting for the other person\nBoth of you need to have the page open.';
    case 'securing': return 'Setting up the encryption…';
    case 'open': return OPEN[trust];
    case 'lost': return LOST[why];
    default: return STOPPED[why] ?? 'Not connected';
  }
}

const STRANGER = 'Someone else was in this chat\nThey had a different key from the one remembered here. Nothing was sent to them during that visit. If it was not the other person in another browser, your link has leaked: end this chat and send a new link another way.\nIf you have never compared numbers, the key remembered here may be the wrong one.';

// Reasons to stop that need more than a status line.
export const ALARMS = {
  mismatch: 'The numbers did not match\nSomeone may be between you. This chat has ended. Tell the other person outside of it, then start a new chat and send the new link another way.',
  forgotten: 'This chat is no longer saved in this browser\nIt was ended, or everything was removed, in another tab.',
  storage: 'The chat was stopped\nThis browser could not save or read what it knows about the other person.',
};

export function alarmText({ status, why, trust, stranger }, { changedWhileComparing = false, name = null } = {}) {
  if (status === 'stopped' && ALARMS[why]) return ALARMS[why];
  const parts = [];
  if (changedWhileComparing) parts.push('The key changed while you were comparing\nNothing was accepted. Compare the numbers from the start.');
  if (trust === 'changed') {
    parts.push(`${name ? `${name}'s` : 'The other person\'s'} key has changed\nIt may be a new browser or cleared data. It may also be someone else with your link.\nAsk them outside of this chat, and compare the numbers before you go on.`);
  }
  if (stranger && trust !== 'changed') parts.push(STRANGER);
  return parts.join('\n') || null;
}

// Apart from the alarm, which would otherwise be read out again for every message.
export const heldText = (held) => (held === 0 ? '' : `${held} ${held === 1 ? 'message is' : 'messages are'} held back until you have compared the numbers.`);

export const NOTICES = {
  newKey: 'The other person has a new key from here on, and you compared the numbers for it. Everything above was said with an earlier key, maybe by someone else.',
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
// The name was given to whoever should be there. Only comparing numbers shows that they are.
export const calledName = (name, proven) => (name && !proven ? `${name} (not verified)` : name);

// Beside the other jack, where there is little room. met: someone has been here.
export function otherTag({ status, trust }, name, { met = true, proven = false } = {}) {
  if (trust === 'changed') return 'New key';
  if (status === 'waiting' && !met) return 'Nobody yet';
  if (!name) return 'Them';
  return proven ? name : 'Not verified';
}

export const STRANGER_LISTED = 'someone else was here';
