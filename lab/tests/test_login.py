"""Login, sessions and the protections around every request."""

import asyncio

import pytest

from attack_lab import login, web
from attack_lab.login import LoginGate, Sessions, address_group
from attack_lab.web import SESSION_COOKIE

from .conftest import HOST, ORIGIN, PASSWORD, USER, Clock, running_lab

GETS = [
    "/",
    "/lab.js",
    "/events",
    "/nothing",
    "/login.html",
    "/lab.html",
    "/../lab.js",
    "/robots.txt",
]
POSTS = ["/mode", "/reset", "/script", "/say", "/logout", "/", "/events", "/nothing"]


async def test_everything_but_the_login_page_is_closed_when_logged_out():
    async with running_lab() as visitor:
        # Taken from the app itself, so a new page can't be forgotten here.
        routes = {(r.method, r.resource.canonical) for r in visitor.app.router.routes()}
        open_to_all = set()
        for method, path in routes | {("GET", p) for p in GETS} | {("POST", p) for p in POSTS}:
            answer = await visitor.ask(method, path)
            closed = answer.status == 401 or answer.headers.get("Location") == "/login"
            if not closed:
                open_to_all.add((method, path))
        assert open_to_all == {
            ("GET", "/login"), ("HEAD", "/login"), ("POST", "/login"), ("GET", "/style.css"),
        }  # fmt: skip
        assert visitor.lab.run == 0


async def test_login_and_logout():
    async with running_lab() as visitor:
        await visitor.log_in()
        assert (await visitor.get("/lab.js")).status == 200
        assert (await visitor.get("/login")).headers["Location"] == "/"
        old = dict(visitor.cookies)
        assert (await visitor.order("/logout")).status == 200
        assert SESSION_COOKIE not in visitor.cookies
        visitor.cookies = old  # a stolen copy is worth nothing either
        assert (await visitor.get("/lab.js")).status == 401


async def test_cookie_flags():
    async with running_lab() as visitor:
        answer = await visitor.try_login()
        cookie = answer.cookies[SESSION_COOKIE]
        assert SESSION_COOKIE.startswith("__Host-")
        assert cookie["secure"] and cookie["httponly"]
        assert (cookie["samesite"], cookie["path"], cookie["domain"]) == ("Strict", "/", "")
        assert len(cookie.value) >= 43


async def test_errors_never_say_which_field_was_wrong():
    async with running_lab() as visitor:
        texts = set()
        for user, password in [("x", PASSWORD), (USER, "x"), ("x", "x"), ("\ud83d", "é")]:
            user = user.encode("utf-8", "replace").decode()
            answer = await visitor.try_login(user, password)
            assert answer.status == 401
            assert SESSION_COOKIE not in visitor.cookies
            texts.add(answer.text)
        assert len(texts) == 1


async def test_login_needs_its_own_token():
    async with running_lab() as visitor:
        form = {"user": USER, "password": PASSWORD}
        assert (await visitor.ask("POST", "/login", data=form)).status == 403
        await visitor.get("/login")
        assert (await visitor.ask("POST", "/login", data=form | {"token": "x"})).status == 403
        visitor.cookies = {}
        assert (await visitor.ask("POST", "/login", data=form | {"token": ""})).status == 403


async def test_login_is_slowed_for_one_address():
    async with running_lab() as visitor:
        for _ in range(5):
            assert (await visitor.try_login(password="x")).status == 401
        answer = await visitor.try_login()  # now even the right one has to wait
        assert answer.status == 429
        assert int(answer.headers["Retry-After"]) > 0


async def test_the_proxy_header_counts_only_when_trusted():
    async with running_lab() as visitor:
        for n in range(5):
            await visitor.try_login(password="x", headers={"X-Real-IP": f"192.0.2.{n}"})
        answer = await visitor.try_login(headers={"X-Real-IP": "192.0.2.99"})
        assert answer.status == 429
    async with running_lab(env={"TRUST_PROXY": "1"}) as visitor:
        for _ in range(6):
            answer = await visitor.try_login(password="x", headers={"X-Real-IP": "192.0.2.1"})
        assert answer.status == 429
        assert (await visitor.try_login(headers={"X-Real-IP": "192.0.2.2"})).status == 303


def test_login_limits_per_address_and_overall(monkeypatch):
    clock = Clock()
    gate = LoginGate("x", None, clock)
    assert [gate.may_try("192.0.2.1") for _ in range(5)] == [0] * 5
    assert gate.may_try("192.0.2.1") > 0
    clock.now += 61
    assert gate.may_try("192.0.2.1") == 0
    # Many addresses together hit the shared limit.
    answers = [gate.may_try(f"198.51.100.{n}") for n in range(40)]
    assert 15 <= answers.count(0) <= 21
    monkeypatch.setattr(login, "MOST_ADDRESSES", 10)
    for n in range(50):
        gate.may_try(f"203.0.113.{n}")
    assert len(gate._addresses) == 10


async def test_a_wrong_name_takes_the_same_work_as_a_wrong_password():
    """Otherwise the time would tell whether a name exists."""
    checked = []

    class Password:
        def matches(self, password):
            checked.append(password)
            return True

    gate = LoginGate("right", Password())
    assert not await gate.check("wrong", "a")
    assert await gate.check("right", "b")
    assert checked == ["a", "b"]


async def test_bad_login_requests_leave_no_trace_in_the_log(caplog, monkeypatch):
    monkeypatch.setattr(web, "BODY_SECONDS", 0.2)
    form = "application/x-www-form-urlencoded"
    async with running_lab() as visitor:
        strange = {"Content-Type": form + "; charset=nope"}
        assert (await visitor.ask("POST", "/login", data="a=b", headers=strange)).status == 400

        async def stalled():
            yield b"user="
            await asyncio.sleep(1)

        slow = {"Content-Type": form}
        assert (await visitor.ask("POST", "/login", data=stalled(), headers=slow)).status == 408
    assert "attack_lab" not in caplog.text


async def test_a_visitor_who_stops_reading_loses_the_stream(monkeypatch):
    monkeypatch.setattr(web, "WRITE_SECONDS", 0.3)
    async with running_lab() as visitor:
        await visitor.log_in()
        port = int(visitor.url.rsplit(":", 1)[1])
        _, writer = await asyncio.open_connection("127.0.0.1", port, limit=1024)
        headers = "".join(f"{k}: {v}\r\n" for k, v in visitor.headers().items())
        writer.write(f"GET /events HTTP/1.1\r\n{headers}\r\n".encode())
        lab = visitor.lab
        lab._events.extend(
            (n, {"at": "wire", "kind": "plain", "text": "x" * 4000}) for n in range(1, 501)
        )
        async with asyncio.timeout(15):
            while not lab._listeners:
                await asyncio.sleep(0.02)
            while lab._listeners:
                lab.run += 1  # sends everything again
                lab._tell()
                await asyncio.sleep(0.02)
        writer.close()


def test_addresses_are_grouped():
    assert address_group("2001:db8::1") == address_group("2001:db8::ffff:2")
    assert address_group("2001:db8::1") != address_group("2001:db8:0:1::1")
    assert address_group("::ffff:192.0.2.1") == address_group("192.0.2.1")
    assert address_group("nonsense") == address_group(None) == "unknown"


def test_sessions_end_when_idle_and_after_eight_hours():
    clock = Clock()
    sessions = Sessions(clock)
    token = sessions.start()
    clock.now += 29 * 60
    assert sessions.get(token, touch=False)
    clock.now += 2 * 60
    assert sessions.get(token, touch=True) is None  # looking at it did not keep it alive

    token = sessions.start()
    for _ in range(8 * 3 - 1):
        clock.now += 20 * 60
        assert sessions.get(token, touch=True)
    clock.now += 20 * 60
    assert sessions.get(token, touch=True) is None


def test_the_number_of_sessions_is_bounded():
    sessions = Sessions(Clock())
    first = sessions.start()
    for _ in range(login.MOST_SESSIONS):
        newest = sessions.start()
    assert sessions.get(first, touch=False) is None
    assert sessions.get(newest, touch=False)


async def test_an_open_stream_ends_with_its_session(monkeypatch):
    monkeypatch.setattr(web, "STREAM_CHECK_SECONDS", 0.1)
    async with running_lab() as visitor:
        await visitor.log_in()
        clock = Clock()
        visitor.app[web.SESSIONS]._clock = clock
        for session in visitor.app[web.SESSIONS]._all.values():
            session.started = session.used = clock.now
        async with visitor.stream() as stream:
            assert (await stream.next())["fresh"]
            clock.now += 31 * 60  # the stream itself is no activity
            while (message := await stream.next()) == {}:
                pass
            assert message == {"over": "session"}
            assert await stream.next() is None
        assert (await visitor.get("/lab.js")).status == 401


async def test_logging_out_closes_the_stream_at_once():
    async with running_lab() as visitor:
        await visitor.log_in()
        async with visitor.stream() as stream:
            await stream.next()
            await visitor.order("/logout")
            async with asyncio.timeout(2):
                assert await stream.next() == {"over": "session"}


async def test_one_stream_for_each_session():
    async with running_lab() as visitor:
        await visitor.log_in()
        async with visitor.stream() as first:
            await first.next()
            async with visitor.stream() as second:
                assert (await second.next())["fresh"]
                assert await first.next() == {"over": "moved"}
                assert await first.next() is None
                assert len(visitor.lab._listeners) == 1


@pytest.mark.parametrize("path", ["/", "/login", "/events", "/lab.js", "/mode"])
async def test_wrong_host_is_refused(path):
    async with running_lab() as visitor:
        await visitor.log_in()
        for host in ("evil.example", "localhost:8091", "127.0.0.1:8091", HOST + ".evil.example"):
            method = "POST" if path == "/mode" else "GET"
            answer = await visitor.ask(method, path, headers={"Host": host})
            assert answer.status == 403


async def test_wrong_origin_is_refused():
    async with running_lab() as visitor:
        await visitor.log_in()
        for origin in (
            "https://evil.example",
            "null",
            ORIGIN + "0",
            ORIGIN.replace("http", "https"),
        ):
            for path in ("/", "/events", "/login"):
                assert (await visitor.get(path, headers={"Origin": origin})).status == 403
            for path in ("/reset", "/logout", "/login"):
                assert (await visitor.order(path, headers={"Origin": origin})).status == 403
        for path in ("/reset", "/logout", "/login"):
            assert (await visitor.order(path, headers={"Origin": None})).status == 403
        elsewhere = {"Sec-Fetch-Site": "cross-site"}
        assert (await visitor.get("/events", headers=elsewhere)).status == 403
        assert visitor.lab.run == 0


async def test_every_change_needs_the_csrf_token():
    async with running_lab() as visitor:
        await visitor.log_in()
        paths = [r.resource.canonical for r in visitor.app.router.routes() if r.method == "POST"]
        paths.remove("/login")  # has its own, tested above
        assert len(paths) == 5
        for path in paths:
            for token in (None, "", "x", visitor.csrf + "x", "é"):
                answer = await visitor.order(path, headers={"X-CSRF-Token": token})
                assert answer.status == 403, (path, token)
        assert visitor.lab.run == 0


async def test_security_headers_are_on_every_answer():
    async with running_lab() as visitor:
        answers = [await visitor.get(path) for path in ("/", "/login", "/style.css", "/nothing")]
        answers.append(await visitor.get("/", headers={"Host": "evil.example"}))
        await visitor.log_in()
        answers += [await visitor.get(path) for path in ("/", "/lab.js", "/nothing")]
        for answer in answers:
            policy = answer.headers["Content-Security-Policy"]
            assert "default-src 'none'" in policy
            assert "frame-ancestors 'none'" in policy
            assert "unsafe" not in policy
            assert answer.headers["X-Frame-Options"] == "DENY"
            assert answer.headers["X-Content-Type-Options"] == "nosniff"
            assert "noindex" in answer.headers["X-Robots-Tag"]
            assert answer.headers["Cache-Control"] == "no-store"
            assert "aiohttp" not in answer.headers["Server"]
            assert "Strict-Transport-Security" not in answer.headers
        async with visitor.http.get(visitor.url + "/events", headers=visitor.headers()) as stream:
            assert "default-src 'none'" in stream.headers["Content-Security-Policy"]


async def test_hosted_settings_turn_on_hsts():
    async with running_lab(
        env={"PUBLIC_ORIGIN": "https://lab.example", "TRUST_PROXY": "1"}
    ) as visitor:
        answer = await visitor.get("/login", headers={"Host": "lab.example"})
        assert "Strict-Transport-Security" in answer.headers
