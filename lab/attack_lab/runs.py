"""Runs the course project: one run at a time, in a child process that can be thrown away."""

import asyncio
import contextlib
import hashlib
import json
import os
import shutil
import sys
import tempfile
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path

COURSE = Path(__file__).resolve().parent.parent / "course"
CHILD = Path(__file__).resolve().parent / "course_run.py"

PEOPLE = ("alice", "bob")
MODES = ("plain", "encrypted", "tamper", "swap", "swap-checked")
SCRIPT = (
    ("alice", "Hi Bob, are we still meeting tomorrow?"),
    ("bob", "Yes, at the library, 3 pm."),
    ("alice", "The door code is 4821."),
    ("bob", "Got it. See you there!"),
)
KINDS = {
    "wire": {"plain", "key", "swapped", "cipher", "tampered", "read"},
    "person": {
        "sent", "received", "rejected", "secure", "alarm", "blocked",
        "pinned", "same", "different", "trouble",
    },
}  # fmt: skip

MOST_EVENTS = 500
MOST_LETTERS = 500  # in one typed line
MOST_TEXT = 4_000  # in one event: a typed line in its longest encrypted form is under 3,000


@dataclass(frozen=True)
class Limits:
    start: float = 20  # seconds to get a run going
    run: float = 10 * 60  # seconds a run may last
    ping: float = 2  # seconds between two checks
    silence: float = 8  # seconds without an answer before a run counts as hung
    script_pause: float = 0.9  # seconds between scripted messages


class NotRunning(Exception):
    pass


class StillPlaying(Exception):
    pass


def course_is_intact() -> bool:
    """Is the course code exactly the pinned commit, with nothing added?"""
    wanted = {}
    for line in (COURSE / "SHA256SUMS").read_text("ascii").splitlines():
        digest, name = line.split("  ")
        wanted[name] = digest
    found = {
        path.relative_to(COURSE).as_posix(): hashlib.sha256(
            path.read_bytes().replace(b"\r\n", b"\n")
        ).hexdigest()
        for path in COURSE.rglob("*")
        if path.is_file() and path.name != "SHA256SUMS"
    }
    return found == wanted


def clean(text: object, most: int = MOST_TEXT) -> str:
    """Wire text is untrusted: no control characters, no invisible or direction marks."""
    return "".join(c if c.isprintable() else "\ufffd" for c in str(text)[:most])


def check_event(event: object) -> dict:
    """Pass on only what the page expects. Raises ValueError for anything else."""
    if not isinstance(event, dict):
        raise ValueError("not an event")
    at, kind = event.get("at"), event.get("kind")
    if at not in (*PEOPLE, "wire") or kind not in KINDS["wire" if at == "wire" else "person"]:
        raise ValueError("unknown event")
    checked = {"at": at, "kind": kind, "text": clean(event.get("text", ""))}
    if event.get("sender") in PEOPLE:
        checked["sender"] = event["sender"]
    for name in ("own", "peer"):
        if name in event:
            checked[name] = clean(event[name], 100)
    return checked


def child_environment() -> dict[str, str]:
    """Nothing of ours: above all not the admin's name and password hash."""
    return {
        name: os.environ[name] for name in ("SYSTEMROOT", "LD_LIBRARY_PATH") if name in os.environ
    }


class Lab:
    def __init__(self, limits: Limits | None = None, child: Path = CHILD):
        self.limits = limits or Limits()
        self._child = child
        self._one_change = asyncio.Lock()
        self._listeners: set[asyncio.Event] = set()
        self._process: asyncio.subprocess.Process | None = None
        self._folder: str | None = None
        self._leftover: list[str] = []  # folders another program held on to
        self._closed = False
        self._tasks: list[asyncio.Task] = []
        self._script: asyncio.Task | None = None
        self._ready = asyncio.Event()
        self._heard_at = 0.0
        self.pid: int | None = None  # of the course code itself
        self.run = 0
        self.mode: str | None = None
        self.status = "idle"  # idle, starting, running, stopping, ended
        self.why = ""  # why it ended: time, hung, crashed
        self.alarm = False  # did this run raise the alarm? Kept apart: old events are dropped
        self._events: deque[tuple[int, dict]] = deque(maxlen=MOST_EVENTS)
        self._last = 0

    # --- what the page sees ---

    def listen(self) -> asyncio.Event:
        news = asyncio.Event()
        news.set()
        self._listeners.add(news)
        return news

    def stop_listening(self, news: asyncio.Event) -> None:
        self._listeners.discard(news)

    @property
    def state(self) -> dict:
        return {
            "run": self.run,
            "mode": self.mode,
            "status": self.status,
            "why": self.why,
            "alarm": self.alarm,
        }

    def events_after(self, last: int) -> tuple[int, list[dict]]:
        return self._last, [event for number, event in self._events if number > last]

    def _tell(self) -> None:
        for news in self._listeners:
            news.set()

    def _set(self, status: str, why: str = "") -> None:
        self.status, self.why = status, why
        self._tell()

    # --- what the admin can do ---

    async def start(self, mode: str) -> None:
        """End whatever runs and start this mode in a new process and a new folder."""
        if mode not in MODES:
            raise ValueError("unknown mode")
        async with self._one_change:
            if self._closed:  # this start was waiting while the service stopped
                raise NotRunning
            await self._end()
            self.run += 1
            self.mode = mode
            self._events.clear()
            self.alarm = False
            self._ready.clear()
            self._set("starting")
            try:
                self._folder = tempfile.mkdtemp(prefix="attack-lab-")
                self._process = await asyncio.create_subprocess_exec(
                    sys.executable, "-I", "-B", str(self._child), mode,
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.DEVNULL,
                    cwd=self._folder,
                    env=child_environment(),
                )  # fmt: skip
            except OSError:
                self._set("ended", "crashed")
                return
            self._tasks = [
                asyncio.create_task(self._read(self._process)),
                asyncio.create_task(self._watch(self._process)),
            ]
            self._script = asyncio.create_task(self._play())

    async def reset(self) -> None:
        async with self._one_change:
            await self._end()
            self.run += 1
            self.mode = None
            self._events.clear()
            self.alarm = False
            self._set("idle")

    async def say(self, who: str, text: str) -> None:
        if who not in PEOPLE or not 1 <= len(text) <= MOST_LETTERS or not text.strip():
            raise ValueError("not a line from Alice or Bob")
        if self.status != "running":
            raise NotRunning
        await self._order({"who": who, "text": clean(text)})

    def play_script(self) -> None:
        if self.status != "running":
            raise NotRunning
        if self._script is not None and not self._script.done():
            raise StillPlaying
        self._script = asyncio.create_task(self._play())

    async def close(self) -> None:
        async with self._one_change:
            self._closed = True
            await self._end()

    # --- the child process ---

    async def _order(self, order: dict) -> None:
        process = self._process
        if process is None or process.stdin.is_closing():
            raise NotRunning
        try:
            process.stdin.write(json.dumps(order).encode("ascii") + b"\n")
            await process.stdin.drain()
        except (ConnectionError, RuntimeError):
            raise NotRunning from None

    async def _play(self) -> None:
        with contextlib.suppress(NotRunning):
            await self._ready.wait()
            for who, text in SCRIPT:
                await self.say(who, text)
                await asyncio.sleep(self.limits.script_pause)

    async def _read(self, process) -> None:
        """Take in what the child reports, until it ends."""
        try:
            while line := await process.stdout.readline():
                message = json.loads(line)
                if "event" in message:
                    self._last += 1
                    event = check_event(message["event"])
                    self.alarm = self.alarm or event["kind"] == "alarm"
                    self._events.append((self._last, event))
                    self._tell()
                elif "pong" in message:
                    self._heard_at = time.monotonic()
                elif "pid" in message:
                    self.pid = message["pid"]
                elif "ready" in message and self.status == "starting":
                    self._heard_at = time.monotonic()
                    self._ready.set()
                    self._set("running")
        except (ValueError, TypeError, RecursionError, OSError):
            pass  # it no longer makes sense, so it is over
        self._fail(process, "crashed")

    async def _watch(self, process) -> None:
        """End a run that doesn't start, doesn't answer or takes too long."""
        try:
            async with asyncio.timeout(self.limits.start):
                await self._ready.wait()
        except TimeoutError:
            return self._fail(process, "hung")
        started = time.monotonic()
        while True:
            await asyncio.sleep(self.limits.ping)
            now = time.monotonic()
            if now - started > self.limits.run:
                return self._fail(process, "time")
            if now - self._heard_at > self.limits.silence:
                return self._fail(process, "hung")
            # Not awaited to the end: a child that stopped reading must not stop this check.
            with contextlib.suppress(NotRunning, TimeoutError):
                async with asyncio.timeout(self.limits.ping):
                    await self._order({"ping": 1})

    def _fail(self, process, why: str) -> None:
        if self.status in ("starting", "running") and process is self._process:
            self._set("ended", why)
        self._kill(process)

    @staticmethod
    def _kill(process) -> None:
        if process.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                process.kill()

    async def _end(self) -> None:
        """Leave nothing of the last run: no process, port, thread or file."""
        # First of all, so that no command or script gets in while this one ends.
        if self._process is not None:
            self._set("stopping")
        tasks = [*self._tasks, *([self._script] if self._script else [])]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks, self._script = [], None
        process, self._process = self._process, None
        if process is not None:
            self._kill(process)
            await process.wait()
            # On Windows the course code runs one process further down. Its files are free when
            # its end of the pipe closes.
            with contextlib.suppress(TimeoutError, ValueError):
                async with asyncio.timeout(5):
                    while await process.stdout.read(65536):
                        pass
        self.pid = None
        # Another program, such as a virus scanner, can hold a file. That must not stop the lab:
        # every run has a folder of its own, and this one is tried again at the next change.
        old, self._leftover = self._leftover, []
        for folder, tries in [*((name, 1) for name in old), (self._folder, 10)]:
            if folder and not await asyncio.to_thread(remove_folder, folder, tries):
                self._leftover.append(folder)
        self._folder = None


def remove_folder(folder: str, tries: int) -> bool:
    """Windows may hold on to a file for a moment after its program ended."""
    for again in range(tries):
        if again:
            time.sleep(0.1)
        shutil.rmtree(folder, ignore_errors=True)
        if not os.path.exists(folder):
            return True
    return False
