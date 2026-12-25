"""Who may come in: login limits and sessions. Everything is in memory only."""

import asyncio
import hashlib
import hmac
import ipaddress
import secrets
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass, field

IDLE_SECONDS = 30 * 60
LONGEST_SECONDS = 8 * 60 * 60
MOST_SESSIONS = 20
MOST_ADDRESSES = 10_000

Clock = Callable[[], float]


class Allowance:
    """Allows a burst, then a steady rate."""

    def __init__(self, burst: int, per_second: float, clock: Clock = time.monotonic):
        self.burst, self.per_second, self.clock = burst, per_second, clock
        self.left = float(burst)
        self.at = clock()

    def _refill(self) -> None:
        now = self.clock()
        self.left = min(self.burst, self.left + (now - self.at) * self.per_second)
        self.at = now

    def take(self) -> bool:
        self._refill()
        if self.left < 1:
            return False
        self.left -= 1
        return True

    @property
    def wait(self) -> int:
        """Whole seconds until the next one is allowed."""
        self._refill()
        return max(1, int((1 - self.left) / self.per_second) + 1)


def address_group(address: str | None) -> str:
    """One visitor can have a whole /64 of IPv6 addresses, so those count as one."""
    try:
        ip = ipaddress.ip_address((address or "").split("%")[0])
    except ValueError:
        return "unknown"
    if ip.version == 4:
        return str(ip)
    if ip.ipv4_mapped:
        return str(ip.ipv4_mapped)
    return str(ipaddress.ip_network((ip, 64), strict=False))


class LoginGate:
    """Checks a name and password, slowly for whoever keeps guessing."""

    def __init__(self, user, password, clock: Clock = time.monotonic):
        self._user, self._password, self._clock = user, password, clock
        self._addresses: OrderedDict[str, Allowance] = OrderedDict()
        self._everyone = Allowance(burst=20, per_second=1 / 3, clock=clock)
        # One check at a time: each takes 32 MB of memory.
        self._one_check = asyncio.Lock()

    def may_try(self, address: str | None) -> int:
        """0 if this visitor may try now, otherwise the seconds to wait."""
        group = address_group(address)
        mine = self._addresses.pop(group, None) or Allowance(5, 1 / 60, self._clock)
        self._addresses[group] = mine  # the newest is last
        while len(self._addresses) > MOST_ADDRESSES:
            self._addresses.popitem(last=False)
        # The visitor's own limit comes first, so one address can't use up everyone's.
        if not mine.take():
            return mine.wait
        return 0 if self._everyone.take() else self._everyone.wait

    async def check(self, user: str, password: str) -> bool:
        async with self._one_check:
            # Off the main thread, so the page keeps working meanwhile.
            right_password = await asyncio.to_thread(self._password.matches, password)
        # The password is checked even if the name is wrong, so both take the same time.
        right_user = hmac.compare_digest(
            user.encode("utf-8", "replace"), self._user.encode("utf-8", "replace")
        )
        return right_user and right_password


@dataclass(eq=False)
class Session:
    started: float
    used: float
    csrf: str = field(default_factory=lambda: secrets.token_urlsafe(32))
    # Wakes the one live event stream of this session.
    stream: asyncio.Event | None = None

    def wake_stream(self) -> None:
        if self.stream is not None:
            self.stream.set()


class Sessions:
    def __init__(self, clock: Clock = time.monotonic):
        self._clock = clock
        self._all: OrderedDict[str, Session] = OrderedDict()

    @staticmethod
    def _name(token: str) -> str:
        # Only a hash is kept, so finding a session takes no secret-dependent comparison.
        return hashlib.sha256(token.encode("utf-8", "replace")).hexdigest()

    def _over(self, session: Session) -> bool:
        now = self._clock()
        return now - session.used >= IDLE_SECONDS or now - session.started >= LONGEST_SECONDS

    def _remove(self, name: str) -> None:
        """An open event stream of this session closes at once, not at its next check."""
        self._all.pop(name).wake_stream()

    def start(self) -> str:
        for name in [name for name, session in self._all.items() if self._over(session)]:
            self._remove(name)
        while len(self._all) >= MOST_SESSIONS:
            self._remove(next(iter(self._all)))
        token = secrets.token_urlsafe(32)
        now = self._clock()
        self._all[self._name(token)] = Session(now, now)
        return token

    def get(self, token: str | None, *, touch: bool) -> Session | None:
        """The live session of this token. touch=False doesn't count as activity."""
        name = self._name(token or "")
        session = self._all.get(name)
        if session is None:
            return None
        if self._over(session):
            self._remove(name)
            return None
        if touch:
            session.used = self._clock()
        return session

    def end(self, token: str | None) -> None:
        name = self._name(token or "")
        if name in self._all:
            self._remove(name)

    def end_all(self) -> None:
        for name in list(self._all):
            self._remove(name)
