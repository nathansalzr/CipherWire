// Shows a conversation on the page and passes on what the person does. Everything that comes
// from the other side is put in as text, never as HTML.
import { MAX_TEXT_CHARS } from '../../shared/limits.js';
import { CAN_RETRY } from './conversation.js';
import { createBoard } from '../look/cord.js';
import { MARKS, NOTICES, alarmText, calledName, heldText, otherTag, statusText } from './words.js';

const $ = (id) => document.getElementById(id);

function paragraph(className, text) {
  const element = document.createElement('p');
  element.className = className;
  element.textContent = text;
  return element;
}

// Each line of the text becomes a paragraph.
function showLines(element, text) {
  if (element.dataset.shown === text) return; // screen readers would read it again
  element.dataset.shown = text;
  element.replaceChildren(...text.split('\n').map((line, i) => paragraph(i === 0 ? 'title' : '', line)));
}

export function showAlert(text) {
  showLines($('alert'), text ?? '');
  $('alert').hidden = !text;
}

function logItem(entry, name) {
  const item = document.createElement('div');
  item.className = entry.from;
  if (entry.from === 'notice') {
    item.append(paragraph('', NOTICES[entry.notice]));
    return item;
  }
  const text = paragraph('text', entry.text);
  text.dir = 'auto';
  item.append(paragraph('who', entry.from === 'me' ? 'You' : name ?? 'Them'), text);
  if (entry.from === 'me') {
    item.append(paragraph('mark', ''));
    item.lastChild.setAttribute('aria-live', 'off'); // or each one is read out twice
  }
  return item;
}

// onEnd(why): the person wants this chat gone for good.
// known: whether the other person has been here before, verified: and was compared with. onRename(text) saves the person's name for the other one -> the name as saved, or null.
export function createView({ link, known, verified, name: savedName, onRename, onEnd }) {
  let conversation;
  let name = savedName;
  let proven = verified; // that whoever was here last is the one the name is for
  const board = createBoard(document.querySelector('.board'));
  let onScreen = null; // the numbers in the open dialog
  let changedWhileComparing = false;
  let confirming = false; // "They match" was pressed and is being saved
  let met = known;
  let alarm = null; // what kind is showing
  let wasOpen = false;
  let shownStatus = null;
  const items = new Map(); // log entry -> its element

  // The log stays at its end, also when it gets smaller, unless the person has scrolled up.
  let pinned = true;
  let logHeight = 0;
  function toEnd() {
    pinned = true;
    $('log').scrollTop = $('log').scrollHeight;
    $('newer').hidden = true;
  }
  function readPosition() {
    const { scrollHeight, scrollTop, clientHeight } = $('log');
    if (clientHeight !== logHeight) return; // the box changed, not the person
    pinned = scrollHeight - scrollTop - clientHeight < 40;
    if (pinned) $('newer').hidden = true;
  }
  $('log').addEventListener('scroll', readPosition);
  new ResizeObserver(() => {
    logHeight = $('log').clientHeight;
    if (pinned) toEnd();
  }).observe($('log'));
  $('newer').addEventListener('click', () => {
    toEnd();
    $('text').focus();
  });

  function renderLog(log) {
    const list = $('log');
    readPosition(); // the event for it may still be on its way
    const current = new Set(log);
    for (const [entry, item] of items) {
      if (current.has(entry)) continue;
      item.remove();
      items.delete(entry);
      board.drop(entry);
    }
    for (const entry of log) {
      if (!items.has(entry)) {
        if (entry.notice === 'newKey') {
          for (const who of list.querySelectorAll('.them .who')) {
            who.textContent = 'Earlier key';
            who.classList.add('earlier');
          }
        }
        if (entry.from === 'them') board.carry(entry, 'them', 1);
        if (entry.from === 'me') pinned = true;
        else if (!pinned) $('newer').hidden = false;
        items.set(entry, logItem(entry, calledName(name, proven)));
        list.append(items.get(entry));
      }
      const mark = entry.mark && items.get(entry).querySelector('.mark');
      if (mark && mark.textContent !== MARKS[entry.mark]) {
        mark.textContent = MARKS[entry.mark];
        // Up to the relay when it is sent, and on only when the other page has shown it.
        if (entry.mark === 'sent') board.carry(entry, 'me', 0.5);
        else if (entry.mark === 'shown') board.arrive(entry);
        else board.drop(entry); // held back there, or perhaps lost
      }
    }
    if (pinned) toEnd();
  }

  // For when the button that had the focus is gone, and for the start of a chat.
  function placeFocus(had, justOpened) {
    if ($('numbers').open) return;
    const lost = had !== document.body && had.getClientRects().length === 0;
    // With a finger, this would bring up the keyboard unasked.
    const start = justOpened && had === document.body && $('alert').hidden && matchMedia('(pointer: fine)').matches;
    if (!lost && !start) return;
    // Someone who was typing goes on for a moment, which must not press a button.
    const next = $('write').hidden ? (had === $('text') ? $('alert') : $('leave')) : $('text');
    next.focus({ preventScroll: true });
  }

  function renderAlarm({ trust, stranger, status, why }) {
    const text = alarmText(conversation.state, { changedWhileComparing, name });
    showAlert(text);
    const kind = text && [trust === 'changed', stranger, status === 'stopped' && why, changedWhileComparing].join();
    const isNew = kind && kind !== alarm;
    alarm = kind;
    if (!isNew) return;
    openSide(false); // it would push the alarm out of sight
    $('warning').scrollTop = 0;
    $('warning').scrollIntoView({ block: 'nearest' });
  }

  function forgetName() {
    name = null;
    $('name').value = '';
    $('link').textContent = '';
  }

  function render() {
    const { state } = conversation;
    const stopped = state.status === 'stopped';
    const canRetry = CAN_RETRY.includes(state.why);
    // The numbers on screen are never replaced: they close, and it starts from the beginning.
    if (onScreen && (stopped || state.compare !== onScreen)) {
      changedWhileComparing = !stopped && $('done').hidden && !confirming;
      closeNumbers();
    }
    const had = document.activeElement;
    if (stopped || state.trust === 'verified') changedWhileComparing = false;
    board.show(state);
    met ||= state.status === 'open';
    if (['verified', 'unverified'].includes(state.trust)) proven = state.trust === 'verified'; // an alarm is about another key
    if (state.why === 'forgotten') forgetName();
    document.querySelector('.tag.other').textContent = otherTag(state, name, { met, proven });
    const called = calledName(name, proven);
    $('chat-title').textContent = name && state.trust !== 'changed' ? `Private chat with ${called}` : 'Private chat';
    for (const who of document.querySelectorAll('#log .them .who:not(.earlier)')) if (who.textContent !== (called ?? 'Them')) who.textContent = called ?? 'Them';
    // While it keeps trying, not a word for every try.
    if (state.status !== 'connecting' || shownStatus !== 'lost') {
      showLines($('status'), statusText(state));
      shownStatus = state.status;
    }
    const held = heldText(state.held);
    if ($('held').textContent !== held) $('held').textContent = held;
    $('held').hidden = !held;
    document.querySelector('#warning .end').hidden = state.trust !== 'changed' && !state.stranger;
    $('read').hidden = !state.stranger || state.trust === 'changed' || state.status === 'securing' || (stopped && !canRetry);
    if (state.why === 'forgotten') $('text').value = '';
    $('invite').hidden = !link || state.status === 'open' || state.compare !== null || stopped;
    $('send').disabled = state.status !== 'open' || state.trust === 'changed';
    $('compare').hidden = !state.compare || state.status !== 'open'; // of whoever is here now
    const over = stopped && !canRetry;
    $('write').hidden = over;
    $('leave').hidden = !over;
    $('again').hidden = !stopped || !canRetry;
    renderLog(state.log);
    renderAlarm(state);
    placeFocus(had, state.status === 'open' && !wasOpen);
    wasOpen = state.status === 'open';
  }

  function showProblem(text) {
    $('problem').textContent = text;
    $('problem').hidden = !text;
  }

  async function send() {
    const box = $('text');
    const text = box.value;
    if (text.trim() === '') return undefined;
    if ($('send').disabled) return showProblem(`Not sent. ${conversation.state.trust === 'changed' ? 'Compare the safety numbers first.' : 'Wait until you are connected.'}`);
    if (text.length > MAX_TEXT_CHARS) return showProblem(`This message is too long: ${text.length} of at most ${MAX_TEXT_CHARS} characters.`);
    showProblem('');
    box.value = ''; // at once, so a second Enter can't send it twice
    try {
      await conversation.send(text);
    } catch {
      box.value = text + box.value; // what was typed since then comes after it
      showProblem('Not sent. Try again when you are connected.');
    }
    return undefined;
  }

  // The warning belongs between the state of the line and the messages.
  document.querySelector('.strip').after($('warning'));
  $('name').value = name ?? '';
  $('name').addEventListener('change', async () => {
    const text = $('name').value;
    let saved = true;
    try {
      name = await onRename(text);
    } catch {
      saved = false;
      openSide(true); // where it says so
      failedSincePress = true;
      conversation.recheck(); // in case the chat is gone
    }
    $('name-note').textContent = saved ? 'Only you see this name. It stays in this browser.' : 'The name could not be saved. Try again.';
    if ($('name').value === text) $('name').value = name ?? '';
    return render();
  });
  function openSide(open) {
    $('side').classList.toggle('open', open);
    $('more').setAttribute('aria-expanded', String(open));
  }
  // Pressing More ends the typing, so a name can fail to be saved before the press is over. That
  // same press must not close what has just opened to say so.
  let failedSincePress = false;
  $('more').addEventListener('pointerdown', () => { failedSincePress = false; });
  $('more').addEventListener('click', ({ detail }) => {
    const byPointer = detail > 0; // a key press is a new one
    const open = !$('side').classList.contains('open') || (byPointer && failedSincePress);
    failedSincePress = false;
    openSide(open);
    if (open) $('name').focus();
  });
  if (navigator.share && link) {
    $('share').hidden = false;
    $('share').addEventListener('click', () => navigator.share({ url: link }).catch(() => {})); // they changed their mind
  }
  $('link').textContent = link ?? '';
  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link);
      $('copy').textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren($('link')); // not allowed here: ready to copy by hand
      $('copy').textContent = 'Selected, copy it now';
    }
    setTimeout(() => { $('copy').textContent = 'Copy link'; }, 4000);
  });
  $('write').addEventListener('submit', (event) => {
    event.preventDefault();
    send();
  });
  $('text').addEventListener('input', () => showProblem(''));
  $('text').addEventListener('keydown', (event) => {
    // Enter also finishes a word while writing Chinese or Japanese. 229 is how Safari says so.
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    send();
  });
  $('read').addEventListener('click', () => conversation.dismissStranger());
  $('again').addEventListener('click', () => conversation.retry());
  for (const button of document.querySelectorAll('.end')) {
    button.addEventListener('click', () => {
      if (confirm('End this chat for good? Its link stops working in this browser.')) onEnd('ended');
    });
  }

  function closeNumbers() {
    onScreen = null;
    $('numbers').close();
  }

  function setNumbers({ title, text, done }) {
    $('numbers-title').textContent = title;
    $('numbers-text').textContent = text;
    $('number').classList.toggle('matched', done);
    $('ask').hidden = done;
    $('done').hidden = !done;
  }

  $('compare').addEventListener('click', () => {
    onScreen = conversation.state.compare;
    changedWhileComparing = false;
    setNumbers({
      title: 'Read these numbers to each other',
      text: 'Call or meet the other person. Don\'t do it in this chat: someone in between could change them. Read all twelve groups: a few that match prove nothing. If every digit is the same, nobody is in between. If not, end the chat.',
      done: false,
    });
    $('number').replaceChildren(...onScreen.number.split(' ').flatMap((group) => {
      const element = document.createElement('span');
      element.textContent = group;
      return [element, ' '];
    }));
    $('match').disabled = false;
    $('numbers').showModal();
    $('numbers').scrollTop = 0; // the first button has the focus, which scrolls to it
    render();
  });
  // Also the way out with Escape. The event comes late: they may be open again by then.
  $('numbers').addEventListener('close', () => { if (!$('numbers').open) onScreen = null; });
  $('not-now').addEventListener('click', closeNumbers);
  $('done').addEventListener('click', closeNumbers);
  $('match').addEventListener('click', async () => {
    const compared = onScreen;
    if (!compared) return;
    $('match').disabled = true;
    confirming = true;
    try {
      const accepted = await conversation.confirm(compared);
      confirming = false;
      if (!accepted) {
        changedWhileComparing = true;
        closeNumbers();
      } else if (onScreen === compared && conversation.state.compare === compared) {
        setNumbers({
          title: 'The numbers match',
          text: 'This person is verified on your side, and has to do the same on theirs. If their key ever changes, the chat stops until you compare again.',
          done: true,
        });
        $('done').focus();
      }
      // Losing the key later would raise an alarm, so ask the browser not to clear it.
      if (accepted) navigator.storage?.persist?.().catch(() => {});
    } catch {
      confirming = false;
      closeNumbers();
      conversation.stop('storage');
    }
    render();
  });
  $('mismatch').addEventListener('click', () => {
    closeNumbers();
    onEnd('mismatch');
  });

  return {
    render,
    attach(shown) {
      conversation = shown;
      render();
    },
  };
}
