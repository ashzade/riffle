"""CLI wiring."""

from __future__ import annotations

import json

from riffle.cli import main


def test_doctor_reports_config_prompts_and_key(capsys, monkeypatch):
    # empty values shadow the repo .env without needing it to be absent
    monkeypatch.setenv("GEMINI_API_KEY", "")
    code = main(["--offline", "doctor", "--json"])
    assert code == 0
    report = json.loads(capsys.readouterr().out)
    assert report["offline"] is True
    assert report["api_key_present"] is False
    assert report["hard_rules_partial"]["version"] >= 1
    assert report["prompts"] == {}  # stage prompts land with their own phase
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


def test_planned_but_unimplemented_stage_exits_with_a_message(capsys):
    assert main(["report"]) == 3
    assert "not implemented yet" in capsys.readouterr().err
