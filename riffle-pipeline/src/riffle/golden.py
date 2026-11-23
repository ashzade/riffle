"""The golden set: twenty articles run as one reference point.

The spec's acceptance section asks for a golden set of ~20 articles, a mix of biography, event,
science and place, run once the pipeline works, with section 9.3's metrics recorded as the
baseline every later prompt or validator change is judged against. Two things make that more
than a shell loop over `riffle build`:

*   **The report is scoped.** Only the run ids this command started are read, so a golden set
    and a Tuesday-afternoon experiment in the same log cannot average each other out. A golden
    run gets its own output directory for exactly that reason, and the directory is the record.
*   **The hard constraints are re-checked, not re-claimed.** "100% of published cards satisfy
    the hard constraints" is computed by running stage 4's deterministic validators over the
    decks this run published, independently of what the pipeline wrote in its own artifacts.
    A publish step that believed itself valid and was not would otherwise be reported as fine.

The set is a manifest (`config/golden.yaml`), not a hardcoded list, so adding an article that
broke in production is a commit rather than a code change — and so the reason each article is
there can be written down next to it.
"""

from __future__ import annotations

import contextlib
import io
import json
import sys
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

ARTICLE_TYPES = ("biography", "event", "science", "place", "other")


class GoldenError(ValueError):
    """The manifest or the baseline file is not something a run can be made from."""


@dataclass(frozen=True)
class GoldenEntry:
    """One article in the set, with the reason it is in it."""

    url: str
    article_type: str
    note: str = ""
    position: int = 0

    @property
    def name(self) -> str:
        """Folder and log-file name: order first, so the set reads in manifest order."""
        return f"{self.position:02d}-{_slug_of(self.url)}"


@dataclass
class GoldenRun:
    """What happened to one entry. `folder` is discovered after the run, from its own events."""

    entry: GoldenEntry
    run_id: str
    exit_code: int = 0
    slug: str | None = None
    deck_dir: Path | None = None
    log_path: Path | None = None
    artifact_paths: list[str] = field(default_factory=list)

    @property
    def produced_a_deck(self) -> bool:
        return self.deck_dir is not None


def _slug_of(url_or_title: str) -> str:
    tail = url_or_title.rstrip("/").rsplit("/", 1)[-1]
    return tail.replace("_", "-").lower()[:60] or "article"


# --------------------------------------------------------------------------- manifest


def load_manifest(path: Path) -> list[GoldenEntry]:
    """Read `articles: [{url, article_type, note}]`, in order, with the mistakes caught early.

    A manifest is YAML so each entry can carry a sentence about why it is in the set. Unknown
    `article_type` values are refused rather than rounded to `other`: §9.4's "high drop rate
    concentrated in one article_type" is only actionable if the groups are the four the spec
    names, and a typo silently pooled into `other` would hide exactly the cluster worth finding.
    """
    import yaml

    if not path.exists():
        raise GoldenError(f"no golden manifest at {path}")
    raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    items = raw.get("articles") if isinstance(raw, dict) else raw
    if not isinstance(items, list) or not items:
        raise GoldenError(f"{path} holds no articles; expected a list under `articles:`")

    entries: list[GoldenEntry] = []
    seen: set[str] = set()
    for i, item in enumerate(items, 1):
        if isinstance(item, str):
            item = {"url": item}
        if not isinstance(item, dict) or not item.get("url"):
            raise GoldenError(f"{path}: entry {i} has no `url`")
        url = str(item["url"]).strip()
        kind = str(item.get("article_type") or "other")
        if kind not in ARTICLE_TYPES:
            raise GoldenError(
                f"{path}: entry {i} ({url}) has article_type {kind!r}; "
                f"expected one of {', '.join(ARTICLE_TYPES)}"
            )
        if url in seen:
            raise GoldenError(f"{path}: {url} is in the set twice; a rerun would count it twice")
        seen.add(url)
        entries.append(
            GoldenEntry(url=url, article_type=kind, note=str(item.get("note", "")), position=i)
        )

    kinds = {entry.article_type for entry in entries}
    missing = [kind for kind in ARTICLE_TYPES[:-1] if kind not in kinds]
    if missing:
        # A warning, not an error: a three-article pilot is a legitimate thing to run, and the
        # command should say what the set does not cover instead of refusing to start.
        print(f"golden: no {', '.join(missing)} articles in this set", file=sys.stderr)
    return entries


# --------------------------------------------------------------------------- running


def write_overlay(out: Path, *, published_dir: Path | None = None) -> Path:
    """A config overlay that points every output path inside this golden run's directory.

    `--override` takes files, not `key=value` pairs, so the run's layout is written as YAML. It
    goes in `out` itself and not a temp file, because the layout is part of what the run *is*:
    `riffle report --events <out>/events.jsonl --decks <out>/decks` is only a command someone can
    type later if those paths are on disk next to the numbers. `paths.cache_dir` is deliberately
    left alone: the Gemini cache is keyed by model, prompt and revision, so a rerun of the set is
    both idempotent and cheap, which is the point of a baseline.

    `published_dir` is the exception a caller with a consumer asks for. A golden set keeps its
    published documents inside the run, because the run is a measurement to be re-read later; a
    loop publishes into the one directory the app watches, and keeps its working artifacts in the
    run beside it.
    """
    import yaml

    out.mkdir(parents=True, exist_ok=True)
    path = out / "config.yaml"
    path.write_text(
        yaml.safe_dump(
            {
                "paths": {
                    "out_dir": str(out),
                    "events_log": str(out / "events.jsonl"),
                    "decks_dir": str(out / "decks"),
                    "published_dir": str(published_dir or out / "published"),
                    "reports_dir": str(out / "reports"),
                }
            },
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    return path


def argv_for(
    entry: GoldenEntry,
    run_id: str,
    *,
    overlay: Path,
    offline: bool = False,
    user_overrides: Sequence[str] = (),
    diagnostic_sample_rate: float | None = None,
    skip_quality: bool = False,
) -> list[str]:
    """The `riffle build` command line for one entry.

    The golden set runs the same command a person would type, with global flags in front and the
    run's own overlay appended *before* the caller's, so an explicit `--override` still wins.
    Every build flag the set can use is forwarded, because a golden run that quietly skipped the
    quality pass would not be measuring the pipeline a deck actually goes through.
    """
    argv: list[str] = []
    if offline:
        argv.append("--offline")
    argv += ["--override", str(overlay)]
    for key in user_overrides:
        # Stringified: argparse subscripts each argv item, and a Path from the global
        # `--override` is not a string.
        argv += ["--override", str(key)]

    argv += ["build", "--url", entry.url, "--run-id", run_id, "--article-type", entry.article_type]
    if diagnostic_sample_rate is not None:
        argv += ["--diagnostic-sample-rate", str(diagnostic_sample_rate)]
    if skip_quality:
        argv.append("--skip-quality")
    return argv


def run_set(
    entries: Sequence[GoldenEntry],
    out: Path,
    *,
    runner: Callable[[list[str]], int] | None = None,
    offline: bool = False,
    overrides: Sequence[str] = (),
    diagnostic_sample_rate: float | None = None,
    skip_quality: bool = False,
    published_dir: Path | None = None,
    on_run: Callable[[GoldenRun], None] | None = None,
) -> list[GoldenRun]:
    """Run every entry through `riffle build`, one run id each, and keep going when one fails.

    A golden set is a measurement of the whole corpus, so one article 503ing must not lose the
    other nineteen: each is run, recorded and reported, and the set's summary says how many
    failed. Output per article is captured to `logs/<name>.log` so a failure can be read without
    re-running it, and the console keeps one line per article.
    """
    runner_fn: Callable[[list[str]], int] = runner if runner is not None else _default_runner()
    overlay = write_overlay(Path(out), published_dir=published_dir)

    logs = out / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    decks_root, events_path = out / "decks", out / "events.jsonl"

    runs: list[GoldenRun] = []
    for entry in entries:
        run_id = new_run_id()
        argv = argv_for(
            entry,
            run_id,
            overlay=overlay,
            offline=offline,
            user_overrides=overrides,
            diagnostic_sample_rate=diagnostic_sample_rate,
            skip_quality=skip_quality,
        )
        buffer = io.StringIO()
        try:
            with contextlib.redirect_stdout(buffer), contextlib.redirect_stderr(buffer):
                code = int(runner_fn(argv) or 0)
        except Exception as exc:  # noqa: BLE001 - one failed article must not lose the other nineteen
            buffer.write(f"\n{type(exc).__name__}: {exc}\n")
            code = 1
        log_path = logs / f"{entry.name}.log"
        log_path.write_text(buffer.getvalue(), encoding="utf-8")

        result = GoldenRun(entry=entry, run_id=run_id, exit_code=code, log_path=log_path)
        _attach_artifacts(result, decks_root, events_path)
        runs.append(result)
        if on_run is not None:
            on_run(result)
    return runs


def _default_runner() -> Callable[[list[str]], int]:
    """`riffle build` itself, called in-process.

    The golden set is deliberately not a re-implementation of the chain: it is the command a
    person types, so a flag that only works when typed by hand is caught here.
    """
    from riffle.cli import main

    return main


def _attach_artifacts(result: GoldenRun, decks_root: Path, events_path: Path) -> None:
    """Which deck folder this run wrote, found from its own event rows rather than by guessing.

    The slug is the only name a run gives its folder and the pipeline computes it from the
    fetched title, so the log is asked instead of the URL: guessing would attribute an article's
    artifacts to the wrong run whenever a redirect or a disambiguation changes the title.
    """
    rows = read_rows(events_path)
    mine = [row for row in rows if row.get("run_id") == result.run_id]
    for row in mine:
        if row.get("slug"):
            result.slug = str(row["slug"])
            break
    if result.slug:
        folder = decks_root / result.slug
        if folder.is_dir():
            result.deck_dir = folder
            result.artifact_paths = sorted(p.name for p in folder.glob("*.json"))


def new_run_id() -> str:
    from riffle.tracking import new_run_id as _new

    return _new()


def read_rows(path: Path) -> list[dict[str, Any]]:
    from riffle.tracking import read_events

    return read_events(path) if path.exists() else []


# --------------------------------------------------------------------------- acceptance


def verify_hard_constraints(runs: Iterable[GoldenRun], cfg) -> dict[str, Any]:
    """Re-run stage 4 over every deck this set published, and count what it finds.

    Only decks that reached a final `deck.repaired.json` can be checked; a deck the repair loop
    discarded never had published cards, and calling its absence a failure would confuse "the
    verbatim rule lost this article" with "a card got through that should not have".
    """
    from riffle.deck import load_deck, validate_deck

    checked: list[dict[str, Any]] = []
    problems: list[dict[str, Any]] = []
    for result in runs:
        if result.deck_dir is None:
            continue
        final = result.deck_dir / "deck.repaired.json"
        article = result.deck_dir / "article.json"
        if not final.exists() or not article.exists():
            continue
        try:
            loaded = load_deck(final, article)
            deck = getattr(loaded, "deck", loaded)
            found = validate_deck(deck, cfg)
        except Exception as exc:  # noqa: BLE001 - a deck that cannot be re-read is a finding, not a crash
            problems.append({"slug": result.slug, "error": f"{type(exc).__name__}: {exc}"})
            continue
        cards = sum(len(chapter.cards) for chapter in deck.chapters)
        errors = [str(problem) for problem in found.errors]
        checked.append({"slug": result.slug, "cards": cards, "errors": errors})
        problems.extend({"slug": result.slug, "error": text} for text in errors)

    return {
        "decks_checked": len(checked),
        "cards_checked": sum(item["cards"] for item in checked),
        "violations": len(problems),
        "passed": bool(checked) and not problems,
        "detail": problems[:20],
        "note": (
            "stage 4 re-run over the published decks"
            if checked
            else "no deck in this run reached a final deck.repaired.json"
        ),
    }


def acceptance(
    runs: Sequence[GoldenRun],
    metrics: dict[str, Any],
    constraints: dict[str, Any],
) -> dict[str, Any]:
    """The spec's acceptance lines, in the words the spec uses, each with the number behind it.

    `first pass versus after repair` is the sentence the whole exercise is about: how many cards
    the validators accepted untouched, against how many survived the loop. Both are printed
    together because either alone reads as success.
    """
    planned = metrics.get("cards_planned") or 0
    dropped = metrics.get("dropped_cards") or 0
    survived = (planned - dropped) if planned else None
    failed = [result.entry.url for result in runs if result.exit_code]
    return {
        "runs_started": len(runs),
        "runs_failed": failed,
        "hard_constraints_on_published_cards": constraints,
        "first_pass": {
            "cards_planned": planned,
            "passed_before_any_repair": metrics.get("first_pass_card_rate"),
            "survived_after_repair": (survived / planned) if survived is not None and planned else None,
            "note": "validator and judge pass rate on first pass versus after repair",
        },
        "spot_check": {
            "ask_for": "a human read of 10 decks for unresolved pronouns and definites",
            "sample_command": "riffle report --events <out>/events.jsonl --sample 20 --decks <out>/decks",
        },
    }


# --------------------------------------------------------------------------- baseline


#: Whether a bigger number is better (1), worse (-1), or not a thing to regress on.
DIRECTIONS = {
    "first_pass_card_rate": 1,
    "repair_success_rate": 1,
    "median_final_cards": 1,
    "card_drop_rate": -1,
    "deck_discard_rate": -1,
    "deck_truncation_rate": -1,
    "review_queue_rate": -1,
    "rewrite_fixable_share": -1,
    "range_violations": -1,
    "cost_usd": -1,
}

# Compared by hand rather than by a direction: a delta of prose quality has no sign that is safe
# to assert, since the mean of a differently-curated corpus moves for reasons nobody intends.
NOT_REGRESSED_BY = (
    "coverage_loss",
    "quality_score_delta",
    "failure_code_mix",
    "repair_success_rate_by_strategy",
)


def baseline_payload(
    runs: Sequence[GoldenRun],
    metrics: dict[str, Any],
    *,
    acceptance_body: dict[str, Any],
    out: Path,
    manifest: Path | None = None,
    cfg=None,
) -> dict[str, Any]:
    """What a reference point has to say about itself to be re-readable later.

    Models, prompt file versions and the manifest are recorded next to the numbers: a baseline
    without them is a number that cannot be reproduced, and §9.3's whole purpose is to be the
    thing a later change is judged against.
    """
    header: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "out_dir": str(out),
        "articles": [
            {
                "url": result.entry.url,
                "article_type": result.entry.article_type,
                "run_id": result.run_id,
                "slug": result.slug,
                "exit_code": result.exit_code,
                "cards_final": _final_card_count(result),
            }
            for result in runs
        ],
    }
    if manifest is not None:
        header["manifest"] = str(manifest)
    if cfg is not None:
        header["models"] = {
            "flash": cfg.get("gemini.flash_model"),
            "pro": cfg.get("gemini.pro_model"),
        }
        header["thresholds"] = cfg.get("thresholds")
        header["cards"] = cfg.get("cards")
    return {"header": header, "metrics": metrics, "acceptance": acceptance_body}


def _final_card_count(result: GoldenRun) -> int | None:
    """How many cards this run published, read from the deck rather than from what it claimed."""
    if result.deck_dir is None:
        return None
    raw = result.deck_dir / "deck.repaired.json"
    if not raw.exists():
        return None
    try:
        document = json.loads(raw.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return None
    return sum(len(chapter.get("cards", [])) for chapter in document.get("chapters", []))


def compare_baseline(
    metrics: dict[str, Any],
    baseline: dict[str, Any],
    *,
    tolerance: float = 0.05,
) -> list[str]:
    """Notes on how this run moved against the recorded one; empty means nothing regressed.

    Compared metric by metric with an explicit direction per metric: `card_drop_rate` going up is
    a regression, `first_pass_card_rate` going up is not. A metric that was `no data` before is
    not a regression now — the baseline may simply not have measured it, and inventing a breach
    out of a missing number trains people to ignore the report.
    """
    before = baseline.get("metrics") if isinstance(baseline.get("metrics"), dict) else baseline
    notes: list[str] = []
    for name, direction in DIRECTIONS.items():
        old, new = before.get(name), metrics.get(name)
        if not isinstance(old, int | float) or not isinstance(new, int | float):
            continue
        # `direction` is 1 when a bigger number is better, so a *negative* move is a regression.
        scale = max(abs(old), 1e-9)
        move = (new - old) * direction
        if move < -tolerance * scale:
            notes.append(f"{name} regressed: {old:.3f} -> {new:.3f}")
    return notes


# --------------------------------------------------------------------------- printing


def failure_reason(result: GoldenRun) -> str:
    """The last line a build printed, which is where `build` puts its stop reason."""
    if result.log_path is None or not result.log_path.exists():
        return ""
    tail = [line.strip() for line in result.log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    return tail[-1] if tail else ""


def shared_failure_reason(runs: Sequence[GoldenRun]) -> str | None:
    """When every failed article stopped for the same reason, that reason in one line.

    A golden set run against an unavailable model fails twenty times with the same tail line, and
    "see the logs" is a poor answer when the answer is one sentence. Returns None when the
    failures differ, because then they really are twenty separate problems.
    """
    reasons: set[str] = set()
    for result in runs:
        if not result.exit_code or result.log_path is None or not result.log_path.exists():
            continue
        reason = failure_reason(result)
        if not reason:
            return None
        reasons.add(reason)
    return reasons.pop() if len(reasons) == 1 else None


def format_summary(
    runs: Sequence[GoldenRun],
    payload: dict[str, Any],
    *,
    events_path: Path,
    baseline_notes: Sequence[str] = (),
) -> str:
    """The report a person reads: one line per article, then §9.3, then the acceptance lines."""
    metrics = payload["metrics"]
    lines: list[str] = []
    lines.append("==> golden set")
    lines.append(f"  log:      {events_path}")
    failed = [run for run in runs if run.exit_code]
    lines.append(f"  articles: {len(runs)} ({len(failed)} failed)")
    if failed and len(failed) == len(runs):
        reason = shared_failure_reason(runs)
        if reason:
            lines.append(f"  every one stopped at: {reason}")
    for result in runs:
        state = "FAILED" if result.exit_code else (result.slug or "no deck")
        suffix = "" if result.deck_dir else "  (no deck folder)"
        lines.append(f"  {result.entry.position:02d} {result.entry.article_type:<10} {state:<32}{suffix}")

    lines.append("==> §9.3 metrics for this run")
    for name in (
        "first_pass_card_rate",
        "card_drop_rate",
        "repair_success_rate",
        "deck_discard_rate",
        "deck_truncation_rate",
        "review_queue_rate",
        "median_final_cards",
        "coverage_loss",
        "rewrite_fixable_share",
        "quality_score_delta",
        "range_violations",
        "cost_usd",
    ):
        extra = ""
        if name == "rewrite_fixable_share":
            extra = f"  ({metrics.get('rewrite_fixable_samples', 0)} cards diagnosed)"
        lines.append(f"  {name:<26} {_value(metrics.get(name))}{extra}")

    lines.append("==> §9.4 thresholds")
    if payload["findings"]:
        for item in payload["findings"]:
            lines.append(f"  {item['signal']:<26} {item['state']}  [{item['detail']}]")
    else:
        lines.append("  no threshold breached in this window")

    lines.append("==> acceptance")
    for line in format_acceptance(payload["acceptance"] if "acceptance" in payload else {}):
        lines.append("  " + line)

    if baseline_notes:
        lines.append("==> against the baseline")
        lines.extend(f"  {note}" for note in baseline_notes)
    return "\n".join(lines)


def format_acceptance(body: dict[str, Any]) -> list[str]:
    constraints = body.get("hard_constraints_on_published_cards") or {}
    first = body.get("first_pass") or {}
    lines = [
        "hard constraints (stage 4 re-run): "
        f"{constraints.get('cards_checked', 0)} cards in {constraints.get('decks_checked', 0)} decks, "
        f"{constraints.get('violations', 0)} violations -> "
        + ("PASS" if constraints.get("passed") else "FAIL")
        + (f"  ({constraints.get('note')})" if not constraints.get("decks_checked") else ""),
        f"first pass vs after repair: {_pct(first.get('passed_before_any_repair'))} passed untouched, "
        f"{_pct(first.get('survived_after_repair'))} survived the loop",
        f"runs: {body.get('runs_started', 0)} started, {len(body.get('runs_failed') or [])} failed",
        f"human spot-check: {body.get('spot_check', {}).get('sample_command', '')}",
    ]
    if constraints.get("detail"):
        lines.append(f"  first violations: {json.dumps(constraints['detail'][:2])[:200]}")
    return lines


def _pct(value: Any) -> str:
    return "no data" if value is None else f"{value:.0%}"


def _value(value: Any) -> str:
    if value is None:
        return "no data"
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return f"{value:.3f}"
    if isinstance(value, dict):
        if {"median", "p90"} <= set(value):
            return f"median {_value(value['median'])}, p90 {_value(value['p90'])}"
        if "delta" in value:
            return f"delta {_value(value['delta'])} ({value.get('scored_decks', 0)} scored decks)"
        return ", ".join(f"{key}={_value(item)}" for key, item in sorted(value.items())) or "-"
    if isinstance(value, list):
        return "; ".join(str(item) for item in value)
    return str(value)
