"""Sentence segmentation for verbatim cards (spec stage 2, rule 3).

Cards are copy, so segmentation must never rewrite them: every piece is a
substring of its paragraph and the pieces join back to it exactly.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from ..textutil import squash
from .lede import clean_lede, pronunciation_edits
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
    body = piece.lstrip('"\u201c\u2018\'(')
    if body[:1].islower():
        # Encyclopaedic prose never opens a sentence with a bare lowercase word, so a
        # lowercase piece is a continuation ("... Pravyk, | who was ultimately to die").
        return True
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


_TOKEN = re.compile(r"\S+")
# Tokens are compared with their markup removed, because the source of a word carries
# the syntax around it (`'''Ada` against a cleaned `Ada`).
_TOKEN_MARKUP = re.compile(r"[^0-9A-Za-zÀ-ÿ]+")


def _token_key(token: str) -> str:
    return _TOKEN_MARKUP.sub("", token).casefold()


def _align(source: str, cleaned: str) -> list[tuple[int, int]]:
    """Map every token of `cleaned` to its span in `source`, in one forward pass.

    Stage 2 only ever deletes tokens from a paragraph, so the cleaned tokens form a
    subsequence of the source tokens and matching them left-to-right is exact. Tokens
    that were rewritten rather than deleted (a piped link, an entity) simply match a
    little later, which keeps the mapping monotonic and never points backwards.
    """
    src_spans = [(m.start(), m.end()) for m in _TOKEN.finditer(source)]
    src_keys = [_token_key(source[a:b]) for a, b in src_spans]
    mapped: list[tuple[int, int]] = []
    cursor = 0
    for match in _TOKEN.finditer(cleaned):
        word = _token_key(match.group(0))
        found = _seek(src_keys, cursor, word)
        if found < 0:
            mapped.append((-1, -1))
            continue
        mapped.append(src_spans[found])
        cursor = found + 1
    return mapped


def _seek(keys: list[str], start: int, word: str, *, window: int = 12) -> int:
    """Next index at or after `start` whose token is `word`.

    An exact match wins; otherwise a containment match is accepted, because markup
    glued to a word (`Iyengar'''{{nbsp}}(22`) makes one source token cover two cleaned
    ones. The bounded window stops a missing word from dragging the alignment across
    the whole paragraph.
    """
    stop = min(len(keys), start + window)
    for fuzzy in (False, True):
        for index in range(start, stop):
            key = keys[index]
            if not key:
                continue
            if keys[index] == word or (fuzzy and word and (word in key or key in word)):
                return index
    return -1


def _map_to_source(
    cleaned: str, source: str, start: int, end: int, cache: dict, removed: str = ""
) -> tuple[int, int]:
    """Locate a cleaned-paragraph span inside the raw paragraph it came from.

    A removed span is *bracketed* rather than matched: the tokens before and after it
    are prose, so they align reliably, while the span itself often contained markup
    (a lifespan bracket full of templates) and has no token-level twin in the source.
    Coordinates are therefore word-granular, which is exactly what a replay needs —
    "delete from here to there". (-1, -1) means the span could not be located; a
    missing coordinate is better than a plausible-looking wrong one.
    """
    if squash(source) == cleaned:
        return start, end
    spans = cache.get("spans")
    if spans is None:
        spans = cache["spans"] = _align(source, cleaned)
    tokens = [m for m in _TOKEN.finditer(cleaned)]
    inside = [i for i, m in enumerate(tokens) if m.end() > start and m.start() < max(end, start + 1)]
    if not inside:
        return -1, -1
    left_neighbour = next((spans[i] for i in reversed(range(inside[0])) if spans[i][0] >= 0), None)
    right_neighbour = next((spans[i] for i in range(inside[-1] + 1, len(spans)) if spans[i][0] >= 0), None)
    a = left_neighbour[1] if left_neighbour else spans[inside[0]][0]
    b = right_neighbour[0] if right_neighbour else spans[inside[-1]][1]
    if a < 0 or b < 0 or b < a:
        return -1, -1
    # Only report coordinates that can be verified against the source. An alignment
    # that drifted would otherwise hand stage 5 a plausible-looking wrong span.
    probe = next((w for w in _TOKEN_MARKUP.sub(" ", removed).split() if len(w) > 3), "")
    if probe and probe not in source[a:b]:
        return -1, -1
    return a, b


def build_sentences(
    paras: list[Paragraph],
    *,
    article_title: str = "",
    subject: str = "",
    start_id: int = 1,
    clean_lede_sentence: bool = True,
    notes: list[str] | None = None,
) -> list[Sentence]:
    """Number sentences contiguously and apply the stage 2 text rules.

    Offsets (`char_start`/`char_end`) index the cleaned paragraph, which is exactly
    `" ".join(text of the sentences sharing this (section_index, para_id))`, so a
    sentence stays locatable without storing the paragraph twice. `source_text` is the
    raw paragraph source of the sentence's paragraph (None when stage 2 removed
    nothing) — that pairing is what makes "did cleaning eat content?" checkable.

    `clean_lede_sentence` is off while extracting the article name, because rule 1
    must run first: stripping a native-script gloss can turn "was a Russian writer"
    into the opening clause and a name would be invented out of it.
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
        raw = squash(para.source)
        align_cache: dict = {}
        for piece in pieces:
            start = para.text.find(piece, position)
            if start < 0:  # whitespace normalisation; fall back to running length
                start = position
            position = start + len(piece)

            # Edit offsets are recorded relative to the *paragraph*, matching
            # char_start/char_end, so one coordinate system covers a whole article.
            original = piece
            edits: list[dict] = []
            first_of_article = cursor == start_id and para.section_index == 0 and para.para_id == 0
            if first_of_article and clean_lede_sentence:
                piece, lede_edits = clean_lede(piece, article_title=article_title, name=subject)
                edits += lede_edits
            piece, pron_edits = pronunciation_edits(piece)
            edits += pron_edits
            for edit in edits:
                if edit["start"] >= 0:
                    edit["start"] += start
                    edit["end"] += start
                    edit["source_start"], edit["source_end"] = _map_to_source(
                        para.text, raw, edit["start"], edit["end"], align_cache, edit["removed"]
                    )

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
                    source_text=raw if raw != para.text else None,
                    original=original if edits else None,
                    edits=edits,
                )
            )
            if notes is not None:
                notes.extend(f"S{cursor}: {e['reason']}" for e in edits)
            cursor += 1
    return sentences
