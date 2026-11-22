"""Deterministic cleanup of the lede (spec stage 2, "optional lede cleanup").

The lede is the only place the pipeline edits Wikipedia's text, so the rules are
fixed patterns — no AI — and every removal is logged with the exact span. Cleanup
runs on sentence 1 in full; other sentences only lose pronunciation guides, which
are never read aloud.

Rules implemented (spec wording in brackets):
  1. remove dates of birth and death in parentheses after the subject's name
  2. remove pronunciation guides in parentheses or between slashes
  3. remove disambiguation text that exists only to distinguish from another
     article ("not to be confused with …", redirects, and their template forms)
  4. use the subject's name rather than a pronoun when the sentence opens with one
  5. remove unnecessary disambiguation qualifiers ("the newspaper, not the band")
  6. ensure the article entity is part of card 1 by guaranteeing the cleanup never
     strips it (a cleanup that would is reverted and logged instead)

Rule 6's counterpart — the entity genuinely missing from the article's first
sentence — is a validation failure (E-CARD-999), reported by
:meth:`riffle.deck.models.Problems.lede_missing_entity`.
"""

from __future__ import annotations

import re

from ..textutil import squash

# --- detection patterns ------------------------------------------------------

_IPA_STRING = (
    "æɐɑɒɓɔɕɖɗɘəɚɛɜɝɞɟɠɡɢɥɨɩɪɫɬɭɮɯɰɱɲɳɴɵɶɷɸɹɺɻɼɽɾɿʀʁʂʃʅʆʇʈʉʊʋʌʍʎʏ"
    "ʐʑʒʓʔʕʖʗʘʙʚʛʜʝʞˈˌːˑβθðŋøɟɛ"
)
_IPA_CHARS = set(_IPA_STRING)
_STRESS = re.compile(r"[ˈˌː]")

_PRON_HINT = re.compile(
    r"\b(?:IPA|IPAc|pron|pronunciation|pronounced|audio|help|listen|respelling|respell)\b",
    re.IGNORECASE,
)
#: `Russian: Чернобыль`, `{{lang|ru|…}}` after template removal, `Ukrainian: Чорнобиль`
_NATIVE_GLOSS = re.compile(r"\b[A-Z][a-z]+(?:\s+language)?\s*:\s*[^\x00-\x7F]{2,}")
_IPA_SLASH = re.compile(r"(?<![\w/])/[^/\n]{2,120}/")
_PAREN = re.compile(r"\(([^()]{0,240})\)")
_PAREN_WHOLE = re.compile(r"\((?:[^()]|\([^()]*\))*\)")
_BRACKET = re.compile(r"\[[^\]\n]{2,120}\]")
_QUOTES = "[\u201c\u201d\"\u2018\u2019]"
_QUOTED = re.compile(rf"{_QUOTES}.{0,120}?{_QUOTES}", re.DOTALL)

# --- lifespan ----------------------------------------------------------------

#: `11 November 1821`, `November 11, 1821`, `1821`, `1920s`.
_DATE = (
    r"\d{1,2}\s+[A-Za-z]{3,10}\.?\s+\d{1,4}"
    r"|[A-Za-z]{3,10}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{1,4}"
    r"|\d{1,2}\s+[A-Za-z]{3,10},?\s+\d{1,4}"
    r"|\d{3,4}s?"
)
_DATE_PAIR = rf"(?:{_DATE})(?:\s*(?:[–—-]|\bto\b|\band\b|[,;])?\s*(?:{_DATE}))?"
#: Words allowed inside a lifespan bracket alongside the dates. Anything else means
#: the bracket is saying more than "when this person lived".
_LIFESPAN_FILLER = re.compile(
    r"\b(?:born|b\.|née|neé|died|d\.|buried|fl\.|flourished|circa|c\.|active|reigned|ruled|"
    r"resident|in|at|of|to|until|from|aged|the|year|years|baptised|baptized|christened|"
    r"bc|ad|bce|ce|or|and|died\s+of)\b",
    re.IGNORECASE,
)
#: Non-Latin renderings of a name (Cyrillic, Greek, CJK, Arabic, Indic, Hebrew): the
#: lede bracket often holds `Фёдор Михайлович Достоевский; 11 November 1821 – …`.
_NON_LATIN = re.compile(
    r"[Ͱ-ϿЀ-ӿ֐-׿؀-ۿऀ-ॿ஀-෿"
    r"ぁ-㏿가-힯豈-﫿぀-ヿ]+"
)
_YEAR = re.compile(r"\d{3,4}")
_LIFESPAN_MARKER = re.compile(r"\b(?:born|b\.|died|d\.|fl\.|flourished|circa|c\.)\b", re.IGNORECASE)
_FULL_DATE = re.compile(
    r"\d{1,2}\s+[A-Za-z]{3,10}\.?\s+\d{1,4}|[A-Za-z]{3,10}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{1,4}"
)

#: Qualifiers that exist only to disambiguate from another article (rule 3/5).
_DISAMBIG_HINT = re.compile(
    r"\b(?:not to be confused|should not be confused|for (?:the|other|other?)?\b|"
    r"disambiguation|redirect|this article is about|not the\b|also called|also known as|"
    r" spelled | respelled)\b",
    re.IGNORECASE,
)
#: `X or Y`, `X, also Y`, `X (also Y)` alias forms in the opening of a lede (rule 4).
_ALIAS_PAREN = re.compile(
    r"\(\s*(?:also|or|formerly|originally|commonly|also known as|aka)[:\s]{0,14}"
    r"([^()|]{2,60}?)\s*\)",
    re.IGNORECASE,
)
_PRONOUN_OPEN = re.compile(r"^(He|She|They|It|His|Her|Their|Its)\b", re.IGNORECASE)
_COPULA = re.compile(
    r"\b(?:is|are|was|were|has been|had been|serves?|served|became|becomes)\b", re.IGNORECASE
)


def _is_pronunciation(span: str) -> bool:
    """True when a bracket holds nothing but a pronunciation guide."""
    body = span.strip("()[] ").strip()
    if not body:
        return False
    if _PRON_HINT.search(body):
        return True
    if _NATIVE_GLOSS.search(body):
        return True
    if _STRESS.search(body) and len(body) < 90:
        return True
    return sum(1 for ch in body if ch in _IPA_CHARS) >= 2


def _is_lifespan(span: str) -> bool:
    """True when a parenthetical is birth/death clutter and nothing else.

    Conservative on purpose: `(1932–1938)` after "the Weimar Republic" is a period
    the sentence needs, so a bare year pair does not qualify unless it is joined by
    a dash *and* the sentence's subject is a person — which the caller decides by
    only applying rule 1 to the lede sentence. Dates wrapped in other words
    ("born … , died …") do qualify.
    """
    body = span.strip("() ").strip()
    if not body or len(body) > 96 or not _YEAR.search(body):
        return False
    # `( /əˈbaʊt/ ; 1827 – 1894)` is a lifespan that also carries a guide: strip the
    # pronunciation before deciding, or neither rule recognises it.
    body = _IPA_SLASH.sub(" ", body)
    # A bare `1919–1933` is a *period*, not a lifespan, and the sentence may need
    # it; require a birth/death marker or a date with a month in it.
    has_marker = bool(_LIFESPAN_MARKER.search(body))
    has_full_date = bool(_FULL_DATE.search(body))
    if not (has_marker or has_full_date):
        return False
    skeleton = squash(_NON_LATIN.sub(" ", body))
    skeleton = squash(_LIFESPAN_FILLER.sub(" ", skeleton))
    skeleton = skeleton.strip(" ,;:-–—[]().").strip()
    if not skeleton:
        # Only filler and non-Latin script survived, e.g. `(Russian: …; born 1821)`.
        return has_marker or has_full_date
    # What is left must be dates only: one or two dates, optionally joined.
    return bool(re.fullmatch(_DATE_PAIR, skeleton))


def _record(rule_id: str, original: str, removed: str, hint: int, reason: str) -> dict:
    """One E-CARD-901 edit record: rule id, span in the original text, what came out, why.

    Rules only ever delete, so the removed substring is still findable in the
    original sentence; -1 marks the rare case where an earlier rule already rewrote
    that region and the position cannot be recovered.
    """
    index = original.find(removed, max(hint, 0))
    if index < 0:
        index = original.find(removed)
    return {
        "rule_id": rule_id,
        "start": index,
        "end": index + len(removed) if index >= 0 else -1,
        "removed": squash(removed),
        "reason": reason,
    }


def _clip(span: str, limit: int = 70) -> str:
    span = squash(span)
    return span if len(span) <= limit else span[: limit - 1] + "…"


# --- cleanup -----------------------------------------------------------------


def clean_lede(sentence: str, *, article_title: str = "", name: str = "") -> tuple[str, list[dict]]:
    """Apply deck-spec rules 1–6 to the article's first sentence.

    Returns `(cleaned sentence, edit records)`, one record per removal in
    E-CARD-901 form: rule id, offsets in the original sentence, the removed
    substring, and a human-readable reason. Rule ids map to the spec:

      E-LEDE-001 [1] birth/death dates · E-LEDE-002 [2] pronunciation guides
      E-LEDE-003 [3] disambiguation text · E-LEDE-004 [4] opening pronoun
      E-LEDE-005 [5] qualifier gloss · E-LEDE-006 [6] cleanup reverted to keep the entity
    """
    original = squash(sentence)
    notes: list[dict] = []
    text = original

    def record(rule_id: str, match: re.Match[str], span: str, reason: str) -> None:
        notes.append(_record(rule_id, original, span, match.start(), reason))

    def drop(match: re.Match[str]) -> str:
        span = match.group(0)
        lifespan = _is_lifespan(span)
        pronunciation = _is_pronunciation(span)
        if lifespan:
            record("E-LEDE-001", match, span, f"removed birth/death date clutter: {_clip(span)}")
        if pronunciation:
            record("E-LEDE-002", match, span, f"removed pronunciation guide: {_clip(span)}")
        if lifespan or pronunciation:
            return " "
        if _DISAMBIG_HINT.search(span) and len(span) < 160:
            record("E-LEDE-003", match, span, f"removed disambiguation text: {_clip(span)}")
            return " "
        return span  # a real parenthetical the narration needs

    def drop_any(match: re.Match[str]) -> str:
        span = match.group(0)
        if _is_pronunciation(span):
            record("E-LEDE-002", match, span, f"removed pronunciation guide: {_clip(span)}")
            return " "
        return span

    text = _PAREN_WHOLE.sub(drop, text)
    text = _BRACKET.sub(drop_any, text)
    text = _IPA_SLASH.sub(drop_any, text)

    # Rule 4/5: a short "also …" alias gloss right after the name is Wikipedia
    # telling readers what else to call the subject. Cards read one sentence at a
    # time, so the alias only adds a stumble.
    def drop_alias(match: re.Match[str]) -> str:
        span = match.group(0)
        if match.start() > 90 or _is_pronunciation(span):
            return span
        record("E-LEDE-005", match, span, f"removed alias gloss: {_clip(span)}")
        return " "

    text = _ALIAS_PAREN.sub(drop_alias, text)

    text = tighten(text)

    # Rule 4: card 1 leads with the subject, not a pronoun.
    if name and _PRONOUN_OPEN.match(text):
        replaced = f"{name}{text[len(match.group(0)):]}" if (match := _PRONOUN_OPEN.match(text)) else text
        if _entity_first(replaced, article_title, name):
            record(
                "E-LEDE-004",
                _PRONOUN_OPEN.match(text) or match,
                _PRONOUN_OPEN.match(text).group(0) if _PRONOUN_OPEN.match(text) else "",
                f"replaced opening pronoun with subject: {name!r}",
            )
            text = replaced

    # Rule 6: never let cleanup remove the entity from the first sentence. If the
    # cleaned text no longer opens with it but the original did, revert.
    if article_title and not _entity_first(text, article_title, name) and _entity_first(
        squash(sentence), article_title, name
    ):
        notes.append(
            _record(
                "E-LEDE-006",
                original,
                "",
                0,
                "reverted lede cleanup: it would have removed the article entity",
            )
        )
        return original, notes

    return text, notes


def pronunciation_edits(sentence: str) -> tuple[str, list[dict]]:
    """Rule 2 outside the first sentence: transcription brackets only.

    Everything else is left verbatim — a bracket that is not a pronunciation guide
    might be content, and stage 2 does not paraphrase.
    """
    original = squash(sentence)
    notes: list[dict] = []
    text = sentence

    def drop(match: re.Match[str]) -> str:
        span = match.group(0)
        if _is_pronunciation(span):
            notes.append(
                _record(
                    "E-LEDE-002",
                    original,
                    span,
                    match.start(),
                    f"removed pronunciation guide: {_clip(span)}",
                )
            )
            return " "
        return span

    text = _PAREN_WHOLE.sub(drop, text)
    text = _BRACKET.sub(drop, text)
    text = _IPA_SLASH.sub(drop, text)
    text = _EMPTY.sub(" ", text)
    return squash(_SPACE_BEFORE_PUNCT.sub(r"\1", text)), notes


_EMPTY = re.compile(r"\(\s*\)|\[\s*\]")
_SPACE_BEFORE_PUNCT = re.compile(r"\s+([,.;:!?)\]])")


def tighten(text: str) -> str:
    """The mechanical tidy-up that follows every logged removal.

    Dropping a bracket leaves "word , next" and empty pairs behind. This is formatting,
    not content, so it is not logged as an edit — but the artifact's replay must apply
    it too, or a correct log looks like it drifted.
    """
    return squash(_SPACE_BEFORE_PUNCT.sub(r"\1", _EMPTY.sub(" ", text)))


# --- subject recognition -----------------------------------------------------


def extract_article_name(article_title: str, lede_sentence: str) -> tuple[str, str, list[str]]:
    """Best-effort `(name, lifespan, notes)` for the article's subject.

    Used to spot self-references and to satisfy rule 4, so an approximate answer is
    acceptable — but it never invents one. Wikipedia's conventions make the opening
    of the lede the most reliable place to read the subject.
    """
    notes: list[str] = []
    title = squash(article_title)
    base = re.sub(r"\s*\([^)]*\)\s*$", "", title).strip()  # "Tesla Model 3 (car)" -> "Tesla Model 3"

    sentence = squash(lede_sentence)
    match = _PAREN.search(sentence)
    lifespan = ""
    if match and match.start() < 200 and _is_lifespan(match.group(0)):
        lifespan = match.group(1).strip()
        notes.append(f"lifespan detected in lede: {_clip(lifespan, 40)}")

    head = sentence[: match.start()] if match and lifespan else sentence
    head = _PAREN_WHOLE.sub(" ", head)
    head = _QUOTED.sub(" ", head)
    head = squash(re.sub(r"^(?:The|A|An)\s+", "", head, flags=re.IGNORECASE))
    head = re.split(_COPULA, head, maxsplit=1)[0].strip()
    head = _NON_LATIN.sub(" ", head)
    for _ in range(3):
        shorter = squash(_POST_NOMINALS.sub("", head))
        if shorter == head:
            break
        head = shorter
    head = squash(_HONORIFICS.sub("", head)).strip(" ,;:.")
    words = head.split()
    looks_like_name = 1 <= len(words) <= 7 and head[:1].isupper() and _LATIN_WORD.search(head)

    if looks_like_name:
        name = head
    else:
        name = base
        if looks_like_name is False and head:
            notes.append(f"lede opening {head[:60]!r} is not a name; using article title")
    if squash(name).lower().replace(" ", "_") != squash(base).lower().replace(" ", "_"):
        notes.append(f"lede subject {name!r} differs from article title {title!r}")
    return squash(name), squash(lifespan), notes


#: Trailing honours and ordinals are not part of the name we speak.
_POST_NOMINALS = re.compile(
    r"\s+(?:FRS|FAAS|FTS|FBA|RN|RA|KB|GBE|KBE|CBE|OBE|MBE|KCVO|DCVO|MD|PhD|DPhil|DSc|LLD|DD|"
    r"VC|PC|MP|MSP|MLA|TD|MC|DSO|DSC|RNVR|KCMG|CMG|GCMG|GCVO|CH|OM|KG|KT|LG|Jr|Sr|I+|II|III|IV|V|VI|VII)$",
    re.IGNORECASE,
)
_HONORIFICS = re.compile(
    r"^(?:Sir|Dame|Lord|Lady|Baron|Baroness|Freiherr|Count|Countess|Prince|Princess|"
    r"Emperor|Empress|Tsar|Kaiser|Sultan|Raja|Sheikh|Dr|Prof|Rev|Mr|Mrs|Ms|Miss)\s+"
)
_LATIN_WORD = re.compile(r"[A-Za-z]{2,}")


def _normalize(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()


def starts_with_article_entity(sentence: str, article_title: str, *, name: str = "") -> bool:
    """Rule 6: does this sentence open with the article's subject?"""
    return _entity_first(sentence, article_title, name)


_ENTITY_STOPWORDS = {"of", "the", "and", "in", "on", "a", "an", "at", "is", "with", "for"}


def _entity_first(sentence: str, article_title: str, name: str = "") -> bool:
    """Does this sentence open with (or near) the article's subject?

    A heuristic that only gates a warning, so it errs towards "yes": the
    disambiguation suffix is ignored, a leading "The" is allowed, and a title whose
    first word plus at least half its significant words appear in the opening clause
    counts — "Chernobyl disaster" is present in "…reactor 4 of the Chernobyl Nuclear
    Power Plant…". The strict decision belongs to the stage 5 validator, not here.
    """
    haystack = _normalize(sentence)
    if not haystack:
        return False
    head_words = haystack.split()[:20]
    head = " ".join(head_words)
    for candidate in (article_title, name):
        needle = _normalize(re.sub(r"\s*\([^)]*\)\s*$", "", candidate or ""))
        if len(needle) < 3:
            continue
        if needle in head:
            return True
        significant = [w for w in needle.split() if w not in _ENTITY_STOPWORDS and len(w) > 2]
        if not significant:
            continue
        present = sum(1 for w in significant if w in head_words)
        if significant[0] in head_words and present * 2 >= len(significant):
            return True
    return False


__all__ = [
    "clean_lede",
    "extract_article_name",
    "pronunciation_edits",
    "starts_with_article_entity",
]
