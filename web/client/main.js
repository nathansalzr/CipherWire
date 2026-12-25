// The page: which screen to show, and what it needs. Each screen begins with a fresh page
// load, so nothing of one chat is left when another starts. What to show after a reload is
// in history.state, which no server sees: { room: id }, { invite: '#…' } or { said: …, remove: id }.
import { Conversation } from './chat/conversation.js';
import { inviteLink, readInvite } from './chat/invite.js';
import { createView, showAlert } from './chat/view.js';
import { ALARMS, STRANGER_LISTED, TRUST } from './chat/words.js';
import { createRoomSecret, deriveRoom } from './crypto/room.js';
import { loadX25519 } from './crypto/x25519.js';
import { createField } from './look/cord.js';
import { addDepth } from './look/depth.js';
import { createStory } from './look/story.js';
import { openLink } from './relay-link.js';
import { Contacts, RoomGone } from './trust/contacts.js';
import { loadIdentity } from './trust/identity.js';
import { forgetDevice, openStore } from './trust/store.js';

const $ = (id) => document.getElementById(id);
let saving = Promise.resolve(true); // whether the name typed last was saved. Leaving a chat waits for it
const SAID = {
  badLink: 'That invite link is incomplete\nAsk for it again.',
  ended: 'You ended this chat, or removed it from this browser\nStart a new one instead.',
  mismatch: ALARMS.mismatch,
  forgotten: 'Everything was removed from this browser.',
};

// First of all: get the secret out of the address bar, out of sight and of screenshots.
if (location.hash) {
  history.replaceState(readInvite(location.hash) ? { invite: location.hash } : { said: 'badLink' }, '', '/');
}
// A link pasted into this tab, or the back button: start again from there.
addEventListener('popstate', () => location.reload());
addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });

// A click whose work fails must not look like nothing happened.
const onClick = (element, work) => element.addEventListener('click', () => work().catch(fail));

const fail = (error) => showAlert(`That did not work\n${error.message}`);

function go(state) {
  history.replaceState(state, '', '/');
  location.reload();
}

const supported = () =>
  globalThis.crypto?.subtle && globalThis.indexedDB && globalThis.BroadcastChannel && navigator.locks && ''.isWellFormed;

// One chat, one tab: two would take both places in the room. The lock ends with the tab. The
// wait is for a reload, where the old page may still have it for a moment.
const holdRoom = (roomId) =>
  new Promise((resolve) => {
    navigator.locks
      .request(`cipherwire ${roomId}`, { signal: AbortSignal.timeout(1500) }, () => {
        resolve(true);
        return new Promise(() => {}); // held for as long as the page is there
      })
      .catch(() => resolve(false));
  });

const cantRemove = (error) => `The chat could not be removed from this browser (${error.message}). This is tried again when you load this page.`;

function drawField(screen, button, plugged) {
  const hero = $(screen).querySelector('.hero');
  let layout;
  let scene;
  createField({
    field: hero.querySelector('.field'),
    line: hero.querySelector('.line-layer'),
    button,
    plugged,
    onLayout(next) {
      layout = next;
      scene?.show(layout);
    },
  });
  addDepth(hero, (code, canvas, options) => {
    scene = code.createFieldScene(canvas, options);
    if (layout) scene.show(layout);
  });
}

async function showStart(store, contacts, { said, remove }) {
  if (said === 'forgotten') {
    $('said').textContent = SAID.forgotten;
    $('said').hidden = false;
  } else showAlert(SAID[said]);
  try {
    if (remove) await contacts.endRoom(remove);
    history.replaceState(null, '', '/'); // said once
  } catch (error) {
    showAlert(`${SAID[said] ?? ''}\n${cantRemove(error)}`.trim());
  }
  onClick($('new-chat'), async () => {
    const { id } = await contacts.saveRoom(createRoomSecret());
    go({ room: id });
  });
  onClick($('forget'), async () => {
    if (!confirm('Remove your key and all chats from this browser? The people you chat with will see that your key changed.')) return;
    await forgetDevice(store);
    go({ said: 'forgotten' });
  });

  async function list() {
    const rooms = (await contacts.list()).filter(({ id }) => id !== remove);
    $('saved').hidden = rooms.length === 0;
    $('rooms').replaceChildren(...rooms.map(({ id, name, startedAt, trust, stranger }) => {
      const button = document.createElement('button');
      button.type = 'button';
      const title = document.createElement('strong');
      title.textContent = name ?? `Chat from ${new Date(startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`;
      const known = [TRUST[trust], ...(stranger && trust !== 'changed' ? [STRANGER_LISTED] : [])];
      button.append(title, `, ${known.join(', ')}`);
      button.addEventListener('click', () => go({ room: id }));
      const item = document.createElement('li');
      item.append(button);
      return item;
    }));
  }
  store.onOtherTab(() => list().catch(fail));
  await list();
  $('start').hidden = false;
  drawField('start', $('new-chat'), true);
  let step = 0;
  let scene;
  createStory($('story'), (n) => {
    step = n;
    scene?.show(n);
  }).catch((error) => {
    // What the story says would not be true, and a chat would not be safe.
    $('story').hidden = true;
    $('new-chat').disabled = true;
    fail(error);
  });
  addDepth($('story').querySelector('.stage'), (code, canvas, options) => {
    scene = code.createStoryScene(canvas, options);
    scene.show(step);
  });
}

async function showJoin(contacts, invite) {
  const secret = readInvite(invite);
  const { id } = await deriveRoom(secret);
  if ((await contacts.list()).some((room) => room.id === id)) return go({ room: id });
  // Asked first, because joining takes the other place in the room. Programs that check links
  // in mails and messages open them too.
  onClick($('join-chat'), async () => {
    try {
      await contacts.saveRoom(secret);
      go({ room: id });
    } catch (error) {
      if (!(error instanceof RoomGone)) throw error;
      go({ said: 'ended' });
    }
  });
  $('join').hidden = false;
  drawField('join', $('join-chat'), false);
  return undefined;
}

async function showChat(store, contacts, roomId) {
  if (!(await holdRoom(roomId))) throw new Error('This chat is already open in another tab\nGo on there, or close it first.');
  // The room first: without it there must not be a new identity either.
  const [room, about] = await Promise.all([contacts.openRoom(roomId), contacts.about(roomId)]);
  const x25519 = await loadX25519();
  const identity = await loadIdentity(store, x25519);

  const view = createView({
    link: about.unusedSecret && inviteLink(location.origin, about.unusedSecret),
    known: about.known,
    verified: about.trust === 'verified',
    name: about.name,
    onRename: (text) => {
      const renamed = contacts.rename(roomId, text);
      saving = renamed.then(() => true, () => {
        // Stops the very click that caused the saving, so that the message is seen, and no later one.
        setTimeout(() => { saving = Promise.resolve(true); }, 1000);
        return false;
      });
      return renamed;
    },
    onEnd: async (why) => {
      conversation.stop(why);
      // Before removing it, which can fail: a reload must not connect to this chat again.
      history.replaceState({ remove: roomId, ...(why === 'mismatch' && { said: why }) }, '', '/');
      try {
        await contacts.endRoom(roomId);
        if (why === 'ended') go(null);
      } catch (error) {
        showAlert(`${ALARMS[why] ?? ''}\n${cantRemove(error)}`.trim());
      }
    },
  });
  const conversation = new Conversation({ room, about, identity, x25519, contacts, openLink, onChange: view.render });
  $('chat').hidden = false;
  view.attach(conversation);
  store.onOtherTab(() => conversation.recheck());
  conversation.start();
}

async function main() {
  if (!supported()) throw new Error('This browser can not do the encryption CipherWire needs\nTry a current version of Chrome, Edge, Firefox or Safari.');
  const store = await openStore();
  const contacts = new Contacts(store);
  const { room, invite, ...rest } = history.state ?? {};
  if (invite) return showJoin(contacts, invite);
  if (!room) return showStart(store, contacts, rest);
  try {
    return await showChat(store, contacts, room);
  } catch (error) {
    if (!(error instanceof RoomGone)) throw error;
    return go({ said: 'ended' });
  }
}

for (const button of document.querySelectorAll('.back')) {
  button.addEventListener('click', async () => {
    // A chat that still has to be removed is remembered until that has worked.
    if (button.id === 'leave' || await saving) go(history.state?.remove ? history.state : null);
  });
}
main().catch((error) => {
  showAlert(error.message);
  $('stuck').hidden = !history.state?.room; // the list is the way out of a chat that can't open
});
