"""One live run at a time on a gateway (🪨, docs#631 review 6101021006).

Two runs with different --out directories could arm two supervisors on the same units, each with its own budget, and
either could stop the other's gateways. A live run now holds an exclusive lease on every unit and port it uses, from
before it checks the units to after the supervisor has stopped them. The lease is an flock, so the kernel releases it
however its holder ends; a lease whose holder died while its supervisor still runs is refused until that unit is gone.

The holders here are plain processes on a temporary lock directory. No systemd unit is started or asked about.
"""
import os
import signal
import subprocess
import sys
import textwrap
import time

import pytest
from conftest import ROOT

from openclaw_evalbench import __main__ as cli
from openclaw_evalbench.arms import load_arms

ARM_A = load_arms()["arms"]["A"]
UNITS = {"A": {"kind": "systemd", "unit": ARM_A["unit"], "port": ARM_A["gatewayPort"], "directory": "/nonexistent"}}


class Tripwire(AssertionError):
    pass


@pytest.fixture
def locks(tmp_path, monkeypatch):
    path = tmp_path / "locks"
    path.mkdir(mode=0o700)
    monkeypatch.setenv("OPENCLAW_EVALBENCH_LOCKS", str(path))
    monkeypatch.setenv("HOME", str(tmp_path))
    return path


def spawn(script, locks):
    """A separate process running `script`; it prints a line once it is where the test wants it."""
    env = {**os.environ, "PYTHONPATH": str(ROOT), "OPENCLAW_EVALBENCH_LOCKS": str(locks)}
    child = subprocess.Popen([sys.executable, "-c", textwrap.dedent(script)], cwd=ROOT, env=env, text=True,
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return child


def holder(path, locks):
    """A bare flock on one lock file, the way any process holding the lease holds it."""
    child = spawn(f"""
        import fcntl, os, sys
        fd = os.open({str(path)!r}, os.O_RDWR | os.O_CREAT, 0o600)
        fcntl.flock(fd, fcntl.LOCK_EX)
        print("held", flush=True)
        sys.stdin.read()
    """, locks)
    assert child.stdout.readline().strip() == "held", child.stderr.read()
    return child


def release(child):
    child.stdin.close()
    child.wait(timeout=10)


@pytest.fixture
def past_the_go(monkeypatch):
    """A go that passes, and a tripwire where a run would start reading tokens."""
    def tripwire(*_args, **_kwargs):
        raise Tripwire("a second run got past the lease")
    receipt = {"url": "https://github.com/karmaterminal/openclaw/issues/1#issuecomment-1", "comment": "karmaterminal/openclaw#1",
               "author": "elliott-dandelion-cult", "token": "t"}
    monkeypatch.setattr(cli, "_verify_go", lambda *_args: dict(receipt), raising=False)
    monkeypatch.setattr(cli, "_token_files", tripwire)


@pytest.mark.parametrize("key", [f"unit-{ARM_A['unit']}", f"port-{ARM_A['gatewayPort']}"])
def test_a_second_run_on_a_leased_unit_or_port_is_refused(locks, past_the_go, tmp_path, key):
    first = holder(locks / f"{key}.lock", locks)
    try:
        with pytest.raises(SystemExit, match=f"{key} is leased by another run"):
            cli.main(["run", "--go", "1573086211386384495", "--out", str(tmp_path / "out")])
        assert not (tmp_path / "out").exists()
    finally:
        release(first)


def test_two_runs_racing_for_the_same_units_get_one_lease(locks):
    script = f"""
        import sys, time
        from openclaw_evalbench import lease
        sys.stdin.readline()
        try:
            with lease.hold({UNITS!r}, run=sys.argv[0], running=lambda unit: False):
                print("held", flush=True)
                time.sleep(2)
        except lease.LeaseRefused as error:
            print("refused:", error, flush=True)
    """
    racers = [spawn(script, locks) for _ in range(2)]
    for racer in racers:  # both start together
        racer.stdin.write("go\n")
        racer.stdin.flush()
    said = sorted(racer.communicate(timeout=20)[0].strip().split(":")[0] for racer in racers)
    assert said == ["held", "refused"], said


def test_the_lease_is_released_on_every_way_out(locks, past_the_go, tmp_path):
    from openclaw_evalbench import lease
    with pytest.raises(Tripwire):
        cli.main(["run", "--go", "1573086211386384495", "--out", str(tmp_path / "out")])
    with lease.hold(UNITS, run="next", running=lambda unit: False):
        pass
    with pytest.raises(RuntimeError), lease.hold(UNITS, run="raises", running=lambda unit: False):
        raise RuntimeError("the run failed")
    with lease.hold(UNITS, run="after", running=lambda unit: False):
        pass


def test_a_crashed_holders_lease_is_taken_over_once_its_supervisor_is_gone(locks):
    from openclaw_evalbench import lease
    crashed = spawn(f"""
        import sys
        from openclaw_evalbench import lease
        with lease.hold({UNITS!r}, run="crashed", running=lambda unit: False) as held:
            held.note(supervisor="openclaw-evalprop-supervisor-crashed")
            print("held", flush=True)
            sys.stdin.read()
    """, locks)
    assert crashed.stdout.readline().strip() == "held", crashed.stderr.read()
    os.kill(crashed.pid, signal.SIGKILL)
    crashed.wait(timeout=10)
    asked = []
    with pytest.raises(lease.LeaseRefused, match="supervisor openclaw-evalprop-supervisor-crashed still runs"):
        with lease.hold(UNITS, run="too-soon", running=lambda unit: asked.append(unit) or True):
            pass
    assert asked == ["openclaw-evalprop-supervisor-crashed"]
    deadline = time.monotonic() + 5
    with lease.hold(UNITS, run="next", running=lambda unit: False):
        assert time.monotonic() < deadline
