"""Stage 8: the published document (spec section 8).

One JSON file per deck. The shape is a contract with the app, so it is written out field by
field rather than dumping the internal `Deck`: a card in the published document is
`{"sentence_range": [12, 13], "text": "..."}` and nothing else. Everything the pipeline needs
to do its work — provenance spans, edit journals, validator findings — stays in `deck.json`,
where a person debugging a run can read it.

Two rules this module enforces:

*Attribution is never dropped.* Wikipedia's licence is share-alike, and the spec keeps
`revision_id` and attribution for exactly that reason. A document with no attribution line
is not written, whatever else about it passes.

*`validation.passed` is the app's only signal.* It means both halves — the hard constraints
(no error findings) and the quality threshold — because a deck that reads badly is not
publishable either, and the app should not have to know that two gates exist upstream.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .judge import FAILURE_BY_RULE
from .labels import resolve_chapter_label
from .models import Card, Chapter, Deck

#: The outcome vocabulary from spec section 9.1.
OUTCOMES = ("published", "truncated", "discarded", "review_queue")

#: Which outcomes mean the app may serve the deck. `truncated` is here on purpose: stage 6
#: cut the deck short because the tail kept failing, and what remains satisfies every hard
#: constraint. Publishing it is the whole point of truncating instead of discarding — and
#: stage 9 counts the truncations, so the cost is measured rather than hidden.
PUBLISHABLE = ("published", "truncated")


@dataclass
class Tracking:
    """The counters section 9 computes per deck, carried inside the document.

    The event log is the append-only record; these are the same numbers kept on the deck
    itself, so a single published file can be audited without replaying a run.
    """

    cards_planned: int = 0
    first_pass_cards: int = 0
    cards_dropped: int = 0
    cards_final: int = 0
    outcome: str = "published"
    failure_codes: dict[str, int] = field(default_factory=dict)

    @property
    def coverage_loss(self) -> float:
        """1 - final/planned, the spec's measure of what Rule 1 cost this deck."""
        if not self.cards_planned:
            return 0.0
        return round(1 - self.cards_final / self.cards_planned, 4)

    def to_dict(self) -> dict[str, Any]:
        return {
            "cards_planned": self.cards_planned,
            "first_pass_cards": self.first_pass_cards,
            "cards_dropped": self.cards_dropped,
            "cards_final": self.cards_final,
            "outcome": self.outcome,
            "failure_codes": dict(sorted(self.failure_codes.items())),
            "coverage_loss": self.coverage_loss,
        }


def tally_codes(*sources: Any) -> dict[str, int]:
    """Merge the failure codes seen by stage 5 and stage 6 into one count.

    Neither stage sees the other's view: the judge reports what it found before repair, the
    repair loop reports what survived it. Summing them is the honest reading of why this deck
    cost what it cost — a code that appears only after repair is a code the repair caused.
    """
    counts: dict[str, int] = {}
    for source in sources:
        if not source:
            continue
        if isinstance(source, dict):
            for code, value in source.items():
                counts[str(code)] = counts.get(str(code), 0) + int(value)
            continue
        for item in source:
            codes = item.get("codes") if isinstance(item, dict) else getattr(item, "codes", [])
            for code in codes or []:
                counts[code] = counts.get(code, 0) + 1
    return counts


def codes_from_problems(deck: Deck) -> dict[str, int]:
    """The spec's codes for findings the validator raised, unmapped rules left out.

    `Problems.codes` counts rule ids (E-CARD-005), which is a different vocabulary; stage 9
    groups by failure code, so the ids are translated here and a rule with no code — a
    bookkeeping finding, not a reader failure — is not counted as one.
    """
    counts: dict[str, int] = {}
    for problem in deck.problems.items:
        code = FAILURE_BY_RULE.get(problem.rule_id)
        if code:
            counts[code] = counts.get(code, 0) + 1
    return counts


def outcome_for(
    deck: Deck,
    *,
    repair: dict[str, Any] | None = None,
    quality: dict[str, Any] | None = None,
) -> str:
    """One of the four outcomes, decided in the order that keeps stage 9's rates true.

    `discarded` and `truncated` describe what happened *to* the deck and outrank
    `review_queue`, because a deck the loop cut short is a cost of Rule 1 whether or not it
    also needs a person; `passed` in the document is what says it cannot publish.
    """
    if not deck.cards:
        return "discarded"
    status = str((repair or {}).get("status") or "")
    if status == "discarded":
        return "discarded"
    if status == "truncated" or (repair or {}).get("truncated_at"):
        return "truncated"
    if not deck.problems.passed:
        return "review_queue"
    if status == "review_queue":
        # Stage 6's own queue: repairs it could not re-judge. Structurally clean is not the
        # same as comprehensible, and the loop is the only stage that knows the difference.
        return "review_queue"
    if quality and not quality.get("passed", True):
        return "review_queue"
    return "published"


def tracking_from(
    deck: Deck,
    *,
    judge: dict[str, Any] | None = None,
    repair: dict[str, Any] | None = None,
    quality: dict[str, Any] | None = None,
) -> Tracking:
    """Build the tracking block from stage 5, 6 and 7's reports.

    The repair report wins where it speaks, because it is the only one that knows how many
    cards were planned before anything was dropped: a deck of 28 cards that began with 30
    must not be reported as a clean 28.
    """
    final = deck.card_count
    planned = int((repair or {}).get("cards_planned") or final)
    dropped = int((repair or {}).get("cards_dropped") or 0) or max(planned - final, 0)
    first_pass = (repair or {}).get("first_pass_cards")
    if first_pass is None:
        first_pass = _first_pass_from_verdicts(judge, deck=deck)
    codes = failure_codes(deck, judge=judge, repair=repair)
    return Tracking(
        cards_planned=planned,
        first_pass_cards=int(first_pass or 0),
        cards_dropped=dropped,
        cards_final=final,
        outcome=outcome_for(deck, repair=repair, quality=quality),
        failure_codes=codes,
    )


def failure_codes(
    deck: Deck,
    *,
    judge: dict[str, Any] | None = None,
    repair: dict[str, Any] | None = None,
) -> dict[str, int]:
    """Which reader failures this deck paid for, and how often.

    Spec 9.3 defines `failure_code_mix` over *dropped* cards, so the repair report's dropped
    cards are the population. Without one nothing was dropped and the judge's failing cards
    are the next honest answer; without either, the validator's own findings are translated
    into codes. Mixing the three would double-count the same stumble.
    """
    if repair and repair.get("dropped"):
        return tally_codes(repair.get("dropped"))
    if judge:
        # The judge already aggregates; the per-card list is the same data in another shape.
        return tally_codes(judge.get("codes")) or tally_codes(judge.get("verdicts", []))
    return codes_from_problems(deck)


def _first_pass_from_verdicts(judge: dict[str, Any] | None, *, deck: Deck) -> int:
    """Cards the reader test passed with nothing to repair.

    Without a judge report, "first pass" means "no card-level finding", which is the closest
    mechanical reading — and why the number is only trusted when stage 5 ran for real.
    """
    if judge and "verdicts" in judge:
        return sum(1 for verdict in judge["verdicts"] if verdict.get("passes"))
    flagged = {problem.card_index for problem in deck.problems.items if problem.card_index}
    return max(deck.card_count - len(flagged), 0)


def chapter_image(deck: Deck, chapter: Chapter) -> dict[str, str] | None:
    """The chapter's picture, in the three fields the app needs.

    The planner may name an image directly; otherwise the first image in the article section
    the chapter covers is the closest thing to a match. `thumb_url` is preferred because a
    deck is read on a phone. Attribution rides along even when a caption is missing, since an
    unattributed image is the one legal failure mode here.
    """
    image = chapter.image
    if isinstance(image, dict) and (image.get("url") or image.get("thumb_url")):
        return {
            "url": str(image.get("thumb_url") or image.get("url") or ""),
            "caption": str(image.get("caption") or ""),
            "attribution": str(image.get("attribution") or deck.attribution),
        }
    for candidate in deck.article.images:
        if candidate.section != chapter.section:
            continue
        url = candidate.thumb_url or candidate.url
        if not url:
            continue  # a title with no resolved URL cannot be shown
        return {
            "url": url,
            "caption": candidate.caption or "",
            "attribution": candidate.attribution or deck.attribution,
        }
    return None


def _card_paragraph_id(deck: Deck, card: Card) -> int | None:
    sentence = deck.article.by_id(card.span.start)
    return sentence.para_id if sentence is not None else None


def _card_verdict_map(judge: dict[str, Any] | None) -> dict[int, dict[str, Any]]:
    if not judge or not isinstance(judge.get("verdicts"), list):
        return {}
    out: dict[int, dict[str, Any]] = {}
    for item in judge["verdicts"]:
        if isinstance(item, dict) and "card" in item:
            out[int(item["card"])] = item
    return out


def _card_repairs(deck: Deck, card_index: int) -> list[str]:
    out: list[str] = []
    for item in deck.repairs or []:
        if isinstance(item, dict) and item.get("card") == card_index:
            strategy = item.get("strategy") or item.get("action") or ""
            if strategy:
                out.append(str(strategy))
    return out


def build_document(
    deck: Deck,
    *,
    planner: dict[str, Any] | None = None,
    judge: dict[str, Any] | None = None,
    repair: dict[str, Any] | None = None,
    quality: dict[str, Any] | None = None,
    tracking: Tracking | None = None,
) -> dict[str, Any]:
    """The section 8 document with v2 additive narrative-continuity fields.

    `quality` defaults to the scores already stored on the deck, so a deck that went through
    stage 7 publishes with its verdict, and one that did not is judged only on the hard
    constraints — the conservative direction, since nothing is claiming a score it lacks.
    """
    verdict = quality if quality is not None else (deck.scores or None)
    scores = (verdict or {}).get("scores") or (deck.scores or {})
    tracking = tracking or tracking_from(deck, judge=judge, repair=repair, quality=verdict)
    verdicts_by_card = _card_verdict_map(judge)

    chapters_out: list[dict[str, Any]] = []
    prev_section: str | None = None
    prev_chapter_label: str | None = None
    active_chapter_index = 0
    for chapter in deck.chapters:
        if not chapter.cards:
            continue  # a chapter emptied by repair is reported, not published empty
        first_card = chapter.cards[0]
        chapter_section = chapter.section or first_card.span.section
        chapter_source = " ".join(card.text for card in chapter.cards)
        label = resolve_chapter_label(
            article_title=deck.article.title or deck.title,
            section_title=chapter_section,
            previous_section_title=prev_section,
            proposed_title=chapter.title,
            source_text=chapter_source,
        )
        chapter_idx = active_chapter_index
        active_chapter_index += 1
        cards_out: list[dict[str, Any]] = []
        for pos, card in enumerate(chapter.cards):
            v = verdicts_by_card.get(card.index, {})
            fail_reasons: list[str] = []
            if v.get("reason_code"):
                fail_reasons.append(str(v["reason_code"]))
            for code in v.get("codes", []) or []:
                s = str(code)
                if s not in fail_reasons:
                    fail_reasons.append(s)
            is_chapter_start = pos == 0 and bool(label) and label != prev_chapter_label
            entry: dict[str, Any] = {
                "id": f"{deck.slug}-c{card.index}",
                "sentence_range": [card.span.start, card.span.end],
                "sentence_ids": [f"s{i}" for i in range(card.span.start, card.span.end + 1)],
                "source_start": card.span.start,
                "source_end": card.span.end,
                "paragraph_id": _card_paragraph_id(deck, card),
                "section_title": card.span.section or chapter_section or None,
                "chapter_index": chapter_idx,
                "chapter_title": label,
                "is_chapter_start": is_chapter_start,
                "role": card.role or None,
                "text": card.text,
                "passed": bool(v.get("passes", True)),
                "fail_reasons": fail_reasons,
                "repairs": _card_repairs(deck, card.index),
            }
            cards_out.append(entry)
        prev_section = chapter_section
        if label:
            prev_chapter_label = label
        chapters_out.append(
            {
                "title": label or "",
                "image": chapter_image(deck, chapter),
                "cards": cards_out,
            }
        )

    doc: dict[str, Any] = {
        "slug": deck.slug,
        "source_url": deck.source_url,
        "revision_id": deck.revision_id,
        "license": deck.license,
        "language": deck.language,
        "attribution": deck.attribution,
        "title": deck.title,
        "teaser": deck.teaser,
        "chapters": chapters_out,
        "validation": {
            # One signal for the app, derived from one place: the run's outcome.
            "passed": tracking.outcome in PUBLISHABLE,
            "errors": [str(problem) for problem in deck.problems.items if problem.severity == "error"],
            "repairs": deck.repairs,
            "scores": scores,
            "tracking": tracking.to_dict(),
        },
    }
    if planner is not None:
        doc["planner"] = planner
    if judge is not None:
        doc["judge"] = judge
    return doc


def stale_reason(report: dict[str, Any] | None, deck: Deck, *, cards_key: str = "cards_final") -> str:
    """Why a stage report does not describe *this* deck, or "" when it does.

    Every report counts the cards its stage saw. `deck.repaired.json` and `repair.json` are
    written together, but a person debugging a run points `publish` at whichever file is
    handy — and a repair report about a 28-card deck pasted onto the 30-card original would
    publish a coverage loss that never happened, or worse, a quality score for cards that no
    longer exist. A report whose card count disagrees with the deck in front of it is ignored
    and said so, not trusted.
    """
    if not report:
        return ""
    reported = report.get(cards_key)
    if reported is None:
        return ""  # an older or partial report: nothing to contradict
    if int(reported) != deck.card_count:
        return f"it reports {reported} cards, this deck has {deck.card_count}"
    return ""


def read_json(path: Path | None) -> dict[str, Any] | None:
    """A report from a previous stage, or None when it was never written."""
    if path is None or not Path(path).exists():
        return None
    return json.loads(Path(path).read_text(encoding="utf-8"))


def save_document(document: dict[str, Any], path: Path) -> Path:
    """Write the document. A deck with no attribution is not written, whatever else passes."""
    if not document.get("attribution"):
        raise ValueError(
            f"refusing to publish {document.get('slug')}: the document has no attribution line"
        )
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(document, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    return path
