# Roadmap

Where the project stands and what comes next. For what happened along the way, see the [development log](development-log.md).

## Done

| Use case | What it added | Write-up |
|---|---|---|
| UC-1 | Plaintext chat through a relay server | [Walkthrough](uc1-walkthrough.md) |
| UC-2 | Man-in-the-middle proxy that reads the plaintext chat | [Walkthrough](uc2-walkthrough.md) |
| UC-3 | X25519 key exchange and HKDF-SHA256 session key | [Walkthrough](uc3-walkthrough.md) |
| UC-4 | AES-256-GCM messages, tamper detection, downgrade rejection | [Walkthrough](uc4-walkthrough.md) |
| UC-5 | Key-swap attack, fingerprints, trust-on-first-use key pinning | [Walkthrough](uc5-walkthrough.md) |

Task and story IDs such as T35 or US-7 in the other documents come from the team's sprint backlog.

## Next

| Improvement | Why it matters |
|---|---|
| Forward secrecy: a fresh key pair for each session, authenticated by the long-term keys | A key stolen later can't decrypt past messages |
| Replay protection: message counters in the authenticated data | A repeated or reordered message is detected |
| Key protection at rest: restricted file permissions and an optional passphrase | A copied key file isn't enough on its own |
| Relay hardening: accounts, transport encryption and resource limits | Needed before running a relay anywhere public |
| Security testing in CI: property-based tests, fuzzing and dependency audits | Finds the inputs nobody thought to test |

## Rules that don't change

- Attack code targets only this app, on machines and networks we control.
- Private keys, `.env` files and captured traffic are never committed.
- Cryptographic primitives come only from a reviewed library.
- Every feature ships with tests, and CI must pass before a merge.
