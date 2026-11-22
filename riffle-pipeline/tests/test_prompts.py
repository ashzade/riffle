"""Prompt file parsing and rendering."""

from __future__ import annotations

from pathlib import Path

import pytest

from riffle.prompts import PromptBook, PromptError

PROMPT = """---
name: demo
version: 2
model: pro
description: demo prompt
---

## System
Rules:
{{ hard_rules }}

Return JSON with a {"literal": "brace"} in it.

## User
Sentences:
{{ numbered }}
"""

OLD = """---
name: demo
version: 1
model: flash
---

## System
old

## User
old {{ numbered }}
"""


@pytest.fixture
def book(tmp_path: Path) -> PromptBook:
    (tmp_path / "demo.v1.md").write_text(OLD)
    (tmp_path / "demo.v2.md").write_text(PROMPT)
    (tmp_path / "partials").mkdir()
    (tmp_path / "partials" / "hard_rules.v1.md").write_text("# Hard rules\n1. verbatim\n")
    (tmp_path / "partials" / "hard_rules.v2.md").write_text("# Hard rules v2\n1. verbatim, harder\n")
    return PromptBook(tmp_path)


def test_latest_version_is_default(book: PromptBook):
    prompt = book.get("demo")
    assert (prompt.name, prompt.version, prompt.model_role) == ("demo", 2, "pro")


def test_version_can_be_pinned(book: PromptBook):
    assert book.get("demo", 1).version == 1
    with pytest.raises(PromptError):
        book.get("demo", 9)


def test_render_substitutes_and_keeps_json_braces(book: PromptBook):
    system, user = book.get("demo").render(hard_rules="RULES", numbered="[S1] hi")
    assert "RULES" in system
    assert '{"literal": "brace"}' in system
    assert user == "Sentences:\n[S1] hi"


def test_render_reports_missing_and_unused(book: PromptBook):
    with pytest.raises(PromptError, match="missing variables"):
        book.get("demo").render(numbered="x")
    with pytest.raises(PromptError, match="unused variables"):
        book.get("demo").render(numbered="x", hard_rules="y", extra="z")


def test_sha_changes_with_content(book: PromptBook):
    assert book.get("demo").sha != book.get("demo", 1).sha
    assert len(book.get("demo").sha) == 16


def test_manifest_records_version_and_sha(book: PromptBook):
    manifest = book.manifest()
    assert manifest["demo"]["version"] == 2
    assert manifest["demo"]["file"] == "demo.v2.md"


def test_partials_resolve_latest_and_by_version(book: PromptBook):
    text, version, sha = book.partial("hard_rules")
    assert version == 2 and "harder" in text and len(sha) == 16
    assert book.partial("hard_rules", 1)[1] == 1
    with pytest.raises(PromptError):
        book.partial("nope")


def test_shipped_hard_rules_partial_covers_the_spec_constraints():
    book = PromptBook(Path(__file__).resolve().parents[1] / "src" / "riffle" / "prompts")
    text, _, _ = book.partial("hard_rules")
    for needle in ("sentence index", "1-3 consecutive sentences", "Card 1", "connective", "skipped"):
        assert needle in text
