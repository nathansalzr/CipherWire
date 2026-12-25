# Attack Lab

A private page that shows the man-in-the-middle attacks from the course project, live. Alice and Bob are made up. You pick what the attacker does and see all three sides: Alice, the wire, Bob.

| Mode | What you see on the wire |
|---|---|
| Plain | Every message, readable |
| Encrypted | Scrambled text only |
| Tamper | One bit flipped, so the message is refused |
| Key swap, unchecked | Messages readable again, and nobody notices |
| Key swap, checked | The numbers differ, the alarm goes off, nothing is sent |

## Run it on your computer

You need Python 3.12 or newer. The commands are for PowerShell, from this `lab` folder.

1. Set it up once:

   ```powershell
   python -m venv .venv
   .venv\Scripts\python -m pip install -r requirements.txt
   ```

2. Make a password hash. The password needs at least 16 characters and is not shown or saved:

   ```powershell
   .venv\Scripts\python -m attack_lab.password
   ```

3. Start the lab with your admin name and that hash:

   ```powershell
   $env:LAB_ADMIN_USER = "your-admin-name"
   $env:LAB_ADMIN_PASSWORD_HASH = "scrypt:..."
   .venv\Scripts\python -m attack_lab
   ```

4. Open <http://attack-lab.localhost:8091> in Chrome or Edge. It needs exactly that address: `localhost:8091` is refused. Firefox should work too but was not tried. Safari refuses secure cookies without HTTPS, so logging in there doesn't work.

On macOS and Linux, use `.venv/bin/python` and `export NAME=value`.

| Setting | Default | Meaning |
|---|---|---|
| `LAB_ADMIN_USER`, `LAB_ADMIN_PASSWORD_HASH` | none | Without both, the lab does not start |
| `HOST`, `PORT` | `127.0.0.1`, `8091` | Where it listens |
| `PUBLIC_ORIGIN` | `http://attack-lab.localhost:<PORT>` | The address in the browser. Any other name than one ending in `.localhost` needs HTTPS and `TRUST_PROXY` |
| `TRUST_PROXY` | `0` | `1` only behind a proxy that sets `X-Real-IP` itself. Must be set once the lab is public |

## Test it

```powershell
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest
.venv\Scripts\python -m ruff check .
```

The tests make their own throwaway logins and use ports 8092 to 8094, which have to be free.

## How it works

```
browser ── login ──> web layer (one port) ── checked commands ──> child process
                                                                  Alice ─ proxy ─ server ─ Bob
                                                                  (127.0.0.1 only)
```

- `attack_lab/web.py`: login page, lab page, event stream and commands.
- `attack_lab/listening.py`: opens the port on both local addresses.
- `attack_lab/login.py`, `password.py`, `settings.py`: who may come in.
- `attack_lab/runs.py`: starts, watches and ends the child process.
- `attack_lab/course_run.py`: runs inside the child and connects the course's own parts.
- `course/`: the course code, copied unchanged from commit `6b2a464`.

## Why it is built this way

- **It runs the course version, not the new chat.** In the course version the key swap really works when nobody compares numbers. That is the lesson. The new chat's room secret stops that attack.
- **The course code is a pinned copy.** The lab checks its hashes when it starts and refuses changed files. A copy also works where Git isn't installed. Moving to a newer commit means replacing the files and `course/SHA256SUMS`, then running all tests.
- **The course code is never public.** It was made for a classroom on one computer, so it stays in those conditions. Visitors only reach the web layer, which passes on a mode, a name (Alice or Bob) and up to 500 characters.
- **After Alice and Bob connect, the course code stops listening.** Nothing else can join, not even a program on the same computer.
- **There is no way to a real chat.** The lab has no setting, field or code for one. As a second lock, a fence in the child process allows a short list of things: connecting to its own two ports, and using files in its own folder. Anything else that Python reports to the fence is refused, such as starting or ending programs, changing the registry or loading more modules. A test runs changed course code that tries to reach another port on the same computer.
- **Every run is a new process and a new folder.** A hung or crashed run can't damage the next one. A watchdog ends runs that stop answering, and every run ends after 10 minutes. Keys and logs are deleted at the next mode, reset or normal stop.
- **It has an address of its own.** Browsers send the cookies of `localhost` to every port there, so another local program could read the admin's. The name `attack-lab.localhost` prevents that in normal use. It does not stop a hostile program on this computer. That one can lure the admin's browser to the same name on another port, or take the lab's port while the lab is not running.
- **It takes its port on both addresses of this computer,** `127.0.0.1` and `::1`, or it does not start. A browser may use either one, so a program on the free one could get the admin's login cookie. A computer without IPv6 only has the first.
- **What the wire shows is not trusted.** Control characters are removed, and the page shows it as text, never as HTML. It never reaches the service's own log.
- **Closed unless listed.** Only the login page and its style are open. A new page is closed until someone adds it to that short list, and a test checks every route.
- **Slow for guessers.** Five login attempts per address, then one a minute, plus a limit for everyone together. Wrong name and wrong password give the same answer in the same time.
- **Only `aiohttp` was added,** because Python's own web server is not meant for public use.

## Limits to know

- The fence around the course code only sees what Python reports. It is not a sandbox: code written to break out could, for example with native code. If this is ever hosted, its own container is the real wall.
- Someone who keeps guessing from the admin's own address, or many people together, can keep the admin waiting. That was chosen over allowing unlimited guesses. A session that is already open is not affected.
- If another program holds a file of an old run, that folder is removed at a later change instead.
- Requests so broken that the web library refuses them itself get its plain error page, which names the library, quotes a part of the request as plain text and lacks the security headers.
- macOS has no memory limit for the lab. Windows limits the lab and its run together to 512 MB, Linux each process.
- If the service is killed instead of stopped, the last run's folder (`attack-lab-...`, made-up keys only) stays in the temporary folder.
- The web layer has no limit on open connections. On one computer that is fine. When hosting, the proxy in front has to do that.
