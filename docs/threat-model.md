# Threat model: the browser version

What the encrypted chat in `web/` protects, from whom, and where that ends. The course project's Python programs have their own threat model in the [security story](security-story.md).

> **This is a student project. It has not been independently audited.** Don't use it for real secrets. If your safety depends on a private chat, use [Signal](https://signal.org).

How each protection works, step by step, is in the [protocol](protocol-v2.md).

## The short version

- **The server passes on messages it can't read.** Encryption happens in the two browsers.
- **Anyone who has the invite link can try to join.** Comparing safety numbers, all twelve groups, is the only proof of who is on the other side.
- **You have to trust the site that serves the page.** Whoever controls it could change the code that does the encrypting.
- **The server still learns that two addresses are connected, when, and roughly how much they send.**

## What is being protected

| Asset | Where it is |
|---|---|
| Message text | In the two open pages, and encrypted on the way |
| Room secret | In the invite link and in both browsers |
| Identity private key | In one browser |
| Knowing who you are talking to | The remembered key in each browser, and whether you compared numbers |
| The private name you give someone | In your browser only |

## Trust boundaries

```mermaid
flowchart LR
    subgraph A["Browser A (trusted)"]
        A1["Page: keys and readable messages"]
    end
    subgraph S["Server"]
        S1["Site: serves the page<br/>(has to be trusted)"]
        S2["Relay: passes on frames<br/>(not trusted with messages)"]
    end
    subgraph B["Browser B (trusted)"]
        B1["Page: keys and readable messages"]
    end
    S1 -- "page code" --> A1
    S1 -- "page code" --> B1
    A1 <-- "encrypted frames" --> S2
    S2 <-- "encrypted frames" --> B1
    A1 <-. "invite link and safety numbers,<br/>outside the app" .-> B1
```

- **The same program does both jobs.** The relay also serves the page. The design protects your messages from a relay that reads or interferes with traffic, but not from a site that sends a changed page.
- **The dotted line matters most.** The app can't protect the link on its way to the other person, or check that you really compared numbers on a call.

## Who might attack, and what happens

| Attacker | What they try | What happens |
|---|---|---|
| Someone listening on the network, or a relay that reads along | Read messages | They can't. What they do see is [listed below](#what-the-server-can-see) |
| A relay that interferes | Swap keys during the handshake | The handshake needs the room key, which the relay never gets. The chat never opens |
| | Alter, repeat, reorder or replay messages | The frame doesn't decrypt. The connection ends with a warning, and the message isn't shown |
| | Drop messages or hold them back | Noticed at the next message, or by the sender when 15 seconds pass without a new confirmation. Shorter delays aren't noticed |
| | Push the chat to weaker encryption | There is no weaker mode |
| Someone who got the link | Join before the right person | The chat opens as "not verified". The right person hears "line busy" and has no number to compare |
| | Join later, in the other person's place | Their key differs from the remembered one. Sending is blocked and what they write is held back |
| | Sit in between, together with the relay | Each side gets a different safety number, which only comparing shows |
| | Try many keys until the two numbers look alike | A few groups can be made to match, so only all twelve count. Each try costs 50,000 rounds of hashing |
| Someone who recorded traffic and steals the keys later | Decrypt the recording | Each connection used temporary keys that are gone |
| Another website open in your browser | Use the relay, or show the page in a frame | The relay checks `Origin`, and the page refuses to be framed |
| The other person in the chat | Send text that runs as code | Messages are put in the page as plain text, and the page's policy forbids inline scripts |
| | Pose as someone else with a name | Names are never sent. You choose what to call them, and the page adds "not verified" until you have compared numbers |
| Another program on your own computer | Take the site's address, to get what the browser saved for it | While CipherWire runs, it holds both local addresses on its port. While it doesn't, [the address is free](#running-it) |
| Visitors who flood the relay | Use up its connections or memory | Every connection, message rate, buffer and waiting time has a limit |

## What the server can see

| Information | Seen by the server | Kept by the app's server |
|---|---|---|
| Message text, room secret, private keys, names you give people | No | No |
| Whether you verified someone | No | No |
| Safety numbers | Not by this server. A changed one that learned both public keys could compute them, but they aren't secret | No |
| Room id | Yes. It stays the same, so the server can tell when the same chat comes back | In memory, while someone is in the room |
| When each side is connected and when frames are sent | Yes | Times for its limits, in memory |
| Size of frames | Yes, in steps of 256 bytes | No |
| Internet addresses | Yes | In memory, for its limits, and forgotten shortly after the visit |
| What browsers send with any request, such as browser type | Yes | No |
| Totals: connections, pairs, frames, errors, refusals, reasons for ending | Yes | Printed as plain counts, without ids or addresses |

- **There is no database on the server, no account and no tracking,** and the page loads nothing from other sites.
- **A server can do more than this one does.** The right-hand column describes this code. Someone who runs a changed relay could keep everything in the middle column. So could the company that hosts it, or a proxy in front of it.
- **A changed relay can learn a little more by interfering:** it can pretend to be the other person and learn your public identity key before the handshake fails. With that it could tell that two chats belong to the same browser. It learns no message and no private key.

## The honest limits

**Trusting the page**

- Every visit loads the code from the site. Whoever controls the site, its hosting or this repository could ship a version that leaks keys, and you would probably not notice.
- This is the main difference from an installed app, and encryption can't fix it. What reduces the risk: open code, few packages with exact versions (`@noble/curves` and one that it needs, `ws`, and `three`), and a policy that lets the page run scripts only from its own site.
- **`three` draws the 3D board on the first pages,** and is by far the largest of them. It is never loaded where a chat is open. It still comes from the same site as the chat, so it has to be trusted like the rest.

**Knowing who is there**

- "Connected" means the other side has the link. It doesn't say who they are.
- The first key in a room is remembered without proof. If you never compare numbers, the remembered key may be the wrong one.
- Comparing only helps when it is done outside the chat, on a call or in person, and when you read all twelve groups. A few that match prove nothing. The hashing behind the number makes imitating it slower, not impossible.

**Your device**

- Malware, a harmful browser extension or a person at your unlocked device can read what you can read.
- Room secrets and remembered keys are stored readable in the browser, so a reload can rejoin the chat.
- In browsers with their own X25519, page code can't export the identity private key, but it can use it. In older browsers the key is stored encrypted, but page code can decrypt and read it.
- Your browser may keep the invite link in its history, and may save text you typed but didn't send. The app you sent the link with still has it.

**Encryption**

- Someone who takes the keys from a running page can read that connection until it ends. New keys come with the next connection, not with each message.
- Sizes are rounded, not hidden. Long and short messages can be told apart, and so can busy and quiet times.
- JavaScript can't guarantee that old keys are wiped from memory.

**Availability**

- The relay can refuse service, disconnect you or drop messages. You will notice, but the app can't prevent it.
- Someone with the link can take a place in the room, so the right person hears "line busy".

**Losing the key**

- A new browser, cleared data or "Forget this device" gives you a new identity, and your contacts get a key alarm. A browser can also clear a site's data by itself. After you verify someone, the page asks the browser to keep it.
- Not every alarm is an attack. The app can't tell which is which, so it asks you to compare numbers.

## Running it

- **It is built for one computer so far.** By default the relay is at `http://localhost:24743` and only this computer can reach it. It doesn't use HTTPS, which browsers accept for `localhost`.
- **It takes both addresses behind `localhost`,** `127.0.0.1` and `::1`, or it doesn't start. A browser may use either one, and keeps what a page saves per name and port. A program on the other address would count as CipherWire and could read what the browser saved for it, such as room secrets and names. A computer without IPv6 has only the first address.
- **It has a port of its own,** so that other programs are unlikely to end up on the same one.
- **What is left:** while CipherWire isn't running, another program can take its address. If you open the address then, that program gets what the browser saved for it.
- **It refuses to listen for other computers** unless its public address starts with `https`. The relay doesn't provide HTTPS itself: that takes a proxy in front of it.
- **When hosted, the proxy has to limit silent connections.** The relay limits connections that never ask for anything per address, and for IPv6 also per /48 network, which one customer can own. (An IPv6 "address" here is a whole /64.) Behind a proxy all of them come from the proxy, so only the total for everyone and the time limit of one minute are left. Chat connections are still counted per visitor, by the address the proxy passes on.

## The Attack Lab

The lab in [`lab/`](../lab/README.md) is a separate program. It shows the attacks on the course version, with made-up people, on a page behind a login. It has no way to a real chat.

- **The course code runs behind a fence.** It may connect only to the two ports of its own run, and only until its two made-up people are in. It may open files only in its own folder. Beyond a short list, whatever Python reports to the fence is refused.
- **The fence is not a sandbox.** It only sees what Python reports, so code written to break out could. If the lab is ever hosted, its own container is the real wall.
- **It takes both local addresses too,** so that no other program can wait on the second one for the admin's login cookie. While the lab isn't running, its address is free as well.
- The rest of its limits are in [its own notes](../lab/README.md#limits-to-know).

## Not covered

- Hiding who is talking to whom, or that a chat takes place.
- Protection against someone who controls one of the two devices.
- Groups, files, calls, or messages to someone who isn't there.
- Moderation. Nobody but the two people can read the messages, so nobody else can judge them.

## Where this is tested

| Claim | Tests |
|---|---|
| The handshake matches the published pattern | [`noise.test.js`](../web/client/crypto/noise.test.js) |
| Altered, repeated, reordered and replayed frames are refused | [`noise.test.js`](../web/client/crypto/noise.test.js), [`channel.test.js`](../web/client/crypto/channel.test.js) |
| A hostile relay gets no text and no false "verified" | [`conversation.test.js`](../web/client/chat/conversation.test.js) |
| Key changes block the chat, in real browsers | [`chat.spec.js`](../web/tests/browser/chat.spec.js) |
| Joining with a link never sends the secret to the server | [`chat.spec.js`](../web/tests/browser/chat.spec.js) |
| The relay's limits, and what it logs | [`relay.test.js`](../web/relay/relay.test.js), [`abuse.test.js`](../web/relay/abuse.test.js), [`start.test.js`](../web/relay/start.test.js) |
| It holds both local addresses, or doesn't start | [`start.test.js`](../web/relay/start.test.js) |
| How the safety number is made | [`safety-number.test.js`](../web/client/trust/safety-number.test.js) |
| A name is no proof of who came | [`look.spec.js`](../web/tests/browser/look.spec.js) |
| 3D code is never loaded where a chat is open | [`depth.spec.js`](../web/tests/browser/depth.spec.js) |
| The lab holds both local addresses, or doesn't start | [`test_listening.py`](../lab/tests/test_listening.py) |
| The lab's fence, and that it has no way to a real chat | [`test_containment.py`](../lab/tests/test_containment.py) |
| The page's policy, framing and other sites | [`relay.spec.js`](../web/tests/browser/relay.spec.js) |

Tests show that these cases work. They don't show that nothing was missed, and nobody independent has audited the code. That is why the warning at the top stays.
