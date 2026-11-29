"""One live run at a time on a gateway: an exclusive lease on every unit and port a run uses (🪨, docs#631 review 6101021006).

Without it two runs with different --out directories could arm two supervisors on the same units, each spending against
a budget of its own, and either could stop the other's gateways. `run` takes the lease before it checks the units and keeps
it until the supervisor has stopped them and the run has read its results back.

Each key is an flock on a file of its own, so the kernel lets it go however the holder ends, a SIGKILL included, and a
file left behind holds nothing. A run's supervisor can outlive a crashed runner for a moment (it stops every gateway when
the runner's connection ends, supervision.py), so the file names the supervisor's unit, and a new run refuses while that
unit is still active.
"""

import contextlib
import fcntl
import json
import os
import pathlib
import re
import time

from .units import systemctl


class LeaseRefused(Exception):
    """Another run holds one of these units or ports, or its supervisor still runs."""


def lock_directory():
    explicit = os.environ.get("OPENCLAW_EVALBENCH_LOCKS")
    if explicit:
        return pathlib.Path(explicit)
    state = os.environ.get("XDG_STATE_HOME") or str(pathlib.Path.home() / ".local" / "state")
    return pathlib.Path(state) / "openclaw-evalbench" / "locks"


def keys(units):
    """What a run leases: each arm's unit and each port, sorted, so every run takes them in one order."""
    out = set()
    for unit in units.values():
        if unit.get("unit"):
            out.add(f"unit-{unit['unit']}")
        if unit.get("port"):
            out.add(f"port-{int(unit['port'])}")
    return sorted(out)


def _file(key):
    return lock_directory() / (re.sub(r"[^A-Za-z0-9._-]", "_", key) + ".lock")


def supervisor_running(unit):
    return systemctl("is-active", "--quiet", f"{unit}.service").returncode == 0


def _read(descriptor):
    data = os.pread(descriptor, 65536, 0)
    try:
        record = json.loads(data) if data.strip() else {}
    except ValueError:
        return {}
    return record if isinstance(record, dict) else {}


def _write(descriptor, record):
    os.ftruncate(descriptor, 0)
    if record:
        os.pwrite(descriptor, (json.dumps(record) + "\n").encode(), 0)
    os.fsync(descriptor)


def _who(record):
    return ", ".join(f"{k} {record[k]}" for k in ("run", "pid", "supervisor") if record.get(k)) or "no holder recorded"


class Lease:
    def __init__(self, held):
        self._held = held

    def note(self, **fields):
        """Add to what each leased file says about its holder (the supervisor's unit, once it has one)."""
        for _key, descriptor, record in self._held:
            record.update(fields)
            _write(descriptor, record)


@contextlib.contextmanager
def hold(units, *, run, running=supervisor_running):
    """Lease every key of `units`, or refuse and hold none. Released on every way out of the block."""
    directory = lock_directory()
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    held = []
    try:
        for key in keys(units):
            descriptor = os.open(_file(key), os.O_RDWR | os.O_CREAT, 0o600)
            try:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                holder = _read(descriptor)
                os.close(descriptor)
                raise LeaseRefused(f"{key} is leased by another run ({_who(holder)}); one live run at a time on a gateway") from None
            except BaseException:
                os.close(descriptor)
                raise
            left = _read(descriptor)
            if left.get("supervisor") and running(left["supervisor"]):
                os.close(descriptor)
                raise LeaseRefused(f"{key}: the run that held it ({_who(left)}) is gone, and its supervisor {left['supervisor']} still runs")
            record = {"run": str(run), "pid": os.getpid(), "since": int(time.time())}
            held.append((key, descriptor, record))
            _write(descriptor, record)
        yield Lease(held)
    finally:
        for _key, descriptor, _record in reversed(held):
            with contextlib.suppress(OSError):
                _write(descriptor, {})
            os.close(descriptor)
