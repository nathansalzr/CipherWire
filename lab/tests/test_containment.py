"""Every row of the containment table in the plan, and no way to the relay."""

import ast
import asyncio
import json
import logging
import os
import re
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest

from attack_lab import runs, web
from attack_lab.runs import (
    MOST_EVENTS,
    Lab,
    Limits,
    check_event,
    child_environment,
    clean,
    course_is_intact,
)

from .conftest import ENV, FAST, HASH, ORIGIN, USER, Visitor, running_lab

LAB = Path(__file__).resolve().parent.parent
REPO = LAB.parent


async def ready(lab, mode="plain"):
    await lab.start(mode)
    async with asyncio.timeout(20):
        await lab._ready.wait()
    return lab


def temporary(folder) -> dict[str, str]:
    """A killed service leaves its last folder behind. Here that is in the test's own folder."""
    return dict.fromkeys(("TMPDIR", "TEMP", "TMP"), str(folder))


def has_ipv6() -> bool:
    try:
        with socket.socket(socket.AF_INET6) as sock:
            sock.bind(("::1", 0))
    except OSError:
        return False
    return True


def alive(pid: int) -> bool:
    if os.name == "nt":
        out = subprocess.run(
            ["tasklist", "/FI", f"PID eq {pid}", "/NH", "/FO", "CSV"],
            capture_output=True,
            text=True,
        ).stdout
        return f'"{pid}"' in out
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def listeners(pid: int) -> set[str]:
    """The addresses a process listens on, as the operating system sees it."""
    if os.name == "nt":
        out = subprocess.run(["netstat", "-ano"], capture_output=True, text=True).stdout
        rows = [line.split() for line in out.splitlines()]
        return {r[1] for r in rows if len(r) == 5 and r[0] == "TCP" and r[4] == str(pid)
                and r[2].endswith(":0")}  # fmt: skip
    if sys.platform == "linux":
        sockets = set()
        for fd in Path(f"/proc/{pid}/fd").iterdir():
            try:
                sockets.add(os.readlink(fd))
            except OSError:
                continue
        found = set()
        for table in ("tcp", "tcp6"):
            for row in Path(f"/proc/{pid}/net/{table}").read_text().splitlines()[1:]:
                cells = row.split()
                if cells[3] == "0A" and f"socket:[{cells[9]}]" in sockets:
                    address, port = cells[1].split(":")
                    known = {
                        "0100007F": "127.0.0.1",
                        "00000000": "0.0.0.0",
                        "00000000000000000000000001000000": "[::1]",
                    }
                    found.add(f"{known.get(address, address)}:{int(port, 16)}")
        return found
    out = subprocess.run(
        ["lsof", "-nP", "-a", "-p", str(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"],
        capture_output=True, text=True,
    ).stdout  # fmt: skip
    return {line[1:] for line in out.splitlines() if line.startswith("n")}


# --- only the login page is public, and nothing from outside reaches the course code ---


async def test_port_scan_of_the_real_service_shows_one_port(tmp_path):
    env = os.environ | ENV | {"PORT": "8093", "PUBLIC_ORIGIN": ORIGIN} | temporary(tmp_path)
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "attack_lab", cwd=LAB, env=env,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )  # fmt: skip
    try:
        async with asyncio.timeout(20):
            assert b"running" in await process.stdout.readline()
        import aiohttp

        async with aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar()) as http:
            visitor = await Visitor(http, "http://127.0.0.1:8093").log_in()
            async with visitor.stream() as stream:
                await visitor.order("/mode", {"mode": "swap-checked"})
                await stream.until(lambda s: s.state["status"] == "running")
                family = family_of(process.pid)
                after = {a for pid in family for a in listeners(pid)}
        assert len(family) >= 2, "the course code was not found"
        # One port, on both addresses of this computer and on no other.
        assert after - {"[::1]:8093"} == {"127.0.0.1:8093"}
        assert ("[::1]:8093" in after) == has_ipv6()
    finally:
        process.kill()
        out, err = await process.communicate()
    # Nothing about visitors, messages or credentials in the host's log.
    assert out + err == b""


def family_of(pid: int) -> set[int]:
    """A process and everything it started."""
    if os.name == "nt":
        script = 'Get-CimInstance Win32_Process | % { "$($_.ParentProcessId) $($_.ProcessId)" }'
        command = ["powershell", "-NoProfile", "-Command", script]
    else:
        command = ["ps", "-A", "-o", "ppid=,pid="]
    out = subprocess.run(command, capture_output=True, text=True).stdout
    pairs = [tuple(map(int, line.split())) for line in out.splitlines() if line.strip()]
    family = {pid}
    while more := {child for parent, child in pairs if parent in family} - family:
        family |= more
    return family


async def test_the_web_client_of_the_course_is_not_there():
    assert not list((LAB / "course").rglob("webclient*"))
    async with running_lab() as visitor:
        await ready(visitor.lab)
        assert listeners(visitor.lab.pid) == set()


def test_the_course_code_is_the_pinned_commit():
    assert course_is_intact()
    for path in (LAB / "course" / "e2ee_chat").glob("*.py"):
        result = subprocess.run(
            ["git", "show", f"6b2a464:e2ee_chat/{path.name}"], cwd=REPO, capture_output=True
        )
        if result.returncode:
            pytest.skip("the pinned commit is not in this copy of the repository")
        assert path.read_bytes().replace(b"\r\n", b"\n") == result.stdout.replace(b"\r\n", b"\n")


def test_changed_course_code_is_noticed(tmp_path, monkeypatch):
    shutil.copytree(runs.COURSE, tmp_path / "course")
    monkeypatch.setattr(runs, "COURSE", tmp_path / "course")
    assert course_is_intact()
    (tmp_path / "course" / "e2ee_chat" / "extra.py").write_text("")
    assert not course_is_intact()
    (tmp_path / "course" / "e2ee_chat" / "extra.py").unlink()
    with (tmp_path / "course" / "e2ee_chat" / "mitm.py").open("a") as file:
        file.write("#")
    assert not course_is_intact()


# --- names are fixed, commands are checked ---


async def test_commands_take_nothing_but_mode_person_and_text():
    async with running_lab() as visitor:
        await visitor.log_in()
        for limit in (web.COMMANDS, web.STARTS):  # not what this test is about
            visitor.app[limit].burst = visitor.app[limit].left = 1000
        bad = [
            ("/mode", {}),
            ("/mode", {"mode": "log"}),
            ("/mode", {"mode": "../plain"}),
            ("/mode", {"mode": ["plain"]}),
            ("/mode", {"mode": "plain", "host": "192.0.2.1"}),
            ("/mode", {"mode": "plain", "port": "8080"}),
            ("/reset", {"path": "/"}),
            ("/say", {"who": "mallory", "text": "x"}),
            ("/say", {"who": "alice", "text": "x", "to": "bob"}),
            ("/say", {"who": "alice", "text": 5}),
        ]
        for path, command in bad:
            assert (await visitor.order(path, command)).status == 400, command
        for body in ("", "[]", "{", "[" * 5000, "null"):
            json_type = {"Content-Type": "application/json"}
            answer = await visitor.ask("POST", "/mode", data=body, headers=json_type)
            assert answer.status == 400, body[:9]
        assert (await visitor.ask("POST", "/mode", data={"mode": "plain"})).status == 415
        assert visitor.lab.run == 0


async def test_the_length_of_a_line_is_bounded():
    async with running_lab() as visitor:
        await visitor.log_in()
        await ready(visitor.lab)
        for text, status in [("", 400), ("  ", 400), ("🙂" * 500, 200), ("x" * 501, 400)]:
            answer = await visitor.order("/say", {"who": "alice", "text": text})
            assert answer.status == status, text[:3]
        assert (await visitor.order("/say", {"who": "alice", "text": "x" * 9000})).status == 413


async def test_commands_are_slowed():
    async with running_lab() as visitor:
        await visitor.log_in()
        answers = [await visitor.order("/script") for _ in range(24)]
        assert [a.status for a in answers].count(429) >= 2
        assert int(answers[-1].headers["Retry-After"]) >= 1


async def test_starting_runs_is_slowed_more():
    async with running_lab() as visitor:
        await visitor.log_in()
        assert 429 in [(await visitor.order("/reset")).status for _ in range(10)]


# --- a run cannot hang the lab ---


async def test_a_new_mode_or_reset_leaves_nothing_of_the_old_run():
    lab = Lab(FAST)
    try:
        await ready(lab)
        first, folder = lab.pid, Path(lab._folder)
        assert (folder / "intercepted.log").exists()
        await ready(lab, "encrypted")
        assert not alive(first)
        assert not folder.exists()
        second, folder = lab.pid, Path(lab._folder)
        assert (folder / "keys" / "alice.key").exists()
        assert second != first
        await lab.reset()
        assert not alive(second)
        assert not folder.exists()
        assert lab.state["status"] == "idle"
        assert lab.events_after(0)[1] == []
    finally:
        await lab.close()


async def test_many_changes_at_once_leave_one_run():
    lab = Lab(FAST)
    try:
        await asyncio.gather(*(lab.start(mode) for mode in ("plain", "tamper", "swap", "plain")))
        async with asyncio.timeout(20):
            await lab._ready.wait()
        assert lab.run == 4
        assert lab.status == "running"
        assert len(lab._tasks) == 2
    finally:
        await lab.close()


async def test_a_file_that_is_held_open_does_not_stop_the_lab(monkeypatch):
    lab, really = Lab(FAST), runs.remove_folder
    try:
        await ready(lab)
        held = Path(lab._folder)
        monkeypatch.setattr(runs, "remove_folder", lambda folder, tries: False)
        await lab.reset()
        assert lab.status == "idle"
        assert held.exists()
        monkeypatch.setattr(runs, "remove_folder", really)
        await ready(lab)  # the next change removes it after all
        assert not held.exists()
    finally:
        await lab.close()


async def test_nothing_starts_after_the_lab_stopped():
    lab = Lab(FAST)
    await ready(lab)
    late = [asyncio.create_task(lab.close()), asyncio.create_task(lab.start("plain"))]
    _, start = await asyncio.gather(*late, return_exceptions=True)
    assert isinstance(start, runs.NotRunning)
    assert lab._process is None and lab._folder is None


async def test_a_run_that_cannot_start_says_so(monkeypatch):
    async def refuse(*_, **__):
        raise OSError

    lab = Lab(FAST)
    try:
        with monkeypatch.context() as patch:
            patch.setattr(asyncio, "create_subprocess_exec", refuse)
            await lab.start("plain")
        assert (lab.status, lab.why) == ("ended", "crashed")
        await ready(lab)
    finally:
        await lab.close()


async def test_no_command_gets_in_while_a_run_ends(monkeypatch):
    lab, answers = Lab(FAST), []

    def try_now(folder, tries):
        for command in (lab.play_script,):
            try:
                command()
                answers.append("accepted")
            except runs.NotRunning:
                answers.append("refused")
        return really(folder, tries)

    really = runs.remove_folder
    try:
        await ready(lab)
        await lab._script
        monkeypatch.setattr(runs, "remove_folder", try_now)
        await lab.reset()
        assert answers == ["refused"]
    finally:
        await lab.close()


async def until_ended(lab):
    async with asyncio.timeout(15):
        while lab.status != "ended":
            await asyncio.sleep(0.05)


HANGS = {
    "never starts": ("import time; time.sleep(60)", Limits(start=1), "hung"),
    "stops answering": (
        "import sys, time; print('{\"ready\": true}', flush=True); time.sleep(60)",
        Limits(ping=0.1, silence=1),
        "hung",
    ),
    "crashes": ("raise SystemExit(3)", Limits(), "crashed"),
    "talks nonsense": (
        "print('hello', flush=True); import time; time.sleep(60)",
        Limits(),
        "crashed",
    ),
    "never ends a line": (
        "import sys\nwhile True: sys.stdout.write('x' * 1000)",
        Limits(),
        "crashed",
    ),
    "invents events": (
        'print(\'{"event": {"at": "mallory"}}\', flush=True); import time; time.sleep(60)',
        Limits(),
        "crashed",
    ),
}


@pytest.mark.parametrize("name", HANGS)
async def test_a_broken_run_is_ended_and_a_reset_recovers(name, tmp_path):
    code, limits, why = HANGS[name]
    child = tmp_path / "child.py"
    child.write_text(code)
    lab = Lab(limits, child=child)
    try:
        await lab.start("plain")
        process = lab._process
        await until_ended(lab)
        assert lab.why == why
        async with asyncio.timeout(5):
            await process.wait()
        lab._child, lab.limits = runs.CHILD, FAST
        await ready(lab)
        assert lab.status == "running"
    finally:
        await lab.close()


async def test_a_run_has_a_time_limit():
    lab = Lab(Limits(run=1, ping=0.2))
    try:
        await ready(lab)
        pid = lab.pid
        await until_ended(lab)
        assert lab.why == "time"
        await asyncio.sleep(0.5)
        assert not alive(pid)
    finally:
        await lab.close()


async def test_a_killed_run_recovers():
    async with running_lab() as visitor:
        await visitor.log_in()
        await ready(visitor.lab)
        os.kill(visitor.lab.pid, 9)
        await until_ended(visitor.lab)
        assert (await visitor.order("/say", {"who": "bob", "text": "x"})).status == 409
        assert (await visitor.order("/mode", {"mode": "plain"})).status == 200
        await ready(visitor.lab)


# --- output is untrusted ---


def test_wire_text_is_cleaned():
    assert clean("a\x1b[2J\x00\r\n\u202eb\ud800") == "a\ufffd[2J" + "\ufffd" * 4 + "b\ufffd"
    assert len(clean("x" * 100_000)) == runs.MOST_TEXT


@pytest.mark.parametrize(
    "event",
    [
        None,
        "text",
        {"at": "alice"},
        {"at": "mallory", "kind": "sent"},
        {"at": "alice", "kind": "read"},
        {"at": "wire", "kind": "<b>"},
        {"at": ["wire"], "kind": "read"},
    ],
)
def test_unknown_events_are_refused(event):
    with pytest.raises((ValueError, TypeError)):
        check_event(event)


def test_events_carry_only_known_fields():
    event = check_event({"at": "wire", "kind": "read", "text": 5, "sender": "x", "html": "<b>"})
    assert event == {"at": "wire", "kind": "read", "text": "5"}


async def test_the_alarm_is_remembered_when_its_event_is_gone(tmp_path):
    child = tmp_path / "child.py"
    child.write_text(
        "import json, time\nfor kind in ['alarm'] + ['blocked'] * 600:\n"
        "  print(json.dumps({'event': {'at': 'bob', 'kind': kind}}))\n"
        "print('{\"ready\": true}', flush=True)\ntime.sleep(60)"
    )
    lab = Lab(Limits(), child=child)
    try:
        await ready(lab)
        assert "alarm" not in {event["kind"] for event in lab.events_after(0)[1]}
        assert lab.state["alarm"]
        await lab.reset()
        assert not lab.state["alarm"]
    finally:
        await lab.close()


async def test_only_the_last_500_events_are_kept(tmp_path):
    child = tmp_path / "child.py"
    child.write_text(
        "import json, time\nfor n in range(700):\n"
        "  print(json.dumps({'event': {'at': 'wire', 'kind': 'plain', 'text': n}}))\n"
        "print('{\"ready\": true}', flush=True)\ntime.sleep(60)"
    )
    lab = Lab(Limits(), child=child)
    try:
        await ready(lab)
        last, events = lab.events_after(0)
        assert (last, len(events)) == (700, MOST_EVENTS)
        assert events[-1]["text"] == "699"
    finally:
        await lab.close()


def test_the_page_never_turns_text_into_html():
    script = (LAB / "attack_lab" / "page" / "lab.js").read_text("utf-8")
    assert not re.search(
        r"innerHTML|outerHTML|insertAdjacent|document\.write|eval|Function\(", script
    )


async def test_errors_reach_the_log_without_their_text(caplog):
    async with running_lab() as visitor:
        await visitor.log_in()

        async def broken():
            raise RuntimeError("secret wire text")

        visitor.lab.reset = broken
        with caplog.at_level(logging.DEBUG):
            answer = await visitor.order("/reset")
        assert answer.status == 500
        assert "secret" not in answer.text + caplog.text
        assert "RuntimeError" in caplog.text


# --- no route to the relay ---


def imports(path: Path) -> set[str]:
    found = set()
    for node in ast.walk(ast.parse(path.read_text("utf-8"))):
        if isinstance(node, ast.Import):
            found |= {name.name for name in node.names}
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0, "write imports in full, so this test can see them"
            found.add(node.module)
    return found


def test_the_lab_imports_nothing_from_the_chat_app_and_cannot_dial_out():
    files = list((LAB / "attack_lab").rglob("*.py"))
    assert len(files) > 5
    for path in files:
        for name in imports(path):
            root = name.split(".")[0]
            course = path.name == "course_run.py" and root == "e2ee_chat"
            assert root in sys.stdlib_module_names | {"aiohttp", "attack_lab"} or course, name
            # Ways to open a connection. Sockets are only in the fenced child and in the file
            # that opens the lab's own port.
            assert root not in {"urllib", "http", "ftplib", "smtplib"} or name == "urllib.parse"
            assert root != "socket" or path.name in ("course_run.py", "listening.py")
        text = path.read_text("utf-8")
        assert not re.search(
            r"ClientSession|open_connection|create_connection|\.connect\(\(|importlib", text
        )


def test_no_setting_or_text_names_the_relay():
    for path in (LAB / "attack_lab").rglob("*"):
        if path.suffix not in (".py", ".js", ".html"):
            continue
        text = path.read_text("utf-8")
        assert not re.search(r"RELAY|WebSocket|wss?://|\b(8080|24743)\b|room", text), path.name
    names = set(re.findall(r'env\.get\("(\w+)"', (LAB / "attack_lab/settings.py").read_text()))
    assert names == {
        "LAB_ADMIN_USER", "LAB_ADMIN_PASSWORD_HASH", "HOST", "PORT", "PUBLIC_ORIGIN", "TRUST_PROXY",
    }  # fmt: skip


def test_the_chat_app_uses_nothing_from_the_lab():
    app = REPO / "web"
    if not app.exists():
        pytest.skip("the chat app is not in this copy")
    files = [
        path
        for path in [*app.glob("*.js*"), *app.glob("*.html")]
        + [p for part in ("relay", "client", "shared") for p in (app / part).rglob("*")]
        if path.suffix in (".js", ".json", ".html")
    ]
    assert len(files) > 10
    for path in files:
        assert not re.search(r"attack_lab|[./]lab/", path.read_text("utf-8")), path


def in_the_fence(code: str, folder, *loaded) -> str:
    """Runs code behind the same fence as the course code. The modules in loaded are there
    already, so that the call itself is judged and not only its import."""
    program = (
        f"import sys, socket, os\nsys.path.insert(0, {str(LAB)!r})\n"
        + "".join(f"import {name}\n" for name in loaded)
        + "from attack_lab.course_run import fence\nports = set()\nfence(os.getcwd(), ports)\n"
        f"try:\n  {code}\n  print('done')\nexcept PermissionError as e:\n  print(e)\n"
    )
    result = subprocess.run(
        [sys.executable, "-I", "-B", "-c", program], cwd=folder, capture_output=True, text=True,
        timeout=30,
    )  # fmt: skip
    assert result.stdout, result.stderr
    # The words matter: the system itself can refuse something too, and that proves nothing.
    return "refused" if "the lab does not allow" in result.stdout else result.stdout.strip()


REFUSED = [
    ("socket.create_connection(('192.0.2.1', 443), timeout=1)",),
    ("socket.create_connection(('example.com', 443), timeout=1)",),
    ("socket.socket().connect_ex(('192.0.2.1', 443))",),
    ("socket.socket(socket.AF_INET6).connect(('::1', 9))",),
    ("socket.socket().bind(('0.0.0.0', 0))",),
    ("socket.socket().bind(('', 0))",),
    ("socket.socket(type=socket.SOCK_DGRAM).sendto(b'x', ('192.0.2.1', 53))",),
    ("subprocess.run([sys.executable, '-V'])", "subprocess"),
    ("os.system('echo x')",),
    ("open('../outside.txt', 'w')",),
    ("open('../outside.txt', 'x')",),
    ("open('../there.txt').read()",),
    ("os.open('../outside.txt', os.O_RDWR | os.O_CREAT)",),
    ("os.mkdir('../outside.txt')",),
    ("os.remove('../there.txt')",),
    ("os.truncate('../there.txt', 0)",),
    ("open('mine.txt', 'w').close(); os.replace('mine.txt', '../outside.txt')",),
    ("os.replace('../there.txt', 'mine.txt')",),
    ("os.link('../there.txt', 'mine.txt')",),
    ("os.chmod('../there.txt', 0o777)",),
    ("open('mine.txt', 'w').close(); shutil.copy2('mine.txt', '../outside.txt')", "shutil"),
    ("open('mine.txt', 'w').close(); shutil.copyfile('mine.txt', '../outside.txt')", "shutil"),
    ("sqlite3.connect('../outside.txt')", "sqlite3"),
    ("import sqlite3",),
    ("import ctypes",),
    ("ctypes.CDLL('x')", "ctypes"),
]
if os.name == "nt":
    KEY = r"r'Software\attack-lab-test'"
    REFUSED += [
        ("import _overlapped",),
        ("_winapi.CreateProcess(None, 'x', None, None, 0, 0, None, None, None)", "_winapi"),
        (f"winreg.CreateKey(winreg.HKEY_CURRENT_USER, {KEY})", "winreg"),
        ("winreg.SetValueEx(winreg.HKEY_CURRENT_USER, 'attack-lab-test', 0, 1, 'x')", "winreg"),
        (f"winreg.DeleteKey(winreg.HKEY_CURRENT_USER, {KEY})", "winreg"),
    ]


@pytest.mark.parametrize("case", REFUSED, ids=lambda case: case[0])
def test_the_fence_refuses(case, tmp_path):
    home = tmp_path / "run"
    home.mkdir()
    (tmp_path / "there.txt").write_text("unchanged")
    assert in_the_fence(case[0], home, *case[1:]) == "refused"
    assert (tmp_path / "there.txt").read_text() == "unchanged"
    assert not (tmp_path / "outside.txt").exists()


def test_the_fence_refuses_to_end_another_program(tmp_path):
    other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        assert in_the_fence(f"os.kill({other.pid}, 15)", tmp_path) == "refused"
        assert other.poll() is None
    finally:
        other.kill()
        other.wait()


def test_the_fence_allows_what_the_course_needs(tmp_path):
    ok = "s = socket.create_server(('127.0.0.1', 0)); p = s.getsockname()[1]; ports.add(p); "
    ok += "socket.create_connection(('127.0.0.1', p)).close(); open('x.txt', 'w').close()"
    assert in_the_fence(ok, tmp_path, "encodings.idna") == "done"


def test_the_fence_stops_a_chat_on_this_same_computer(tmp_path):
    """A relay on another local port is out of reach too."""
    with socket.create_server(("127.0.0.1", 0)) as relay:
        port = relay.getsockname()[1]
        code = f"socket.create_connection(('127.0.0.1', {port}), timeout=1)"
        assert in_the_fence(code, tmp_path) == "refused"
        relay.settimeout(0.2)
        with pytest.raises(TimeoutError):
            relay.accept()


async def test_the_real_course_code_runs_behind_the_fence(tmp_path):
    """The course code of this run is changed: it tries to reach a relay on this computer."""
    for part in ("attack_lab", "course"):
        shutil.copytree(LAB / part, tmp_path / part)
    lab = Lab(FAST, child=tmp_path / "attack_lab" / "course_run.py")
    with socket.create_server(("127.0.0.1", 0)) as relay, (
        tmp_path / "course" / "e2ee_chat" / "server.py"
    ).open("a") as file:  # fmt: skip
        file.write(f"""
class ChatServer(ChatServer):
    def start(self):
        try:
            socket.create_connection(("127.0.0.1", {relay.getsockname()[1]}), timeout=1)
            result = "connected"
        except PermissionError:
            result = "refused"
        with open("result.txt", "w") as file:
            file.write(result)
        super().start()
""")
        file.close()
        try:
            await ready(lab)
            assert (Path(lab._folder) / "result.txt").read_text() == "refused"
        finally:
            await lab.close()


async def test_a_real_run_gets_no_credentials_and_its_text_is_cleaned(tmp_path, monkeypatch):
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    child = tmp_path / "child.py"
    child.write_text(
        "import json, os, time\n"
        "for text in (json.dumps(dict(os.environ)), 'a\\x1b[2Jb'):\n"
        "  print(json.dumps({'event': {'at': 'wire', 'kind': 'plain', 'text': text}}))\n"
        "print('{\"ready\": true}', flush=True)\ntime.sleep(60)"
    )
    lab = Lab(Limits(), child=child)
    try:
        await ready(lab)
        environment, text = [event["text"] for event in lab.events_after(0)[1]][:2]
        assert "LAB_ADMIN" not in environment and HASH not in environment
        assert text == "a\ufffd[2Jb"
    finally:
        await lab.close()


async def test_a_typed_line_is_cleaned_before_the_course_code_gets_it(monkeypatch):
    lab, orders = Lab(), []

    async def take(order):
        orders.append(order)

    monkeypatch.setattr(lab, "_order", take)
    lab.status = "running"
    await lab.say("alice", "a\x1b\nb")
    assert orders == [{"who": "alice", "text": "a\ufffd\ufffdb"}]


def test_the_course_code_gets_no_credentials(monkeypatch):
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    given = child_environment()
    assert set(given) <= {"SYSTEMROOT", "LD_LIBRARY_PATH"}
    assert USER not in json.dumps(given) and HASH not in json.dumps(given)


async def test_the_course_code_ends_when_the_lab_is_killed(tmp_path):
    env = os.environ | ENV | {"PORT": "8092", "PUBLIC_ORIGIN": ORIGIN} | temporary(tmp_path)
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "attack_lab", cwd=LAB, env=env, stdout=asyncio.subprocess.PIPE
    )
    import aiohttp

    try:
        async with asyncio.timeout(20):
            await process.stdout.readline()
        async with aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar()) as http:
            visitor = await Visitor(http, "http://127.0.0.1:8092").log_in()
            async with visitor.stream() as stream:
                await visitor.order("/mode", {"mode": "plain"})
                await stream.until(lambda s: s.state["status"] == "running")
        family = family_of(process.pid)
        assert len(family) >= 2
    finally:
        process.kill()
        await process.wait()
    until = time.monotonic() + 8
    while any(alive(pid) for pid in family) and time.monotonic() < until:
        await asyncio.sleep(0.2)
    assert not [pid for pid in family if alive(pid)]
