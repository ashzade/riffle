"""Sentence segmentation for verbatim cards (spec stage 2, rule 3).

Cards are copy, so segmentation must never rewrite them: every piece is a
substring of its paragraph and the pieces join back to it exactly.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from ..textutil import squash
from .models import Sentence
from .wikitext import RawParagraph, RawSection, paragraphs

__all__ = [
    "Paragraph",
    "Sentence",
    "build_sentences",
    "collect_paragraphs",
    "split_sentences",
]


@dataclass
class Paragraph:
    """A cleaned paragraph with its provenance, ready to be segmented."""

    text: str
    source: str
    section: str
    para_id: int
    section_index: int
    section_path: str


_segmenter = None


def segmenter():
    """Lazy pysbd loader. Importing it costs ~0.4 s, so do not pay at CLI startup."""
    global _segmenter
    if _segmenter is None:
        import warnings

        with warnings.catch_warnings():
            # pysbd emits SyntaxWarnings from its own compiled regexes on some versions
            warnings.simplefilter("ignore")
            import pysbd

        _segmenter = pysbd.Segmenter(language="en", clean=False)
    return _segmenter


# Quoted material and parentheticals are weak sentence boundaries for a rule-based
# splitter, so their internal terminal punctuation is hidden before segmenting and
# put back afterwards. Each hidden character is replaced by a same-length
# private-use character, which keeps offsets and lets the text be restored exactly:
# segmentation can never rewrite or shift the article.
_QUOTED = re.compile(r"[“\"'].{0,240}?[”\"']", re.DOTALL)
_PARENTHETICAL = re.compile(r"\([^()\n]{0,300}\)")
_HIDE_CHARS = {".": "\ue000", "!": "\ue001", "?": "\ue002", "…": "\ue003"}
_RESTORE = str.maketrans({v: k for k, v in _HIDE_CHARS.items()})
_PROTECTED_SPANS = re.compile(
    r"(?:[“\u201c].{0,240}?[”\u201d])|(?:\([^()\n]{0,300}\))", re.DOTALL
)


def _mask(text: str) -> str:
    def hide(match: re.Match[str]) -> str:
        return "".join(_HIDE_CHARS.get(ch, ch) for ch in match.group(0))

    return _PROTECTED_SPANS.sub(hide, text)


# Rules the spec calls out by name. pysbd handles most abbreviations, but these
# are the ones that actually appear in article prose.
_ABBREVIATIONS = re.compile(
    r"\b(?:e\.g|i\.e|etc|vs|vs\.|cf|approx|fig|figs|No|Nos|Vol|pp|ed|eds|trans|rev|"
    r"St|Sts|Mr|Mrs|Messrs|Ms|Dr|Prof|Gen|Sen|Rep|Gov|Capt|Lt|Sgt|Col|Maj|Adm|Cmdr|"
    r"Rev|Fr|Sgt|Jr|Sr|Inc|Ltd|Co|Corp|Dept|Est|univ|inst|sgt|ph|Nebr|Sus|Warw)|"
    r"\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.|"
    r"\b(?:Mon|Tue|Tues|Wed|Thu|Thur|Fri|Sat|Sun)\.|"
    r"\b(?:Street|Avenue|Road|Boulevard|Drive|Mount|Fort|Saint)\s+\w+\.\s+"
    r"(?:is|was|are|were|has|had|stands|runs|lies|located)\b|"
    r"\b\d+(?:st|nd|rd|th)\.\s+(?:century|Century)|"
    r"\b\d{1,4}\.\d+"  # decimals: 2.0, 9.51
)
_INITIALS = re.compile(r"\b(?:[A-Z]\.){2,}")
# A new sentence may not begin with a lowercase word unless it follows a quote.
_STARTS_STANDALONE = re.compile(
    r'^["“\u201c\'(\[]?[A-Z0-9£€$¥\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff]'
)
_MIN_STANDALONE_CHARS = 25

TERMINAL = re.compile(r'[.!?…]["“”\'’)\]]?\s*$')


def _cannot_stand_alone(piece: str, previous: str) -> bool:
    """True when `piece` is a fragment glued onto the end of the previous sentence."""
    if not previous:
        return False
    if not TERMINAL.search(previous):
        return True  # the previous piece was never finished
    return len(piece) < _MIN_STANDALONE_CHARS and not _STARTS_STANDALONE.match(piece)


def split_sentences(text: str) -> list[str]:
    """Split one paragraph into verbatim sentences (whitespace normalized)."""
    text = squash(text)
    if not text:
        return []
    pieces = segmenter().segment(_mask(text)) or [text]
    out: list[str] = []
    for raw in pieces:
        piece = squash(raw.translate(_RESTORE))
        if not piece:
            continue
        if out and _cannot_stand_alone(piece, out[-1]):
            out[-1] = squash(f"{out[-1]} {piece}")
        else:
            out.append(piece)
    return out


def _join_is_lossless(paragraph: str, sentences: list[str]) -> bool:
    return squash(" ".join(sentences)) == squash(paragraph)


def collect_paragraphs(sections: list[RawSection]) -> list[Paragraph]:
    """Flatten sections into paragraphs, numbering paragraphs within each section.

    A section built by hand (tests, replays) may carry no source spans; those
    paragraphs report their cleaned text as the source, which means "unchanged".
    """
    out: list[Paragraph] = []
    for index, section in enumerate(sections):
        paras = section.paragraphs or [
            RawParagraph(text=para, source=para) for para in paragraphs(section.body)
        ]
        for para_index, para in enumerate(paras):
            out.append(
                Paragraph(
                    text=para.text,
                    source=para.source,
                    section=section.title,
                    para_id=para_index,
                    section_index=index,
                    section_path=section.path,
                )
            )
    return out


def _source_of(para, index):  # noqa: ANN001, ANN202
    if index:
        return None
    raw = squash(para.source)
    return raw if raw != para.text else None


def build_sentences(paras: list[Paragraph], *, start_id: int = 1) -> list[Sentence]:
    """Number sentences contiguously across the whole article.

    Offsets are relative to the paragraph, whose text is recoverable as
    `" ".join(text for sentences with the same (section_index, para_id))`.
    """
    sentences: list[Sentence] = []
    cursor = start_id
    for para in paras:
        pieces = split_sentences(para.text)
        # Splitting must never rewrite the article: if the pieces do not rebuild
        # the paragraph, keep the paragraph whole rather than silently corrupt it.
        if not _join_is_lossless(para.text, pieces):
            pieces = [para.text]
        position = 0
        for index, piece in enumerate(pieces):
            start = para.text.find(piece, position)
            if start < 0:  # whitespace normalisation; fall back to running length
                start = position
            position = start + len(piece)
            sentences.append(
                Sentence(
                    id=cursor,
                    text=piece,
                    section=para.section,
                    para_id=para.para_id,
                    section_index=para.section_index,
                    section_path=para.section_path,
                    char_start=start,
                    char_end=start + len(piece),
                    source_text=_source_of(para, index),
                )
            )
            cursor += 1
    return sentences
