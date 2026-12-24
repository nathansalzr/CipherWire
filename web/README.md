# CipherWire

An end-to-end encrypted chat for two people, in the browser. It grew out of the course project in [`e2ee_chat/`](../e2ee_chat), which stays as it was.

**Status:** the encryption core is built. There is no page or relay to open yet.

## Run the checks

Needs Node 24 or newer. From this folder:

```
npm ci --ignore-scripts
npm test
npm run lint
```

Success: every test passes and lint prints nothing.

## Where things are

| File | What it does |
|---|---|
| `client/crypto/room.js` | Turns a room's secret into the id the relay sees and the key it never sees |
| `client/crypto/x25519.js` | Key agreement, using the browser's own version where it works |
| `client/crypto/x25519-fallback.js` | The same for older browsers, downloaded only when needed |
| `client/crypto/noise.js` | The handshake and the message cipher |
| `client/crypto/channel.js` | One conversation: when it counts as open, padding, what is refused |
| `shared/` | The protocol name and the limits that page and relay both use |

## Key decisions and why

- **A published handshake, not our own.** The handshake is `Noise_XXpsk3_25519_AESGCM_SHA256` from the [Noise specification](https://noiseprotocol.org/noise.html). The code uses the specification's names so the two can be compared, and a test checks every byte against a vector published by another implementation.
- **The room secret is part of the handshake.** A relay can swap public keys, but without the secret from the link it cannot finish. The course project shows what happens without this.
- **"Open" means proven.** The side that starts waits for one encrypted message back before it says the chat is open. Until then the other side has proved nothing.
- **New keys every connection.** Stealing someone's long-term key later does not open recorded chats.
- **One failed message ends the connection.** Messages are numbered, so an altered, repeated or missing one means the two sides no longer agree. Reconnecting is safer than guessing.
- **Sizes come in steps of 256 bytes.** "Yes" and "no" look the same on the wire. Long and short messages can still be told apart.
- **No negotiation.** One curve, one cipher, one version, so there is no weaker choice to push someone into.

## What it does not protect against

- Someone who has the room link. They can try to join, which is why people should compare safety numbers (coming with the next milestone).
- Malware or another person on your unlocked device.
- The site itself serving changed code. This is the main difference from an installed app.
- The relay seeing who is connected, when, and roughly how much they send.
