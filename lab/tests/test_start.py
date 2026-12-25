"""The lab refuses to start without valid credentials, and never prints them."""

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from attack_lab.password import MIN_LENGTH, PasswordHash
from attack_lab.settings import BadSettings, read_settings

from .conftest import ENV, HASH, PASSWORD, USER

LAB = Path(__file__).resolve().parent.parent


@pytest.mark.parametrize(
    "change",
    [
        {"LAB_ADMIN_USER": None},
        {"LAB_ADMIN_USER": ""},
        {"LAB_ADMIN_USER": " name"},
        {"LAB_ADMIN_USER": "a\nb"},
        {"LAB_ADMIN_USER": "a" * 65},
        {"LAB_ADMIN_PASSWORD_HASH": None},
        {"LAB_ADMIN_PASSWORD_HASH": ""},
        {"LAB_ADMIN_PASSWORD_HASH": PASSWORD},
        {"LAB_ADMIN_PASSWORD_HASH": HASH[:-1]},
        {"LAB_ADMIN_PASSWORD_HASH": HASH + "\n"},
        {"LAB_ADMIN_PASSWORD_HASH": HASH.replace(":32768:", ":1024:")},
        {"PORT": "0"},
        {"PORT": "99999"},
        {"PORT": "80x"},
        {"PUBLIC_ORIGIN": "https://lab.example/"},
        {"PUBLIC_ORIGIN": "lab.example"},
        {"TRUST_PROXY": "yes"},
        {"HOST": "0.0.0.0"},
        {"PUBLIC_ORIGIN": "http://lab.example", "TRUST_PROXY": "1"},
        {"PUBLIC_ORIGIN": "https://lab.example"},
        {"PUBLIC_ORIGIN": "https://localhost.example"},
        {"HOST": "0.0.0.0", "PUBLIC_ORIGIN": "http://lab.example", "TRUST_PROXY": "1"},
        {"HOST": "0.0.0.0", "PUBLIC_ORIGIN": "https://lab.example"},
    ],
)
def test_bad_settings_are_refused(change):
    env = {name: value for name, value in (ENV | change).items() if value is not None}
    with pytest.raises(BadSettings) as error:
        read_settings(env)
    assert PASSWORD not in str(error.value)
    assert HASH[:-1] not in str(error.value)


def test_good_settings():
    settings = read_settings(ENV)
    assert (settings.user, settings.host, settings.port) == (USER, "127.0.0.1", 8091)
    assert HASH not in repr(settings)
    hosted = {"HOST": "0.0.0.0", "PUBLIC_ORIGIN": "https://lab.example", "TRUST_PROXY": "1"}
    assert read_settings(ENV | hosted).host_header == "lab.example"


@pytest.mark.parametrize("missing", ["LAB_ADMIN_USER", "LAB_ADMIN_PASSWORD_HASH"])
def test_the_real_program_stops_without_credentials(missing):
    env = {k: v for k, v in (os.environ | ENV | {"PORT": "8094"}).items() if k != missing}
    result = subprocess.run(
        [sys.executable, "-m", "attack_lab"], cwd=LAB, env=env, capture_output=True, timeout=30
    )
    assert result.returncode == 1
    assert missing.encode() in result.stderr
    assert HASH.encode() not in result.stdout + result.stderr


def run_program(code_or_module, cwd=LAB):
    return subprocess.run(
        [sys.executable, *code_or_module], cwd=cwd, env=os.environ | ENV | {"PORT": "8094"},
        capture_output=True, text=True, timeout=30,
    )  # fmt: skip


def test_the_real_program_refuses_changed_course_code(tmp_path):
    for part in ("attack_lab", "course"):
        shutil.copytree(LAB / part, tmp_path / part)
    with (tmp_path / "course" / "e2ee_chat" / "server.py").open("a") as file:
        file.write("#")
    result = run_program(["-m", "attack_lab"], tmp_path)
    assert result.returncode == 1
    assert "pinned version" in result.stderr


def test_the_real_program_limits_its_memory():
    if sys.platform == "darwin":
        pytest.skip("macOS has no such limit")
    code = """
import attack_lab.__main__ as program
async def serve(settings):
    try:
        bytearray(600 * 2**20)
        print("no limit")
    except MemoryError:
        print("refused")
program.serve = serve
program.main()
"""
    assert run_program(["-c", code]).stdout.split() == ["refused"]


def test_password_hash():
    made = PasswordHash.make(PASSWORD)
    assert PASSWORD not in str(made)
    assert str(made) != str(PasswordHash.make(PASSWORD))  # salted
    assert PasswordHash.parse(str(made)).matches(PASSWORD)
    assert not PasswordHash.parse(str(made)).matches(PASSWORD + "x")
    with pytest.raises(ValueError):
        PasswordHash.make("x" * (MIN_LENGTH - 1))


def run_password_script(monkeypatch, capsys, *typed):
    from attack_lab import password

    answers = iter(typed)
    monkeypatch.setattr(password.getpass, "getpass", lambda _: next(answers))
    return password.main(), capsys.readouterr()


def test_password_script_prints_only_the_hash(monkeypatch, capsys):
    code, printed = run_password_script(monkeypatch, capsys, PASSWORD, PASSWORD)
    assert code == 0
    assert re.fullmatch(r"scrypt:\S+\n", printed.out)
    assert PasswordHash.parse(printed.out.strip()).matches(PASSWORD)
    assert PASSWORD not in printed.out + printed.err


@pytest.mark.parametrize("typed", [("short", "short"), (PASSWORD, PASSWORD + "x")])
def test_password_script_refuses(monkeypatch, capsys, typed):
    code, printed = run_password_script(monkeypatch, capsys, *typed)
    assert code == 1
    assert printed.out == ""


def test_memory_limit_holds_for_the_lab_and_what_it_starts():
    if sys.platform == "darwin":
        pytest.skip("macOS has no such limit")
    big = (
        "\ntry:\n  bytearray(400 * 2**20)\n  print('no limit')\n"
        "except MemoryError:\n  print('refused')\n"
    )
    code = (
        "import subprocess, sys\nfrom attack_lab.memory import limit_memory\n"
        f"assert limit_memory(250 * 2**20)\n{big}\nsys.stdout.flush()\n"
        f"subprocess.run([sys.executable, '-c', {big!r}])"
    )
    result = subprocess.run(
        [sys.executable, "-c", code], cwd=LAB, capture_output=True, text=True, timeout=30
    )
    assert result.stdout.split() == ["refused", "refused"], result.stderr
