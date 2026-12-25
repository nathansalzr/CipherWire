"""The lab has its port on both addresses of this computer, or it does not start."""

import errno
import os
import socket
import subprocess
import sys

import pytest

from attack_lab import listening

from .conftest import ENV
from .test_containment import LAB, has_ipv6

PORT = 8094
ADDRESSES = [(socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")]


def take(family, address, port=PORT):
    """Another program's listener."""
    sock = socket.socket(family)
    sock.bind((address, port))
    sock.listen()
    return sock


@pytest.mark.parametrize(("family", "address"), ADDRESSES, ids=["IPv4", "IPv6"])
def test_the_lab_does_not_start_when_one_address_is_taken(family, address):
    if family == socket.AF_INET6 and not has_ipv6():
        pytest.skip("no IPv6 here")
    env = os.environ | ENV | {"PORT": str(PORT)}
    with take(family, address):
        result = subprocess.run(
            [sys.executable, "-m", "attack_lab"], cwd=LAB, env=env,
            capture_output=True, text=True, timeout=20,
        )  # fmt: skip
    assert result.returncode == 1
    assert f"port {PORT} on {address} is not free" in result.stderr
    assert "running" not in result.stdout


def test_nobody_can_take_an_address_while_the_lab_has_it():
    opened = listening.open_local(PORT)
    try:
        assert len(opened) == (2 if has_ipv6() else 1)
        for sock in opened:
            for option in (None, socket.SO_REUSEADDR):
                with socket.socket(sock.family) as other:
                    if option:
                        other.setsockopt(socket.SOL_SOCKET, option, 1)
                    with pytest.raises(OSError):
                        other.bind(sock.getsockname()[:2])
                        other.listen()
    finally:
        for sock in opened:
            sock.close()


def test_a_taken_address_leaves_the_other_one_free_again():
    if not has_ipv6():
        pytest.skip("no IPv6 here")
    with take(socket.AF_INET6, "::1"):
        with pytest.raises(OSError):
            listening.open_local(PORT)
        take(socket.AF_INET, "127.0.0.1").close()


@pytest.mark.parametrize("code", [errno.EAFNOSUPPORT, errno.EADDRNOTAVAIL, errno.EACCES])
def test_only_a_computer_without_ipv6_goes_on_with_one_address(monkeypatch, code):
    really = listening._open

    def no_ipv6(family, address, port):
        if family == socket.AF_INET6:
            raise OSError(code, "no")
        return really(family, address, port)

    monkeypatch.setattr(listening, "_open", no_ipv6)
    if code == errno.EACCES:
        with pytest.raises(OSError):
            listening.open_local(PORT)
        return
    opened = listening.open_local(PORT)
    assert [sock.getsockname()[0] for sock in opened] == ["127.0.0.1"]
    opened[0].close()
