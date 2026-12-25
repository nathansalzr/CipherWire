# Protocol spec v2: the browser version

How two browsers in `web/` set up and hold an encrypted chat. It is written so you can check the code against it: each part names the file it describes.

- **Version 1 is a different protocol.** The course project's Python programs use [protocol v1](protocol.md). The two can't talk to each other.
- **This is a description, not a proof.** Nobody independent has audited the protocol or the code. What it protects, and what it doesn't, is in the [threat model](threat-model.md).

## At a glance

| Part | Choice | Code |
|---|---|---|
| Handshake | `Noise_XXpsk3_25519_AESGCM_SHA256`, from the [Noise specification](https://noiseprotocol.org/noise.html), revision 34 | [`noise.js`](../web/client/crypto/noise.js) |
| Key agreement | X25519 | [`x25519.js`](../web/client/crypto/x25519.js) |
| Encryption | AES-256-GCM, one key per direction, counted nonces | [`noise.js`](../web/client/crypto/noise.js) |
| Hash and key derivation | SHA-256, HMAC-SHA256, HKDF-SHA256. Safety numbers use PBKDF2 with SHA-512 | [`noise.js`](../web/client/crypto/noise.js), [`room.js`](../web/client/crypto/room.js), [`safety-number.js`](../web/client/trust/safety-number.js) |
| Protocol name | `cipherwire v2`, part of the handshake and of every value derived from a room secret or an identity key | [`protocol.js`](../web/shared/protocol.js) |
| Negotiation | None. One pattern, one curve, one cipher | |

- **Why a published handshake:** its design has been studied by others. The code uses the specification's names, and a [test](../web/client/crypto/noise.test.js) compares every byte with a [vector](../web/client/crypto/vectors/noise-xxpsk3.json) made by another implementation.
- **Why no negotiation:** there is no weaker choice that someone in the middle could push the two sides into.

## 1. Keys and secrets

| Name | What it is | Who has it | How long it lasts |
|---|---|---|---|
| Room secret | 32 random bytes | Everyone with the invite link | In a browser, until the chat is ended there or its data is removed. The link itself keeps working elsewhere |
| Room id | 16 bytes derived from the secret, written as 32 hex digits | Everyone with the link, and the relay | As long as the secret. A browser keeps the id of an ended chat as a mark, until its data is removed |
| Room key | 32 bytes derived from the secret | Everyone with the link | As long as the secret |
| Identity key | X25519 key pair, one per browser profile | Private half: that browser. Public half: the people it chats with | Until the browser's data is removed |
| Ephemeral key | X25519 key pair | Private half: that browser | One handshake |
| Message keys | Two AES-256 keys, one per direction | Both browsers | One connection |

The identity key is how a returning person is recognised. There are no accounts or user names.

## 2. Room links

Code: [`invite.js`](../web/client/chat/invite.js), [`room.js`](../web/client/crypto/room.js)

```
<origin>/#<room secret as 43 characters of base64url, without padding>
```

- **The secret comes after the `#`** because browsers don't send that part of an address to the server.
- **One secret has one spelling.** 43 characters hold two bits more than 32 bytes need. A link where those bits aren't zero is refused.
- **The page takes the secret out of the address bar** before it does anything else. It joins a new room only after a click. A room this browser already has opens directly.

Two values are derived from the secret with HKDF-SHA256 and an empty salt. All texts in this document, such as the `info` texts, are used as UTF-8.

| Value | `info` text | Length |
|---|---|---|
| Room id | `cipherwire v2 room id` | 16 bytes |
| Room key | `cipherwire v2 room key` | 32 bytes |

- **Why two values:** the relay needs something to match two browsers by. It gets the id, and can't work out the secret or the room key from it.
- **To check your own implementation:** the secret `00 01 02 … 1f` gives the id `6a611f0bad61b80867269f9353a41dc5` and the room key `168a832048b0fefb483643422973bc7945e405cc0ed4496436d222d254cf07b3`.

## 3. Talking to the relay

Code: [`relay-messages.js`](../web/shared/relay-messages.js), [`relay-link.js`](../web/client/relay-link.js), [`relay.js`](../web/relay/relay.js)

1. The page opens a WebSocket at `/ws`. The relay refuses it unless `Host` and `Origin` are exactly its own.
2. The page sends the text message `{"join":"<room id>"}`.
3. The first browser in a room gets `{"type":"waiting"}`.
4. When a second one joins, both get `{"type":"paired","initiator":…}`. It is `true` for the one that came second, which then starts the handshake.
5. From then on, both sides send only binary frames. The relay passes each one on unchanged.

- **A room holds two connections.** A third one is closed with code 4001.
- **When one side leaves, the relay closes the other side too.** Both connect again and do a new handshake, so nothing meant for the first partner can reach the next one.
- **The relay isn't trusted with any of this.** It could lie about who is the initiator, pair the wrong people or change frames. The handshake and message checks below are what catch that.

These are the codes the relay chooses itself:

| Close code | Meaning |
|---|---|
| 1001 | The relay is stopping |
| 4000 | The other side left |
| 4001 | The room is full |
| 4002 | A message the relay doesn't accept |
| 4003 | Too many messages or joins |
| 4004 | Too slow to join or to finish the handshake |
| 4005 | Nothing was said for 60 minutes |

- A frame that is too big or malformed is closed by the WebSocket library with a standard code, such as 1009.
- A connection that is dead or stuck is cut without a code.
- A connection the relay doesn't accept at all usually gets an HTTP error instead, such as 403, 404, 429 or 503.

## 4. Handshake

Code: [`noise.js`](../web/client/crypto/noise.js), [`channel.js`](../web/client/crypto/channel.js)

```mermaid
sequenceDiagram
    participant I as Initiator (joined second)
    participant R as Relay
    participant P as Responder (joined first)
    I->>R: 1. e (48 bytes)
    R->>P: passed on
    P->>R: 2. e, ee, s, es (96 bytes)
    R->>I: passed on
    I->>R: 3. s, se, psk (64 bytes)
    R->>P: passed on
    Note over P: Message 3 was valid: the initiator knows the room key. Open
    P->>R: 4. CONFIRM, encrypted (272 bytes)
    R->>I: passed on
    Note over I: CONFIRM was valid: the responder knows it too. Open
```

The letters are Noise's: `e` is an ephemeral public key, `s` an identity public key, and pairs such as `es` are an X25519 result of two of them (initiator's key first).

This page doesn't repeat the Noise rules. How each letter is mixed in, the nonces and associated data inside the handshake, and which final key belongs to which side are in the specification, mainly sections 4, 5, 7, 9 and 12.

**Inputs**

- **Prologue:** the text `cipherwire v2|<room id>`. Both sides mix it in, so a handshake for one room or version fails in another.
- **Pre-shared key (`psk`):** the room key, mixed in at the end of message 3.
- **Static keys (`s`):** the two identity keys.
- **Payloads:** always empty. A handshake message that carries one is refused.

**What each message does**

| # | From | Content | Size |
|---|---|---|---|
| 1 | Initiator | Ephemeral key (32), tag (16) | 48 |
| 2 | Responder | Ephemeral key (32), encrypted identity key (48), tag (16) | 96 |
| 3 | Initiator | Encrypted identity key (48), tag (16) | 64 |
| 4 | Responder | First ordinary message, kind `CONFIRM` | 272 |

**When it counts as open**

- **The responder** opens when message 3 is valid. Only someone with the room key can make one.
- **The initiator** opens when message 4 is valid. Until then the other side has proved nothing, so the page doesn't say "connected" and can't send text.
- **Message 4 isn't part of Noise.** It is the first message under the new keys, added so the initiator gets that proof before anything is typed.

**Extra checks**

- An X25519 result of all zeros is refused: it means the other key was one of the few that ignore ours.
- A handshake whose other side has our own identity key is refused. That happens with our own link in a second connection.
- Any failure ends the connection. Nothing is tried again on the same handshake.

**What someone in the middle can still learn**

- A relay that only listens sees no identity keys: they are encrypted.
- A relay that takes part can pretend to be the other person until the room key is needed. By then it has learned the public identity key of the browser it is talking to. The handshake then fails, and no message, room secret or private key is revealed.

## 5. Messages

Code: [`channel.js`](../web/client/crypto/channel.js), `CipherState` in [`noise.js`](../web/client/crypto/noise.js)

Every frame after message 3 is one AES-256-GCM ciphertext with its 16-byte tag. This is the text inside:

```
+---------------+--------------------------+------------------+----------------------+
| kind (1 byte) | content length (2 bytes) | content          | zeros                |
|               | big-endian               |                  | up to a multiple of  |
|               |                          |                  | 256 bytes in total   |
+---------------+--------------------------+------------------+----------------------+
```

| Kind | Name | Content |
|---|---|---|
| 0 | `CONFIRM` | Empty. Only as message 4 |
| 1 | `TEXT` | The message in UTF-8, at most 4,000 characters (UTF-16 units, as JavaScript counts them) |
| 2 | `CONFIRMED` | Two 32-bit big-endian numbers: how many texts have arrived, and how many were shown |

- **Nonce:** 32 zero bits, then a 64-bit big-endian counter. It starts at 0 for each direction and connection and is never sent. Both sides count.
- **Associated data:** empty for messages. Direction, room, version and identities are already bound in, because the keys come out of the handshake.
- **What counting catches:** an altered, repeated, reordered or reflected frame doesn't decrypt, and neither does the frame after a missing one. The receiver ends the connection, and the page says so.
- **The receiver is less strict than the sender.** It doesn't check that the padding is zero, that the size is a multiple of 256, or that `CONFIRM` is empty. Only someone who has the message keys could send anything else.
- **Padding:** a text of up to 253 bytes gives a 272-byte frame, the same as a confirmation. The longest text gives 12,048 bytes. Short and long texts can still be told apart.
- **Limits:** frames over 16 KB are refused by both the page and the relay. A cipher stops after 2³² messages instead of repeating a nonce.
- **Malformed content ends the connection:** an unknown or misplaced kind, a length that doesn't fit in the frame, invalid UTF-8, a text that is too long, or a confirmation that is impossible or says nothing new.

**Delivery**

- A message says "Sent" once it has been handed over for sending, and "Delivered" only after the other page has confirmed, encrypted, that it was shown. In between it can say "Arrived, but held back until they compare safety numbers".
- If the arrival of a message is unconfirmed and no new confirmation comes for 15 seconds, the sender's page ends the connection. This is how a relay that holds back the last message is noticed. Shorter delays aren't, and the recipient isn't told that something is missing.
- Messages not yet confirmed as shown when a connection ends, for any reason, are marked "May not have been delivered".
- They aren't sent again by themselves, because they might arrive twice.

## 6. New keys for every connection

- Every connection does a new handshake with new ephemeral keys, also after a reload or a short network failure.
- **Forward secrecy between connections:** someone who records the traffic and later steals the identity keys and the room secret still can't decrypt earlier connections. The ephemeral keys they would need are gone.
- **Not within one connection:** both message keys stay the same until it ends. Someone who takes them from a running page can read that connection.
- The code drops its references to old keys. JavaScript can't guarantee that memory is wiped.

## 7. Safety numbers

Code: [`safety-number.js`](../web/client/trust/safety-number.js)

The link proves that the other side has the link, not who they are. Comparing the safety number closes that gap.

1. Sort the two public identity keys as bytes, lowest first.
2. Compute PBKDF2 with HMAC-SHA-512 and 50,000 rounds. The password is the two keys, one after the other (64 bytes). The salt is the text `cipherwire v2 safety number`. The result is 60 bytes.
3. Split it into 12 groups of 5 bytes.
4. Read each group as a big-endian number, take it modulo 100,000 and write it with five digits. The groups are shown with spaces between them.

**To check your own implementation:** the keys `00 01 … 1f` and `20 21 … 3f` give `02048 15206 65478 22129 04547 87812 76941 94681 46297 95821 64276 33972`. More known answers are in the [tests](../web/client/trust/safety-number.test.js).

- **Both people see the same 60 digits,** because the order of the keys doesn't depend on who is asking.
- **They have to be compared outside the chat,** on a call or in person. Someone in the middle who has the link can hold a separate chat with each side, and could change numbers sent in the chat.
- **All twelve groups have to be compared.** Someone in the middle picks their own keys, and can try many until a few groups happen to be the same on both sides. So a few groups that match prove nothing.
- **The 50,000 rounds only raise the cost of each try.** They don't make a partial comparison safe. More rounds would help little, and a chat waits for them the first time it opens on a page.
- **The number belongs to the two identity keys,** not to a room or a connection. It stays the same when you connect again.

## 8. Remembering keys, and key changes

Code: [`contacts.js`](../web/client/trust/contacts.js), [`conversation.js`](../web/client/chat/conversation.js)

For each room, the browser remembers the key that belongs there. The first key that completes a handshake in the room is remembered.

```mermaid
stateDiagram-v2
    [*] --> Unverified: first key in this room
    Unverified --> Verified: numbers compared, they match
    Unverified --> Changed: another key connects
    Verified --> Changed: another key connects
    Changed --> Verified: numbers compared for the new key
    Changed --> Unverified: remembered key is back, never compared
    Changed --> Verified: remembered key is back, compared before
    Unverified --> Ended: numbers don't match, or chat ended
    Verified --> Ended: numbers don't match, or chat ended
    Changed --> Ended: numbers don't match, or chat ended
```

| State | Can you send? | Are their messages shown? |
|---|---|---|
| Connected, not verified | Yes, next to a prompt to compare | Yes |
| Connected, verified | Yes | Yes |
| Key changed | No | No. Up to 100 are held back until you compare. They are thrown away if the connection ends first, and one more than 100 ends it |

- **A changed key can only be accepted by saying that the numbers match.** There is no "accept anyway" button. The page can't tell whether you really compared.
- **"They match" accepts exactly the key that was on screen.** The page passes that key along. If another one has connected since, nothing is saved.
- **If the remembered key comes back,** the chat works again in its earlier state, and a warning that someone else was there stays until you have read it.
- **"Verified" belongs to one room, one key of theirs and one key of yours.** It isn't carried to other rooms: someone you verified in one room could get hold of another room's link.
- **Each side verifies for itself.** Pressing "They match" isn't sent to the other person. They may still notice: messages of theirs that were held back change to "Delivered", and you can write to them again.
- **An ended chat can't be opened again** with the same link in the same browser. The secret is deleted and a mark stays. Removing all data with "Forget this device" removes that mark too.
- **A name isn't proof either.** The private name you give someone is shown as "not verified" until you have compared numbers, because someone else with the link may have come first. While a changed key blocks the chat, the label beside the line says "New key" instead.

## 9. What the browser stores

Code: [`store.js`](../web/client/trust/store.js), [`identity.js`](../web/client/trust/identity.js)

Everything lasting is in the browser's own storage, IndexedDB, under the name `cipherwire`. The tab's history entry also holds the room id, and the invite's secret until you press **Join the chat**. If 3D turned out to be too slow on this device, the tab remembers that until it is closed.

| Stored | Form |
|---|---|
| Identity private key, browser with its own X25519 | A key object that page code can use but can't export |
| Identity private key, older browser | Encrypted with AES-256-GCM. The key for that can't be exported but is stored next to it, so page code can still decrypt and read the private key |
| Room secrets | Readable, so a reload can rejoin |
| For each chat: the remembered key, the last key seen, your own key at the time of comparing, the private name, the start time, and whether someone else was there | Readable |
| For an ended chat: its room id and a mark that it ended | Readable |
| Messages | Not stored. They are only in the open page |

- **Which X25519 is used** is decided by trying the browser's own version on a known answer, not by the browser's name. Otherwise the page downloads the fallback, [`@noble/curves`](https://github.com/paulmillr/noble-curves). The protocol is the same with both.
- **An older browser's identity moves to the better form** once that browser has its own X25519. The key stays the same, so nobody gets an alarm.

## 10. Changing the protocol

- Any change to the bytes on the wire needs a new name in [`protocol.js`](../web/shared/protocol.js).
- **The safety number is never sent, but both pages have to make it the same way.** Otherwise two honest people would see different numbers.
- **Two versions don't meet by accident.** The name is part of the room id, so two pages with different names that open the same link look for different rooms and keep waiting. Rooms saved under an old name no longer open. If a relay pairs two such pages anyway, the handshake fails, because the name is in the prologue too.
