"""Opens the lab's one port, on every address that a browser on this computer may try."""

import errno
import os
import socket

from attack_lab.settings import THIS_COMPUTER

LOCAL = ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1"))
NO_IPV6 = (errno.EAFNOSUPPORT, errno.EADDRNOTAVAIL)


def local_only(host: str) -> bool:
    return host in THIS_COMPUTER


def open_local(port: int) -> list[socket.socket]:
    """Both local addresses, or an OSError if another program has one of them.

    Browsers may use either for the same name. A program on the one we left free would get the
    admin's session cookie.
    """
    opened: list[socket.socket] = []
    try:
        for family, address in LOCAL:
            try:
                opened.append(_open(family, address, port))
            except OSError as error:
                if family == socket.AF_INET6 and error.errno in NO_IPV6:
                    continue  # this computer has no IPv6, so nobody can listen there
                raise OSError(
                    error.errno, f"port {port} on {address} is not free ({error.strerror})"
                ) from None
    except OSError:
        for sock in opened:
            sock.close()
        raise
    return opened


def _open(family: int, address: str, port: int) -> socket.socket:
    sock = socket.socket(family, socket.SOCK_STREAM)
    try:
        if os.name == "nt":
            # Without this, Windows lets another program join us on the same port.
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)  # restart right away
        if family == socket.AF_INET6:
            sock.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        sock.bind((address, port))
        sock.listen(128)
    except OSError:
        sock.close()
        raise
    return sock
