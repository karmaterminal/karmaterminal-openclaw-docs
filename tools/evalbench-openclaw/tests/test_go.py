"""The seat owner's go, and the caps it binds (🪨, docs#631 review 6101021006).

A live run sends nothing until a GitHub comment by the firing seat's owner is read back and carries this exact run's
binding line. A made-up id, a comment that cannot be read, someone else's comment, and a go for another run (a canary's,
reused for the fire) are all refused. The run's caps are part of what the go binds, and no go raises them past the fire's
75 M tokens and 4 h, the per-run maximum.

Nothing here reaches GitHub or a gateway: the comment lookup is replaced, and a run that gets past every gate stops at a
tripwire before it reads a token.
"""
import json

import pytest

from openclaw_evalbench import __main__ as cli

HEAD = "0" * 40
SEAT, OWNER = "elliott", "elliott-dandelion-cult"
URL = "https://github.com/karmaterminal/openclaw/issues/1577#issuecomment-7300000001"
CANARY = ["--num-trials", "1", "--token-budget", "800000", "--run-token-cap", "2400000", "--run-seconds", "1800",
          "--scenarios", "c1-arithmetic,w1-file-appears,d1-second-pair-of-eyes"]
FIRE = ["--run-token-cap", "75000000", "--run-seconds", "14400"]


class Tripwire(AssertionError):
    pass


@pytest.fixture
def gated(tmp_path, monkeypatch):
    """Every gate but the go's real: this host is elliott, the harness is at HEAD, and the lookup returns `comments`."""
    comments = {}

    def fetch(owner, repo, comment_id):
        if comment_id not in comments:
            raise RuntimeError("gh: Not Found (HTTP 404)")
        return comments[comment_id]

    def tripwire(*_args, **_kwargs):
        raise Tripwire("a run got past the go and the caps")
    monkeypatch.setattr(cli, "_fetch_comment", fetch, raising=False)
    monkeypatch.setattr(cli, "_this_seat", lambda: SEAT, raising=False)
    monkeypatch.setattr(cli, "_harness_head", lambda: HEAD, raising=False)
    monkeypatch.setattr(cli, "_token_files", tripwire)
    monkeypatch.setattr(cli, "_new_out", tripwire)
    monkeypatch.setenv("OPENCLAW_EVALBENCH_LOCKS", str(tmp_path / "locks"))
    monkeypatch.setenv("HOME", str(tmp_path))  # no real proof directory is read
    return comments


def lines_for(argv, capsys):
    """The lines `go-request` tells the owner to post, for the run `argv` describes."""
    assert cli.main(["go-request", *argv]) == 0
    return [line for line in capsys.readouterr().out.splitlines() if line.startswith("evalbench-go")]


def comment(body, author=OWNER, comment_id="7300000001"):
    return {"id": int(comment_id), "user": {"login": author}, "body": body, "html_url": URL,
            "created_at": "2026-11-29T03:00:00Z", "updated_at": "2026-11-29T03:00:00Z"}


def run(argv, tmp_path):
    return cli.main(["run", "--out", str(tmp_path / "out"), *argv])


def test_a_made_up_message_id_is_not_a_go(gated, tmp_path):
    # The old check took any 17 to 20 digits. This one names no comment anyone wrote.
    with pytest.raises(SystemExit, match="--go needs the GitHub comment URL of the seat owner's go"):
        run(["--go", "123456789012345678"], tmp_path)


def test_a_go_that_cannot_be_read_is_refused(gated, tmp_path):
    # Valid-looking, and nobody wrote it: fail closed, since nothing establishes the owner said go.
    with pytest.raises(SystemExit, match="the go could not be read .*no live run without a verifiable go"):
        run(["--go", URL], tmp_path)


def test_someone_elses_comment_is_not_the_owners_go(gated, tmp_path, capsys):
    gated["7300000001"] = comment("\n".join(lines_for(CANARY, capsys)), author="ronan-dandelion-cult")
    with pytest.raises(SystemExit, match="the go is ronan-dandelion-cult's, not elliott-dandelion-cult's"):
        run(["--go", URL, *CANARY], tmp_path)


def test_the_canarys_go_is_not_the_fires(gated, tmp_path, capsys):
    canary = lines_for(CANARY, capsys)
    gated["7300000001"] = comment("go for the canary\n" + "\n".join(canary))
    with pytest.raises(Tripwire):
        run(["--go", URL, *CANARY], tmp_path)
    with pytest.raises(SystemExit, match="the go does not name this run"):
        run(["--go", URL, *FIRE], tmp_path)
    assert lines_for(FIRE, capsys) != canary


def test_the_owners_go_for_this_run_passes_and_is_bound_to_this_head(gated, tmp_path, capsys, monkeypatch):
    gated["7300000001"] = comment("\n".join(lines_for(FIRE, capsys)))
    with pytest.raises(Tripwire):
        run(["--go", URL, *FIRE], tmp_path)
    monkeypatch.setattr(cli, "_harness_head", lambda: "1" * 40)
    with pytest.raises(SystemExit, match="the go does not name this run"):
        run(["--go", URL, *FIRE], tmp_path)


def test_a_go_is_spent_by_the_run_that_used_it(gated, tmp_path, capsys):
    from openclaw_evalbench import go
    gated["7300000001"] = comment("\n".join(lines_for(CANARY, capsys)))
    with pytest.raises(Tripwire):
        run(["--go", URL, *CANARY], tmp_path)
    used = [json.loads(line) for line in (tmp_path / "locks" / go.LEDGER).read_text().splitlines()]
    assert [u["url"] for u in used] == [URL] and used[0]["author"] == OWNER
    with pytest.raises(SystemExit, match="that go was used already"):
        run(["--go", URL, *CANARY], tmp_path)


def test_a_host_that_is_no_seat_has_no_owner_to_give_a_go(gated, tmp_path, capsys, monkeypatch):
    gated["7300000001"] = comment("\n".join(lines_for(CANARY, capsys)))
    monkeypatch.setattr(cli, "_this_seat", lambda: "laptop")
    with pytest.raises(SystemExit, match="this host, laptop, is not a seat with an owner"):
        run(["--go", URL, *CANARY], tmp_path)


# --- the caps ---------------------------------------------------------------------------------------------------------------

RECEIPT = {"url": URL, "comment": "karmaterminal/openclaw#7300000001", "author": OWNER, "token": "t"}


@pytest.mark.parametrize("flag, value", [("--run-token-cap", "75000001"), ("--run-token-cap", "100000000"), ("--run-token-cap", "1000000000000"),
                                         ("--run-seconds", "14401"), ("--run-seconds", "999999")])
def test_nothing_above_the_fires_caps_is_allowed_whatever_the_go(gated, tmp_path, monkeypatch, flag, value):
    # 🪨, room 1576425710937964585: 75 M tokens and 4 h are the most one run may have. A go that passes does not raise them;
    # a larger single run is a pinned cap change with its own review, and a high-spend remainder is a top-up of its own.
    monkeypatch.setattr(cli, "_verify_go", lambda *_args: dict(RECEIPT), raising=False)
    with pytest.raises(SystemExit, match=f"{flag} {value} is above the per-run maximum"):
        run(["--go", "1573086211386384495", flag, value], tmp_path)


def test_a_go_cannot_raise_the_maximum_even_when_it_says_so(gated, tmp_path, capsys):
    # The path 52cb5961 had, removed: a second go line stating 100 M no longer lets a 100 M run start.
    fire = lines_for(FIRE, capsys)
    assert len(fire) == 1, "a go is one line; there is no caps line to add"
    gated["7300000001"] = comment("\n".join([*fire, "evalbench-go-caps: run-token-cap=100000000 run-seconds=14400"]))
    with pytest.raises(SystemExit, match="--run-token-cap 100000000 is above the per-run maximum"):
        run(["--go", URL, "--arms", "A,B,C,D,E", "--run-token-cap", "100000000", "--run-seconds", "14400"], tmp_path)
    # Exactly the maximum is allowed, on the owner's go for that run.
    with pytest.raises(Tripwire):
        run(["--go", URL, *FIRE], tmp_path)


def test_go_request_refuses_what_run_would_refuse(gated, capsys):
    for argv in (["--run-token-cap", "75000001"], ["--run-seconds", "14401"]):
        with pytest.raises(SystemExit, match="is above the per-run maximum"):
            cli.main(["go-request", *argv])
