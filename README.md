# CipherWire

[![CI](https://github.com/nathansalzr/CipherWire/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nathansalzr/CipherWire/actions/workflows/ci.yml)

**An end-to-end encrypted chat that ships with its own attacker.**

CipherWire is a Python chat system that attacks itself, one stage at a time. A man-in-the-middle proxy reads a plaintext chat. End-to-end encryption shuts it out. The proxy then swaps the public keys and reads the chat again, and key fingerprints with trust-on-first-use pinning catch it.

Every stage runs from the same code behind a `--mode` flag, so you can compare the vulnerable and defended versions by restarting a program.

It began as a CECS 378 team project called **E2EE Chat**, which is why the Python package is named `e2ee_chat`.

**New: a [browser version](#the-browser-version).** Two people open a link and chat, encrypted in the browser. It adds what the course version lacks: forward secrecy, replay protection, and a handshake that a key-swapping relay can't complete.

> **The attacker is a feature.** [`e2ee_chat/mitm.py`](e2ee_chat/mitm.py) is a deliberate teaching tool. It speaks only this app's protocol, and clients have to be pointed at it on purpose. See [Ethics](#ethics).

## The security story

| Stage | What the attacker does | What happens | Property |
|---|---|---|---|
| 1. Plaintext chat | Forwards and logs traffic | Reads every message | No confidentiality |
| 2. End-to-end encryption | Repeats the same attack | Sees only ciphertext | Confidentiality |
| 3. Tampering | Flips one bit of a message | The recipient rejects it and the chat continues | Integrity |
| 4. Key substitution | Hands each side its own public key | Reads the "encrypted" chat again | Encryption alone isn't enough |
| 5. Key verification | Repeats the key swap | Fingerprints don't match, and a previously pinned key raises an alarm that blocks the chat | Authenticity |

**Stage 1, seen by the attacker.** The proxy's log of a plaintext chat:

![The proxy's log file, showing registration and chat messages in readable text](docs/05_Evidence/uc2-intercepted-log.png)

**Stage 1, seen on the wire.** The same kind of session in Wireshark (Follow TCP Stream, loopback adapter):

![Wireshark showing the chat's JSON messages, including "secret code 4471", in plaintext](docs/05_Evidence/UC2_wireshark-plaintext.png)

**Stage 2, the same attack against encrypted chat.** Each message now reaches the proxy like this:

```
client->server {'type': 'encrypted', 'to': 'bob', 'nonce': '<base64>', 'ciphertext': '<base64>'}
```

## How it works

```mermaid
sequenceDiagram
    participant A as Alice
    participant R as Relay (untrusted)
    participant B as Bob
    A->>R: pubkey (X25519 public key)
    R->>B: pubkey
    B->>R: pubkey (reply)
    R->>A: pubkey (reply)
    Note over A,B: Both derive the same 256-bit key<br/>X25519, then HKDF-SHA256
    Note over A,B: Compare fingerprints out of band<br/>Pin the key on first use
    A->>R: encrypted (nonce + AES-256-GCM ciphertext)
    R->>B: encrypted
    Note over R: Sees who, when and how long, not the text
```

| Element | Choice |
|---|---|
| Key agreement | X25519 |
| Key derivation | HKDF-SHA256, 32-byte output, protocol-specific `info` string |
| Message encryption | AES-256-GCM with a fresh random 96-bit nonce per message |
| Associated data | Protocol version, sender and recipient, so a relabelled or redirected message fails authentication |
| Key authentication | SHA-256 fingerprints to compare out of band, plus trust-on-first-use pinning. A changed key blocks sending and drops incoming messages until the user decides |
| Downgrade protection | A client in encrypted mode never displays a plaintext message |
| Wire format | 4-byte length prefix plus JSON, with a 64 KB cap checked before the body is read |

All primitives come from the [`cryptography`](https://cryptography.io) library. Networking and the web view use only the Python standard library.

## Run it

You need Python 3.12 or newer.

```bash
git clone https://github.com/nathansalzr/CipherWire.git
cd CipherWire
```

**macOS or Linux:**

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

**Windows (PowerShell):**

```powershell
py -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

Windows blocks PowerShell scripts by default, and activating the environment is one. So on Windows, write `.venv\Scripts\python` wherever a command below starts with `python`. On macOS or Linux, activate the environment in every new terminal.

Open three terminals and run one command in each:

```bash
python -m e2ee_chat.server
python -m e2ee_chat.client --user alice --peer bob
python -m e2ee_chat.client --user bob --peer alice
```

Both clients print `* secure session ready` with the same key hash. Type a line and press Enter to send it.

In-chat commands: `/fingerprint` shows both keys' fingerprints, `/trust` accepts a changed key, `/abort` ends the session, `/quit` leaves.

### Run the attack

Start the server, then the proxy, then connect **both** clients through port 6060:

```bash
python -m e2ee_chat.server
python -m e2ee_chat.mitm --mode log
python -m e2ee_chat.client --port 6060 --mode plain --user alice --peer bob
python -m e2ee_chat.client --port 6060 --mode plain --user bob --peer alice
```

| To see | Proxy | Clients |
|---|---|---|
| Plaintext being read | `--mode log` | `--mode plain` |
| Only ciphertext | `--mode log` | default (`--mode e2ee`) |
| Tampering rejected | `--mode tamper` | default |
| Keys swapped, chat read again | `--mode swap-keys` | default, with `keys/known_peers/` deleted first |
| The key-change alarm | `--mode swap-keys` | default, after deleting `keys/known_peers/` and running one clean session to pin the real keys |

There is also a local browser window for each participant: `python -m e2ee_chat.webclient --user alice --peer bob --web-port 8001`. The [demo guide](docs/demo-guide.md) covers every stage step by step.

## The browser version

A later project of its own, in [`web/`](web): an end-to-end encrypted chat for two people. The people chatting need only a browser. It isn't hosted anywhere yet, so to try it you run it yourself. It is written in JavaScript, and the server is a small Node relay that passes on frames it can't read.

```mermaid
flowchart LR
    A["Browser A<br/>keys and messages"] <-- "encrypted frames" --> R["Relay<br/>sees a room id, addresses,<br/>sizes and times"]
    R <-- "encrypted frames" --> B["Browser B<br/>keys and messages"]
```

What it adds to the course version:

| The course version | The browser version |
|---|---|
| A relay can swap keys at first contact, and only comparing fingerprints shows it | The invite link holds a secret that the relay never gets. Without it, swapped keys can't complete the handshake |
| Long-lived keys: no forward secrecy | New temporary keys for every connection |
| No replay protection | Messages are counted, so a repeated, missing or reordered one ends the connection |
| Two fingerprints to compare | One 60-digit safety number, the same on both sides |

- **The handshake is a published one,** `Noise_XXpsk3_25519_AESGCM_SHA256`, tested byte for byte against a vector from another implementation.
- **A changed key blocks the chat.** The side that notices can't send, and doesn't see new messages, until that person confirms the numbers match.
- **No accounts, and no database on the server.** Messages are only in the two open pages.
- **The start page explains it in four steps,** beside a telephone switchboard. The encrypted line it shows is real, made by your browser when the page opens.
- **The switchboard is in 3D where that works well.** Without a graphics card, on a slow device, or if you asked for less motion or to save data, a flat drawing takes its place. The 3D code is never loaded where a chat is open.

**Run it on your own computer.** You need [Node](https://nodejs.org) 24 or newer. From the repository's folder:

```bash
cd web
npm ci --ignore-scripts
npm start
```

If PowerShell says that running scripts is disabled, type `npm.cmd` instead of `npm`.

It prints `CipherWire is running at http://localhost:24743`. Press **Start a chat**, copy the invite link, open it in a private window or another browser, and press **Join the chat** there. Only your own computer can reach it, and Ctrl+C stops it. If port 24743 is taken, set `PORT` to another number.

**Its limits:** anyone with the link can try to join, so compare the safety numbers on a call, all twelve groups. You also have to trust the site that serves the page. It has not been independently audited: if your safety depends on a private chat, use [Signal](https://signal.org).

| Read more | What's in it |
|---|---|
| [Protocol](docs/protocol-v2.md) | Room links, handshake, messages, safety numbers and key changes, precise enough to check against the code |
| [Threat model](docs/threat-model.md) | What it protects, from whom, what the server sees, and where it ends |
| [Developer notes](web/README.md) | Trying a chat, running the checks, and the reasons behind each decision |

## Testing

For the course version:

```bash
python -m pip install -r requirements-dev.txt
python -m ruff check .
python -m ruff format --check .
python -m pytest
```

- More than 150 tests cover framing and hostile input, the relay, the handshake in both connection orders, tampering, downgrade and spoofing attempts, and key pinning.
- End-to-end tests run the real server, proxy and clients together in every attack mode.
- One test asserts that private keys never appear in the attacker's log.
- Ruff's lint rules include the bandit security checks.
- GitHub Actions runs everything on Ubuntu and Windows for each pull request, and on macOS as well for pushes to `main`.

For the browser version, in `web/`: `npm run lint`, `npm test` and `npm run test:browser`.

- More than 300 unit tests cover the handshake, the relay's limits, and a hostile relay that alters, repeats, holds back and swaps things.
- Browser tests hold whole chats in Chromium, Firefox and WebKit, the engine behind Safari. They need a one-time download, described in the [developer notes](web/README.md#run-the-checks).
- An installed Brave can be added as a fourth browser. This is optional, and the automatic checks don't use it.
- GitHub Actions runs the rest on Ubuntu for each pull request and for pushes to `main`.

The [Attack Lab](lab/README.md) has its own tests, which GitHub Actions runs on Ubuntu too.

## Limitations

CipherWire is a teaching project. It has not been independently audited, so don't use it for real secrets. These are the limits of the course version. The browser version's are in its [threat model](docs/threat-model.md#the-honest-limits).

- **No forward secrecy.** Keys are long-lived, so a stolen private key exposes recorded past messages.
- **No replay protection.** Messages carry no counter, so a repeated message isn't detected.
- **Trust-on-first-use trusts the first key it sees.** Comparing fingerprints is what closes that gap.
- **Private keys are stored unencrypted** in the local `keys/` folder.
- **Metadata is visible.** The relay sees who talks to whom, when, and roughly how much.
- **The relay is built for a local demo.** It has no user accounts or transport encryption, and it isn't hardened for the public internet.
- **Out of scope:** compromised devices, traffic analysis and denial of service.

Next steps are in the [roadmap](docs/ROADMAP.md).

## Design decisions

- **A relay instead of peer-to-peer.** Real chat services work this way, and it makes the point: whoever runs the middle can read everything unless the endpoints encrypt.
- **A proxy instead of ARP or DNS spoofing.** It puts the attacker in the same position, but it's repeatable and stays contained to this app.
- **AES-GCM for messages.** One standard primitive provides both confidentiality and tamper detection.
- **Fingerprints and pinning together.** The fingerprint check protects first contact, and the pin watches every session after it.
- **Every stage stays runnable.** Keeping the vulnerable mode makes each defense something you can see working.

## Project layout

```
e2ee_chat/
  protocol.py       framing and message validation
  server.py         relay server
  client.py         handshake, encryption, key pinning, commands
  crypto_utils.py   key agreement, key derivation, encryption, fingerprints, pins
  mitm.py           attacker proxy: log, tamper, swap-keys
  webclient.py      local browser view
tests/              pytest suite for e2ee_chat/
web/                the browser version: page, relay and their tests
lab/                the Attack Lab: the course version's attacks, live on a private page
docs/               specifications, threat models and guides
```

| Document | What's in it |
|---|---|
| [Protocol](docs/protocol.md) | Wire format, handshake and message types of the course version |
| [Security story](docs/security-story.md) | Threat model of the course version, and what each stage proves |
| [Browser protocol](docs/protocol-v2.md) and [threat model](docs/threat-model.md) | The same for the browser version |
| [Attack Lab](lab/README.md) | Running it, how the course code is contained, and its limits |
| [Demo guide](docs/demo-guide.md) | Every command, what you should see, and real-world parallels |
| [Two-machine setup](docs/two-machine-setup.md) | Chatting between two laptops |
| [Development log](docs/development-log.md) | What was built, what broke and how it was fixed |
| Walkthroughs | [Plaintext chat](docs/uc1-walkthrough.md), [interception](docs/uc2-walkthrough.md), [key exchange](docs/uc3-walkthrough.md), [encryption](docs/uc4-walkthrough.md), [key verification](docs/uc5-walkthrough.md) |

## Team

The course version was built by four students for CECS 378 at California State University, Long Beach, Fall 2026. The browser version grew out of it and is a later project of its own.

- **Nathan Salazar** ([@nathansalzr](https://github.com/nathansalzr)): project manager; relay, client, protocol, cryptography, key pinning, web view, tests and CI
- **Vishank Chauhan** ([@vishank19504](https://github.com/vishank19504)): first version of the interception proxy, and the first interception run and evidence
- **Alexander** ([@AlexKwock](https://github.com/AlexKwock)): first AES-GCM version of message encryption, and review of the merged version
- **Brandon** ([@bdamalfitano](https://github.com/bdamalfitano)): team member

## Ethics

Run the proxy only against this app, on machines and networks you control. It doesn't spoof, scan or intercept anyone else's traffic. Private keys, `.env` files and captured traffic are gitignored, and a test fails if that stops working.
