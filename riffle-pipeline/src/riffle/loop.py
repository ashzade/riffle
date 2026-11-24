"""`riffle loop`: keep the app fed, topic by topic.

Everything a loop does is already a command. Stage 1 (`riffle curate`) picks articles worth a
deck, `riffle build` runs stages 2-8 over one of them, stage 8 publishes into
`paths.published_dir`, and the app imports from there
(`docs/v2/riffle-deck-app-bridge.md`). What this module adds is the two things a person supplies
when they type those commands themselves: **memory** and **a budget**.

Memory, because a pass must not rebuild what it built yesterday. `ledger.json` — under
`paths.out_dir/loop/`, deliberately outside the per-pass directory — records every topic the loop
has picked and how it ended. Without it, "ongoing" curation would spend its second pass on the
same three articles, and the app would see the same deck republished every hour.

A budget, because a deck is roughly 140 model calls. `--max-topics` bounds what one pass builds,
`--pool-size` bounds what one pass scores (stage 1 fetches and scores everything it considers, so
the pool is a cost of its own), and a pass *stops* the moment Gemini says the meter is empty: an
exhausted quota is answered identically until it refills, so continuing would fail every remaining
topic and pay the backoff for the privilege. Nothing here publishes a deck that stage 8 refused,
and nothing here decides that a topic is worth building except stage 1's own threshold.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from collections.abc import Callable, Iterable, Sequence
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .config import Config
from .curation.score import Assessment
from .curation.sources import Candidate
from .genai import is_model_busy, is_quota_exhausted
from .golden import GoldenEntry, GoldenRun, failure_reason, run_set

LEDGER_NAME = "ledger.json"

#: What the ledger calls an attempt. It records topics the loop *built*, because that is the
#: expensive and irreversible part; what stage 1 rejected is written to `assessments.jsonl` every
#: pass instead, which is where §1 wants the rejected scores — a threshold is tuned by watching
#: what it kept saying no to, so re-scoring a pool is the point, not waste to be memoised.
PUBLISHED = "published"
REVIEW_QUEUE = "review_queue"
FAILED = "failed"

#: A build that died with one of these in its last lines is a build worth running again. Google's
#: capacity answers (503, a rate-limit 429) and a meter that refills both clear on their own; a
#: Wikipedia redirect that 404s, or a stage that refused the deck, will say the same thing forever.
_NETWORK = re.compile(
    r"timed? ?out|timeout|connection|network|name resolution|Temporary failure|ReadError|"
    r"RemoteDisconnected|DEADLINE_EXCEEDED|50[234]|Service Unavailable",
    re.I,
)


def looks_transient(reason: str) -> bool:
    """Whether a failed build is worth another pass, or only another look.

    The distinction is the one an operator makes by hand: a 503 is retried, a refusal is read. A
    loop that treated both as final would shelve every topic it touched on a bad afternoon, and a
    loop that retried both would pay for a stage 4 veto forever.
    """
    if not reason:
        return False
    error = RuntimeError(reason)
    return is_model_busy(error) or is_quota_exhausted(error) or bool(_NETWORK.search(reason))


#: Statuses a pass never tries again. A published deck is done; a review-queue deck is a
#: person's job, not the loop's, and rebuilding it would bury the finding under a new attempt.
FINAL_STATUSES = (PUBLISHED, REVIEW_QUEUE)


@dataclass
class Attempt:
    """One topic the loop has been through, and where it ended."""

    key: str
    title: str
    status: str
    tried_at: str
    url: str = ""
    run_id: str = ""
    score: int | None = None
    document: str = ""
    reason: str = ""
    transient: bool = False
    attempts: int = 1

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class Ledger:
    """The loop's memory: `key` (a normalised Wikipedia title) to what happened to it.

    Saved after every recorded topic rather than once per pass, because a pass is long and a
    Ctrl-C in the middle of it should not cost the work already paid for.
    """

    path: Path
    attempts: dict[str, Attempt] = field(default_factory=dict)

    @classmethod
    def load(cls, path: Path) -> Ledger:
        ledger = cls(path=Path(path))
        if not ledger.path.exists():
            return ledger
        try:
            payload = json.loads(ledger.path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            # A corrupt ledger is not a reason to rebuild every topic ever attempted, and it is
            # not a reason to silently forget them either: the file is renamed and started fresh.
            corrupt = ledger.path.with_suffix(".corrupt.json")
            ledger.path.replace(corrupt)
            print(f"ledger.json was unreadable; kept as {corrupt.name} and started over", flush=True)
            return ledger
        for key, row in (payload.get("attempts") or {}).items():
            known = {f: row[f] for f in Attempt.__dataclass_fields__ if f in row}
            ledger.attempts[key] = Attempt(**known)
        return ledger

    def get(self, key: str) -> Attempt | None:
        return self.attempts.get(key)

    def blocks(self, key: str, *, retry_failed: bool = False) -> bool:
        """True when this topic must not be built again by a later pass.

        A transient failure is the one thing a pass re-opens on its own: on a saturated afternoon
        a whole pool can fail with 503s, and a loop that shelved every one of them would finish the
        day with an empty shelf and a full ledger.
        """
        attempt = self.attempts.get(key)
        if attempt is None:
            return False
        if attempt.status in FINAL_STATUSES:
            return True
        if attempt.transient:
            return False
        return not retry_failed

    def record(self, attempt: Attempt) -> None:
        previous = self.attempts.get(attempt.key)
        if previous is not None:
            attempt.attempts = previous.attempts + 1
        self.attempts[attempt.key] = attempt
        self.save()

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "updated_at": datetime.now(UTC).isoformat(timespec="seconds"),
            "count": len(self.attempts),
            "attempts": {key: attempt.to_dict() for key, attempt in sorted(self.attempts.items())},
        }
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        tmp.replace(self.path)

    def counts(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for attempt in self.attempts.values():
            counts[attempt.status] = counts.get(attempt.status, 0) + 1
        return counts


def candidate_key(title_or_url: str) -> str:
    """The ledger's identity for a topic: the Wikipedia title, case- and underscore-insensitive.

    Same reasoning as `Candidate.key` — the pools, the seeds and the pipeline's own slugs all
    spell the same article slightly differently, and a loop that rebuilt `The_Chernobyl_disaster`
    after building `Chernobyl disaster` would look like it was making progress.
    """
    tail = title_or_url.rstrip("/").split("/wiki/")[-1]
    return tail.split("#")[0].replace("_", " ").strip().casefold()


_CAUSE = re.compile(
    r"failed|error|exception|traceback|\b[45]\d\d\b|UNAVAILABLE|RESOURCE_EXHAUSTED|quota|timeout",
    re.I,
)


def failure_detail(run: GoldenRun) -> str:
    """What a build said when it stopped, which is usually not its last line.

    `build` ends with the stage it stopped at — a useful sentence on its own, and a useless one
    when the stage's actual answer, a few lines above, was Google saying it was at capacity. The
    loop's retry decision and the operator's log line both turn on that difference.
    """
    reason = failure_reason(run)
    if run.log_path is None or not run.log_path.exists():
        return reason
    tail = [line.strip() for line in run.log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    for line in reversed(tail[-40:]):
        if line != reason and _CAUSE.search(line):
            # Logging lines come out as "<timestamp> WARNING riffle.genai: <text>"; the timestamp
            # is the run's own clock and adds nothing the operator cannot look up.
            detail = re.sub(r"^\d{4}-\d\d-\d\d .*?\w+: ", "", line)
            if detail not in reason:
                return f"{reason}: {detail}" if reason else detail
            return reason
    return reason


def classify(run: GoldenRun, published_dir: Path) -> tuple[str, str]:
    """Where one build ended, as a ledger status plus the one-line reason.

    `build` exits 0 only when stage 8 published, so the exit code and the document are checked
    together rather than trusting either: a run that printed PUBLISHED but whose file is not in
    the directory the app reads is a failure the operator needs to see.
    """
    if run.exit_code == 0 and run.slug and (Path(published_dir) / f"{run.slug}.json").exists():
        return PUBLISHED, ""
    if run.deck_dir is not None and (run.deck_dir / "review-queue.json").exists():
        return REVIEW_QUEUE, failure_reason(run) or "stage 8 did not pass the deck"
    reason = failure_detail(run) or f"build exited {run.exit_code}"
    if looks_transient(reason):
        reason += " (transient; tried again on the next pass)"
    return FAILED, reason


def stopped_on_quota(runs: Sequence[GoldenRun]) -> str | None:
    """The quota message every failed build in this pass printed, when that is what happened.

    The loop decides whether to keep looping on this, so it asks for a *shared* reason rather than
    any: one article that failed on a broken redirect says nothing about the model's meter.
    """
    failed = [run for run in runs if run.exit_code]
    if not failed or len(failed) != len(runs):
        return None
    reasons = {failure_detail(run) for run in failed}
    if len(reasons) != 1:
        return None
    reason = reasons.pop()
    # genai matches quota out of an exception's text; a build's last log line is the same text
    # the exception carried, so the vocabulary lives in one place instead of being copied here.
    return reason if reason and is_quota_exhausted(RuntimeError(reason)) else None


@dataclass
class Selection:
    """What one pass found to build, and what stopped it finding more."""

    entries: list[GoldenEntry] = field(default_factory=list)
    rows: list[Assessment] = field(default_factory=list)
    blocked: int = 0

    @property
    def empty_because_of_the_ledger(self) -> bool:
        """True when the only reason there is nothing to build is that it has all been done.

        "Nothing cleared the threshold" and "everything here has already been built" look the same
        on the console and mean opposite things — the first is a rubric to tune, the second is a
        pool to widen — so the pass that prints either has to know which it is printing.
        """
        return not self.entries and self.blocked > 0 and not any(row.kept for row in self.rows)


def select(
    cfg: Config,
    *,
    max_topics: int,
    pool_size: int,
    ledger: Ledger,
    retry_failed: bool = False,
    sources: Sequence[str] | None = None,
    per_source: int | None = None,
    seeds: Sequence[str] = (),
    client: Any = None,
    wiki: Any = None,
    fetch: Callable[..., Any] | None = None,
    on_row: Callable[[Assessment], None] | None = None,
) -> Selection:
    """Stage 1 over a pool, minus what the ledger says has already been dealt with.

    Selection is *not* a second idea of what makes a good topic: the same `assess_all` runs, with
    the same configured threshold, and a candidate the loop has already built or already sent to
    the review queue is dropped before it is scored. Seeds (`--url`) go through the same gate — a
    URL is a request to consider an article, not permission to publish one.
    """
    from .curation import collect, merge
    from .curation.score import assess_all
    from .curation.sources import build_sources

    pool: list[Candidate] = []
    if sources:
        wanted = {str(name).strip().lower() for name in sources}
        available = build_sources(cfg, client=wiki)
        unknown = wanted - {source.name for source in available}
        if unknown:
            raise ValueError(
                f"unknown pool(s): {', '.join(sorted(unknown))}; configured: "
                + ", ".join(sorted(source.name for source in available))
            )
        chosen = [s for s in available if s.name in wanted]
        pool = collect(cfg, chosen, limit=pool_size, per_source=per_source)
    elif pool_size:
        pool = collect(cfg, build_sources(cfg, client=wiki), limit=pool_size, per_source=per_source)

    pool = merge(pool + [Candidate(title=candidate_key(url), url=url, sources=["cli"]) for url in seeds])

    fresh = [
        candidate
        for candidate in pool
        if not ledger.blocks(candidate_key(candidate.url or candidate.title), retry_failed=retry_failed)
    ]
    if not fresh:
        return Selection(rows=[], blocked=len(pool))

    kwargs: dict[str, Any] = {}
    if fetch is not None:
        kwargs["fetch"] = fetch
    rows = assess_all(cfg, fresh, client=client, wiki=wiki, on_row=on_row, **kwargs)

    kept = [row for row in rows if row.kept and (row.url or row.title)]
    kept.sort(key=lambda row: (-(row.score or 0), row.title))
    entries = [
        GoldenEntry(
            url=row.url,
            article_type=row.article_type or "unknown",
            note=f"score {row.score}/{row.threshold} ({', '.join(row.sources)})",
            position=index,
        )
        for index, row in enumerate(kept[:max_topics])
    ]
    return Selection(entries=entries, rows=rows, blocked=len(pool) - len(fresh))


@dataclass
class PassResult:
    """One pass, as it should be reported."""

    out: Path
    entries: list[GoldenEntry]
    runs: list[GoldenRun]
    published: list[str] = field(default_factory=list)
    review_queue: list[str] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)
    skipped_reason: str = ""
    stopped: str = ""
    cost_usd: float = 0.0
    reasons: dict[str, str] = field(default_factory=dict)

    @property
    def attempted(self) -> int:
        return len(self.runs)


def pass_cost(events_path: Path, run_ids: Iterable[str]) -> float:
    """What a pass spent, summed out of its own event log — the number `riffle report` will show."""
    from .tracking import read_events

    wanted = set(run_ids)
    total = 0.0
    for row in read_events(events_path):
        if row.get("run_id") in wanted and isinstance(row.get("cost_usd"), (int, float)):
            total += float(row["cost_usd"])
    return total


def run_pass(
    cfg: Config,
    *,
    entries: Sequence[GoldenEntry],
    ledger: Ledger,
    published_dir: Path,
    out: Path,
    offline: bool = False,
    overrides: Sequence[str] = (),
    diagnostic_sample_rate: float | None = None,
    skip_quality: bool = False,
    runner: Callable[[list[str]], int] | None = None,
    on_run: Callable[[GoldenRun], None] | None = None,
) -> PassResult:
    """Build every entry, publish into `published_dir`, and write what happened to the ledger.

    The building is `golden.run_set`, which is `riffle build` called in-process with its own run
    id and its own captured log per article — the same command a person types, so a flag that
    only works when typed by hand does not survive here either.
    """
    result = PassResult(out=out, entries=list(entries), runs=[])
    if not entries:
        result.skipped_reason = "nothing new to build"
        return result

    runs = run_set(
        entries,
        out,
        runner=runner,
        offline=offline,
        overrides=overrides,
        diagnostic_sample_rate=diagnostic_sample_rate,
        skip_quality=skip_quality,
        published_dir=published_dir,
        on_run=on_run,
    )
    result.runs = list(runs)
    for run in runs:
        status, reason = classify(run, published_dir)
        transient = status == FAILED and looks_transient(reason)
        title = run.slug or (run.entry.url.rsplit("/wiki/", 1)[-1] if run.entry.url else "unknown")
        attempt = Attempt(
            key=candidate_key(run.entry.url or title),
            title=title.replace("_", " "),
            status=status,
            tried_at=datetime.now(UTC).isoformat(timespec="seconds"),
            url=run.entry.url,
            run_id=run.run_id,
            reason=reason,
            transient=transient,
            document=str(Path(published_dir) / f"{run.slug}.json") if status == PUBLISHED else "",
        )
        ledger.record(attempt)
        buckets = {
            "published": result.published,
            "review_queue": result.review_queue,
            "failed": result.failed,
        }
        buckets[status].append(title)
        if reason:
            result.reasons[title] = reason
    result.cost_usd = pass_cost(out / "events.jsonl", [run.run_id for run in runs])
    result.stopped = stopped_on_quota(runs) or ""
    return result


def _stamp() -> str:
    return datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")


def cmd_loop(args: argparse.Namespace, cfg: Config) -> int:
    """`riffle loop`: pass after pass, until the budget runs out or the operator stops it."""
    from .curation.score import write_assessments
    from .genai import GeminiClient, GeminiError
    from .prompts import PromptBook
    from .wiki.api import MediaWikiClient

    published_dir = Path(args.published_dir) if args.published_dir else cfg.path("paths.published_dir")
    root = Path(args.out) if args.out else cfg.path("paths.out_dir") / "loop"
    ledger = Ledger.load(root / LEDGER_NAME)
    interval = max(0.0, float(args.interval_minutes))
    passes = 0 if args.forever else max(1, int(args.passes))
    published_total = 0
    failed_total = 0

    print(
        f"==> loop: up to {args.max_topics} topic(s) per pass from a pool of {args.pool_size}, "
        f"publishing into {published_dir}",
        file=sys.stderr,
    )

    # One scored candidate is one model call, so `--offline` is worth honouring here rather than
    # pretending a pass over the pool is free: offline, stage 1 falls back to its mechanical score
    # and the pass builds whatever the article's own shape clears.
    client = None
    if not cfg.offline:
        try:
            client = GeminiClient(cfg, PromptBook(cfg.path("paths.prompts_dir")))
        except GeminiError as exc:
            print(f"cannot start Gemini: {exc} (or use --offline)", file=sys.stderr)
            return 1

    index = 0
    while True:
        index += 1
        # The pass index is in the name because `--interval-minutes 0` is a thing someone will try,
        # and two passes sharing a directory would share — and so corrupt — one event log.
        out = root / f"{_stamp()}-pass{index}"
        scored: list[Assessment] = []

        # Default arguments bind the per-pass `scored`/`out` at definition time: without them the
        # closure would follow the loop variable and a late row would land in the next pass's list.
        def record_row(
            row: Assessment, _scored: list[Assessment] = scored, _out: Path = out
        ) -> None:
            _scored.append(row)
            write_assessments([row], root / "assessments.jsonl", run_id=_out.name)

        try:
            found = select(
                cfg,
                max_topics=args.max_topics,
                pool_size=args.pool_size,
                ledger=ledger,
                retry_failed=args.retry_failed,
                sources=args.sources,
                per_source=args.per_source,
                seeds=args.url or [],
                client=client,
                wiki=MediaWikiClient.create(cfg),
                on_row=record_row,
            )
        except ValueError as exc:
            print(str(exc), file=sys.stderr)
            return 2
        except Exception as exc:  # noqa: BLE001 - a pool that will not load is a stopped pass
            print(f"selection failed: {type(exc).__name__}: {exc}", file=sys.stderr)
            return 1

        if args.dry_run:
            print(
                f"pass {index}: {len(found.rows)} candidate(s) scored, {len(found.entries)} to build"
                + (f", {found.blocked} already dealt with" if found.blocked else ""),
                file=sys.stderr,
            )
            for entry in found.entries:
                print(f"  {entry.note:<28} {entry.url}", file=sys.stderr)
            if not found.entries:
                print(
                    "  the ledger has already dealt with this pool; widen it (--pool-size) "
                    "or pass --retry-failed"
                    if found.empty_because_of_the_ledger
                    else "  nothing cleared stage 1's threshold; the scores are in assessments.jsonl",
                    file=sys.stderr,
                )
            return 0

        result = run_pass(
            cfg,
            entries=found.entries,
            ledger=ledger,
            published_dir=published_dir,
            out=out,
            offline=cfg.offline,
            overrides=list(args.override or []),
            diagnostic_sample_rate=args.diagnostic_sample_rate,
            skip_quality=args.skip_quality,
        )
        published_total += len(result.published)
        failed_total += len(result.failed)

        print(
            f"pass {index}: {len(result.published)} published, {len(result.review_queue)} to review, "
            f"{len(result.failed)} failed"
            + (f" - ${result.cost_usd:.4f}" if result.cost_usd else "")
            + (f" ({result.skipped_reason})" if result.skipped_reason else ""),
            file=sys.stderr,
        )
        for title in result.published:
            print(f"  + {title}", file=sys.stderr)
        for title in result.review_queue:
            print(f"  ? {title} (stage 8 refused it; see {out})", file=sys.stderr)
        for title in result.failed:
            print(f"  ! {title} - {result.reasons.get(title, '')}".rstrip(" -"), file=sys.stderr)
        if result.stopped:
            print(f"\n  stopped: {result.stopped}", file=sys.stderr)
            print("  The meter has to refill; repeating the pass now would only fail again.", file=sys.stderr)
            return 1

        if passes and index >= passes:
            break
        if interval:
            time.sleep(interval)

    counts = ", ".join(f"{count} {status}" for status, count in sorted(ledger.counts().items()))
    print(f"\nledger: {counts} - {root / LEDGER_NAME}", file=sys.stderr)
    if published_total:
        print(f"the app picks {published_dir} up on its next import pass", file=sys.stderr)

    # Nothing to do is a success, and so is a deck stage 8 refused on its way to the review queue:
    # that is the pipeline working. A build that died is what a scheduled run wants to hear about,
    # and only when the whole run produced nothing - a pass that published two decks and lost one
    # to a 503 is a pass worth keeping.
    return 1 if failed_total and not published_total else 0
