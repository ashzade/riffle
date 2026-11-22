"""Deterministic lede cleanup (spec stage 2, "optional lede cleanup").

Only sentence 1 is touched, only with fixed patterns, and every removal is logged
so a run can show exactly what was changed. No AI here: the lede is the one place
where the pipeline edits Wikipedia's text, so it has to stay auditable.

Two kinds of clutter are removed:
  * pronunciation guides — IPA slashes/brackets, `(Russian: Чернобыль)`, spans
    mentioning IPA/pron/audio/listen;
  * bracketed birth/death dates — `(7 March 1828 – 20 November 1910)`,
    `(born 10 December 1815; died 27 November 1852)`, `(b. 1827 d. 1894)`.

Everything else, including ordinary parentheticals and bare year ranges such as
`(1986-1991)`, is left exactly as written.
"""

from __future__ import annotations

import re

from ..textutil import squash

_IPA_STRING = (
    "æɐɑɒɓɔɕɖɗɘəɚɛɜɝɞɟɠɡɢɥɨɩɪɫɬɭɮɯɰɱɲɳɴɵɶɷɸɹɺɻɼɽɾɿʀʁʂʃʅʆʇʈʉʊʋʌʍʎʏ"
    "ʐʑʒʓʔʕʖʗʘʙʚʛʜʝʞˈˌːˑβθðŋ"
)
_IPA_CHARS = set(_IPA_STRING)

_PRON_HINT = re.compile(
    r"\b(?:IPA|IPAc|pron|pronunciation|audio|help|listen|respelling)\b", re.IGNORECASE
)
_NATIVE_GLOSS = re.compile(r"\b[A-Z][a-z]+(?:\s+language)?\s*:\s*[^\x00-\x7F]{2,}")
_IPA_SLASH = re.compile(r"(?<![\w/])/[^/\n]{2,120}/")
_PAREN = re.compile(r"\([^()]{0,240}\)")
_BRACKET = re.compile(r"\[[^\]\n]{2,120}\]")

_BORN = re.compile(r"\b(?:b\.|born|née|n[eé]e)\b", re.IGNORECASE)
_DIED = re.compile(r"\b(?:d\.|died|d\.\s*)\b", re.IGNORECASE)
_FULL_DATE = re.compile(r"\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{4}")
_YEAR = re.compile(r"\d{3,4}")
_LIFESPAN_DASH = re.compile(r"\d{3,4}\s*[–—-]\s*(?:\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{4}|\d{3,4})")
_LIFESPAN_FULL = re.compile(
    r"\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{4}\s*[–—,;]\s*\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{4}"
)
_EMPTY_PARENS = re.compile(r"\(\s*\)")
_SPACE_BEFORE_PUNCT = re.compile(r"\s+([,.;:)])")


def _is_pronunciation(span: str) -> bool:
    if _PRON_HINT.search(span):
        return True
    if _NATIVE_GLOSS.search(span):
        return True
    return sum(1 for char in span if char in _IPA_CHARS) >= 2


def _is_lifespan(span: str) -> bool:
    """A bracketed birth/death pair, not a bare year range like `(1986-1991)`.

    Deliberately conservative: it needs an explicit born/died marker, a full
    `7 March 1828` style date, or two years bracketing nothing else.
    """
    body = span.strip("() ")
    if not body:
        return False
    if _LIFESPAN_FULL.search(body):
        return True
    if (_BORN.search(body) or _DIED.search(body)) and _YEAR.search(body):
        return True
    if re.fullmatch(r"(?:b\.?|born)?\s*\d{3,4}\s*[–—-]\s*(?:d\.?|died)?\s*\d{3,4}", body, re.IGNORECASE):
        # `(1828-1910)` with no other content still reads as dates of a person
        # only when it sits next to a name; keep it, it is also a valid period.
        return False
    return False


def clean_lede(sentence: str) -> tuple[str, list[str]]:
    """Return `(cleaned sentence, notes)`. `notes` lists every removal."""
    notes: list[str] = []
    text = sentence

    def drop_paren(match: re.Match[str]) -> str:
        span = match.group(0)
        if _is_pronunciation(span):
            notes.append(f"removed pronunciation guide: {_clip(span)}")
            return " "
        if _is_lifespan(span):
            notes.append(f"removed birth/death date clutter: {_clip(span)}")
            return " "
        return span

    text = _PAREN.sub(drop_paren, text)

    def drop_bracket(match: re.Match[str]) -> str:
        span = match.group(0)
        if _is_pronunciation(span):
            notes.append(f"removed pronunciation guide: {_clip(span)}")
            return " "
        return span

    text = _BRACKET.sub(drop_bracket, text)

    def drop_slashes(match: re.Match[str]) -> str:
        span = match.group(0)
        if _is_pronunciation(span) or re.search(r"[ˈˌː]", span):
            notes.append(f"removed pronunciation guide: {_clip(span)}")
            return " "
        return span

    text = _IPA_SLASH.sub(drop_slashes, text)

    text = _EMPTY_PARENS.sub(" ", text)
    text = _SPACE_BEFORE_PUNCT.sub(r"\1", squash(text))
    return squash(text), notes


# --- article title / subject ------------------------------------------------

# `(1821–1881)`, `(14 October 1821 – 9 February 1881)`, `(born 1947)`, `(1910s)`
_LIFESPAN_PAREN = re.compile(
    r"""\(\s*(?:
        (?P<full>\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{4}\s*[–—,;]\s*(?:\d{1,2}\s+[A-Za-z]{3,9}\.?\s+)?\d{4})
      | (?P<short>\d{3,4}s?\s*[–—]\s*\d{3,4}s?)
      | (?P<born>(?:born|b\.|died|d\.|fl\.|c\.|[A-Za-z]+)\s*\d{3,4}\s*[–—,;]?\s*(?:\d{3,4})?)
    )\s*\)""",
    re.VERBOSE | re.IGNORECASE,
)
# Trailing honours/ordinals ("Ramanujan FRS", "Obama II") are not part of the name.
_POST_NOMINALS = re.compile(
    r"\s+(?:FRS|FAAS|FTS|FBA|RN|RA|KB|GBE|KBE|CBE|OBE|MBE|KCVO|DCVO|MD|PhD|DPhil|DSc|LLD|"
    r"VC|PC|MP|MSP|MLA|Jr|Sr|II|III|IV|V|VI|VII|VIII|IX|X)$",
    re.IGNORECASE,
)
_HONORIFICS = re.compile(
    r"^(?:Sir|Dame|Lord|Lady|Baron|Baroness|Freiherr|Count|Countess|Prince|Princess|Dr|Prof|Rev)\s+"
)
_QUOTE_GLOSS = re.compile("[\u201c\u201d\"\u2018\u2019].{0,120}?[\u201c\u201d\"\u2018\u2019]")
_NAME_STOPWORDS = {
    "and", "of", "the", "in", "on", "at", "de", "van", "von", "der", "den", "di", "da",
    "el", "al", "ibn", "bin", "ter", "ten", "af", "du", "le", "la", "countess", "count",
    "saint", "lord", "lady", "junior", "jr", "sr", "senior", "the elder", "née", "neé",
}
_ROMAN = r"(?:[IVX]+)"


def extract_article_name(article_title: str, lede_sentence: str) -> tuple[str, str, list[str]]:
    """Best-effort subject of the article: `(name, lifespan, notes)`.

    Only used to recognise self-references in the lede, so an approximate answer
    is fine — but it must never invent one. Wikipedia's own conventions make the
    lede's opening the most reliable place to read the subject.
    """
    notes: list[str] = []
    title = squash(article_title)
    # Disambiguation suffix, e.g. "Tesla Model 3" vs "John Smith (politician)"
    base = re.sub(r"\s*\([^)]*\)\s*$", "", title).strip()

    lifespan = ""
    sentence = squash(lede_sentence)
    match = _LIFESPAN_PAREN.search(sentence)
    if match and match.start() < 200:
        lifespan = match.group(0).strip("() ").strip()
        notes.append(f"lifespan detected in lede: {lifespan}")

    # The name is whatever stands before the lifespan parenthetical (or before the
    # copula), with foreign renderings and post-nominals trimmed off.
    head = sentence[: match.start()] if match else sentence
    head = _PAREN.sub(" ", head)
    head = _QUOTE_GLOSS.sub(" ", head)
    head = squash(head)
    head = re.sub(
        r"\s+(?:is|was|were|are|has|had|serves?|served|born|died|refers? to|known as)\b.*$",
        "",
        head,
        flags=re.IGNORECASE,
    )
    head = re.sub(r"^(?:The|A|An)\s+", "", head)
    while True:
        shorter = _POST_NOMINALS.sub("", head)
        if shorter == head:
            break
        head = shorter
    head = _HONORIFICS.sub("", head)
    head = head.strip(" ,;:.”\"’‘“")
    if re.search(r"[\u0080-\uffff]", head):  # non-Latin script in the "name": not useful
        head = ""

    words = head.split()
    name = head if 1 <= len(words) <= 7 and head[:1].isupper() else base
    if name.lower().replace(" ", "_") != title.lower().replace(" ", "_"):
        notes.append(f"lede subject {name!r} differs from article title {title!r}")
    return squash(name), squash(lifespan), notes


def pronunciation_edits(sentence: str) -> tuple[str, list[str]]:
    """Rule 2 outside the first sentence: remove only transcription brackets.

    The rest of the cleanup is lede-specific, and an article body legitimately
    uses parentheses for dates, aliases and asides.
    """
    notes: list[str] = []

    def drop_paren(match: re.Match[str]) -> str:
        if not _is_pronunciation(match.group(0)):
            return match.group(0)
        notes.append(f"removed pronunciation guide: {_clip(match.group(0))}")
        return " "

    text = _PAREN.sub(drop_paren, sentence)
    text = _BRACKET.sub(lambda m: " " if _is_pronunciation(m.group(0)) else m.group(0), text)

    def drop_slashes(match: re.Match[str]) -> str:
        span = match.group(0)
        if _is_pronunciation(span) or re.search(r"[ˈˌː]", span):
            notes.append(f"removed pronunciation guide: {_clip(span)}")
            return " "
        return span

    text = _IPA_SLASH.sub(drop_slashes, text)
    text = _EMPTY_PARENS.sub(" ", text)
    return squash(_SPACE_BEFORE_PUNCT.sub(r"\1", text)), notes


def _clip(span: str, limit: int = 70) -> str:
    span = squash(span)
    return span if len(span) <= limit else span[: limit - 1] + "…"
