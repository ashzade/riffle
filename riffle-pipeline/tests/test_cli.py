"""CLI wiring: doctor, fetch (offline modes), and honest stubs for unbuilt stages."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from riffle.cli import main

FIXTURE = Path(__file__).parent / "fixtures" / "chernobyl_sample.wikitext"


def test_doctor_reports_config_prompts_and_key(capsys, monkeypatch):
    # empty values shadow the repo .env without needing it to be absent
    monkeypatch.setenv("GEMINI_API_KEY", "")
    code = main(["--offline", "doctor", "--json"])
    assert code == 0
    report = json.loads(capsys.readouterr().out)
    assert report["offline"] is True
    assert report["api_key_present"] is False
    assert report["hard_rules_partial"]["version"] >= 1
    # Stage prompts land with their phase: curation with stage 1, the planner with stage 3, the
    # rewrite-fixable diagnostic with stage 9.2. A new prompt must be listed here on purpose.
    assert set(report["prompts"]) == {
        "curate",
        "planner",
        "judge",
        "judge_card",
        "quality",
        "rewrite_fixable",
    }
    # Shipped prompt versions: planner v4 (paragraph walls, source-grounded chapter
    # titles), judge/judge_card v3; curate, quality and rewrite_fixable are still v1.
    # The loader picks the highest version file, so a new version must be listed here
    # on purpose rather than slipping in silently.
    assert {key: entry["version"] for key, entry in report["prompts"].items()} == {
        "curate": 1,
        "planner": 4,
        "judge": 3,
        "judge_card": 3,
        "quality": 1,
        "rewrite_fixable": 1,
    }
    assert report["hard_rules_partial"]["chars"] > 0
    # offline mode must not nag about the key
    assert not any("GEMINI_API_KEY" in w for w in report["warnings"])


def test_doctor_warns_about_a_missing_key_when_online(capsys, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    main(["doctor", "--json"])
    report = json.loads(capsys.readouterr().out)
    assert any("GEMINI_API_KEY" in w for w in report["warnings"])


def test_doctor_text_mode(capsys):
    assert main(["--offline", "doctor"]) == 0
    out = capsys.readouterr().out
    assert "flash_model:" in out and "hard_rules_partial:" in out


def test_missing_subcommand_prints_help(capsys):
    assert main([]) == 2
    assert "usage: riffle" in capsys.readouterr().out


def test_a_planned_but_unimplemented_stage_exits_with_a_message(monkeypatch, capsys):
    """Every spec stage is wired now, so the stub machinery is pinned against a fake one.

    Worth keeping: a phase boundary is exactly where a command that parses, dispatches and
    then does nothing is worst, and an empty `_planned_commands()` on its own would let that
    happen silently.
    """
    monkeypatch.setattr("riffle.cli._planned_commands", lambda: {"twelve": "stage 12: later"})
    assert main(["twelve"]) == 3
    assert "not implemented yet" in capsys.readouterr().err


def test_every_stage_the_spec_defines_is_wired():
    from riffle.cli import COMMANDS, _planned_commands

    assert _planned_commands() == {}
    for stage in ("curate", "fetch", "plan", "validate", "judge", "repair", "quality", "publish", "build", "report"):
        assert stage in COMMANDS


def test_fetch_from_wikitext_file_offline(tmp_path, capsys):
    out = tmp_path / "articles"
    code = main(
        [
            "--offline",
            "fetch",
            "--wikitext-file",
            str(FIXTURE),
            "--title",
            "Chernobyl disaster",
            "--revision",
            "999",
            "--out",
            str(out / "chernobyl-disaster.json"),
        ]
    )
    assert code == 0
    printed = capsys.readouterr().out
    assert "revision:     999" in printed
    assert "prefilter:    too short:" in printed  # the fixture is far below 1500 words
    assert (out / "chernobyl-disaster.json").exists()


def test_fetch_can_print_numbered_sentences(tmp_path, capsys):
    code = main(
        ["--offline", "fetch", "--wikitext-file", str(FIXTURE), "--title", "X", "--sentences", "--out", str(tmp_path / "a.json")]
    )
    assert code == 0
    printed = capsys.readouterr().out
    assert "[S1] The Chernobyl disaster" in printed
    assert "## Background" in printed


def test_fetch_from_json_round_trips(tmp_path, capsys):
    saved = tmp_path / "a.json"
    main(["--offline", "fetch", "--wikitext-file", str(FIXTURE), "--title", "Chernobyl disaster", "--out", str(saved)])
    capsys.readouterr()
    code = main(["--offline", "fetch", "--from-json", str(saved), "--out", str(saved), "--json"])
    assert code == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["title"] == "Chernobyl disaster"
    assert payload["sentences"][0]["id"] == 1
    assert payload["images"]


def test_fetch_requires_a_source(capsys):
    with pytest.raises(SystemExit):
        main(["--offline", "fetch"])
    assert "required" in capsys.readouterr().err
