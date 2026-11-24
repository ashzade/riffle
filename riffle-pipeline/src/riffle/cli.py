"""`riffle` command line entrypoint.

Subcommands map onto spec stages. A stage that has not landed yet is reported
instead of silently doing nothing.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

from .config import Config
from .golden import ARTICLE_TYPES as GOLDEN_TYPES
from .loop import cmd_loop
from .prompts import PromptBook
from .tracking import new_run_id, write_json

#: Populated as stages are implemented; keys are spec stages.
COMMANDS: dict[str, str] = {
    "doctor": "check config, prompts, API key and optional spaCy",
    "curate": "stage 1: pre-filter a candidate pool and score its narrative potential",
    "fetch": "stage 2: fetch + clean an article into numbered sentences",
    "validate": "stage 4: deterministic validators over a written deck",
    "plan": "stage 3+4: plan a deck from a fetched article and gate it",
    "judge": "stage 5: reader-test a written deck, card by card",
    "repair": "stage 6: run the repair loop over a judged deck",
    "quality": "stage 7: rate a finished deck on arc, flow, hook and redundancy",
    "publish": "stage 8: assemble the final deck JSON with validation and tracking",
    "build": "stages 2-8 in one command: article -> published deck JSON",
    "report": "stage 9: drop-rate and coverage metrics from the event log",
    "golden": "run the golden set and record the §9.3 baseline the spec asks for",
    "loop": "curate and build on a schedule, publishing into the directory the app reads",
}


def build_parser() -> argparse.ArgumentParser:
    from .curation import ARTICLE_TYPES

    parser = argparse.ArgumentParser(prog="riffle", description=__doc__)
    parser.add_argument("--config", type=Path, default=None, help="path to config yaml")
    parser.add_argument("--override", type=Path, action="append", default=[], help="extra config to merge")
    parser.add_argument("-v", "--verbose", action="store_true")
    parser.add_argument("--offline", action="store_true", help="do not call Gemini")
    sub = parser.add_subparsers(dest="command")

    # Stages share flags: `riffle build` runs the chain under a single run_id (§9.1 groups by
    # run), a staged run that was interrupted can be resumed under the id it printed, and
    # --article-type overrides the tag curation would otherwise be asked for (§9.1's other
    # grouping key).
    stage = argparse.ArgumentParser(add_help=False)
    stage.add_argument("--run-id", default=None,
                       help="run id to tag this stage's event rows with (default: a new one)")
    stage.add_argument(
        "--diagnostic-sample-rate",
        type=float,
        default=None,
        metavar="RATE",
        help="stage 9.2: fraction of dropped/repaired cards to ask about"
        " (default: diagnostics.sample_rate; the golden set uses 1.0)",
    )
    stage.add_argument("--article-type", default=None, choices=list(ARTICLE_TYPES),
                       help="override the article_type tag §9.1 groups metrics by "
                            "(default: this article's curation row)")

    doctor = sub.add_parser("doctor", help=COMMANDS["doctor"])
    doctor.add_argument("--json", action="store_true")

    fetch = sub.add_parser("fetch", help=COMMANDS["fetch"])
    group = fetch.add_mutually_exclusive_group(required=True)
    group.add_argument("--url", help="article URL or title")
    group.add_argument("--wikitext-file", type=Path, help="clean from a local wikitext file (no network)")
    group.add_argument("--from-json", type=Path, help="reload a previously saved article JSON")
    fetch.add_argument("--title", default=None, help="title to use with --wikitext-file")
    fetch.add_argument("--revision", default=None, help="revision id to pin (with --wikitext-file)")
    fetch.add_argument("--out", type=Path, default=None, help="where to write the article JSON")
    fetch.add_argument("--json", action="store_true", help="print the article JSON to stdout")
    fetch.add_argument("--sentences", action="store_true", help="print the [S12] numbered sentences")

    plan = sub.add_parser("plan", parents=[stage], help=COMMANDS["plan"])
    plan.add_argument("--article", type=Path, required=True, help="article.json from `riffle fetch`")
    plan.add_argument("--out", type=Path, default=None, help="deck directory (default: out/decks/<slug>)")
    plan.add_argument("--json", action="store_true", help="print the deck JSON instead of the summary")
    plan.add_argument("--keep-going", action="store_true",
                      help="write deck.json even when the validators reject it")

    judge = sub.add_parser("judge", parents=[stage], help=COMMANDS["judge"])
    judge.add_argument("deck", type=Path, help="path to deck.json")
    judge.add_argument("--article", type=Path, default=None,
                       help="article.json (default: sibling of deck.json)")
    judge.add_argument("--out", type=Path, default=None,
                       help="where to write judge.json (default: next to deck.json)")
    judge.add_argument("--json", action="store_true", help="print the verdicts as JSON")

    repair = sub.add_parser("repair", parents=[stage], help=COMMANDS["repair"])
    repair.add_argument("deck", type=Path, help="path to deck.json")
    repair.add_argument("--article", type=Path, default=None,
                        help="article.json (default: sibling of deck.json)")
    repair.add_argument("--judge", type=Path, default=None,
                        help="judge.json from `riffle judge` (default: sibling of deck.json)")
    repair.add_argument("--out", type=Path, default=None,
                        help="repaired deck path (default: deck.repaired.json beside deck.json)")
    repair.add_argument("--in-place", action="store_true",
                        help="overwrite deck.json instead of writing deck.repaired.json")
    repair.add_argument("--json", action="store_true", help="print the repair report as JSON")

    publish = sub.add_parser("publish", parents=[stage], help=COMMANDS["publish"])
    publish.add_argument("deck", type=Path, help="path to deck.json or deck.repaired.json")
    publish.add_argument("--article", type=Path, default=None,
                         help="article.json (default: sibling of deck.json)")
    publish.add_argument("--judge", type=Path, default=None,
                         help="judge.json (default: sibling; omitted -> no reader-test codes)")
    publish.add_argument("--repair", type=Path, default=None, help="repair.json (default: sibling)")
    publish.add_argument("--quality", type=Path, default=None,
                         help="quality.json (default: sibling; omitted -> gated on hard constraints)")
    publish.add_argument("--out", type=Path, default=None,
                         help="output directory (default: paths.published_dir, or the deck's own "
                              "directory when the deck is not publishable)")
    publish.add_argument("--json", action="store_true", help="print the document as JSON")

    quality = sub.add_parser("quality", parents=[stage], help=COMMANDS["quality"])
    quality.add_argument("deck", type=Path, help="path to deck.json or deck.repaired.json")
    quality.add_argument("--article", type=Path, default=None,
                         help="article.json (default: sibling of deck.json)")
    quality.add_argument("--repair", type=Path, default=None,
                         help="repair.json, so the reviewer knows what the loop did")
    quality.add_argument("--out", type=Path, default=None,
                         help="where to write quality.json (default: next to deck.json)")
    quality.add_argument("--json", action="store_true", help="print the scores as JSON")

    build = sub.add_parser("build", parents=[stage], help=COMMANDS["build"])
    source = build.add_mutually_exclusive_group(required=True)
    source.add_argument("--url", help="article URL or title to fetch, plan, judge, repair and publish")
    source.add_argument("--article", type=Path, help="article.json from a previous `riffle fetch`")
    build.add_argument("--title", default=None, help="title for --article when it has none")
    build.add_argument("--deck-dir", type=Path, default=None,
                       help="where deck artifacts go (default: paths.decks_dir/<slug>)")
    build.add_argument("--published-dir", type=Path, default=None,
                       help="where the document goes (default: paths.published_dir)")
    build.add_argument("--skip-quality", action="store_true",
                       help="skip the whole-deck call; publish is then gated on the hard constraints alone")
    build.add_argument("--json", action="store_true", help="print the run as JSON instead of the stage log")

    report = sub.add_parser("report", help=COMMANDS["report"])
    report.add_argument("--events", type=Path, default=None,
                        help="event log to read (default: paths.events_log)")
    report.add_argument("--since", default=None,
                        help="only runs from this date, e.g. 2026-11-01")
    report.add_argument("--by", default=None, choices=("article_type", "outcome", "stage"),
                        help="cut the metrics by a key instead of over every run")
    report.add_argument("--runs", type=int, default=10,
                        help="how many per-run one-line summaries to print (0 for all)")
    report.add_argument("--snapshot", action="store_true",
                        help="write this window's metrics to out/metrics/<iso-week>.json")
    report.add_argument(
        "--decks",
        type=Path,
        default=None,
        metavar="DIR",
        help="stage 9.5: where deck artifacts are, for --sample (default: decks/ beside the event log)",
    )
    report.add_argument("--sample", type=int, default=0, metavar="N",
                        help="also write N dropped cards to out/metrics/dropped-cards.json")
    report.add_argument("--json", action="store_true", help="machine-readable output")
    report.add_argument("--fail-on-breach", action="store_true",
                        help="exit 1 when a threshold is breached (for a scheduled run)")

    golden = sub.add_parser("golden", help=COMMANDS["golden"])
    golden.add_argument("--manifest", type=Path, default=None, metavar="PATH",
                        help="golden set manifest (default: golden.manifest)")
    golden.add_argument("--out", type=Path, default=None, metavar="DIR",
                        help="where this run's log, decks and logs go (default: out/golden/<utc time>)")
    golden.add_argument("--only", nargs="+", default=None, choices=list(GOLDEN_TYPES),
                        help="run just these article_types (a pilot, or one group's regression)")
    golden.add_argument("--limit", type=int, default=0, help="stop after this many articles")
    golden.add_argument("--diagnostic-sample-rate", type=float, default=None, metavar="RATE",
                        help="§9.2 sampling for this set (default: diagnostics.golden_set_sample_rate)")
    golden.add_argument("--skip-quality", action="store_true",
                        help="forward --skip-quality to every build (cheapens the set; §9.3's "
                             "quality_score_delta then has no data)")
    golden.add_argument("--record", type=Path, default=None, metavar="PATH",
                        help="also write this run as the reference baseline here")
    golden.add_argument("--compare", type=Path, default=None, metavar="PATH",
                        help="judge this run against a recorded baseline")
    golden.add_argument("--fail-on-breach", action="store_true",
                        help="exit 1 when a §9.4 threshold says verbatim is too restrictive")
    golden.add_argument("--fail-on-regression", action="store_true",
                        help="exit 1 when --compare finds a metric worse than the baseline")
    golden.add_argument("--json", action="store_true", help="machine-readable output")

    loop = sub.add_parser("loop", help=COMMANDS["loop"])
    loop.add_argument("--max-topics", type=int, default=3, metavar="N",
                      help="decks to build per pass (a deck is ~140 model calls; default 3)")
    loop.add_argument("--pool-size", type=int, default=25, metavar="N",
                      help="candidates for stage 1 to score per pass; every candidate is fetched "
                           "and scored, so the pool is a cost of its own (default 25)")
    loop.add_argument("--source", action="append", default=None, dest="sources",
                      help="score only these pools: featured, good, pageviews (default: curation.sources)")
    loop.add_argument("--per-source", type=int, default=None, metavar="N",
                      help="titles to ask each pool for (default: curation.max_candidates_per_source)")
    loop.add_argument("--url", action="append", default=[], metavar="URL",
                      help="consider this article too; repeatable. A URL is a request to score an "
                           "article, not permission to publish one.")
    loop.add_argument("--interval-minutes", type=float, default=60.0, metavar="MIN",
                      help="wait this long between passes (default 60)")
    loop.add_argument("--passes", type=int, default=1, metavar="N",
                      help="passes to make before exiting (default 1)")
    loop.add_argument("--forever", action="store_true",
                      help="keep passing until interrupted, which is what a dev server starts")
    loop.add_argument("--retry-failed", action="store_true",
                      help="also re-attempt topics whose build failed for a reason that will not "
                           "clear on its own. Transient failures (503, a full meter, a timeout) are "
                           "retried anyway; a published deck and a review-queue deck never are.")
    loop.add_argument("--published-dir", type=Path, default=None, metavar="DIR",
                      help="where decks are published (default: paths.published_dir, which is where "
                           "the app looks)")
    loop.add_argument("--out", type=Path, default=None, metavar="DIR",
                      help="where the ledger and each pass's run directory go (default: out/loop)")
    loop.add_argument("--diagnostic-sample-rate", type=float, default=None, metavar="RATE",
                      help="forward §9.2 sampling to every build")
    loop.add_argument("--skip-quality", action="store_true",
                      help="forward --skip-quality to every build")
    loop.add_argument("--dry-run", action="store_true",
                      help="score the pool and print what would be built; build nothing")

    validate = sub.add_parser("validate", help=COMMANDS["validate"])
    validate.add_argument("deck", type=Path, help="path to deck.json")
    validate.add_argument("--article", type=Path, default=None,
                          help="path to article.json (defaults to the sibling file)")
    validate.add_argument("--json", action="store_true")

    curate = sub.add_parser("curate", help=COMMANDS["curate"])
    curate.add_argument("--source", action="append", default=None, dest="sources",
                        help="candidate pool: featured, good, pageviews (default: curation.sources)")
    curate.add_argument("--title", action="append", default=[], dest="titles",
                        help="score this article too; repeatable (a shortlist you made by hand)")
    curate.add_argument("--limit", type=int, default=None, help="stop after this many candidates")
    curate.add_argument("--per-source", type=int, default=None,
                        help="titles to take from each pool (default: curation.max_candidates_per_source)")
    curate.add_argument("--out", type=Path, default=None,
                        help="candidate JSONL to append to (default: out/curation/<date>.jsonl)")
    curate.add_argument("--json", action="store_true", help="print the assessments as JSON")

    for name, help_text in _planned_commands().items():
        if name in COMMANDS:
            continue
        stub = sub.add_parser(name, help=help_text)
        stub.set_defaults(stubbed=True)
    return parser


def _planned_commands() -> dict[str, str]:
    """Stages that have a parser but no implementation yet.

    Every stage in the spec is wired, so this is empty; the mechanism stays because a phase
    boundary is exactly where a command that silently does nothing is worst.
    """
    return {}


def load_config(args: argparse.Namespace) -> Config:
    cfg = Config.load(args.config, args.override)
    if args.offline:
        cfg.offline = True
    return cfg


def load_prompts(cfg: Config) -> PromptBook:
    return PromptBook(cfg.path("paths.prompts_dir"))


def _emit(args: argparse.Namespace):
    """A `print` the stage commands use for their human summary.

    `riffle build` runs these stages with `quiet=True` and reads the lines back, so the
    one-command path and the staged path cannot drift into reporting different things — there
    is one implementation of what a stage says, not two.
    """
    if getattr(args, "quiet", False):
        collected = getattr(args, "collected", None)

        def emit(text: str = "", **kwargs: object) -> None:
            if kwargs.get("file") is not None:
                print(text, **kwargs)  # a diagnostic is not part of the stage's report
            elif collected is not None:
                collected.append(str(text))

        return emit
    return lambda text="", **kwargs: print(text, **kwargs)


def _events(cfg: Config, args: argparse.Namespace, *, slug: str, revision_id: str, url: str = ""):
    """The run's event log, carrying `--run-id` when one was given.

    §9.1's metrics group by run, and a pipeline execution is one run: without a shared id the
    rows of a single `riffle build` would look like six unrelated deck runs, and a staged run
    that was interrupted and resumed would look like two.

    `article_type` (§9.1's other grouping key) is tagged at curation and carried by nothing
    downstream, so it is looked up from the day's curation file unless `--article-type` says
    otherwise. A deck nobody curated stays `unknown` in the report rather than being guessed.
    """
    from .curation import article_type_lookup
    from .tracking import EventLog

    return EventLog(
        cfg.path("paths.events_log"),
        slug=slug,
        revision_id=revision_id,
        article_type=getattr(args, "article_type", None) or article_type_lookup(cfg, slug=slug, url=url),
        run_id=getattr(args, "run_id", None) or new_run_id(),
    )


def _record(args: argparse.Namespace, key: str, value: str) -> None:
    """Hand an artifact path back to whoever is chaining the stages together."""
    sink = getattr(args, "artifacts", None)
    if isinstance(sink, dict):
        sink[key] = value


def cmd_curate(args: argparse.Namespace, cfg: Config) -> int:
    """Stage 1: build a pool, throw away what cannot be a deck, score the rest.

    The output is a shortlist plus the reason every rejected article was rejected, appended to
    a JSONL file: §1 asks for the scores to be *stored*, because the only way to learn whether
    the threshold is right is to compare it later against the decks that were built from the
    articles it kept.

    Nothing downstream treats a high score as permission. This ranks what is worth building;
    stages 4-7 are still what decide whether an article became a deck.
    """
    from .curation import Candidate, assess_all, build_sources, collect, merge, write_assessments
    from .genai import GeminiClient, GeminiError
    from .wiki.api import MediaWikiClient

    pool: list[Candidate] = []
    if args.sources:
        wanted = {str(name).strip().lower() for name in args.sources}
        sources = build_sources(cfg)
        unknown = wanted - {source.name for source in sources}
        if unknown:
            names = ", ".join(sorted(source.name for source in sources))
            print(f"unknown pool(s): {', '.join(sorted(unknown))}; configured: {names}", file=sys.stderr)
            return 1
        pool = collect(cfg, [source for source in sources if source.name in wanted],
                       limit=args.limit, per_source=args.per_source)
    elif not args.titles:
        pool = collect(cfg, build_sources(cfg), limit=args.limit, per_source=args.per_source)

    # `--title` is the pluggable-source design seen from the other side: a person with a list
    # of their own is a source, and it should not need a config edit to be one.
    if args.titles:
        pool = merge(pool + [Candidate(title=title, sources=["titles"]) for title in args.titles])
    if args.limit:
        pool = pool[: args.limit]
    if not pool:
        print("every pool returned nothing; check the network or pass --title", file=sys.stderr)
        return 1

    try:
        # Offline scores articles mechanically instead of asking Gemini, exactly as the deck
        # stages do; the Wikipedia calls are still real, because "offline" means no model.
        client = None if cfg.offline else GeminiClient(cfg, load_prompts(cfg))
    except GeminiError as exc:
        print(f"cannot start Gemini: {exc} (or use --offline)", file=sys.stderr)
        return 1

    destination = args.out or (
        cfg.path("paths.out_dir") / "curation" / f"{date.today().isoformat()}.jsonl"
    )
    threshold = int(cfg.get("curation.score_threshold", 7))
    wiki = MediaWikiClient.create(cfg)
    print(f"pool: {len(pool)} candidate(s) -> {destination}", file=sys.stderr)

    rows: list = []

    def record(row) -> None:
        rows.append(row)
        # Written as it happens: a pass over Featured articles is hundreds of fetches, and
        # losing the first two hundred to a Ctrl-C would make the rest unaffordable.
        write_assessments([row], destination)
        print(
            f"{row.status:<15} {str(row.score if row.score is not None else '-'):>3}  {row.title}"
            + (f"  - {row.reason or row.error}" if row.reason or row.error else ""),
            file=sys.stderr,
        )

    assess_all(cfg, pool, client=client, wiki=wiki, on_row=record)

    if args.json:
        print(json.dumps([row.to_dict() for row in rows], ensure_ascii=False, indent=2))
        return 0

    counts: dict[str, int] = {}
    for row in rows:
        counts[row.status] = counts.get(row.status, 0) + 1
    kept = [row for row in rows if row.kept]
    cost = sum(row.cost_usd for row in rows)
    print(f"candidates:   {len(rows)}")
    note = "  (offline: heading vocabulary, not a judgement)" if cfg.offline else ""
    print(f"threshold:    {threshold}{note}")
    print(f"kept:         {len(kept)}")
    for status in ("prefiltered", "below_threshold", "fetch_failed", "score_failed"):
        if counts.get(status):
            print(f"{status + ':':<14} {counts[status]}")
    print(f"file:         {destination}")
    if cost:
        print(f"cost:         ${cost:.4f}")
    if kept:
        print()
        print("next:         riffle fetch --url <url> && riffle plan --article <article.json>")
    return 0


def cmd_fetch(args: argparse.Namespace, cfg: Config) -> int:
    from .wiki import article_from_wikitext, fetch_article, load_article, prefilter_reason, save_article

    if args.from_json:
        article = load_article(args.from_json)
    elif args.wikitext_file:
        title = args.title or args.wikitext_file.stem
        article = article_from_wikitext(
            args.wikitext_file.read_text(encoding="utf-8"),
            title=title,
            revision_id=args.revision or "local",
            url=f"local://{title}",
            language=cfg.get("fetch.language", "en"),
            strip_sections=cfg.get("fetch.strip_sections", []),
            clean_lede_sentence=bool(cfg.get("fetch.clean_lede", True)),
        )
    else:
        article = fetch_article(cfg, args.url)

    default_dir = cfg.path("paths.out_dir") / "articles"
    out_path = save_article(article, args.out or default_dir)

    if args.json:
        print(json.dumps(article.to_dict(), ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    if args.sentences:
        print(article.numbered_lines())
        print(
            f"# {len(article.sentences)} sentences, {article.word_count} words, "
            f"revision {article.revision_id}",
            file=sys.stderr,
        )
        return 0

    reason = prefilter_reason(
        article,
        min_words=int(cfg.get("curation.min_words", 1500)),
        min_sections=int(cfg.get("curation.min_sections", 3)),
    )
    _record(args, "article", str(out_path))
    emit = _emit(args)
    if getattr(args, "quiet", False) and reason:
        # `build` refuses to plan an article the stage 1 pre-filter rejects, so the reason has
        # to be reachable from the chain rather than only visible to a person reading a tty.
        _record(args, "prefilter", reason)
    emit(f"title:        {article.title}")
    emit(f"revision:     {article.revision_id}")
    emit(f"url:          {article.url}")
    emit(f"saved:        {out_path}")
    emit(f"sections:     {len(article.sections)}")
    emit(f"sentences:    {len(article.sentences)} (S1..S{article.last_sentence_id})")
    emit(f"images:       {len(article.images)}")
    emit(f"words:        {article.word_count}")
    emit(f"prefilter:    {reason or 'pass'}")
    for note in article.notes:
        emit(f"lede cleanup: {note}")
    for warning in article.warnings:
        emit(f"warning:      {warning}")
    return 0


def cmd_plan(args: argparse.Namespace, cfg: Config) -> int:
    """Stage 3 plus the stage 4 gate: article.json in, deck.json out.

    `--offline` plans deterministically (no key, no cost), which is how the later
    stages are exercised; without it the plan comes from the planner prompt.
    """
    from .deck import build_deck, validate_deck
    from .deck.models import PlanError
    from .deck.plan import heuristic_plan, plan_deck
    from .genai import GeminiClient, GeminiError
    from .wiki.fetch import load_article, save_article

    try:
        article = load_article(args.article)
    except (OSError, ValueError, KeyError) as exc:
        print(f"cannot load article: {exc}", file=sys.stderr)
        return 1

    events = _events(
        cfg, args, slug=article.slug, revision_id=article.revision_id, url=getattr(article, "url", "")
    )
    try:
        if cfg.offline:
            result = heuristic_plan(article, cfg)
        else:
            client = GeminiClient(cfg, load_prompts(cfg), log=events)
            result = plan_deck(article, client, cfg)
    except (PlanError, GeminiError) as exc:
        # The spec's outcome vocabulary is published/truncated/discarded/review_queue, and
        # stage 9 counts `discarded` as the deck-discard rate. A deck that never got a plan
        # was discarded; inventing a fifth value here would quietly drop it out of that rate.
        events.emit("plan", "deck_outcome", outcome="discarded", reason=f"planning failed: {exc}")
        print(f"planning failed: {exc}", file=sys.stderr)
        return 1

    try:
        deck = build_deck(article, result.plan)
    except Exception as exc:  # noqa: BLE001 - SpanError and friends: a bad plan, not a crash
        events.emit("plan", "deck_outcome", outcome="discarded", reason=f"building failed: {exc}")
        print(f"cannot build the deck: {exc}", file=sys.stderr)
        return 1

    deck.problems = validate_deck(deck, cfg)
    for card in deck.cards:
        events.emit(
            "plan",
            "card_planned",
            card=card.index,
            start=card.span.start,
            end=card.span.end,
            chapter=card.chapter,
        )

    directory = (args.out or cfg.path("paths.decks_dir")) / article.slug
    directory.mkdir(parents=True, exist_ok=True)
    article_path = save_article(article, directory / "article.json")
    deck_path = directory / "deck.json"
    _record(args, "article", str(article_path))
    payload = json.dumps(deck.to_dict(), ensure_ascii=False, indent=2, sort_keys=True)

    if args.json:
        print(payload)
    written = deck.problems.passed or args.keep_going or getattr(args, "quiet", False)
    if written:
        deck_path.write_text(payload + "\n", encoding="utf-8")
        _record(args, "deck", str(deck_path))

    # `deck_outcome` is the spec's terminal event for a run: only emitted when run standalone
    # (`riffle build` delegates terminal outcome emission to `publish` or a stopping stage).
    if not getattr(args, "in_chain", False):
        events.emit(
            "validate",
            "deck_outcome",
            outcome="published" if deck.problems.passed else ("review_queue" if written else "discarded"),
            planner=result.source,
            cards_planned=sum(len(chapter.cards) for chapter in result.plan.chapters),
            cards_final=deck.card_count,
            chapters=len(deck.chapters),
            errors=len(deck.problems.errors),
            flags=len(deck.problems.flags),
            codes=deck.problems.codes,
            cost_usd=result.cost_usd,
            path=str(deck_path) if written else None,
        )
    else:
        # The chain still records that stage 4 ran and what it saw; only the terminal
        # `deck_outcome` is delegated downstream so a run logs exactly one outcome.
        events.emit(
            "validate",
            "gate_checked",
            passed=deck.problems.passed,
            cards_final=deck.card_count,
            chapters=len(deck.chapters),
            errors=len(deck.problems.errors),
            flags=len(deck.problems.flags),
            codes=deck.problems.codes,
        )

    if args.json:
        return 0 if deck.problems.passed else 1

    emit = _emit(args)
    _record(args, "gate", "pass" if deck.problems.passed else "fail")
    emit(f"title:        {deck.title}")
    emit(f"planner:      {result.source}" + (f" ({result.model})" if result.model else ""))
    emit(f"cards:        {deck.card_count} in {len(deck.chapters)} chapters")
    emit(f"deck:         {deck_path if written else '(not written)'}")
    for problem in deck.problems.items:
        where = f"card {problem.card_index}" if problem.card_index else (
            f"S{problem.sentence_id}" if problem.sentence_id else "deck"
        )
        emit(f"  {problem.severity.upper():5} {problem.rule_id:11} {where}: {problem.message}")
    emit("PASS" if deck.problems.passed else f"FAIL ({len(deck.problems.errors)} errors)")
    return 0 if deck.problems.passed else 1


def cmd_judge(args: argparse.Namespace, cfg: Config) -> int:
    """Stage 5: ask a model, card by card, whether a reader can follow the deck.

    The deck is re-validated first because the judge is told what the deterministic
    checks suspect; judging a deck whose stage 4 findings were never computed would
    waste the call. Verdicts are written beside the deck and never change it.
    """
    from .deck import load_deck, validate_deck
    from .deck.judge import heuristic_judge, judge_deck
    from .genai import GeminiClient, GeminiError

    article_path = args.article or args.deck.parent / "article.json"
    try:
        loaded = load_deck(args.deck, article_path)
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as exc:
        print(f"cannot load deck: {exc}", file=sys.stderr)
        return 1
    deck = loaded.deck
    deck.problems = validate_deck(deck, cfg)

    events = _events(
        cfg, args, slug=deck.slug, revision_id=deck.revision_id, url=getattr(deck, "source_url", "")
    )
    try:
        if cfg.offline:
            result = heuristic_judge(deck, cfg)
        else:
            client = GeminiClient(cfg, load_prompts(cfg), log=events)
            result = judge_deck(deck, client, cfg, events=events)
    except (GeminiError, ValueError) as exc:
        print(f"judging failed: {exc}", file=sys.stderr)
        return 1

    # `card_failed` is logged here rather than inside the judge so offline and model
    # verdicts land in the same metric (spec 9.1: caught_by says who found it).
    for verdict in result.failing:
        events.emit(
            "judge",
            "card_failed",
            card=verdict.card,
            card_index=verdict.card,
            codes=verdict.codes,
            reason_codes=verdict.codes,
            caught_by="judge",
            iteration=0,
            evidence=verdict.evidence,
            notes=verdict.notes,
            source=result.source,
        )

    out_path = args.out or args.deck.parent / "judge.json"
    payload = json.dumps(result.to_dict(), ensure_ascii=False, indent=2, sort_keys=True)
    out_path.write_text(payload + "\n", encoding="utf-8")
    _record(args, "judge", str(out_path))
    _record(args, "judge_passed", "pass" if result.passed else "fail")

    if args.json:
        print(payload)
        return 0 if result.passed else 1

    emit = _emit(args)
    emit(f"deck:   {deck.slug} @ {deck.revision_id}")
    emit(f"judge:  {result.source}" + (f" ({result.model})" if result.model else ""))
    emit(f"cards:  {len(result.passing)} pass, {len(result.failing)} fail"
         + (f" after {result.isolated_calls} isolated re-checks" if result.isolated_calls else ""))
    for verdict in result.failing:
        emit(f"  card {verdict.card:2} {','.join(verdict.codes):24} {verdict.notes}")
        if verdict.evidence:
            emit(f"        evidence: {'; '.join(verdict.evidence[:4])}")
    emit(f"verdicts: {out_path}")
    emit("READABLE" if result.passed else f"NEEDS REPAIR ({len(result.failing)} cards)")
    return 0 if result.passed else 1


def cmd_repair(args: argparse.Namespace, cfg: Config) -> int:
    """Stage 6: move sentences around until the failing cards pass, or say why not.

    The loop edits the *plan* — a card is a sentence range — so every repair here is a
    re-cut out of the same article. Judge verdicts are read from `judge.json` when it is
    beside the deck; offline, only what the validators proved is repaired, since a guess
    about what a reader would complain about is not a finding. Live runs re-judge after
    each round, which is the only way to learn that a repair satisfied the complaint.
    """
    from .deck import load_deck, plan_from_deck, validate_deck
    from .deck.judge import judge_deck, judge_result_from_dict
    from .deck.repair import STRATEGIES, repair_deck
    from .genai import GeminiClient, GeminiError

    article_path = args.article or args.deck.parent / "article.json"
    try:
        loaded = load_deck(args.deck, article_path)
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as exc:
        print(f"cannot load deck: {exc}", file=sys.stderr)
        return 1
    deck = loaded.deck
    min_cards = int(cfg.get("publishing.min_final_cards", 8))
    deck.problems = validate_deck(deck, cfg, min_cards=min_cards)

    judge_path = args.judge or args.deck.parent / "judge.json"
    verdicts = None
    if args.judge is not None and not judge_path.exists():
        print(f"no judge verdicts at {judge_path}", file=sys.stderr)
        return 1
    if judge_path.exists():
        try:
            verdicts = judge_result_from_dict(json.loads(judge_path.read_text(encoding="utf-8")))
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            print(f"cannot read judge verdicts: {exc}", file=sys.stderr)
            return 1

    events = _events(
        cfg, args, slug=deck.slug, revision_id=deck.revision_id, url=getattr(deck, "source_url", "")
    )
    plan = plan_from_deck(deck)
    rejudge = None
    client = None
    if not cfg.offline:
        try:
            client = GeminiClient(cfg, load_prompts(cfg), log=events)

            def _rejudge(candidate):  # stage 5 again, on the repaired deck
                candidate.problems = validate_deck(candidate, cfg, min_cards=min_cards)
                return judge_deck(candidate, client, cfg, events=events)

            rejudge = _rejudge
        except (GeminiError, ValueError) as exc:
            print(f"cannot start the judge for re-checks: {exc}", file=sys.stderr)
            return 1

    try:
        outcome = repair_deck(deck, plan, cfg, verdicts=verdicts, events=events, rejudge=rejudge)
    except ValueError as exc:
        print(f"repair failed: {exc}", file=sys.stderr)
        return 1

    # `review_queue` means the loop produced a deck that passes the code but that no
    # judge has re-read: kept on disk for a person, never counted as a publish.
    publishable = outcome.status in ("published", "truncated")
    writeable = publishable or outcome.status == "review_queue"
    if not getattr(args, "in_chain", False) or not writeable:
        events.deck_outcome(
            outcome=outcome.status,
            cards_planned=outcome.cards_planned,
            cards_final=outcome.deck.card_count if writeable else 0,
            reason=outcome.reason,
        )

    deck_path = args.deck if args.in_place else (args.out or args.deck.parent / "deck.repaired.json")
    report_path = deck_path.parent / "repair.json"
    payload = json.dumps(outcome.to_dict(), ensure_ascii=False, indent=2, sort_keys=True)
    report_path.write_text(payload + "\n", encoding="utf-8")
    _record(args, "repair_report", str(report_path))
    _record(args, "repair_status", outcome.status)
    if writeable:
        _record(args, "repaired_deck", str(deck_path))
        deck_path.write_text(
            json.dumps(outcome.deck.to_dict(), ensure_ascii=False, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )

    # Stage 9.2: ask, for the cards this run lost or rewrote, whether one substitution would have
    # saved them. Deliberately after the loop and after the artifact: the answer is only counted,
    # so running it inside the loop would let a diagnostic shape the deck it is measuring.
    #
    # A review-queue deck is included on purpose. §9.1's card_drop_rate counts every drop row,
    # so measuring fixability only on published decks would compute the ratio over a different
    # population than the rate it is read against. A *discarded* deck is excluded, because 9.1
    # discards its card-level signals too.
    diag: dict[str, Any] | None = None
    if client is None:
        diag = {"skipped": "offline: there is no model to ask"}
    elif not cfg.get("diagnostics.rewrite_fixable", True):
        diag = {"skipped": "off in config (diagnostics.rewrite_fixable)"}
    elif outcome.status == "discarded":
        diag = {"skipped": "the deck was discarded, so its cards are not in §9.1's numerator either"}
    else:
        from .deck.diagnostics import diagnose

        try:
            diag = diagnose(
                cfg,
                deck=outcome.deck,
                plan=plan,
                outcome=outcome,
                client=client,
                events=events,
                url=getattr(deck, "source_url", "") or getattr(args, "url", "") or "",
                # left None on purpose: the event log resolved `article_type` for the whole run
                # (flag, then this slug's curation row) and its rows inherit it from there
                article_type=None,
                # the codes a repaired card failed are the judge's finding about it, which the
                # repair attempt itself does not repeat
                codes_by_card=(
                    {} if verdicts is None else {v.card: list(v.codes) for v in verdicts.verdicts}
                ),
                rate=getattr(args, "diagnostic_sample_rate", None),
            ).to_dict()
        except Exception as exc:  # noqa: BLE001 - a diagnostic that cannot run is not a failed repair
            print(f"repair: the rewrite-fixable diagnostic did not run: {exc}", file=sys.stderr)
            diag = {"error": str(exc), "asked": 0, "answered": 0, "verdicts": []}

    if args.json:
        body = {**outcome.to_dict(), "diagnostics": diag or {}}
        print(json.dumps(body, ensure_ascii=False, indent=2, sort_keys=True))
        return 0 if publishable else 1

    emit = _emit(args)
    emit(f"deck:      {deck.slug} @ {deck.revision_id}")
    changed = f", {outcome.cards_dropped} dropped" if outcome.cards_dropped else ""
    emit(f"cards:     {outcome.cards_planned} planned -> {outcome.deck.card_count} final"
         + (f" ({len(outcome.repairs)} repair(s){changed})" if outcome.attempts else ""))
    for attempt in outcome.repairs:
        moved = f"{attempt.before} -> {attempt.after}" if attempt.after else attempt.before
        emit(f"  card {attempt.card:2} {attempt.strategy:13} {moved}: {attempt.detail}")
    for dropped in outcome.dropped:
        emit(f"  card {dropped.card:2} dropped        {dropped.span}: "
             f"{','.join(dropped.codes)} (tried {'>'.join(dropped.tried) or 'nothing'})")
    for failure in outcome.kept:
        emit(f"  card {failure.card:2} kept           {failure.span}: {','.join(failure.codes)} unproven")
    for failure in outcome.remaining:
        emit(f"  card {failure.card:2} still failing  {failure.span}: {','.join(failure.codes)}")
    emit(f"loss:      {outcome.coverage_loss:.0%} of planned cards (strategies: {', '.join(STRATEGIES)})")
    if diag is not None:
        if diag.get("skipped"):
            emit(f"diag:      rewrite-fixable not sampled - {diag['skipped']}")
        elif "error" in diag:
            emit(f"diag:      rewrite-fixable did not run - {diag['error']}")
        else:
            fixable = sum(1 for verdict in diag["verdicts"] if verdict["fixable"])
            emit(
                f"diag:      {diag['answered']} of {diag['asked']} cards asked"
                f" (sample rate {diag['sample_rate']}, {fixable} fixable by substitution"
                + (f", {diag['errors']} unusable responses" if diag["errors"] else "")
                + ")"
            )
            for verdict in diag["verdicts"]:
                emit(
                    f"  card {verdict['card_id']:2} [{verdict['kind']:8}]: "
                    f"{verdict['detail'] or verdict['unfixable_reason'] or '(no reason given)'}"
                )
    emit(f"deck:      {deck_path if writeable else '(not written)'}")
    emit(f"report:    {report_path}")
    emit(outcome.status.upper() + f" - {outcome.reason}")
    return 0 if publishable else 1


def cmd_quality(args: argparse.Namespace, cfg: Config) -> int:
    """Stage 7: score a finished deck. Reads the deck, writes quality.json, changes nothing.

    The four sub-scores come from the model; the weighting and the threshold are config, so
    a reviewer cannot decide its own pass mark. Offline the scores are mechanical proxies and
    are never allowed to fail a deck (see deck/quality.py).
    """
    from .deck import load_deck, validate_deck
    from .deck.quality import (
        apply_scores,
        history_from_report,
        offline_scores,
        score_deck,
    )
    from .deck.validate import publishing_min_cards
    from .genai import GeminiClient, GeminiError

    article_path = args.article or args.deck.parent / "article.json"
    try:
        loaded = load_deck(args.deck, article_path)
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as exc:
        print(f"cannot load deck: {exc}", file=sys.stderr)
        return 1
    deck = loaded.deck

    report = None
    report_path = args.repair or args.deck.parent / "repair.json"
    if report_path.exists():
        try:
            report = json.loads(report_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            print(f"ignoring unreadable repair report: {report_path}", file=sys.stderr)

    is_truncated = bool(report and (report.get("status") == "truncated" or report.get("truncated_at")))
    # The offline proxies read stage 4's findings, and the model is told what they suspect.
    deck.problems = validate_deck(deck, cfg, min_cards=publishing_min_cards(cfg, truncated=is_truncated))

    events = _events(
        cfg, args, slug=deck.slug, revision_id=deck.revision_id, url=getattr(deck, "source_url", "")
    )
    try:
        if cfg.offline:
            result = offline_scores(deck, cfg)
        else:
            client = GeminiClient(cfg, load_prompts(cfg), log=events)
            result = score_deck(deck, client, cfg, history=history_from_report(report))
    except (GeminiError, ValueError) as exc:
        print(f"scoring failed: {exc}", file=sys.stderr)
        return 1

    apply_scores(deck, result)
    payload = {
        "scores": result.scores,
        "overall": result.overall,
        "min_score": result.min_score,
        "passed": result.passed,
        "source": result.source,
        "model": result.model,
        "notes": result.notes,
        "cost_usd": result.cost_usd,
        "cards": deck.card_count,
    }
    out_path = args.out or args.deck.parent / "quality.json"
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
                        encoding="utf-8")
    _record(args, "quality", str(out_path))
    _record(args, "quality_passed", "pass" if result.passed else "fail")

    if not getattr(args, "in_chain", False):
        events.emit(
            "quality",
            "deck_outcome",
            outcome="published" if result.passed else "review_queue",
            quality_source=result.source,
            overall=result.overall,
            min_score=result.min_score,
            scores=result.scores,
            cards_final=deck.card_count,
            cost_usd=result.cost_usd,
            path=str(out_path),
        )
    else:
        # Same rule as stage 4: the chained run logs a `scored` row, publish logs the outcome.
        events.emit(
            "quality",
            "scored",
            quality_source=result.source,
            overall=result.overall,
            min_score=result.min_score,
            scores=result.scores,
            passed=result.passed,
            cards_final=deck.card_count,
            cost_usd=result.cost_usd,
        )

    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True))
    else:
        emit = _emit(args)
        emit(f"title:    {deck.title}")
        emit(f"cards:    {deck.card_count}")
        emit("scores:   " + "  ".join(f"{key}={value}" for key, value in sorted(result.scores.items())))
        emit(f"overall:  {result.overall} (threshold {result.min_score}, {result.source})")
        for note in result.notes:
            emit(f"  note: {note}")
        emit(f"report:   {out_path}")
        emit("PASS - " + result.reason if result.passed else "REVIEW_QUEUE - " + result.reason)
    return 0 if result.passed else 1


def cmd_publish(args: argparse.Namespace, cfg: Config) -> int:
    """Stage 8: assemble the published document and write it where the app reads it.

    Three things happen here that no earlier stage can do:

    The deck is **re-validated on the way out**. `deck.json` may have been edited, or written
    by an older build; nothing satisfies the hard constraints except a fresh pass, and this is
    the last chance to notice.

    The **document is not the deck**. Cards shrink to `sentence_range` and `text`; provenance,
    edit journals and findings stay behind in `deck.json` for whoever debugs a run.

    The **outcome is emitted from the document**, not recomputed, so the event log and the
    published file can never disagree about where the run ended.

    A deck that does not pass is written beside its deck.json as `review-queue.json` rather
    than into the published directory: a person reads it there, and `out/published` stays a
    directory the app can serve without checking.
    """
    from .deck import load_deck, validate_deck
    from .deck.output import build_document, read_json, save_document, stale_reason
    from .deck.validate import publishing_min_cards

    deck_path = Path(args.deck)
    article_path = args.article or deck_path.parent / "article.json"
    try:
        loaded = load_deck(deck_path, article_path)
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as exc:
        print(f"cannot load deck: {exc}", file=sys.stderr)
        return 1
    deck = loaded.deck

    parent = deck_path.parent
    try:
        judge = read_json(args.judge or parent / "judge.json")
        repair = read_json(args.repair or parent / "repair.json")
        quality = read_json(args.quality or parent / "quality.json")
    except (OSError, json.JSONDecodeError) as exc:
        print(f"cannot read a stage report beside {parent}: {exc}", file=sys.stderr)
        return 1

    # The judge's report is deliberately allowed to describe the pre-repair deck: stage 6
    # drops cards *because* of it. The repair and quality reports must match this deck, or
    # their counters would be pasted onto a document they were never computed for.
    for label, report, key in (("repair", repair, "cards_final"), ("quality", quality, "cards")):
        stale = stale_reason(report, deck, cards_key=key)
        if stale:
            print(f"ignoring {label} report: {stale}", file=sys.stderr)
            if label == "repair":
                repair = None
            else:
                quality = None

    is_truncated = bool(repair and (repair.get("status") == "truncated" or repair.get("truncated_at")))
    if is_truncated:
        # The loop cut cards on purpose; the deal is the post-truncation floor.
        deck.problems = validate_deck(deck, cfg, min_cards=publishing_min_cards(cfg, truncated=True))
    else:
        # An uncut deck must clear the full stage 4 gate, exactly as `riffle plan` judged
        # it — the publishing minimum never substitutes for a failed target minimum.
        deck.problems = validate_deck(deck, cfg)

    document = build_document(deck, judge=judge, repair=repair, quality=quality)
    validation = document["validation"]
    tracking = validation["tracking"]
    publishable = validation["passed"]

    out_dir = Path(args.out) if args.out else (
        cfg.path("paths.published_dir") if publishable else parent
    )
    filename = f"{deck.slug}.json" if publishable else "review-queue.json"
    try:
        path = save_document(document, out_dir / filename)
    except ValueError as exc:  # no attribution: a legal problem, not a formatting one
        print(str(exc), file=sys.stderr)
        return 1

    reason = _outcome_reason(validation, quality=quality, repair=repair)
    events = _events(
        cfg, args, slug=deck.slug, revision_id=deck.revision_id, url=getattr(deck, "source_url", "")
    )
    events.emit("output", "deck_outcome", reason=reason, path=str(path), **tracking)

    _record(args, "document", str(path))
    _record(args, "outcome", str(tracking["outcome"]))
    _record(args, "reason", reason)
    if args.json:
        print(json.dumps(document, ensure_ascii=False, indent=2, sort_keys=True))
        return 0 if publishable else 1

    emit = _emit(args)
    emit(f"title:    {document['title']}")
    emit(f"cards:    {tracking['cards_final']} of {tracking['cards_planned']} planned"
         f" ({tracking['cards_dropped']} dropped, coverage loss {tracking['coverage_loss']})")
    emit(f"chapters: {len(document['chapters'])}")
    emit(f"outcome:  {tracking['outcome']}" + (f" - {reason}" if reason else ""))
    if quality is None:
        emit("note:     no quality.json - gated on the hard constraints alone (run `riffle quality`)")
    if validation["errors"]:
        for line in validation["errors"][:10]:
            emit(f"  error: {line}")
    emit(f"document: {path}")
    emit("PUBLISHED" if publishable else "NOT PUBLISHED")
    return 0 if publishable else 1


def cmd_build(args: argparse.Namespace, cfg: Config) -> int:
    """Stages 2-8 in one command: an article in, a published document or a review queue entry out.

    Each stage is the same function the separate command runs, writing the same artifacts to
    the same places, so a chain that stops halfway is resumed with the staged commands and no
    one has to remember which path a deck came from. Two things differ from typing the six
    commands by hand, and both are about being a chain rather than about the stages:

    * a stage 4 failure is not fatal. `riffle plan` exits non-zero to make a person look at it;
      here the repair loop is downstream and is what fixes it, so the deck is written regardless
      and the run continues.
    * one `run_id` covers every row the chain emits, because a pipeline execution is one run.

    A stage that cannot produce its artifact stops the chain: continuing would have the publish
    step write a document assembled from a deck that was never judged.
    """
    run_id = args.run_id or new_run_id()
    artifacts: dict[str, str] = {}
    log: dict[str, list[str]] = {}
    codes: dict[str, int] = {}

    def run(name: str, handler, **fields: object) -> int:
        namespace = argparse.Namespace(
            run_id=run_id,
            json=False,
            quiet=True,
            in_chain=True,
            artifacts=artifacts,
            collected=log.setdefault(name, []),
            **fields,
        )
        codes[name] = code = handler(namespace, cfg)
        return code

    def stop(reason: str, code: int) -> int:
        _report(args, cfg, run_id=run_id, log=log, codes=codes, artifacts=artifacts)
        print(f"build stopped at {reason}", file=sys.stderr)
        return code

    # ---- stage 2: fetch --------------------------------------------------------------------
    if args.article is not None:
        article_path = args.article
        _record(args, "article", str(article_path))
    else:
        code = run(
            "fetch", cmd_fetch,
            url=args.url, wikitext_file=None, from_json=None,
            title=args.title, revision=None, out=None, sentences=False,
        )
        if "article" not in artifacts:
            return stop("stage 2 (fetch)" + (f" exited {code}" if code else ""), 1)
        article_path = Path(artifacts["article"])
        if "prefilter" in artifacts:
            # Stage 1 would have dropped this article before it was ever fetched; a deck planned
            # from a stub would only teach the metrics that short articles produce bad decks.
            return stop(f"stage 2 (prefilter: {artifacts['prefilter']})", 1)

    # ---- stages 3+4: plan and gate ---------------------------------------------------------
    run("plan", cmd_plan, article=article_path, out=args.deck_dir, keep_going=True)
    if "deck" not in artifacts:
        return stop("stage 3 (planning)", 1)
    deck_path = Path(artifacts["deck"])

    # ---- stage 5: judge --------------------------------------------------------------------
    run("judge", cmd_judge, deck=deck_path, article=None, out=None)
    if "judge" not in artifacts:
        return stop("stage 5 (judging)", 1)

    # ---- stage 6: repair -------------------------------------------------------------------
    run(
        "repair",
        cmd_repair,
        deck=deck_path,
        article=None,
        judge=None,
        out=None,
        in_place=False,
        # forwarded, so `riffle build --diagnostic-sample-rate 1.0` is the golden-set run: one
        # command, every lost card asked. Without it the chain silently pays the 0.2 default.
        diagnostic_sample_rate=args.diagnostic_sample_rate,
    )
    if "repaired_deck" not in artifacts:
        # `discarded`: the loop could not produce a deck the judge accepts. Publishing the
        # un-repaired deck instead would skip the very verdict that killed it.
        return stop(f"stage 6 (repair: {artifacts.get('repair_status', 'no report')})", 1)
    final_deck = Path(artifacts["repaired_deck"])

    # ---- stage 7: quality ------------------------------------------------------------------
    if args.skip_quality:
        log["quality"] = ["skipped (--skip-quality): publish gates on the hard constraints alone"]
    else:
        run("quality", cmd_quality, deck=final_deck, article=None, repair=None, out=None)

    # ---- stage 8: publish ------------------------------------------------------------------
    code = run(
        "publish", cmd_publish,
        deck=final_deck, article=None, judge=None, repair=None, quality=None, out=args.published_dir,
    )
    _report(args, cfg, run_id=run_id, log=log, codes=codes, artifacts=artifacts)
    return code


def _report(
    args: argparse.Namespace,
    cfg: Config,
    *,
    run_id: str,
    log: dict[str, list[str]],
    codes: dict[str, int],
    artifacts: dict[str, str],
) -> None:
    """Print the chain: each stage's own summary, then the run's totals."""
    cost = _run_cost(cfg, run_id)
    if args.json:
        print(json.dumps({
            "run_id": run_id,
            "outcome": artifacts.get("outcome"),
            "reason": artifacts.get("reason"),
            "cost_usd": cost,
            "stages": [{"name": name, "code": codes[name], "lines": log[name]} for name in log],
            "artifacts": artifacts,
        }, ensure_ascii=False, indent=2, sort_keys=True))
        return

    for name, lines in log.items():
        banner = f"==> {name}"
        if name == "plan" and artifacts.get("gate") == "fail":
            banner += "  (stage 4 failed; the repair loop is downstream)"
        print(banner)
        for line in lines:
            print(f"  {line}")
    print("==> summary")
    print(f"  run:      {run_id}")
    if artifacts.get("outcome"):
        print(f"  outcome:  {artifacts['outcome']}")
    if artifacts.get("document"):
        print(f"  document: {artifacts['document']}")
    print(f"  cost:     ${cost:.4f} across the run")
    print(f"  events:   {cfg.path('paths.events_log')}")


def _run_cost(cfg: Config, run_id: str) -> float:
    """What one run spent, read back out of the event log it just wrote.

    The per-stage summaries print their own cost; this is the number that matters when the run
    is over, and taking it from the log rather than a local accumulator is what makes it the
    same number `riffle report` will show (stage 9).
    """
    path = cfg.path("paths.events_log")
    if not path.exists():
        return 0.0
    total = 0.0
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        if row.get("run_id") == run_id and isinstance(row.get("cost_usd"), (int, float)):
            total += float(row["cost_usd"])
    return total


def _outcome_reason(validation: dict, *, quality: dict | None, repair: dict | None) -> str:
    """Why the run ended where it did, in the one line stage 9 prints.

    Errors first: they are why a deck cannot publish *now*. Quality next, because it is the
    softer gate. The repair loop's own reason last, since it explains a cut that was already
    accepted rather than a decision still being made.
    """
    if validation["errors"]:
        return str(validation["errors"][0])
    scores = validation.get("scores") or {}
    if quality and not quality.get("passed", True):
        return f"quality {quality.get('overall')} below {quality.get('min_score', scores.get('min_score'))}"
    if repair and repair.get("status") not in (None, "published"):
        return str(repair.get("reason", repair["status"]))
    return ""


def cmd_validate(args: argparse.Namespace, cfg: Config) -> int:
    """Re-load a deck from disk and run every deterministic check over it.

    This is the stage 4 gate: it reads deck.json and article.json, rebuilds the spans
    from the stored article, and re-runs the validators. Exits non-zero on any error so
    a broken deck cannot be published by a script that ignores the status.
    """
    from .deck import load_deck, validate_deck

    article_path = args.article or args.deck.parent / "article.json"
    try:
        loaded = load_deck(args.deck, article_path)
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as exc:
        print(f"cannot load deck: {exc}", file=sys.stderr)
        return 1

    problems = validate_deck(loaded.deck, cfg)
    if args.json:
        print(json.dumps(problems.to_dict(), indent=2, sort_keys=True))
    else:
        print(f"{loaded.deck.slug} @ {loaded.deck.revision_id}: {loaded.deck.card_count} cards")
        for problem in problems.items:
            where = f"card {problem.card_index}" if problem.card_index else (
                f"S{problem.sentence_id}" if problem.sentence_id else "deck"
            )
            print(f"  {problem.severity.upper():5} {problem.rule_id:11} {where}: {problem.message}")
        print("PASS" if problems.passed else f"FAIL ({len(problems.errors)} errors)")
    return 0 if problems.passed else 1


def _metric_value(name: str, value: Any) -> str:
    """One metric, printed the way it is read.

    Rates are percentages because section 9.4's bands are written as percentages, and a
    reader comparing `0.23595505617977527` to "above 0.20" is doing arithmetic the report
    should have done. Nothing is printed as a bare number where a sample size matters:
    `rewrite_fixable_share` without its count is a guess.
    """
    if value is None:
        return "no data"
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, float):
        if name == "cost_usd":
            return f"${value:.4f}"
        percent = {
            "first_pass_card_rate",
            "card_drop_rate",
            "drop_rate_median",
            "repair_success_rate",
            "deck_discard_rate",
            "deck_truncation_rate",
            "review_queue_rate",
            "run_failure_rate",
            "rewrite_fixable_share",
            "pronoun_definite_drop_share",
        }
        if name in percent:
            return f"{value:.1%}"
        return f"{value:.3g}"
    if isinstance(value, dict):
        parts = [
            f"{key}={_metric_value(name, item)}" for key, item in value.items() if key != "note"
        ]
        return ", ".join(parts) or "-"
    if isinstance(value, list):
        return ", ".join(str(item) for item in value) or "-"
    return str(value)


def _previous_snapshot(directory: Path, current: str) -> dict[str, Any] | None:
    """The newest snapshot older than `current`, for the week-over-week line."""
    weeks = sorted(path.stem for path in directory.glob("*.json") if path.stem != current)
    if not weeks:
        return None
    try:
        return json.loads((directory / f"{weeks[-1]}.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def cmd_report(args: argparse.Namespace, cfg: Config) -> int:
    """Stage 9.5: the metrics table, the threshold flags, and the files that make trends visible.

    This command only reads. It is the one place section 9 is allowed to speak, and the run's
    own one-line summary is printed here rather than at publish time, so a deck run never
    depends on a metric to decide what it wrote.
    """
    from .metrics import dropped_card_report, group_by, runs_from_events
    from .metrics import report as build_report
    from .tracking import read_events

    events_path = args.events or cfg.path("paths.events_log")
    rows = read_events(events_path)
    since = None
    if args.since:
        try:
            # A date-only `--since` is the start of that day, local time: the report window
            # is read by a person who means "from Tuesday onward", not an instant in UTC.
            since = datetime.fromisoformat(args.since).timestamp()
        except ValueError:
            print("`--since` wants a date like 2026-11-01", file=sys.stderr)
            return 2
    if not rows:
        print(f"no event rows at {events_path}", file=sys.stderr)
        return 1

    payload = build_report(rows, cfg, since=since)
    metrics = payload["metrics"]

    window_runs = [
        run for run in runs_from_events(rows).values() if since is None or run.first_timestamp >= since
    ]
    out_root = Path(cfg.path("paths.out_dir")) / "metrics"
    # Deck artifacts live beside the log they produced unless told otherwise, which is what makes
    # `--events /tmp/x/events.jsonl` self-contained and `--decks` the escape hatch for a run that
    # was built with `--out` somewhere else.
    decks_root = Path(args.decks) if args.decks else Path(events_path).parent / "decks"
    written: list[Path] = []
    if args.sample:
        # §9.5 asks for text and prior context, which the log does not hold, so this reads the
        # deck artifacts next to the log it was generated from.
        sample = dropped_card_report(window_runs, limit=args.sample, decks_dir=decks_root)
        path = write_json(out_root / "dropped-cards.json", {"count": len(sample), "cards": sample})
        written.append(path)
        print(
            f"==> {len(sample)} dropped cards a person should read (§9.5): text, prior cards, "
            f"codes, verdict"
        )
    if args.snapshot:
        week = date.today().strftime("%G-W%V")  # one file per ISO week, so trends are comparable
        directory = out_root
        directory.mkdir(parents=True, exist_ok=True)
        path = write_json(
            directory / f"{week}.json",
            {
                "week": week,
                "generated_at": date.today().isoformat(),
                "events_log": str(events_path),
                "metrics": metrics,
                "findings": payload["findings"],
            },
        )
        written.append(path)
        previous = _previous_snapshot(directory, week)
        if previous:
            before = (previous.get("metrics") or {}).get("card_drop_rate")
            if before is not None and metrics.get("card_drop_rate") is not None:
                payload["trend"] = {
                    "week": previous.get("week"),
                    "card_drop_rate": {"before": before, "after": metrics["card_drop_rate"]},
                }

    if args.json:
        print(json.dumps(payload, indent=2, sort_keys=True, default=str))
        breach = any(item["state"].startswith("verbatim probably") for item in payload["findings"])
        return 1 if breach and args.fail_on_breach else 0

    window = payload["window"]
    print("==> window")
    print(f"  log:      {events_path} ({len(rows)} rows)")
    print(f"  runs:     {payload['runs']} in this window")
    print(f"  decks:    {metrics['decks']} planned"
          f" ({metrics['runs_stopped_before_a_deck']} stopped before a deck existed)")
    if window.get("since"):
        print(f"  since:    {date.fromtimestamp(window['since']).isoformat()}")

    print(f"==> runs ({len(payload['runs_detail'])})")
    detail = payload["runs_detail"]
    for run in detail if args.runs == 0 else detail[-args.runs :]:
        print(f"  {run['one_line']}")

    if not metrics.get("decks"):
        # Nothing in the window reached the validators, so there is no table to read. The
        # rates are printed as "no data" nowhere: an empty window is not a zero.
        for note in payload["interpretation"]:
            print(f"  - {note}")
        return 0

    print("==> metrics")
    for name in (
        "first_pass_card_rate",
        "card_drop_rate",
        "repair_success_rate",
        "deck_discard_rate",
        "deck_truncation_rate",
        "review_queue_rate",
        "median_final_cards",
        "coverage_loss",
        "failure_code_mix",
        "rewrite_fixable_share",
        "quality_score_delta",
        "range_violations",
        "cost_usd",
    ):
        extra = ""
        if name == "rewrite_fixable_share":
            extra = f"  ({metrics.get('rewrite_fixable_samples', 0)} cards diagnosed)"
        if name == "failure_code_mix" and metrics.get("failure_code_basis") != "dropped cards":
            extra = f"  (no drops in window; these are {metrics.get('failure_code_basis')})"
        print(f"  {name:<26} {_metric_value(name, metrics.get(name))}{extra}")

    print("==> by " + (args.by or "article_type"))
    table = group_by(window_runs, args.by) if args.by else metrics["by_article_type"]
    for name, row in table.items():
        print(
            f"  {name:<16} decks {_metric_value('decks', row.get('decks'))}"
            f"  drop {_metric_value('card_drop_rate', row.get('card_drop_rate'))}"
            f"  discard {_metric_value('deck_discard_rate', row.get('deck_discard_rate'))}"
            f"  median final {_metric_value('median_final_cards', row.get('median_final_cards'))}"
        )

    print("==> thresholds")
    if not payload["findings"]:
        print("  every signal inside its band")
    for item in payload["findings"]:
        flag = {"fine": "ok   ", "no data": "n/a  "}.get(item["state"], "BREACH")
        print(
            f"  {flag} {item['signal']:<26} "
            f"{_metric_value(item['signal'], item['value'])}  {item['detail']}"
        )
    if "trend" in payload:
        trend = payload["trend"]
        move = trend["card_drop_rate"]
        print(
            f"  since {trend['week']}: card_drop_rate"
            f" {_metric_value('card_drop_rate', move['before'])} ->"
            f" {_metric_value('card_drop_rate', move['after'])}"
        )

    print("==> reads")
    for note in payload["interpretation"]:
        print(f"  - {note}")

    if written:
        print("==> written")
        for path in written:
            print(f"  {path}")

    breach = any(item["state"].startswith("verbatim probably") for item in payload["findings"])
    return 1 if breach and args.fail_on_breach else 0


def cmd_golden(args: argparse.Namespace, cfg: Config) -> int:
    """Run the golden set and print §9.3's metrics as this run's baseline.

    The set is a measurement, so the command is deliberately not a second implementation of the
    chain: it calls `riffle build` per article with its own run id, into its own directory. That
    keeps the log scoped to the twenty decks (an experiment run the same afternoon cannot move
    the reference number), and it means a flag that works only when typed by hand shows up here.

    Two things it does that a loop of builds does not: it re-runs the stage 4 validators over the
    decks the set published, and it writes the run out as a baseline that `--compare` can judge a
    later change against. Both exist because acceptance here is a claim about the corpus, not a
    feeling about one deck.
    """
    from . import golden
    from .metrics import report as build_report

    manifest = Path(args.manifest) if args.manifest else cfg.path("golden.manifest")
    try:
        entries = golden.load_manifest(manifest)
    except golden.GoldenError as exc:
        print(str(exc), file=sys.stderr)
        return 2

    if args.only:
        wanted = set(args.only)
        entries = [entry for entry in entries if entry.article_type in wanted]
    if args.limit:
        entries = entries[: args.limit]
    if not entries:
        print("the manifest has no articles left after --only/--limit", file=sys.stderr)
        return 2

    out = Path(args.out) if args.out else Path(cfg.path("paths.out_dir")) / "golden" / (
        # A timestamped directory, because the log inside it is the run: rerunning the set the
        # next week must add a second record rather than merge into the first.
        datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    )
    rate = (
        args.diagnostic_sample_rate
        if args.diagnostic_sample_rate is not None
        else cfg.get("diagnostics.golden_set_sample_rate", 1.0)
    )

    print(f"==> golden set: {len(entries)} articles from {manifest} into {out}", file=sys.stderr)

    def progress(result) -> None:
        """One line per article, and for a failure the last line of that build's own output.

        Twenty builds is twenty logs nobody wants to open one by one to learn that Gemini was at
        503 for the whole run. `build` prints its stop reason last, so that line is the diagnosis.
        """
        state = f"exit {result.exit_code}" if result.exit_code else (result.slug or "no deck")
        if result.exit_code:
            state += f" - {golden.failure_reason(result)[:120]}"
        name = result.log_path.name if result.log_path else ""
        print(
            f"  {result.entry.position:>2} {result.entry.article_type:<10} "
            f"{result.entry.url:<56} {state}  [{name}]",
            file=sys.stderr,
        )

    runs = golden.run_set(
        entries,
        out,
        offline=cfg.offline,
        overrides=list(args.override or []),
        diagnostic_sample_rate=rate,
        skip_quality=args.skip_quality,
        on_run=progress,
    )

    # Scoped to the ids this command started: the log is the run's own, but a shared --events
    # path or a resumed directory would otherwise report somebody else's decks as the baseline.
    run_ids = {result.run_id for result in runs}
    rows = [row for row in golden.read_rows(out / "events.jsonl") if row.get("run_id") in run_ids]
    payload = build_report(rows, cfg)
    constraints = golden.verify_hard_constraints(runs, cfg)
    payload["acceptance"] = golden.acceptance(runs, payload["metrics"], constraints)
    payload["scope"] = {
        "manifest": str(manifest),
        "out": str(out),
        "run_ids": sorted(run_ids),
        "diagnostic_sample_rate": rate,
        "articles": [
            {
                "url": result.entry.url,
                "article_type": result.entry.article_type,
                "run_id": result.run_id,
                "slug": result.slug,
                "exit_code": result.exit_code,
                "deck_dir": str(result.deck_dir) if result.deck_dir else None,
            }
            for result in runs
        ],
    }

    notes: list[str] = []
    if args.compare:
        try:
            baseline = json.loads(Path(args.compare).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            print(f"cannot read the baseline {args.compare}: {exc}", file=sys.stderr)
            return 2
        tolerance = cfg.get("golden.tolerance", 0.05)
        notes = golden.compare_baseline(payload["metrics"], baseline, tolerance=tolerance)
        payload["baseline"] = {"path": str(args.compare), "regressions": notes}
    payload["regressions"] = notes

    # The verdict is worked out before anything is written, because two of these conditions say
    # the run must not become a reference point.
    breach = any(item["state"].startswith("verbatim probably") for item in payload["findings"])
    failure = 0
    if args.record and not constraints["decks_checked"]:
        # A baseline is what later runs are judged against; recording one where no deck was
        # published would make every future comparison a comparison against nothing.
        print(
            "golden: refusing to --record a run that published no deck; fix the failures first",
            file=sys.stderr,
        )
        failure = 1
    elif runs and all(result.exit_code for result in runs):
        # Nothing was measured at all: an empty table printed with exit 0 would read as a clean set.
        print(f"golden: every article failed; the set measured nothing (see {out / 'logs'})", file=sys.stderr)
        failure = 1
    elif constraints["violations"]:
        print(
            f"golden: {constraints['violations']} published cards failed the deterministic "
            f"validators; acceptance requires none",
            file=sys.stderr,
        )
        failure = 1
    elif (args.fail_on_breach and breach) or (args.fail_on_regression and notes):
        failure = 1

    written = write_json(out / "golden.json", payload)
    payload["written"] = str(written)
    if args.record and not failure:
        # The committed reference point, separate from the run's own directory: `--record` is the
        # act of promoting this run, and it says so by writing where it is told to.
        written = write_json(Path(args.record), payload)

    if args.json:
        print(json.dumps(payload, indent=2, sort_keys=True, default=str))
    else:
        print(golden.format_summary(runs, payload, events_path=out / "events.jsonl", baseline_notes=notes))
        print(f"  record:     {written}")
        print(
            f"  sample:     riffle report --events {out / 'events.jsonl'} --decks {out / 'decks'} "
            f"--sample {cfg.get('diagnostics.dropped_card_sample', 20)}"
        )
    return failure


def cmd_doctor(args: argparse.Namespace, cfg: Config) -> int:
    prompts = load_prompts(cfg)
    partial_text, partial_version, partial_sha = prompts.partial("hard_rules")
    report = {
        "config_root": str(cfg.root),
        "offline": cfg.offline,
        "api_key_present": bool(cfg.api_key),
        "flash_model": cfg.flash_model,
        "pro_model": cfg.pro_model,
        "prompts": prompts.manifest(),
        "hard_rules_partial": {"version": partial_version, "sha": partial_sha, "chars": len(partial_text)},
        "out_dir": str(cfg.path("paths.out_dir")),
        "warnings": [],
    }
    if not cfg.api_key and not cfg.offline:
        report["warnings"].append("GEMINI_API_KEY is not set; use --offline or set the key")
    try:
        import spacy  # noqa: F401

        report["spacy"] = True
    except Exception:  # noqa: BLE001 - optional dependency
        report["spacy"] = False
        report["warnings"].append("spaCy not installed: fragment check uses the heuristic fallback")

    if args.json:
        print(json.dumps(report, indent=2, sort_keys=True))
    else:
        for key, value in report.items():
            if key == "prompts":
                print("prompts:")
                if not value:
                    print("  (none yet)")
                for name, meta in value.items():
                    print(f"  {name}: v{meta['version']} ({meta['file']}, sha {meta['sha']})")
            else:
                print(f"{key}: {value}")
    return 0


class _LazyStreamHandler(logging.StreamHandler):
    """A handler that writes to whatever `sys.stderr` is *now*, not what it was when logging was set up.

    `golden.run_set` captures one article's output with `contextlib.redirect_stderr` so a failed
    build can be read from its own log file later. A plain StreamHandler holds the stream object it
    was given, so every `logging.warning` — including the 503s that explain why a stage gave up —
    walked past the capture and onto the terminal, leaving a log whose last line says "stopped at
    stage 3" and nothing about stage 3's actual answer.
    """

    def __init__(self) -> None:
        super().__init__()
        self.stream = None  # the base class' stream is never used; see emit

    def emit(self, record: logging.LogRecord) -> None:
        try:
            stream = sys.stderr
            stream.write(self.format(record) + self.terminator)
            stream.flush()
        except Exception:  # noqa: BLE001 - a logger that cannot write must not break the run
            self.handleError(record)


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        handlers=[_LazyStreamHandler()],
    )
    if not args.command:
        parser.print_help()
        return 2

    cfg = load_config(args)
    if getattr(args, "stubbed", False):
        print(
            f"`riffle {args.command}` is not implemented yet (see the phase plan in README.md)",
            file=sys.stderr,
        )
        return 3

    handlers = {
        "doctor": cmd_doctor,
        "curate": cmd_curate,
        "fetch": cmd_fetch,
        "plan": cmd_plan,
        "judge": cmd_judge,
        "repair": cmd_repair,
        "quality": cmd_quality,
        "publish": cmd_publish,
        "build": cmd_build,
        "validate": cmd_validate,
        "report": cmd_report,
        "golden": cmd_golden,
        "loop": cmd_loop,
    }
    return handlers[args.command](args, cfg)


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
