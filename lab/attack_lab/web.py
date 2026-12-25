"""The only part of the lab that faces visitors: login, page, event stream and commands."""

import asyncio
import hmac
import html
import json
import logging
import re
import secrets
from pathlib import Path

from aiohttp import web

from attack_lab.login import Allowance, LoginGate, Session, Sessions
from attack_lab.runs import MODES, MOST_LETTERS, PEOPLE, Lab, NotRunning, StillPlaying
from attack_lab.settings import Settings

PAGE = Path(__file__).resolve().parent / "page"
SESSION_COOKIE = "__Host-lab"
LOGIN_COOKIE = "__Host-lab-login"
# What a visitor without a session gets. Everything else needs one, also pages that don't exist.
PUBLIC = {("GET", "/login"), ("HEAD", "/login"), ("POST", "/login"), ("GET", "/style.css")}

MOST_BODY = 8 * 1024
BODY_SECONDS = 10
WRITE_SECONDS = 10
STREAM_CHECK_SECONDS = 10

SETTINGS = web.AppKey("settings", Settings)
LAB = web.AppKey("lab", Lab)
SESSIONS = web.AppKey("sessions", Sessions)
GATE = web.AppKey("gate", LoginGate)
COMMANDS = web.AppKey("commands", Allowance)
STARTS = web.AppKey("starts", Allowance)
FILES = web.AppKey("files", dict)
SESSION = web.RequestKey("session", Session)
TOKEN = web.RequestKey("token", str)

log = logging.getLogger("attack_lab")


def security_headers(secure: bool) -> dict[str, str]:
    headers = {
        "Content-Security-Policy": "; ".join(
            [
                "default-src 'none'",
                "script-src 'self'",
                "style-src 'self'",
                "connect-src 'self'",
                "form-action 'self'",
                "base-uri 'none'",
                "frame-ancestors 'none'",
                "require-trusted-types-for 'script'",
                "trusted-types 'none'",
            ]
        ),
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        # not "no-referrer": with that, browsers hide the Origin of the login form
        "Referrer-Policy": "same-origin",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        "X-Robots-Tag": "noindex, nofollow",
        "Cache-Control": "no-store",
        "Server": "lab",
    }
    if secure:
        headers["Strict-Transport-Security"] = "max-age=31536000"
    return headers


def problem(status: int, text: str, headers: dict | None = None) -> web.Response:
    return web.json_response({"error": text}, status=status, headers=headers)


def set_cookie(response: web.Response, name: str, value: str) -> None:
    # __Host- makes the browser insist on Secure, Path=/ and no Domain.
    response.set_cookie(name, value, path="/", secure=True, httponly=True, samesite="Strict")


# --- checks that come before every page ---


@web.middleware
async def guard(request: web.Request, handler) -> web.StreamResponse:
    settings = request.app[SETTINGS]
    if request.headers.getall("Host", []) != [settings.host_header]:
        return problem(403, "wrong address")
    origin = request.headers.get("Origin")
    changes = request.method not in ("GET", "HEAD")
    if (changes or origin is not None) and origin != settings.origin:
        return problem(403, "wrong origin")

    token = request.cookies.get(SESSION_COOKIE)
    # An open event stream reconnects by itself, so it doesn't count as someone being there.
    session = request.app[SESSIONS].get(token, touch=request.path != "/events")
    request[SESSION], request[TOKEN] = session, token
    if (request.method, request.path) not in PUBLIC:
        if session is None:
            if request.method in ("GET", "HEAD") and request.path == "/":
                raise web.HTTPSeeOther("/login")
            return problem(401, "log in first")
        if request.headers.get("Sec-Fetch-Site", "same-origin") not in ("same-origin", "none"):
            return problem(403, "wrong origin")
        if changes and not same(request.headers.get("X-CSRF-Token"), session.csrf):
            return problem(403, "wrong token")
    return await handler(request)


@web.middleware
async def quiet_errors(request: web.Request, handler) -> web.StreamResponse:
    """An error report with its values could put wire text in the host's logs."""
    try:
        return await handler(request)
    except web.HTTPException as error:
        if error.status >= 400:
            return problem(error.status, "not possible")
        raise
    except (asyncio.CancelledError, ConnectionError):
        raise
    except TimeoutError:  # the visitor was too slow
        return problem(408, "too slow")
    except Exception as error:
        log.error("a request failed: %s", type(error).__name__)
        return problem(500, "something went wrong, try Reset")


def same(given: object, wanted: str) -> bool:
    return isinstance(given, str) and hmac.compare_digest(
        given.encode("utf-8", "replace"), wanted.encode("utf-8", "replace")
    )


# --- login ---


def login_page(request: web.Request, status: int = 200, message: str = "") -> web.Response:
    # The form's token has to match this cookie, which other sites can't read or set.
    token = request.cookies.get(LOGIN_COOKIE, "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        token = secrets.token_urlsafe(32)
    page = request.app[FILES]["login.html"].replace("{token}", html.escape(token))
    page = page.replace("{message}", html.escape(message))
    response = web.Response(text=page, content_type="text/html", status=status)
    set_cookie(response, LOGIN_COOKIE, token)
    return response


async def show_login(request: web.Request) -> web.Response:
    if request[SESSION] is not None:
        raise web.HTTPSeeOther("/")
    return login_page(request)


async def log_in(request: web.Request) -> web.Response:
    if request.content_type != "application/x-www-form-urlencoded":
        return problem(415, "use the form")
    async with asyncio.timeout(BODY_SECONDS):
        try:
            form = await request.post()
        except (LookupError, ValueError):  # an unknown or wrong text encoding
            return problem(400, "use the form")
    if not same(form.get("token"), request.cookies.get(LOGIN_COOKIE) or secrets.token_hex()):
        return login_page(request, 403, "That page was too old. Please try again.")

    address = request.remote
    if request.app[SETTINGS].trust_proxy:
        address = request.headers.get("X-Real-IP", address)
    gate = request.app[GATE]
    if wait := gate.may_try(address):
        response = login_page(request, 429, f"Too many attempts. Wait {wait} seconds.")
        response.headers["Retry-After"] = str(wait)
        return response
    user, password = str(form.get("user", "")), str(form.get("password", ""))
    if not await gate.check(user, password):
        return login_page(request, 401, "The name or the password is wrong.")

    sessions = request.app[SESSIONS]
    sessions.end(request[TOKEN])
    response = web.HTTPSeeOther("/")
    set_cookie(response, SESSION_COOKIE, sessions.start())
    response.del_cookie(LOGIN_COOKIE, path="/", secure=True, httponly=True, samesite="Strict")
    raise response


async def log_out(request: web.Request) -> web.Response:
    request.app[SESSIONS].end(request[TOKEN])
    response = web.json_response({"ok": True})
    response.del_cookie(SESSION_COOKIE, path="/", secure=True, httponly=True, samesite="Strict")
    return response


# --- the lab ---


async def show_lab(request: web.Request) -> web.Response:
    page = request.app[FILES]["lab.html"].replace("{csrf}", html.escape(request[SESSION].csrf))
    return web.Response(text=page, content_type="text/html")


def show_file(name: str, content_type: str):
    async def show(request: web.Request) -> web.Response:
        return web.Response(text=request.app[FILES][name], content_type=content_type)

    return show


async def events(request: web.Request) -> web.StreamResponse:
    lab, sessions, session = request.app[LAB], request.app[SESSIONS], request[SESSION]
    response = web.StreamResponse(headers={"Content-Type": "text/event-stream; charset=utf-8"})
    await response.prepare(request)

    async def send(message: dict) -> None:
        # A visitor who stops reading must not keep a stream open for ever.
        async with asyncio.timeout(WRITE_SECONDS):
            await response.write(b"data: " + json.dumps(message).encode("ascii") + b"\n\n")

    news = lab.listen()
    if session.stream is not None:
        session.stream.set()
    session.stream = news  # one stream for each session: the newest one
    run, last = None, 0
    try:
        while True:
            if sessions.get(request[TOKEN], touch=False) is not session:
                await send({"over": "session"})
                break
            if session.stream is not news:
                await send({"over": "moved"})
                break
            if news.is_set():
                news.clear()
                fresh = run != lab.run
                run = lab.run
                last, new = lab.events_after(0 if fresh else last)
                await send({"state": lab.state, "fresh": fresh, "events": new})
            else:
                await send({})  # finds out whether anyone is still there
            try:
                async with asyncio.timeout(STREAM_CHECK_SECONDS):
                    await news.wait()
            except TimeoutError:
                pass
    except (TimeoutError, ConnectionError):
        if request.transport is not None:
            request.transport.abort()
    finally:
        lab.stop_listening(news)
        if session.stream is news:
            session.stream = None
    return response


async def read_command(request: web.Request, *names: str) -> dict:
    """The JSON of a command, which has exactly these texts in it and nothing else."""
    if request.content_type != "application/json":
        raise web.HTTPUnsupportedMediaType
    async with asyncio.timeout(BODY_SECONDS):
        body = await request.read()
    try:
        command = json.loads(body)
    except (ValueError, RecursionError):
        raise web.HTTPBadRequest from None
    if (
        not isinstance(command, dict)
        or set(command) != set(names)
        or not all(isinstance(value, str) for value in command.values())
    ):
        raise web.HTTPBadRequest
    return command


def allowed(request: web.Request, *limits: web.AppKey) -> web.Response | None:
    for limit in limits:
        if not request.app[limit].take():
            wait = str(request.app[limit].wait)
            return problem(429, f"Too fast. Wait {wait} seconds.", {"Retry-After": wait})
    return None


async def set_mode(request: web.Request) -> web.Response:
    if slow_down := allowed(request, COMMANDS, STARTS):
        return slow_down
    command = await read_command(request, "mode")
    if command["mode"] not in MODES:
        return problem(400, "unknown mode")
    try:
        await request.app[LAB].start(command["mode"])
    except NotRunning:
        return problem(503, "The lab is stopping.")
    return web.json_response({"ok": True})


async def reset(request: web.Request) -> web.Response:
    if slow_down := allowed(request, COMMANDS, STARTS):
        return slow_down
    await read_command(request)
    await request.app[LAB].reset()
    return web.json_response({"ok": True})


async def play_script(request: web.Request) -> web.Response:
    if slow_down := allowed(request, COMMANDS):
        return slow_down
    await read_command(request)
    try:
        request.app[LAB].play_script()
    except StillPlaying:
        return problem(409, "The messages are still being played.")
    except NotRunning:
        return problem(409, "Pick a mode first.")
    return web.json_response({"ok": True})


async def say(request: web.Request) -> web.Response:
    if slow_down := allowed(request, COMMANDS):
        return slow_down
    command = await read_command(request, "who", "text")
    if command["who"] not in PEOPLE:
        return problem(400, "only Alice and Bob are here")
    try:
        await request.app[LAB].say(command["who"], command["text"])
    except ValueError:
        return problem(400, f"Write 1 to {MOST_LETTERS} characters.")
    except NotRunning:
        return problem(409, "Pick a mode first.")
    return web.json_response({"ok": True})


# --- the service ---


def create_app(settings: Settings, lab: Lab | None = None) -> web.Application:
    app = web.Application(middlewares=[quiet_errors, guard], client_max_size=MOST_BODY)
    app[SETTINGS] = settings
    app[LAB] = lab or Lab()
    app[SESSIONS] = Sessions()
    app[GATE] = LoginGate(settings.user, settings.password)
    app[COMMANDS] = Allowance(burst=20, per_second=1)
    app[STARTS] = Allowance(burst=8, per_second=1 / 5)
    # Read once. No request can name a file.
    app[FILES] = {path.name: path.read_text("utf-8") for path in PAGE.iterdir()}

    headers = security_headers(settings.secure)

    async def add_headers(request, response) -> None:
        response.headers.update(headers)

    async def shut_down(app) -> None:
        app[SESSIONS].end_all()  # also closes their event streams
        await app[LAB].close()

    app.on_response_prepare.append(add_headers)
    app.on_shutdown.append(shut_down)
    app.add_routes(
        [
            web.get("/login", show_login),
            web.post("/login", log_in),
            web.get("/style.css", show_file("style.css", "text/css"), allow_head=False),
            web.get("/", show_lab),
            web.get("/lab.js", show_file("lab.js", "text/javascript"), allow_head=False),
            web.get("/events", events, allow_head=False),
            web.post("/mode", set_mode),
            web.post("/reset", reset),
            web.post("/script", play_script),
            web.post("/say", say),
            web.post("/logout", log_out),
        ]
    )
    return app
