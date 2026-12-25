"""The admin password, kept only as a salted scrypt hash.

Make one with:  python -m attack_lab.password
"""

import base64
import getpass
import hashlib
import hmac
import os
import re
import sys
import warnings
from dataclasses import dataclass

MIN_LENGTH = 16
MAX_LENGTH = 256
# OWASP's advice for scrypt with 32 MB of memory. Fixed, so a weaker hash is refused.
N, R, P = 2**15, 8, 3
SALT_BYTES = 16
HASH_BYTES = 32
# Colons, because "$" would be changed by shells and .env files.
PATTERN = re.compile(r"scrypt:32768:8:3:([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]{43})")


def _scrypt(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(
        password.encode("utf-8", "replace"),
        salt=salt,
        n=N,
        r=R,
        p=P,
        maxmem=64 * 1024 * 1024,
        dklen=HASH_BYTES,
    )


def _text(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _raw(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


@dataclass(frozen=True, repr=False)
class PasswordHash:
    salt: bytes
    digest: bytes

    @classmethod
    def make(cls, password: str) -> "PasswordHash":
        if not MIN_LENGTH <= len(password) <= MAX_LENGTH:
            raise ValueError(f"use {MIN_LENGTH} to {MAX_LENGTH} characters")
        salt = os.urandom(SALT_BYTES)
        return cls(salt, _scrypt(password, salt))

    @classmethod
    def parse(cls, text: str) -> "PasswordHash":
        match = PATTERN.fullmatch(text)
        if not match:
            raise ValueError("not a password hash")
        return cls(_raw(match[1]), _raw(match[2]))

    def __str__(self) -> str:
        return f"scrypt:{N}:{R}:{P}:{_text(self.salt)}:{_text(self.digest)}"

    def matches(self, password: str) -> bool:
        return hmac.compare_digest(_scrypt(password, self.salt), self.digest)


def main() -> int:
    # Where the password can't be hidden, getpass only warns. Here that is a reason to stop.
    warnings.simplefilter("error", getpass.GetPassWarning)
    try:
        password = getpass.getpass(f"New admin password (at least {MIN_LENGTH} characters): ")
        if password != getpass.getpass("The same password again: "):
            print("The two were not the same. Nothing was made.", file=sys.stderr)
            return 1
        print(PasswordHash.make(password))
    except getpass.GetPassWarning:
        print("This window can't hide what you type. Use a normal terminal.", file=sys.stderr)
        return 1
    except ValueError as error:
        print(f"Not accepted: {error}.", file=sys.stderr)
        return 1
    except (EOFError, KeyboardInterrupt):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
