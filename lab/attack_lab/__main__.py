"""Starts the lab:  python -m attack_lab"""

import asyncio
import logging
import os
import signal
import sys

from aiohttp import web

from attack_lab.listening import local_only, open_local
from attack_lab.memory import limit_memory
from attack_lab.runs import course_is_intact
from attack_lab.settings import BadSettings, Settings, read_settings
from attack_lab.web import create_app


async def serve(settings: Settings) -> None:
    # No access log: it would hold visitors' addresses.
    runner = web.AppRunner(create_app(settings), access_log=None, shutdown_timeout=5)
    await runner.setup()
    try:
        if local_only(settings.host):
            for sock in open_local(settings.port):
                await web.SockSite(runner, sock).start()
        else:
            await web.TCPSite(runner, settings.host, settings.port).start()
        print(f"The Attack Lab is running at {settings.origin} (Ctrl+C stops it)", flush=True)
        stop = asyncio.Event()
        if os.name != "nt":
            asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, stop.set)
        await stop.wait()
    finally:
        await runner.cleanup()


def main() -> int:
    logging.basicConfig(level=logging.ERROR, format="%(name)s: %(message)s")
    # aiohttp's own error reports can quote a request. Ours only name the kind of error.
    logging.getLogger("aiohttp").setLevel(logging.CRITICAL)
    logging.getLogger("asyncio").setLevel(logging.CRITICAL)
    try:
        settings = read_settings(os.environ)
        if not course_is_intact():
            raise BadSettings("the course code is not the pinned version (see course/SHA256SUMS)")
    except BadSettings as error:
        print(f"The Attack Lab can't start: {error}", file=sys.stderr)
        return 1
    if not limit_memory():
        print("This system has no memory limit for the lab.", file=sys.stderr)
    try:
        asyncio.run(serve(settings))
    except OSError as error:
        print(f"The Attack Lab can't start: {error.strerror or 'network error'}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
