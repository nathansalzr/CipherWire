"""All five modes, with the real course code."""

import pytest

from attack_lab.runs import SCRIPT

from .conftest import running_lab

TEXTS = [text for _, text in SCRIPT]


async def play(visitor, mode, enough):
    await visitor.log_in()
    async with visitor.stream() as stream:
        assert (await visitor.order("/mode", {"mode": mode})).status == 200
        await stream.until(lambda s: s.state["status"] == "running")
        await stream.until(lambda s: enough(s.events))
        assert stream.state["mode"] == mode
        assert stream.state["alarm"] == (mode == "swap-checked")
        return stream.events


def texts(events, at, *kinds):
    return [
        e["text"] for e in events if (e["at"] == "wire") == (at == "wire") and e["kind"] in kinds
    ]


def kinds(events, at="wire"):
    return {e["kind"] for e in events if (e["at"] == "wire") == (at == "wire")}


def count(kind, wanted=4):
    return lambda events: sum(e["kind"] == kind for e in events) >= wanted


async def test_plain_shows_every_message_on_the_wire():
    async with running_lab() as visitor:
        events = await play(visitor, "plain", count("received"))
        assert texts(events, "wire", "plain") == TEXTS
        assert texts(events, "people", "received") == TEXTS
        assert kinds(events) == {"plain"}


async def test_encrypted_shows_ciphertext_only():
    async with running_lab() as visitor:
        events = await play(visitor, "encrypted", count("received"))
        assert kinds(events) == {"key", "cipher"}
        wire = " ".join(e["text"] for e in events if e["at"] == "wire")
        assert not any(text in wire for text in TEXTS)
        assert len(set(texts(events, "wire", "cipher"))) == 4
        assert texts(events, "people", "received") == TEXTS
        assert {"secure", "same"} <= kinds(events, "people")


async def test_tamper_flips_one_bit_and_the_message_is_rejected():
    import base64

    async with running_lab() as visitor:
        events = await play(visitor, "tamper", count("rejected"))
        assert "received" not in kinds(events, "people")
        before, after = texts(events, "wire", "cipher"), texts(events, "wire", "tampered")
        assert len(before) == len(after) == 4
        for old, new in zip(before, after, strict=True):
            old, new = (int.from_bytes(base64.b64decode(x)) for x in (old, new))
            assert (old ^ new).bit_count() == 1


async def test_unchecked_key_swap_makes_messages_readable_again():
    async with running_lab() as visitor:
        events = await play(visitor, "swap", count("received"))
        assert texts(events, "wire", "read") == TEXTS
        assert texts(events, "people", "received") == TEXTS
        people = kinds(events, "people")
        assert "secure" in people  # both believe all is well
        assert not people & {"alarm", "different", "blocked"}
        assert "swapped" in kinds(events)


async def test_checked_key_swap_is_noticed_and_blocked():
    async with running_lab() as visitor:
        events = await play(visitor, "swap-checked", count("blocked"))
        for who in ("alice", "bob"):
            mine = [e["kind"] for e in events if e["at"] == who]
            assert {"pinned", "alarm", "different", "blocked"} <= set(mine)
            assert not {"received", "sent", "same"} & set(mine)
        numbers = {e["at"]: e for e in events if e["kind"] == "different"}
        assert numbers["alice"]["peer"] != numbers["bob"]["own"]
        # The attacker gave both sides one and the same key.
        assert numbers["alice"]["peer"] == numbers["bob"]["peer"]
        assert not kinds(events) & {"read", "plain", "cipher"}


@pytest.mark.parametrize("who", ["alice", "bob"])
async def test_a_typed_line_reaches_the_other_side(who):
    line = "Zażółć 🙂 <b>not HTML</b> 'quotes' \\ {csrf}"
    async with running_lab() as visitor:
        await visitor.log_in()
        async with visitor.stream() as stream:
            await visitor.order("/mode", {"mode": "encrypted"})
            await stream.until(lambda s: s.state["status"] == "running")
            assert (await visitor.order("/say", {"who": who, "text": line})).status == 200
            await stream.until(
                lambda s: any(e["kind"] == "received" and e["text"] == line for e in s.events)
            )
            got = next(e for e in stream.events if e["kind"] == "received" and e["text"] == line)
            assert got["at"] != who


async def test_the_script_can_be_played_again():
    async with running_lab() as visitor:
        await visitor.log_in()
        assert (await visitor.order("/script")).status == 409
        async with visitor.stream() as stream:
            await visitor.order("/mode", {"mode": "plain"})
            await stream.until(lambda s: count("received")(s.events))
            await visitor.lab._script
            assert (await visitor.order("/script")).status == 200
            await stream.until(lambda s: count("received", 8)(s.events))
