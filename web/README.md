# CipherWire

An end-to-end encrypted chat for two people, in the browser. It grew out of the course project in [`e2ee_chat/`](../e2ee_chat), which stays as it was.

**Status:** the encryption core, the browser's memory (identity, contacts, safety numbers) and the relay are built. The page is a connection test for now; the chat comes next.

## Start it on this computer

Needs Node 24 or newer. From this folder:

```
npm ci --ignore-scripts
npm start
```

Success: it prints `CipherWire is running at http://localhost:8080`, and that page says "It works". Only this computer can reach it. Ctrl+C stops it. If the port is taken, set `PORT` to another number.

## Run the checks

```
npm test
npm run lint
npm run load
```

Success: every test passes, lint prints nothing, and the load test (500 connections, about 20 seconds) ends with "Within limits."

Some tests need real browsers. Playwright downloads its own copies once, about 1.5 GB:

```
npx playwright install chromium firefox webkit
npm run test:browser
```

Success: the same tests pass in all three. WebKit is the engine behind Safari, not Safari itself.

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
| `client/relay-link.js` | The page's side of a connection to the relay |
| `client/main.js` | The connection test shown for now |
| `relay/relay.js` | Rooms, passing bytes on, and every way a connection can end |
| `relay/limits.js` | How much the relay puts up with |
| `relay/addresses.js` | Counts per visitor address, in memory only |
| `relay/site.js` | The page's files and the security headers |
| `relay/settings.js`, `relay/start.js` | Settings from environment variables, and the program itself |
| `tests/browser/`, `tests/load.js` | Tests that need a real browser, and the load test |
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
- **The room id is sent as a message, not in the address.** Addresses end up in logs of proxies and hosts.
- **Sending never waits.** Data for a slow reader is held up to 64 KB, then that connection is cut. Nobody else slows down. Being cut has its own timer, so a visitor who ignores it is removed all the same.
- **Everything has a limit from the first byte,** also connections that never ask for anything. One visitor's IPv6 network counts as one address, or the limits would mean nothing.
- **The log has totals only.** No room ids, addresses or contents, not even in errors.
- **The relay serves only files it read at the start.** A request is looked up in that list, so there is no path to trick it with.
- **It refuses to be public without HTTPS.** Someone on the way could change the page, and with it the encryption.

## What it does not protect against

- Someone who has the room link. They can try to join, which is why people should compare safety numbers.
- Malware or another person on your unlocked device. Room secrets are saved readable in the browser, so a reload can rejoin.
- The site itself serving changed code. This is the main difference from an installed app.
- The relay seeing who is connected, when, and roughly how much they send.
