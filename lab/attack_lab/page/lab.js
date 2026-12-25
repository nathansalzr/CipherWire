// Shows what the server reports. Text from the wire is only ever set as text, never as HTML.
const $ = (id) => document.getElementById(id);
const csrf = document.querySelector('meta[name="csrf"]').content;
const NAMES = { alice: 'Alice', bob: 'Bob', wire: 'The wire' };

const MODES = {
  plain: ['Plain', 'No encryption. Whoever is on the line reads every word.'],
  encrypted: ['Encrypted', 'Only Alice and Bob have the key. The attacker still sees that they talk, but not what they say.'],
  tamper: ['Tamper', 'The attacker flips one bit in every message. The seal no longer fits, so the message is refused.'],
  swap: ['Key swap, unchecked', 'The attacker hands both sides their own key. It all looks encrypted, and nobody compares the numbers, so the attacker reads along.'],
  'swap-checked': ['Key swap, checked', 'Same attack, but Alice and Bob already know each other\'s key and compare the numbers. The alarm goes off and nothing is sent.'],
};
const ENDED = {
  time: 'This run reached its time limit. Pick a mode or press Reset.',
  hung: 'This run stopped answering and was ended. Pick a mode or press Reset.',
  crashed: 'This run ended by itself. Pick a mode or press Reset.',
};

const other = (who) => (who === 'alice' ? 'Bob' : 'Alice');
// kind -> [heading, look]
const LABELS = {
  sent: () => ['Sent', 'mine'],
  received: (event) => [`From ${other(event.at)}`, 'paper'],
  rejected: () => ['Message refused: it was changed on the way', 'alarm'],
  secure: () => ['Encryption is on', 'note'],
  alarm: (event) => [`Alarm: ${other(event.at)}'s key has changed. The chat is blocked.`, 'alarm'],
  blocked: () => ['Not sent, the chat is blocked', 'alarm'],
  pinned: (event) => [`Knows ${other(event.at)}'s key from an earlier call`, 'note'],
  same: () => ['The numbers match', 'note'],
  different: () => ['The numbers do not match', 'alarm'],
  trouble: () => ['Something unexpected happened', 'alarm'],
  plain: (event) => [`Readable, from ${NAMES[event.sender]}`, 'leak'],
  read: (event) => [`Decrypted by the attacker, from ${NAMES[event.sender]}`, 'leak'],
  cipher: (event) => [`Scrambled, from ${NAMES[event.sender]}`, 'code'],
  tampered: () => ['One bit flipped, then passed on', 'code cut'],
  key: (event) => [`${NAMES[event.sender]}'s public key`, 'code'],
  swapped: () => ['Swapped for the attacker\'s own key', 'code cut'],
};

const add = (parent, tag, text, className = '') => {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  parent.append(element);
  return element;
};

function show(event) {
  const label = LABELS[event.kind];
  if (!label) return;
  const [heading, look] = label(event);
  const item = document.createElement('li');
  item.className = `${event.at} ${look}`;
  add(item, 'span', `${NAMES[event.at]}: `, 'who');
  add(item, 'strong', heading);
  if (event.text) add(item, 'p', event.text, 'text').dir = 'auto';
  if (event.own) {
    add(item, 'p', `Own number: ${event.own}`, 'number');
    add(item, 'p', `Number seen for ${other(event.at)}: ${event.peer}`, 'number');
  }
  $('log').append(item);
}

let state = { status: 'idle', mode: null };
let alarm = false; // an alarm was really reported in this run
let elsewhere = false; // the lab is open in another tab

function draw() {
  const [title, lesson] = MODES[state.mode] ?? ['Pick a mode', 'Each one starts a fresh call between Alice and Bob and plays four messages. The middle column is what the attacker sees.'];
  $('title').textContent = title;
  $('lesson').textContent = lesson;
  const status = { idle: '', starting: 'Connecting Alice and Bob…', stopping: 'Ending the last run…', running: alarm ? 'The alarm went off. The chat is blocked.' : 'The line is open.', ended: ENDED[state.why] ?? 'This run has ended.' };
  $('status').textContent = status[state.status];
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === state.mode));
  }
  const running = state.status === 'running';
  for (const control of document.querySelectorAll('.lines input, .lines button, #script')) control.disabled = !running;
  for (const button of document.querySelectorAll('[data-mode], #reset')) button.disabled = elsewhere;
  $('empty').hidden = $('log').childElementCount > 0;
  $('call').dataset.line = !running ? 'none' : alarm ? 'out' : 'whole';
}

function take({ state: next, fresh, events = [], over }) {
  if (over === 'session') return location.assign('/login');
  if (over === 'moved') {
    stream.close();
    elsewhere = true;
    state = { status: 'idle', mode: null };
    draw();
    $('status').textContent = 'The lab is open in another tab. Reload this page to use it here.';
    return undefined;
  }
  if (!next) return undefined; // only a sign of life
  state = next;
  const [log, scroll] = [$('log'), $('scroll')];
  const atEnd = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 40;
  if (fresh) {
    log.replaceChildren();
    alarm = false;
  }
  alarm ||= events.some((event) => event.kind === 'alarm');
  events.forEach(show);
  while (log.childElementCount > 500) log.firstElementChild.remove();
  draw();
  if (fresh || atEnd) scroll.scrollTop = scroll.scrollHeight;
  return undefined;
}

let stream;
function connect() {
  stream = new EventSource('/events');
  stream.onmessage = (message) => take(JSON.parse(message.data));
  stream.onopen = () => { $('problem').textContent = ''; };
  stream.onerror = async () => {
    $('problem').textContent = 'No connection to the lab. Trying again…';
    if (stream.readyState !== EventSource.CLOSED) return; // it tries again by itself
    // A stream can't tell why it was refused. This can: it asks for nothing, but needs a login too.
    const answer = await fetch('/events', { method: 'POST' }).catch(() => null);
    if (answer?.status === 401) location.assign('/login');
    else setTimeout(connect, 3000);
  };
}

async function order(path, command = {}) {
  $('problem').textContent = '';
  try {
    const answer = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(command),
    });
    if (answer.status === 401) return location.assign('/login');
    if (answer.ok) return true;
    $('problem').textContent = (await answer.json()).error;
  } catch {
    $('problem').textContent = 'The lab did not answer. Is it still running?';
  }
  return false;
}

for (const button of document.querySelectorAll('[data-mode]')) {
  button.addEventListener('click', () => order('/mode', { mode: button.dataset.mode }));
}
$('reset').addEventListener('click', () => order('/reset'));
$('script').addEventListener('click', () => order('/script'));
$('logout').addEventListener('click', async () => {
  if (await order('/logout')) location.assign('/login');
});
for (const form of document.querySelectorAll('form[data-who]')) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = form.querySelector('input');
    const text = input.value;
    if (text.trim() && await order('/say', { who: form.dataset.who, text })) input.value = '';
    input.focus();
  });
}
draw();
connect();
