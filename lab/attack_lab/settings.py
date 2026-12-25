"""Settings come from environment variables. The defaults are for this computer only."""

import re
from dataclasses import dataclass
from urllib.parse import urlsplit

from attack_lab.password import PasswordHash

THIS_COMPUTER = ("127.0.0.1", "::1", "localhost")


class BadSettings(Exception):
    """The lab must not start. The text never contains the value of a setting."""


@dataclass(frozen=True)
class Settings:
    user: str
    password: PasswordHash
    host: str
    port: int
    origin: str
    trust_proxy: bool

    @property
    def host_header(self) -> str:
        return urlsplit(self.origin).netloc

    @property
    def secure(self) -> bool:
        return self.origin.startswith("https:")


def read_settings(env) -> Settings:
    user = env.get("LAB_ADMIN_USER", "")
    if not 1 <= len(user) <= 64 or not user.isprintable() or user != user.strip():
        raise BadSettings("LAB_ADMIN_USER is missing or malformed")
    try:
        password = PasswordHash.parse(env.get("LAB_ADMIN_PASSWORD_HASH", ""))
    except ValueError:
        raise BadSettings(
            "LAB_ADMIN_PASSWORD_HASH is missing or malformed: "
            "python -m attack_lab.password makes one"
        ) from None

    host = env.get("HOST", "127.0.0.1")
    port = env.get("PORT", "8091")
    if not re.fullmatch(r"[0-9]{1,5}", port) or not 1 <= int(port) <= 65535:
        raise BadSettings("PORT must be a number from 1 to 65535")
    # A name of its own, because browsers send the cookies of "localhost" to every port there.
    origin = env.get("PUBLIC_ORIGIN", f"http://attack-lab.localhost:{int(port)}")
    if not re.fullmatch(r"https?://[a-z0-9.-]+(:[0-9]{1,5})?", origin):
        raise BadSettings("PUBLIC_ORIGIN must look like https://lab.example, with nothing after it")
    trust_proxy = env.get("TRUST_PROXY")
    name = urlsplit(origin).hostname
    local_name = name in THIS_COMPUTER or name.endswith(".localhost")
    # A proxy on this computer can make the lab public too. Then the address shows it.
    if host not in THIS_COMPUTER or not local_name:
        # Without HTTPS the password could be read on the way.
        if not origin.startswith("https:"):
            raise BadSettings(
                "to be reachable from other computers, PUBLIC_ORIGIN must start with https"
            )
        # Behind a proxy all visitors seem to have one address, and would share its login limit.
        if trust_proxy is None:
            raise BadSettings(
                "to be reachable from other computers, set TRUST_PROXY: "
                "1 behind a proxy that sets X-Real-IP, otherwise 0"
            )
    if trust_proxy not in (None, "0", "1"):
        raise BadSettings("TRUST_PROXY must be 1 or 0")
    return Settings(user, password, host, int(port), origin, trust_proxy == "1")
