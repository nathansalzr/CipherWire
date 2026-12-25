"""Helpers for all tests. Names and passwords are made up again for every run."""

import asyncio
import inspect
import json
import re
import secrets
from contextlib import asynccontextmanager

import aiohttp
import pytest
from aiohttp import web

from attack_lab.password import PasswordHash
from attack_lab.runs import Lab, Limits
from attack_lab.settings import read_settings
from attack_lab.web import create_app

ORIGIN = "http://attack-lab.localhost:8091"
HOST = "attack-lab.localhost:8091"
USER = "tester-" + secrets.token_hex(4)
PASSWORD = secrets.token_urlsafe(18)
HASH = str(PasswordHash.make(PASSWORD))
ENV = {"LAB_ADMIN_USER": USER, "LAB_ADMIN_PASSWORD_HASH": HASH}


@pytest.hookimpl(tryfirst=True)
def pytest_pyfunc_call(pyfuncitem):
    """Runs async tests, so no extra package is needed."""
    if not inspect.iscoroutinefunction(pyfuncitem.obj):
        return None
    names = pyfuncitem._fixtureinfo.argnames
    asyncio.run(
        asyncio.wait_for(pyfuncitem.obj(**{n: pyfuncitem.funcargs[n] for n in names}), timeout=60)
    )
    return True


class Clock:
    """Time that only moves when a test says so."""

    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class Answer:
    def __init__(self, response, text):
        self.status, self.headers, self.text = response.status, response.headers, text
        self.cookies = response.cookies


class Visitor:
    """A browser as far as the lab can tell: it sends what a browser would send."""

    def __init__(self, http, url):
        self.http, self.url = http, url
        self.cookies: dict[str, str] = {}
        self.csrf = ""

    def headers(self, changes=False, **extra):
        headers = {"Host": HOST}
        if changes:
            headers |= {"Origin": ORIGIN, "X-CSRF-Token": self.csrf}
        if self.cookies:
            headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        headers |= extra
        return {k: v for k, v in headers.items() if v is not None}

    async def ask(self, method, path, *, headers=None, **body) -> Answer:
        changes = method not in ("GET", "HEAD")
        async with self.http.request(
            method,
            self.url + path,
            headers=self.headers(changes, **(headers or {})),
            allow_redirects=False,
            **body,
        ) as response:
            for name, morsel in response.cookies.items():
                if morsel["max-age"] == "0":
                    self.cookies.pop(name, None)
                else:
                    self.cookies[name] = morsel.value
            return Answer(response, await response.text())

    async def get(self, path, **more):
        return await self.ask("GET", path, **more)

    async def order(self, path, command=None, **more):
        return await self.ask("POST", path, json=command or {}, **more)

    async def try_login(self, user=USER, password=PASSWORD, headers=None):
        page = await self.get("/login")
        token = re.search(r'name="token" value="([^"]+)"', page.text)[1]
        form = {"user": user, "password": password, "token": token}
        return await self.ask("POST", "/login", data=form, headers=headers)

    async def log_in(self):
        answer = await self.try_login()
        assert answer.status == 303, answer.text
        page = await self.get("/")
        self.csrf = re.search(r'name="csrf" content="([^"]+)"', page.text)[1]
        return self

    @asynccontextmanager
    async def stream(self):
        async with self.http.get(self.url + "/events", headers=self.headers()) as response:
            assert response.status == 200
            yield Stream(response)


class Stream:
    def __init__(self, response):
        self.response, self.events, self.state = response, [], {"status": None}

    async def next(self) -> dict | None:
        """The next message, or None when the lab closed the stream."""
        async with asyncio.timeout(15):
            while line := await self.response.content.readline():
                if line.startswith(b"data: "):
                    message = json.loads(line[6:])
                    if message.get("fresh"):
                        self.events = []
                    self.events += message.get("events", [])
                    self.state = message.get("state", self.state)
                    return message
        return None

    async def until(self, done) -> None:
        while not done(self):
            assert await self.next() is not None, "the stream ended"


FAST = Limits(script_pause=0.05)


@asynccontextmanager
async def running_lab(limits=FAST, env=None, **lab_options):
    """The real web layer on a free port of this computer."""
    lab = Lab(limits, **lab_options)
    app = create_app(read_settings(ENV | (env or {})), lab)
    runner = web.AppRunner(app, access_log=None, shutdown_timeout=1)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = runner.addresses[0][1]
    async with aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar()) as http:
        try:
            visitor = Visitor(http, f"http://127.0.0.1:{port}")
            visitor.app, visitor.lab = app, lab
            yield visitor
        finally:
            await runner.cleanup()
