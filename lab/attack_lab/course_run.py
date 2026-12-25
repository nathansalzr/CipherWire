"""One run of the course project, in a process of its own. Started by runs.py, never by hand.

Alice and Bob talk through the course's own proxy to the course's own server. This file only
starts those parts, passes on typed lines, and reports what happens as lines of JSON.
"""

import json
import os
import socket
import sys
import threading
from pathlib import Path

LOOPBACK = "127.0.0.1"
PEOPLE = ("alice", "bob")
START_SECONDS = 10

# mode: (encrypted, what the proxy does, was there an honest call before, are numbers compared)
MODES = {
    "plain": (False, "log", False, False),
    "encrypted": (True, "log", False, True),
    "tamper": (True, "tamper", False, False),
    "swap": (True, "swap-keys", False, False),
    "swap-checked": (True, "swap-keys", True, True),
}

FORBIDDEN = (
    "subprocess.Popen",
    "_winapi.CreateProcess",
    "os.system",
    "os.exec",
    "os.spawn",
    "os.posix_spawn",
    "os.fork",
    "os.forkpty",
    "os.startfile",
    "sqlite3.connect",
    "socket.sendto",
    "socket.sendmsg",
    "socket.gethostbyname",
    "socket.gethostbyaddr",
)
# Ways around the events above, for whoever loads them late.
FORBIDDEN_IMPORTS = {"_overlapped", "_winapi", "_posixsubprocess", "_ctypes", "ctypes"}
# These change files. The value is how many of the first arguments are paths.
CHANGES = {
    "os.remove": 1,
    "os.rename": 2,
    "os.link": 2,
    "os.symlink": 2,
    "os.truncate": 1,
    "os.mkdir": 1,
    "os.rmdir": 1,
    "os.chmod": 1,
    "os.chown": 1,
    "os.utime": 1,
}
WRITING = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_APPEND | os.O_TRUNC


def fence(folder: str, open_ports: set[int]) -> None:
    """From now on: connections only to our own open ports, files only in our own folder.

    This is a second lock behind the design, which has no other address in it at all. It catches
    ordinary Python calls. It is no jail for code that sets out to break it.
    """
    home = os.path.join(os.path.realpath(folder), "")

    def inside(path) -> bool:
        if isinstance(path, int):
            return True  # a file that is already open
        return os.path.realpath(os.fsdecode(path)).startswith(home)

    def check(event: str, args: tuple) -> None:
        if event == "socket.connect":
            address = args[1]
            allowed = (
                isinstance(address, tuple) and address[0] == LOOPBACK and address[1] in open_ports
            )
        elif event == "socket.bind":
            allowed = isinstance(args[1], tuple) and args[1][0] == LOOPBACK
        elif event == "socket.getaddrinfo":
            allowed = args[0] == LOOPBACK
        elif event == "open":
            path, _, flags = args
            writing = isinstance(flags, int) and flags & WRITING
            allowed = not writing or inside(path)
        elif event in CHANGES:
            allowed = all(inside(path) for path in args[: CHANGES[event]])
        elif event == "import":
            allowed = args[0] not in FORBIDDEN_IMPORTS
        else:
            allowed = event not in FORBIDDEN and not event.startswith("ctypes.")
        if not allowed:
            raise PermissionError(f"the lab does not allow {event}")

    sys.addaudithook(check)


class Reporter:
    """Sends events to the web layer. The course code's own printing goes nowhere."""

    def __init__(self):
        self._out = os.fdopen(os.dup(1), "w", encoding="ascii", newline="\n")
        nowhere = os.open(os.devnull, os.O_WRONLY)
        os.dup2(nowhere, 1)
        os.dup2(nowhere, 2)
        sys.stdout = sys.stderr = open(os.devnull, "w", encoding="utf-8")  # noqa: SIM115
        self.lock = threading.RLock()
        self.quiet = False

    def say(self, **message) -> None:
        with self.lock:
            self._out.write(json.dumps(message) + "\n")
            self._out.flush()

    def event(self, at: str, kind: str, text: str = "", **more) -> None:
        if not self.quiet:
            self.say(event={"at": at, "kind": kind, "text": text, **more})


def other(who: str) -> str:
    return PEOPLE[1 - PEOPLE.index(who)]


def watch_wire(mitm, report: Reporter) -> None:
    """Report what the proxy logs, in addition to its own log file."""
    write_log = mitm.log_message

    def log_message(log_file, direction, msg):
        write_log(log_file, direction, msg)
        if direction.startswith("DECRYPTED "):
            sender = direction.removeprefix("DECRYPTED ").split("->")[0]
            report.event("wire", "read", str(msg), sender=sender)
        # Every message crosses the proxy twice, in and out. Showing it once is enough.
        elif direction.startswith("client->server") and msg.get("to") in PEOPLE:
            sender = other(msg["to"])
            if msg["type"] == "chat":
                report.event("wire", "plain", str(msg.get("text")), sender=sender)
            elif msg["type"] == "pubkey":
                report.event("wire", "key", str(msg.get("key")), sender=sender)
            elif msg["type"] == "encrypted":
                kind = "tampered" if direction.endswith("TAMPERED") else "cipher"
                report.event("wire", kind, str(msg.get("ciphertext")), sender=sender)

    mitm.log_message = log_message

    class Swapper(mitm.KeySwapper):
        def rewrite(self, msg, sender, log_file):
            out = super().rewrite(msg, sender, log_file)
            if msg.get("type") == "pubkey" and out is not msg:
                report.event("wire", "swapped", str(out["key"]), sender=sender)
            return out

    mitm.KeySwapper = Swapper


class Call:
    """The course's server, its proxy, and Alice and Bob, all connected."""

    def __init__(self, course, report: Reporter, open_ports: set[int], secure: bool, attack: str):
        self._course, self._report, self._ports = course, report, open_ports
        self._attack = attack
        self._swapper = course.mitm.KeySwapper() if attack == "swap-keys" else None
        self.clients = {}
        self._server = course.server.ChatServer(LOOPBACK, 0)
        self._server.start()
        self._tap = socket.create_server((LOOPBACK, 0), backlog=2)
        tap_port = self._tap.getsockname()[1]
        open_ports.update({self._server.port, tap_port})
        threading.Thread(target=self._accept, daemon=True).start()
        try:
            for who in PEOPLE:
                client = course.client.ChatClient(
                    LOOPBACK,
                    tap_port,
                    who,
                    on_message=lambda msg, who=who: self._heard(who, msg),
                    peer=other(who),
                    mode="e2ee" if secure else "plain",
                )
                client.connect()
                self.clients[who] = client
        finally:
            # Both are in. Nobody else can join, and nothing in this process listens any more.
            open_ports.clear()
            self._tap.close()
            self._server._listener.close()
        for client in self.clients.values():
            if secure and not client.session_ready.wait(START_SECONDS):
                raise TimeoutError("no shared key")

    def _accept(self) -> None:
        for _ in PEOPLE:
            try:
                sock, _ = self._tap.accept()
            except OSError:
                return
            sock.settimeout(None)
            threading.Thread(
                target=self._course.mitm.handle_client,
                args=(sock, LOOPBACK, self._server.port, "intercepted.log"),
                kwargs={"mode": self._attack, "swapper": self._swapper},
                daemon=True,
            ).start()

    def _heard(self, who: str, msg: dict) -> None:
        kind = msg.get("type")
        if kind == "chat":
            self._report.event(who, "received", str(msg.get("text")))
        elif kind == "integrity_error":
            self._report.event(who, "rejected")
        elif kind == "secure_session":
            self._report.event(who, "alarm" if msg.get("trust") == "changed" else "secure")
        elif kind == "error" and msg.get("code") == "user_offline":
            pass  # Alice is there before Bob. The course code tries again when he arrives.
        else:
            self._report.event(who, "trouble", str(kind))

    def send(self, who: str, text: str) -> None:
        # Holding the lock keeps "sent" ahead of what the message causes further on.
        with self._report.lock:
            try:
                self.clients[who].send_chat(other(who), text)
            except self._course.client.KeyNotTrusted:
                self._report.event(who, "blocked", text)
            else:
                self._report.event(who, "sent", text)

    def compare(self) -> bool:
        """What Alice and Bob do on the phone: read their numbers to each other."""
        own, seen = {}, {}
        for who, client in self.clients.items():
            own[who], seen[other(who)] = client.fingerprints()
        same = own == seen
        for who in PEOPLE:
            self._report.event(
                who, "same" if same else "different", own=own[who], peer=seen[other(who)]
            )
        return same

    def end(self) -> None:
        for client in self.clients.values():
            client.close()
        self._server.stop()


def load_course(report: Reporter):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "course"))
    from e2ee_chat import client, mitm, server

    watch_wire(mitm, report)

    class Course:
        pass

    Course.client, Course.mitm, Course.server = client, mitm, server
    return Course


def main() -> None:
    secure, attack, earlier_call, compared = MODES[sys.argv[1]]
    report = Reporter()
    open_ports: set[int] = set()
    course = load_course(report)
    fence(os.getcwd(), open_ports)
    report.say(pid=os.getpid())

    if earlier_call:
        # The keys get pinned while nobody is attacking. That is what makes the alarm possible.
        report.quiet = True
        first = Call(course, report, open_ports, secure, "log")
        honest = first.compare()
        first.end()
        report.quiet = False
        if not honest:
            raise RuntimeError("the honest call was not honest")
        for who in PEOPLE:
            report.event(who, "pinned")

    call = Call(course, report, open_ports, secure, attack)
    if compared:
        call.compare()
    report.say(ready=True)

    for line in sys.stdin.buffer:  # ends when the web layer is gone
        order = json.loads(line)
        if "ping" in order:
            report.say(pong=order["ping"])
        else:
            call.send(order["who"], order["text"])


if __name__ == "__main__":
    main()
    os._exit(0)  # the course code's threads don't have to agree
