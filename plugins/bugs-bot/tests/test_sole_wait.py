"""One `wait` armed per session: an agent compacted in place cannot print a report twice."""

from __future__ import annotations

import json

from bugs_bot import cli
from bugs_bot.agent import WAIT_ALREADY_ARMED, WAIT_TIMED_OUT, sole_wait
from bugs_bot.store import Store

AGENT = "4f2a1c00-aaaa-4bbb-8ccc-0123456789ab"


def wait(env: dict[str, str], session: str | None) -> int:
    """Run ``wait`` as ``session`` would, its ceiling already reached."""
    return cli.main(["wait", "--timeout", "0"], env=env | ({"CLAUDE_CODE_SESSION_ID": session} if session else {}))


def test_a_second_wait_of_the_session_is_refused_while_the_first_is_armed(env, bound, capsys):
    with sole_wait(Store(bound), AGENT) as free:
        assert free
        assert wait(env, AGENT) == WAIT_ALREADY_ARMED

    assert "already armed" in capsys.readouterr().out
    assert wait(env, AGENT) == WAIT_TIMED_OUT
    assert not list((bound / "agent").glob("*.lock"))


def test_a_wait_left_by_another_session_never_stops_the_agents_own(env, bound):
    with sole_wait(Store(bound), "an-ended-session"):
        assert wait(env, AGENT) == WAIT_TIMED_OUT


def test_the_session_that_waits_is_recorded_as_the_agents_and_a_new_prompt_forgets_it(env, run, bound):
    assert run("agent-prompt", "--launcher", "Orch: demo [9a3971]") == 0
    record = json.loads((bound / "state.json").read_text())["agent"]

    wait(env, AGENT)

    assert json.loads((bound / "state.json").read_text())["agent"] == record | {"session": AGENT}
    assert run("agent-prompt", "--launcher", "Orch: demo [9a3971]") == 0
    assert "session" not in json.loads((bound / "state.json").read_text())["agent"]


def test_without_a_session_id_a_wait_is_armed_and_nothing_recorded(env, bound):
    assert wait(env, None) == WAIT_TIMED_OUT
    assert not (bound / "state.json").exists()
