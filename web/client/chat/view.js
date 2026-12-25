// Shows a conversation on the page and passes on what the person does. Everything that comes
// from the other side is put in as text, never as HTML.
import { MAX_TEXT_CHARS } from '../../shared/limits.js';
import { CAN_RETRY } from './conversation.js';
import { MARKS, NOTICES, alarmText, statusText } from './words.js';

const $ = (id) => document.getElementById(id);

export function showAlert(text) {
  if ($('alert').textContent === (text ?? '')) return; // screen readers would read it again
  $('alert').textContent = text ?? '';
  $('alert').hidden = !text;
}

function paragraph(className, text) {
  const element = document.createElement('p');
  element.className = className;
  element.textContent = text;
  return element;
}

function logItem(entry) {
  const item = document.createElement('li');
  item.className = entry.from;
  if (entry.from === 'notice') {
    item.append(paragraph('', NOTICES[entry.notice]));
    return item;
  }
  const text = paragraph('text', entry.text);
  text.dir = 'auto';
  item.append(paragraph('who', entry.from === 'me' ? 'You' : 'Them'), text);
  if (entry.from === 'me') item.append(paragraph('mark', ''));
  return item;
}

// onEnd(why): the person wants this chat gone for good.
export function createView({ link, onEnd }) {
  let conversation;
  let onScreen = null; // the numbers in the open dialog
  let changedWhileComparing = false;
  const items = new Map(); // log entry -> its element

  function renderLog(log) {
    const list = $('log');
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    const current = new Set(log);
    for (const [entry, item] of items) {
      if (current.has(entry)) continue;
      item.remove();
      items.delete(entry);
    }
    for (const entry of log) {
      if (!items.has(entry)) {
        items.set(entry, logItem(entry));
        list.append(items.get(entry));
      }
      const mark = entry.mark && items.get(entry).querySelector('.mark');
      if (mark && mark.textContent !== MARKS[entry.mark]) mark.textContent = MARKS[entry.mark];
    }
    if (atEnd) list.scrollTop = list.scrollHeight;
  }

  function render() {
    const { state } = conversation;
    const stopped = state.status === 'stopped';
    const canRetry = CAN_RETRY.includes(state.why);
    // The numbers on screen are never replaced: they close, and it starts from the beginning.
    if (onScreen && (stopped || state.compare !== onScreen)) {
      changedWhileComparing = !stopped;
      $('numbers').close();
    }
    if (stopped || state.trust === 'verified') changedWhileComparing = false;
    const status = statusText(state);
    if ($('status').textContent !== status) $('status').textContent = status;
    showAlert(alarmText(state, changedWhileComparing));
    $('read').hidden = !state.stranger || state.trust === 'changed' || state.status === 'securing' || (stopped && !canRetry);
    if (state.why === 'forgotten') $('text').value = '';
    $('invite').hidden = !link || state.status === 'open' || state.compare !== null || stopped;
    $('send').disabled = state.status !== 'open' || state.trust === 'changed';
    $('compare').hidden = !state.compare || stopped;
    $('again').hidden = !stopped || !canRetry;
    renderLog(state.log);
  }

  function showProblem(text) {
    $('problem').textContent = text;
    $('problem').hidden = !text;
  }

  async function send() {
    const box = $('text');
    const text = box.value;
    if ($('send').disabled || text.trim() === '') return;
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

  $('link').textContent = link ?? '';
  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link);
      $('copy').textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren($('link')); // not allowed here: ready to copy by hand
    }
  });
  $('write').addEventListener('submit', (event) => {
    event.preventDefault();
    send();
  });
  $('text').addEventListener('keydown', (event) => {
    // Enter also finishes a word while writing Chinese or Japanese. 229 is how Safari says so.
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    send();
  });
  $('read').addEventListener('click', () => conversation.dismissStranger());
  $('again').addEventListener('click', () => conversation.retry());
  $('end').addEventListener('click', () => {
    if (confirm('End this chat for good? Its link stops working in this browser.')) onEnd('ended');
  });

  $('compare').addEventListener('click', () => {
    onScreen = conversation.state.compare;
    changedWhileComparing = false;
    $('number').textContent = onScreen.number;
    $('numbers').showModal();
    render();
  });
  $('numbers').addEventListener('close', () => { onScreen = null; });
  $('not-now').addEventListener('click', () => $('numbers').close());
  $('match').addEventListener('click', async () => {
    const compared = onScreen;
    if (!compared) return;
    onScreen = null; // decided: from here on confirm() watches for a change
    $('numbers').close();
    try {
      const accepted = await conversation.confirm(compared);
      changedWhileComparing = !accepted;
      // Losing the key later would raise an alarm, so ask the browser not to clear it.
      if (accepted) navigator.storage?.persist?.().catch(() => {});
    } catch {
      conversation.stop('storage');
    }
    render();
  });
  $('mismatch').addEventListener('click', () => {
    onScreen = null;
    $('numbers').close();
    onEnd('mismatch');
  });

  return {
    render,
    attach(shown) {
      conversation = shown;
      $('text').focus();
    },
  };
}
