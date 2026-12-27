# CipherWire

An end-to-end encrypted chat for two people, in the browser. It grew out of the course project in [`e2ee_chat/`](../e2ee_chat), which stays as it was.

**Status:** two people can chat, on one computer. The [Attack Lab](../lab/README.md) shows what the course version could not stop. CipherWire has not been audited: for anything where your safety depends on it, use Signal.

## Start it on this computer

Needs Node 24 or newer. From this folder:

```
npm ci --ignore-scripts
npm start
```

If PowerShell says that running scripts is disabled, type `npm.cmd` instead of `npm`, and `npx.cmd` instead of `npx`, here and below.

Success: it prints `CipherWire is running at http://localhost:24743`. Only this computer can reach it. Ctrl+C stops it. If the port is taken, set `PORT` to another number.

To try a chat you need two people, so two separate browser profiles:

1. Open the address, press **Start a chat** and copy the invite link.
2. Open the link in another browser, or in a private window (in Brave: Ctrl+Shift+N), and press **Join the chat**. A second tab of the same browser is the same person, and is refused.
3. Write in both. A message says "Delivered" once the other page has shown it.
4. Press **Compare safety numbers** in both. The numbers are the same; **They match** makes that side "verified".
5. For the alarm: close every private window, open a new one and join with the same link. The first window blocks the chat, because the key is a different one.

## Run the checks

```
npm test
npm run lint
```

Success: every test passes, and lint prints nothing.

Optional: a load test opens 500 connections and keeps the computer busy for about 20 seconds. It is only needed after changes to the relay:

```
npm run load
```

Success: it ends with "Within limits."

Some tests need real browsers. Playwright downloads its own copies once, about 1.5 GB:

```
npx playwright install chromium firefox webkit
npm run test:browser
```

These also check every screen for accessibility problems and at three sizes, and go through a whole chat with only the keyboard. Success: every test passes or is skipped, and none fails. The 3D tests are skipped in Firefox and WebKit. WebKit is the engine behind Safari, not Safari itself.

To run them in an installed Brave as well, say where it is first. The tests use an empty profile, with Shields as they come:

```
$env:BRAVE = "C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"
npm run test:browser -- --project=brave
```

If ports 5174 to 5176 are taken, set `TEST_PORT` to the first of three free ones.

`npm run build` also checks how much a visitor has to download, and fails when it is too much.

## Where things are

| File | What it does |
|---|---|
| `client/crypto/room.js` | Turns a room's secret into the id the relay sees and the key it never sees |
| `client/crypto/x25519.js` | Key agreement, using the browser's own version where it works |
| `client/crypto/x25519-fallback.js` | The same for older browsers, downloaded only when needed |
| `client/crypto/noise.js` | The handshake and the message cipher |
| `client/crypto/channel.js` | One conversation: when it counts as open, padding, what is refused |
| `client/trust/safety-number.js` | The 60 digits two people compare |
| `client/trust/identity.js` | This browser's long-term key: made once, never replaced by accident |
| `client/trust/contacts.js` | Whose key belongs in each room, and whether it was compared |
| `client/trust/store.js` | Saving all of that in the browser |
| `client/chat/conversation.js` | One chat: connecting again, what may be sent and shown, when to raise the alarm |
| `client/chat/invite.js` | Invite links |
| `client/chat/view.js`, `client/chat/words.js` | The chat on the page, and every sentence it says about its state |
| `client/look/tokens.css` | Colours and type, all in one place |
| `client/look/cord.js` | The red cord: where it hangs for each state, and how it moves |
| `client/look/story.js` | The four steps on the start page, with a message this browser really encrypts |
| `client/look/depth.js` | Decides whether the start page gets a 3D board, and takes it away when there is trouble |
| `client/look/scene.js` | The 3D board itself, downloaded only when it is wanted |
| `client/look/style.css` | The layout of every screen |
| `client/relay-link.js` | The page's side of a connection to the relay |
| `client/main.js` | Which screen to show, and one tab per chat |
| `relay/relay.js` | Rooms, passing bytes on, and every way a connection can end |
| `relay/limits.js` | How much the relay puts up with |
| `relay/addresses.js` | Counts per visitor address, in memory only |
| `relay/site.js` | The page's files and the security headers |
| `relay/settings.js`, `relay/start.js` | Settings from environment variables, and the program itself |
| `tests/browser/`, `tests/load.js`, `tests/budget.js` | Tests that need a real browser, the load test, and the check of download sizes |
| `shared/` | The protocol name, the frame limit, and what page and relay say to each other |

## Key decisions and why

- **A published handshake, not our own.** The handshake is `Noise_XXpsk3_25519_AESGCM_SHA256` from the [Noise specification](https://noiseprotocol.org/noise.html). The code uses the specification's names so the two can be compared, and a test checks every byte against a vector published by another implementation.
- **The room secret is part of the handshake.** A relay can swap public keys, but without the secret from the link it cannot finish. The course project shows what happens without this.
- **"Open" means proven.** The side that starts waits for one encrypted message back before it says the chat is open. Until then the other side has proved nothing.
- **New keys every connection.** Stealing someone's long-term key later does not open recorded chats.
- **One failed message ends the connection.** Messages are numbered, so an altered, repeated or missing one means the two sides no longer agree. Reconnecting is safer than guessing.
- **Sizes come in steps of 256 bytes.** "Yes" and "no" look the same on the wire. Long and short messages can still be told apart.
- **No negotiation.** One curve, one cipher, one version, so there is no weaker choice to push someone into.
- **The private key can be used but not read.** The browser keeps it, and even our own code can't export it. Older browsers can't do that for X25519, so there the key is stored encrypted and moves to the better kind after an upgrade.
- **"Verified" belongs to one room.** Carrying it over looked convenient, but someone verified in one room could use a leaked link to be first in another and be shown as verified there.
- **Comparing accepts exactly the key on screen.** If another key arrives before the button is pressed, nothing is saved.
- **Damaged data is an error.** Quietly making a new identity would set off a key alarm for every contact.
- **One connection, one chat partner.** When one side leaves, the relay ends the other's connection too, and both start again with a new handshake. Nothing meant for the first partner can reach the next one.
- **The chat's rules don't know the page.** `conversation.js` has no page code, so the tests can run it against a relay that alters, repeats, swaps and drops messages.
- **"Delivered" is said by the other page, encrypted.** Otherwise a relay could hold back the last message without anyone noticing. A message stays "Sent" until it is confirmed. If nothing comes within 15 seconds, the connection is ended and the message says "May not have been delivered". It is not sent again by itself: it might arrive twice.
- **A changed key blocks both ways.** Nothing can be sent, and what the other side writes is held back unseen until the numbers are compared.
- **A stranger can't end the alarm by leaving.** It is saved, and stays until the person has read it or compared numbers.
- **All twelve groups count.** Someone in between can try many keys until a few groups happen to match. So the page says to read all of it, and making the number takes 50,000 rounds of hashing, which slows every try down.
- **It has a port of its own, and both addresses behind "localhost".** Browsers keep what a page saves per address and port. Another program with the same ones would count as CipherWire and could read the saved chats.
- **The numbers on screen never change.** If the key does, the window closes and comparing starts over.
- **An ended chat can't be opened again in the same browser.** Otherwise ending it and opening the old link would be a quiet way around the key alarm.
- **The secret leaves the address bar at once,** before anything else happens. It is kept in the browser, so a reload still works.
- **Opening a link does not join.** Joining takes the second place in the room, and programs that check links in messages open them too.
- **One tab per chat.** Two tabs would be both sides of the same room. Tabs tell each other when something was saved, so removing everything in one ends the chats in all.
- **The cord is the connection.** Plugged in, loose or pulled out, always with the same thing in words beside it. A test checks that it is only plugged in while messages can be sent.
- **A capsule on the cord never gets ahead of the truth.** It runs as far as the relay when a message is sent, and on to the other side only when the other page has confirmed showing it.
- **The page is complete without 3D.** The flat drawing is always there, and the 3D board only covers it. No graphics card, a slow one, a lost one, an error, a wish for less motion or for saving data: each of these leaves the drawing.
- **3D never loads where a chat is open.** The library is the largest piece of other people's code here, so it stays away from messages. A test checks this.
- **Nothing is drawn while nothing moves.** The 3D board stops after each movement, so it costs no battery.
- **You name the other person, not they themselves.** A name someone picks for themselves can be copied, and a stranger called "Sam" looks like Sam. So a name is a private note in your own browser. It is never sent. Until you have compared numbers the page says "Sam (not verified)", because someone else with the link may have come first. A changed key is shown as "New key" instead of under the old name. Once the new key is accepted, what the earlier one wrote is labelled "Earlier key".
- **No fonts are downloaded.** The page uses condensed typefaces that come with the device, so letters differ a little between systems.
- **The room id is sent as a message, not in the address.** Addresses end up in logs of proxies and hosts.
- **Sending never waits.** Data for a slow reader is held up to 64 KB, then that connection is cut. Nobody else slows down. Being cut has its own timer, so a visitor who ignores it is removed all the same.
- **Everything has a limit from the first byte,** also connections that never ask for anything. One visitor's IPv6 network counts as one address, or the limits would mean nothing.
- **The log has totals only.** No room ids, addresses or contents, not even in errors.
- **The relay serves only files it read at the start.** A request is looked up in that list, so there is no path to trick it with.
- **It refuses to be public without HTTPS.** Someone on the way could change the page, and with it the encryption.

## What it does not protect against

- Someone who has the room link. They can join first or sit in between, and only comparing safety numbers shows it.
- Malware or another person on your unlocked device. Room secrets are saved readable in the browser, so a reload can rejoin.
- The site itself serving changed code. This is the main difference from an installed app.
- What your browser keeps by itself: its history may have the link, and it may save text you typed but did not send.
- Another program on your own computer that takes CipherWire's address while CipherWire is not running, if you open that address then.
- Other apps the link was sent through, which still have it.
- The relay seeing which addresses are connected, when, roughly how much they send, and that it is the same chat as last time.
- A relay that has been changed to interfere. By pretending to be the other person it can learn your public key before the handshake fails, and use that to see that two chats are yours. It learns no message and no private key, and the chat never opens.
