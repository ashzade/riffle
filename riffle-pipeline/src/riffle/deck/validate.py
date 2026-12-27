"""Stage 4: deterministic validators.

Cheap, no LLM, run before the judge. Everything here is decidable from the article
and the deck; anything that needs reading comprehension becomes a *flag* that the
judge (stage 5) has to rule on.

Finding codes
-------------
errors (block publishing):

| code         | meaning |
|---|---|
| E-CARD-001   | card text is not the article text for its sentence range |
| E-CARD-002   | sentence range empty, inverted, or outside the article |
| E-CARD-003   | card longer than `cards.max_sentences_per_card` sentences |
| E-CARD-004   | cards overlap, or are not in ascending source order |
| E-CARD-005   | connective opening without the adjacency the rule requires |
| E-CARD-006   | deck has too few cards, or none |
| E-CARD-007   | chapter count outside `cards.chapter_min..chapter_max` |
| E-CARD-008   | card 1 does not start at the article's opening sentence |
| E-CARD-009   | card 1 does not say who or what the subject is |
| E-CARD-011   | sentence is a fragment (no subject / no finite verb) |
| E-CARD-012   | card text still contains wiki markup |
| E-CARD-013   | the same sentence range is used by two cards |
| E-CARD-901   | a cleaned sentence's edit records are missing or do not replay (see E-LEDE-00n) |
| E-CARD-903   | article text does not rebuild from its sentence spans |

flags (passed to the judge, never fatal on their own):

| code         | meaning |
|---|---|
| W-CARD-021   | card opens with, or leans on, a pronoun/demonstrative |
| W-CARD-022   | definite reference ("the Claimant", "the Republic") not named earlier in the deck |
| W-CARD-023   | card is long for narration (word budget) |
"""

from __future__ import annotations

import re
from typing import Any

from riffle.config import Config
from riffle.deck.models import (
    Article,
    ArticleSpan,
    Deck,
    EditRecord,
    PlanError,
    Problems,
    SpanError,
)
from riffle.textutil import squash, word_count


def replay_edits(original: str, records: list[EditRecord]) -> str:
    from riffle.wiki.lede import tighten  # lazy: stage 2 imports stage 5 helpers
    """Blank every logged span and squeeze; the result must be the stored text.

    Records index the *original* sentence, so they are applied as coverage marks
    rather than sequentially (an earlier removal shifts later offsets).
    """
    covered = bytearray(len(original))
    for record in records:
        # stage-1 records point at the paragraph source, not at this sentence
        if record.start < 0:
            continue
        if 0 <= record.start <= record.end <= len(original):
            for i in range(record.start, record.end):
                covered[i] = 1
    out = "".join(" " if c else ch for ch, c in zip(original, covered, strict=True))
    return tighten(out)

# --- vocabulary ---------------------------------------------------------------

# Words that are never the identifying part of a name.
NAME_STOPWORDS = frozenset((
    "a", "an", "the", "of", "in", "on", "at", "by", "for", "with", "from", "to", "and",
    "or", "is", "are", "was", "were", "be", "been", "being", "as", "its", "his", "her",
    "their", "this", "that", "these", "those", "but", "not", "also", "which", "while",
    "after", "before", "during", "since", "because", "though", "although", "however",
    "disambiguation", "redirect", "list", "template", "category", "portal", "wikipedia",
    "file", "help", "user", "talk", "special", "search", "short", "description",
))

# Rule 4's list, plus the connectives Wikipedia narration actually opens with.
CONNECTIVES: tuple[str, ...] = (
    "however", "therefore", "moreover", "furthermore", "nevertheless", "nonetheless",
    "also", "meanwhile", "instead", "then", "thus", "hence", "additionally", "conversely",
    "afterwards", "subsequently", "eventually", "ultimately", "still", "yet", "again",
    "later", "soon", "finally", "second", "third", "separately", "similarly", "likewise",
    "otherwise", "consequently", "accordingly", "in addition", "as a result", "on the contrary",
    "by contrast", "in contrast", "for example", "for instance", "in turn", "at the same time",
    "that same year", "the following year", "following this", "following the", "in response",
    "as a consequence", "with this", "despite this", "despite that", "even so", "after this",
    "before this", "in the same", "alongside this", "apart from", "other than", "either way",
    "in part", "specifically", "notably", "importantly", "crucially", "ironically", "fortunately",
)

# Rule 4's pronoun list, plus the demonstratives that hide their referent.
PRONOUNS: tuple[str, ...] = (
    "he", "she", "they", "it", "his", "her", "their", "hers", "theirs", "them", "him",
    "this", "that", "these", "those", "such", "there", "here", "both", "either", "neither",
    "its", "who", "whose", "which",
)

# "the + role noun": a definite reference to a role rather than a name.
ROLE_NOUNS: tuple[str, ...] = (
    "claimant", "perpetrator", "suspect", "defendant", "plaintiff", "victim", "victims",
    "accused", "deceased", "elderly", "founder", "successor", "predecessor", "candidate",
    "opponent", "rival", "ally", "allies", "leader", "leaders", "president", "prime minister",
    "king", "queen", "emperor", "empress", "sultan", "governor", "mayor", "commander",
    "general", "captain", "officer", "agent", "detective", "inspector", "researcher",
    "researchers", "scientist", "scientists", "author", "authors", "writer", "company",
    "firm", "agency", "authorities", "government", "administration", "team", "crew",
    "troops", "forces", "residents", "locals", "crowd", "audience", "public", "family",
    "couple", "child", "children", "son", "daughter", "brother", "sister", "husband", "wife",
    "colleague", "colleagues", "assistant", "partner", "adviser", "advisor", "minister",
    "party", "movement", "organisation", "organization", "committee", "board", "court",
    "jury", "church", "village", "town", "city", "region", "district", "island", "ship",
    "aircraft", "plane", "train", "vehicle", "factory", "plant", "facility", "site", "area",
    "group", "unit", "squad", "division", "department", "institute", "university", "school",
    "club", "band", "ensemble", "population", "enemy", "opponents", "supporters", "protesters",
    "striking", "workers", "employers", "natives", "settlers", "colonists", "refugees",
)

_CONNECTIVE_HEAD = re.compile(
    r"^(?:" + "|".join(re.escape(c) for c in sorted(CONNECTIVES, key=len, reverse=True)) + r")\b",
    re.IGNORECASE,
)
_PRONOUN_HEAD = re.compile(r"^(?:" + "|".join(PRONOUNS) + r")\b", re.IGNORECASE)
# "the elderly Bogle", "the Claimant", "the Republic of ..." — definite references.
_THE_PROPER = re.compile(
    r"\b(?:(?:and|but|or|of|in|on|at|to|for|with|from|by|the|a|an|is|are|was|were)\s+)?"
    r"[Tt]he\s+([A-ZÀ-Þ][\w'’\-]+(?:\s+[A-ZÀ-Þ][\w'’\-]+){0,3})"
)
_THE_ROLE = re.compile(r"\b[Tt]he\s+((?:" + "|".join(ROLE_NOUNS) + r")\b)", re.IGNORECASE)
_MARKUP = re.compile(r"\{\{|\[\[|\|\w+=|\]{2}|={2,}|</?[a-z]+[^>]*>|&[a-z]{2,6};|#invoke")
_MONTH = (
    "January|February|March|April|May|June|July|August|September|October|November|December"
    "|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec"
)
_TIMEHEAD = re.compile(
    r"^(?:in|on|at|by|during|from|after|before|until|since|as|while|when|where)\s"
    r"(?:the\s+)?(?:\d{1,2}\s+(?:" + _MONTH + r")|(?:" + _MONTH + r")\s+\d{1,2}|\d{4}s?|"
    r"early\s+\w+|mid\s+\w+|late\s+\w+)\b",
    re.IGNORECASE,
)
# Bare finite verbs that make a clause a sentence; a missing one is a fragment.
_PAST_TENSE = re.compile(r"\b\w+(?:ed|ded|ted|ied)\b")
_NONSENTENCE_END = re.compile(r"[\w.,;:]\s*(?:,|;|:|—|\band\b|\bbut\b|\bthat\b|\bwhich\b)\s*$", re.I)

_PARTICIPLES = (
    "located", "situated", "based", "founded", "established", "built", "designed", "known",
    "called", "named", "used", "including", "following", "regarding", "considered", "formed",
    "created", "made", "written", "born", "set", "placed", "held", "released", "published",
    "discovered", "introduced", "derived", "composed", "consisting", "depending", "hoping",
    "having", "given", "compared", "despite", "except", "plus", "minus", "unlike", "like",
    "since", "after", "before", "while", "during", "because", "although", "though", "unless",
    "once", "if", "when", "where", "as", "being", "going", "coming", "seeing", "said", "seen",
    "reported", "believed", "thought", "expected", "estimated", "intended", "supposed",
)
_LEADING_PARTICIPLE = re.compile(
    r"^(?:" + "|".join(_PARTICIPLES) + r")\b[^,.]{0,80}[,;]", re.IGNORECASE
)
_SUBORDINATE_HEAD = re.compile(
    # "that" is excluded: at the start of a sentence it is nearly always the
    # demonstrative subject of "That was ...", which is a real sentence.
    r"^(?:because|although|though|unless|while|when|where|since|if|after|before|as|which)\b",
    re.IGNORECASE,
)
#: Words that can only be functioning as a finite verb here (copulas, auxiliaries,
#: and the irregular past tenses that do not look like verbs to a suffix test).
FINITE_VERB_WORDS = frozenset((
    "is", "are", "was", "were", "be", "been", "being", "am",
    "has", "have", "had", "do", "does", "did",
    "will", "would", "shall", "should", "can", "could", "may", "might", "must",
    "said", "says", "made", "makes", "took", "took", "came", "came", "went", "went",
    "saw", "saw", "gave", "gave", "found", "found", "felt", "felt", "left", "left",
    "meant", "kept", "held", "stood", "lost", "paid", "won", "led", "met", "sent",
    "built", "spent", "read", "became", "becomes", "began", "began", "ran", "ran",
    "died", "dies", "lived", "lives", "rose", "fell", "fled", "flew", "drew", "threw",
    "grew", "knew", "blew", "grew", "wore", "swore", "bore", "spoke", "broke", "chose",
    "remains", "remained", "serves", "served", "became", "consists", "consisted",
    "exists", "existed", "occurs", "occurred", "happens", "happened", "involves",
    "involved", "includes", "included", "returns", "returned", "becoming",
))

#: Determiners, prepositions, conjunctions and pronouns: never a subject head.
FUNCTION_WORDS = frozenset((
    "a", "an", "the", "this", "that", "these", "those", "such", "each", "every", "any",
    "all", "both", "few", "many", "much", "most", "more", "less", "least", "other",
    "others", "another", "no", "nor", "and", "but", "or", "so", "yet", "as", "of", "in",
    "on", "at", "to", "for", "with", "from", "by", "about", "into", "onto", "upon",
    "over", "under", "between", "among", "during", "after", "before", "while", "since",
    "because", "although", "though", "unless", "if", "when", "where", "who", "whom",
    "whose", "which", "than", "then", "thus", "however", "also", "meanwhile", "instead",
    "there", "here", "that", "it", "its", "he", "she", "they", "them", "him", "her",
    "his", "their", "we", "our", "us", "you", "your", "i", "me", "my", "mine",
))

# Personal/indefinite pronouns plus the expletive "there" ("There were three of them"),
# which the spec counts as a subject.
PRONOUN_SUBJECTS = frozenset((
    # Demonstratives count as grammatical subjects ("That was the largest explosion");
    # the pronoun-storm rule flags them as *openings* separately.
    "he", "she", "it", "they", "we", "you", "i", "who", "what", "there", "this", "that",
    "these", "those", "someone",
    "somebody", "everyone", "everybody", "no-one", "noone", "anyone", "anybody",
    "nothing", "something", "everything", "anything", "neither", "either", "both",
))

#: Past tenses that do not end in -ed. Not exhaustive by design: an unknown verb makes
#: the heuristic stay quiet, it does not call the sentence a fragment.
IRREGULAR_PAST = frozenset((
    "arose", "ate", "awoke", "bore", "beat", "became", "began", "bent", "bet", "bid", "bit",
    "bled", "blew", "bore", "burst", "bought", "caught", "chose", "clung", "came", "cost",
    "crept", "cut", "dealt", "did", "drew", "drank", "drove", "ate", "fell", "fed", "felt",
    "fought", "flew", "forbade", "forgot", "forgave", "froze", "got", "gave", "went", "grew",
    "hung", "heard", "hid", "hit", "held", "hurt", "kept", "knelt", "knew", "laid", "led",
    "lent", "let", "lay", "lit", "lost", "made", "meant", "met", "paid", "put", "quit",
    "read", "rode", "rang", "rose", "ran", "said", "sang", "sank", "sat", "shook", "shed",
    "shone", "shot", "showed", "shrank", "slept", "slid", "smelt", "spoke", "sped", "spelt",
    "spent", "spun", "spit", "split", "spread", "sprang", "stood", "struck", "swore", "swept",
    "swam", "swung", "took", "taught", "tore", "told", "thought", "threw", "understood",
    "woke", "wore", "wove", "wept", "won", "wound", "withdrew", "withstood", "wrote",
    "sold", "seen", "been", "gone", "done", "known", "grown", "thrown", "chosen", "driven",
    "risen", "fallen", "eaten", "given", "taken", "forgotten", "hidden", "written", "spoken",
    "broken", "chosen", "mistaken", "overtaken", "quicken", "awaken", "stricken",
    "remains", "remained", "serves", "served", "becomes", "became", "consists", "consisted",
    "exists", "existed", "occurs", "occurred", "happens", "happened", "involves", "involved",
    "includes", "included", "returns", "returned",
))


def _verb_candidates(tokens: list[str]) -> list[int]:
    """Positions that are plausibly the main finite verb, in reading order.

    `-s` and `-ed` endings are ambiguous (`astronauts`, `Located`), so a plain
    auxiliary or irregular past form wins; the ambiguous ones are only used when
    nothing better exists, and never as the first token of the sentence.
    """
    strong: list[int] = []
    weak: list[int] = []
    for i, word in enumerate(tokens):
        lw = word.lower()
        if lw in FINITE_VERB_WORDS or lw in IRREGULAR_PAST:
            strong.append(i)
        elif i > 0 and (lw.endswith("ed") or lw.endswith("ting") or lw.endswith("tes")):
            weak.append(i)
        elif i > 0 and lw.endswith("s") and len(lw) > 4 and tokens[i - 1].lower() not in FUNCTION_WORDS:
            weak.append(i)
    return strong or weak


def _has_subject(tokens: list[str], verb_index: int) -> bool:
    """Is there a plausible subject head before the verb?

    The head of an English subject is the content word nearest in front of the verb
    ("A 30 km exclusion zone was established" -> *zone*), so anything content-bearing
    in that window counts. The check therefore only fires on a clause that opens with
    its own verb ("Was angry that...", "Located near the river...").
    """
    for i in range(max(0, verb_index - 8), verb_index):
        word = tokens[i]
        lw = word.lower()
        if lw in PRONOUN_SUBJECTS:
            return True  # "It was...", "There were...", "She wrote..."
        if lw in FUNCTION_WORDS or lw in FINITE_VERB_WORDS or lw in IRREGULAR_PAST:
            continue
        if word[:1].isalpha():
            return True
    return False


_SPACY_CACHE: dict[str, Any] = {}


def _spacy_model(cfg: Config):
    """Load the configured spaCy model once, or None when it is unavailable."""
    name = str(cfg.get("validation.spacy_model", "en_core_web_sm"))
    if name in _SPACY_CACHE:
        return _SPACY_CACHE[name]
    model = None
    try:
        import spacy  # type: ignore

        model = spacy.load(name)
    except Exception:  # noqa: BLE001 - not installed, model missing, load failure
        model = None
    _SPACY_CACHE[name] = model
    return model


def _spacy_fragment_reason(text: str, cfg: Config) -> list[str] | None:
    """None when spaCy is unavailable (fall back to the heuristic)."""
    model = _spacy_model(cfg)
    if model is None:
        if cfg.get("validation.require_spacy", False):
            return [f"spaCy model {cfg.get('validation.spacy_model')!r} is required but not loadable"]
        return None
    doc = model(squash(text))
    subj_deprels = {"nsubj", "nsubjpass", "nsubj:pass", "expl", "csubj", "csubjpass"}
    has_subject = any(t.dep_ in subj_deprels or t.dep_.startswith("nsubj") for t in doc)
    has_finite = any(
        t.pos_ in {"AUX", "VERB"}
        and (t.morph.get("VerbForm") in ("Fin",) or not t.morph.get("VerbForm"))
        for t in doc
    )
    reasons: list[str] = []
    if not has_subject:
        reasons.append("no subject in the dependency parse")
    if not has_finite:
        reasons.append("no finite verb in the dependency parse")
    return reasons


#: Terminal punctuation, optionally followed by the closing quote or bracket it sits inside.
_END_PUNCT = re.compile(r"""[.!?\u2026]["'\u201d\u2019)\]]?\s*$""")


def fragment_reasons(sentence: str, cfg: Config) -> list[str]:
    """Why this sentence cannot stand alone as a clause; empty list = looks fine.

    Uses spaCy when it is installed (spec: require `nsubj`/`nsubjpass`/expletive and a
    finite verb). Otherwise the heuristic below, which only reports a fragment when it
    is sure: an ambiguous sentence is left to the judge rather than failed here.
    """
    text = squash(sentence)
    tokens = re.findall(r"[A-Za-zÀ-Þ'’]+|\d[\d,.]*|[^\s\w]", text)
    reasons: list[str] = []

    spacy = _spacy_fragment_reason(text, cfg)
    if spacy is not None:
        return spacy

    if len(tokens) < 3:
        return [f"only {len(tokens)} tokens"]

    candidates = _verb_candidates(tokens)
    if not candidates:
        # Nothing that could carry a clause. "A 1969 NASA spaceflight." is a noun
        # phrase, not a sentence.
        return ["no finite verb"]
    if not any(_has_subject(tokens, i) for i in candidates):
        verb = tokens[candidates[0]]
        head = " ".join(tokens[: candidates[0]]) or " ".join(tokens[:3])
        reasons.append(f"no subject before the verb ({verb!r}; opens {head!r})")

    if _SUBORDINATE_HEAD.match(text) and not re.search(r"[,;]", text):
        # "Because the reactor overheated" is a fragment; "Because the reactor
        # overheated, the crew evacuated" is a sentence with its main clause intact.
        reasons.append(f"opens with the subordinate conjunction {text.split()[0]!r} and never closes it")
    if _NONSENTENCE_END.search(text):
        reasons.append(f"ends mid-clause ({text[-24:]!r})")
    if not _END_PUNCT.search(text):
        reasons.append("does not end in sentence punctuation")
    return reasons


def is_fragment(sentence: str, cfg: Config) -> bool:
    return bool(fragment_reasons(sentence, cfg))


def opening_connective(text: str) -> str | None:
    """The connective a card opens with (ignoring a leading date/place clause)."""
    cleaned = squash(text)
    match = _CONNECTIVE_HEAD.match(cleaned)
    if match:
        return match.group(0)
    # "In 1991, however, ..." — the connective is still the opening move.
    head = _TIMEHEAD.match(cleaned)
    if head:
        rest = cleaned[head.end():].lstrip(", ")
        match = _CONNECTIVE_HEAD.match(rest)
        if match:
            return match.group(0)
    return None


def pronoun_load(text: str) -> tuple[str | None, int, int]:
    """(opening pronoun, pronouns in the first clause, pronouns in the card)."""
    cleaned = squash(text)
    words = re.findall(r"[A-Za-zÀ-Þ'’]+", cleaned)
    pronouns = [w for w in words if w.lower() in PRONOUNS]
    opening = None
    head = _PRONOUN_HEAD.match(cleaned)
    if head:
        opening = head.group(0)
    elif _TIMEHEAD.match(cleaned):
        rest = cleaned[_TIMEHEAD.match(cleaned).end():].lstrip(", ")
        head = _PRONOUN_HEAD.match(rest)
        if head:
            opening = head.group(0)
    first_clause = re.split(r"[,;:]", cleaned, maxsplit=1)[0]
    in_clause = len([w for w in re.findall(r"[A-Za-zÀ-Þ'’]+", first_clause) if w.lower() in PRONOUNS])
    return opening, in_clause, len(pronouns)


_SUSPECT_PRONOUN = re.compile(r"\b(he|she|him|her|they|them)\b", re.IGNORECASE)
_CAP_WORD = re.compile(r"\b[A-Z][a-zA-Z'’-]{1,}\b")


def suspect_first_sentence_pronoun(text: str) -> str | None:
    """Narrow v2 Stage 3 pronoun flag: mark suspect, NEVER hard-fail.

    Checks only the card's first sentence for he/she/him/her/they/them when no
    non-stopword capitalized antecedent appears earlier in the card. Deliberately
    ignores `this`, `that`, `its`, `his`, and `their` (too often determiners).
    """
    cleaned = squash(text)
    first_sentence = re.split(r"(?<=[.!?])\s+", cleaned, maxsplit=1)[0]
    match = _SUSPECT_PRONOUN.search(first_sentence)
    if not match:
        return None

    # For subject pronouns (he/she/they) or object pronouns (him/her/them), check
    # whether a distinct capitalized antecedent appeared BEFORE the pronoun inside
    # the card — ignoring the immediate clause's subject for object pronouns like
    # "Utnapishtim can only tell him...".
    before = first_sentence[: match.start()]
    is_object = match.group(0).lower() in {"him", "her", "them"}
    if is_object:
        parts = re.split(r"[,;:]", before)
        search_area = " ".join(parts[:-1]) if len(parts) > 1 else ""
    else:
        search_area = before

    for cap in _CAP_WORD.finditer(search_area):
        lw = cap.group(0).lower()
        if lw in NAME_STOPWORDS or lw in PRONOUNS:
            continue
        return None
    return match.group(0)


_MID_SCENE_PREDICATE = re.compile(
    r"^([A-ZÀ-Þ][\w'’\-]+(?:\s+(?:of|the|de|da|van|von|al|[A-ZÀ-Þ][\w'’\-]+)){0,3})\s+"
    r"(?:(?:could|can|would|might|was|were)\s+only\s+"
    r"(?:tell|reveal|give|offer|provide|share|explain|show|point|send|lead|grant|spare|"
    r"name|promise|warn|hint|describe|mention|remember|recall|say|speak|answer|reply|admit|confess)"
    r"|only\s+(?:told|revealed|offered|explained|gave|showed|shared|knew|answered|replied|admitted|confessed)"
    r"|finally\s+(?:agreed|admitted|confessed|revealed|told)"
    r"|instead\s+(?:told|revealed|offered|gave|sent|chose|agreed)"
    r"|replied\s+that|answered\s+that|confessed\s+that|admitted\s+that)\b"
)
_MID_SCENE_STOP = frozenset((
    "the", "a", "an", "he", "she", "it", "they", "this", "that", "these", "those",
    "there", "here", "his", "her", "its", "their", "our", "your", "my",
    "however", "although", "though", "meanwhile", "instead", "therefore", "thus",
    "hence", "according", "eventually", "ultimately", "finally", "later", "soon",
    "still", "yet", "also", "moreover", "furthermore", "additionally", "after",
    "before", "during", "while", "when", "where", "since", "until", "despite",
    "because", "legend", "tradition", "myth", "history", "story", "account",
))


def suspect_mid_scene_jump(
    text: str, *, prior_words: set[str] | None = None
) -> str | None:
    """Narrow flag for pronoun-free mid-scene jumps sent to the judge (W-CARD-022).

    Catches cards like "Utnapishtim could only reveal the secret of a plant..."
    where dropping the object pronoun ("him") left an unintroduced figure and a
    restrictive/reactive predicate implying an omitted setup sentence.
    """
    cleaned = squash(text)
    first_sentence = re.split(r"(?<=[.!?])\s+", cleaned, maxsplit=1)[0]
    probe = first_sentence
    if "," in probe:
        lead, rest = probe.split(",", 1)
        rest = rest.strip()
        if len(lead) < 60 and _MID_SCENE_PREDICATE.match(rest):
            lead_caps = [
                c.group(0).lower()
                for c in _CAP_WORD.finditer(lead)
                if c.group(0).lower() not in NAME_STOPWORDS and c.group(0).lower() not in _MID_SCENE_STOP
            ]
            if lead_caps:
                return None
            probe = rest

    match = _MID_SCENE_PREDICATE.match(probe)
    if not match:
        return None

    subject = match.group(1).strip()
    tokens = [
        tok.lower()
        for tok in re.findall(r"[A-Za-zÀ-Þ][\w'’\-]*", subject)
        if tok.lower() not in NAME_STOPWORDS and tok.lower() not in _MID_SCENE_STOP and len(tok) > 1
    ]
    if not tokens:
        return None
    if prior_words and any(tok in prior_words for tok in tokens):
        return None
    return subject


def definite_references(text: str) -> list[str]:
    """Definite noun phrases that need an antecedent somewhere in the deck."""
    found: list[str] = []
    for match in _THE_PROPER.finditer(squash(text)):
        phrase = match.group(1).rstrip(".,;:")
        words = phrase.split()
        head = words[-1].lower()
        if head in NAME_STOPWORDS or head in {r.lower() for r in ROLE_NOUNS}:
            continue
        # A well-known unique entity needs no antecedent; the reader already knows it.
        if len(words) > 1 or phrase[0].isupper():
            found.append(f"the {phrase}")
    for match in _THE_ROLE.finditer(squash(text)):
        found.append(f"the {match.group(1).lower()}")
    out: list[str] = []
    for ref in found:
        if ref.lower() not in " ".join(out).lower():
            out.append(ref)
    return out


# --- the deck ------------------------------------------------------------------


def _article_replay(article: Article) -> list[str]:
    """E-CARD-903: the article must be addressable by sentence id.

    Cards quote `S12..S14`; if the numbering has a gap, a duplicate, or does not
    start at 1, every range in the deck means something different from what the
    planner was shown, so the deck cannot be trusted to be verbatim.
    """
    bad: list[str] = []
    ids = [sentence.id for sentence in article.sentences]
    if not ids:
        return ["article has no sentences"]
    if ids[0] != 1:
        bad.append(f"numbering starts at S{ids[0]}, not S1")
    if len(set(ids)) != len(ids):
        seen: set[int] = set()
        dupes = [i for i in ids if i in seen or seen.add(i)]
        bad.append(f"duplicated sentence ids {sorted(set(dupes))[:5]}")
    if ids != list(range(ids[0], ids[0] + len(ids))):
        bad.append("sentence ids are not consecutive")
    for sentence in article.sentences:
        if not squash(sentence.text):
            bad.append(f"S{sentence.id} is empty")
    return bad


def publishing_min_cards(cfg: Config, *, truncated: bool = False) -> int:
    """Hard floor for repaired/published decks, honoring lower fixture target_min_cards."""
    target = int(cfg.get("cards.target_min_cards", 12))
    floor = min(int(cfg.get("publishing.min_final_cards", 8)), target)
    if truncated:
        floor = min(int(cfg.get("publishing.min_cards_after_truncation", 5)), floor)
    return floor


def validate_deck(deck: Deck, cfg: Config, *, min_cards: int | None = None) -> Problems:
    """Run every deterministic check; returns findings, does not raise."""
    problems = Problems()
    article = deck.article
    cards = deck.cards

    # --- article level (E-CARD-903): indices must mean what the planner saw ----
    for label in _article_replay(article):
        problems.add(
            "E-CARD-903",
            f"the article cannot be addressed by sentence index: {label}",
        )

    if not cards:
        problems.add("E-CARD-006", "deck has no cards")
        return problems

    # --- ranges, order, overlap (constraints 1 and 2) -------------------------
    seen: dict[tuple[int, int], int] = {}
    previous_end = 0
    for card in cards:
        span = card.span
        if span.start > span.end:
            problems.add("E-CARD-002", f"empty range {span.start}..{span.end}", card_index=card.index)
            continue
        ids = set(span.sentence_ids)
        if not ids.issubset({s.id for s in article.sentences}):
            problems.add(
                "E-CARD-002",
                f"range {span.start}..{span.end} is outside the article",
                card_index=card.index,
            )
        if span.end - span.start + 1 > int(cfg.get("cards.max_sentences_per_card", 3)):
            problems.add(
                "E-CARD-003",
                f"card has {span.end - span.start + 1} sentences, "
                f"limit is {cfg.get('cards.max_sentences_per_card')}",
                card_index=card.index,
            )
        # Long cards are a warning, never a failure: a paragraph that must not be cut
        # mid-way is allowed to run past the spoken budget.
        budget = int(cfg.get("cards.max_words_per_card", 85))
        soft = int(cfg.get("cards.soft_words_per_card", 60))
        words = word_count(span.text)
        if words > budget:
            problems.add(
                "E-CARD-003", f"card is {words} words, over the {budget} word limit",
                card_index=card.index,
            )
        elif words > soft:
            problems.add(
                "W-CARD-023",
                f"{words} words, over the {soft} word budget for one spoken card",
                severity="flag",
                card_index=card.index,
            )
        if (span.start, span.end) in seen:
            problems.add(
                "E-CARD-013",
                f"same range as card {seen[(span.start, span.end)]}",
                card_index=card.index,
            )
        seen[(span.start, span.end)] = card.index
        if span.start <= previous_end:
            problems.add(
                "E-CARD-004",
                f"starts at S{span.start} but the previous card ends at S{previous_end}",
                card_index=card.index,
            )
        previous_end = span.end

        # Verbatim contract: the card must be exactly what the article says there.
        try:
            replay = ArticleSpan.from_article(article, span.start, span.end)
        except (SpanError, KeyError, TypeError, ValueError) as exc:  # corrupted card
            problems.add("E-CARD-002", f"range {span.start}..{span.end}: {exc}", card_index=card.index)
            continue
        if squash(replay.text) != squash(span.text):
            problems.add(
                "E-CARD-001",
                "card text does not match the article for its range",
                card_index=card.index,
            )
        leak = _MARKUP.search(span.text)
        if leak:
            problems.add(
                "E-CARD-012",
                f"card still contains markup: {leak.group(0)!r}",
                card_index=card.index,
            )

        # Constraint 4 items that are decidable in code.
        connective = opening_connective(span.text)
        if connective and cfg.get("cards.adjacency_required_for_connectives", True):
            # Adjacency means the sentence before this card is the last of the previous
            # card. The first card has no previous card, so it can never qualify.
            previous = deck.previous_of(card)
            adjacent = previous is not None and previous.span.end == span.start - 1
            if not adjacent:
                problems.add(
                    "E-CARD-005",
                    f"opens with {connective!r} but the sentence it responds to is not the "
                    "last sentence of the previous card",
                    card_index=card.index,
                )

        opening, in_clause, total = pronoun_load(span.text)
        if opening and (in_clause >= 2 or total >= 4):
            problems.add(
                "W-CARD-021",
                f"opens with {opening!r} and leans on pronouns ({total} in the card)",
                severity="flag",
                card_index=card.index,
            )
        else:
            suspect = suspect_first_sentence_pronoun(span.text)
            if suspect:
                problems.add(
                    "W-CARD-021",
                    f"first sentence contains suspect pronoun {suspect!r} with no "
                    "earlier antecedent in the card (sent to judge)",
                    severity="flag",
                    card_index=card.index,
                )

        for sentence_text in _card_sentences(article, span):
            for reason in fragment_reasons(sentence_text, cfg):
                problems.add(
                    "E-CARD-011",
                    f"sentence is a fragment: {reason}",
                    card_index=card.index,
                    sentence_id=_id_of(article, sentence_text),
                )

    # --- definite references (W-CARD-022) ------------------------------------
    introduced: list[set[str]] = []
    seen = _content_words(
        " ".join(squash(part) for part in (deck.title, deck.article.subject, deck.article.title))
    )
    for card in cards:
        for ref in definite_references(card.text):
            words = _content_words(ref)
            # Introduced means the reader has met a substantive word of the phrase:
            # "the plant" after "Nuclear Power Plant", "the president" after "President
            # Adams". A phrase with no content words has nothing to match and is left
            # alone rather than flagged on noise.
            already = bool(words & seen) or any(words & earlier for earlier in introduced)
            if not already:
                problems.add(
                    "W-CARD-022",
                    f"{ref!r} is not named earlier in the deck",
                    severity="flag",
                    card_index=card.index,
                )
        prior_words = seen | set().union(*introduced) if introduced else seen
        mid_scene = suspect_mid_scene_jump(card.text, prior_words=prior_words)
        if mid_scene:
            problems.add(
                "W-CARD-022",
                f"{mid_scene!r} opens mid-scene with a restrictive/reactive clause "
                "before being introduced (sent to judge)",
                severity="flag",
                card_index=card.index,
            )
        introduced.append(_content_words(card.text))

    # --- card 1 (constraint 3) -------------------------------------------------
    first = cards[0]
    opening_ids = [s.id for s in article.sentences[:1]]
    if first.span.start != (opening_ids[0] if opening_ids else 1):
        problems.add(
            "E-CARD-008",
            f"card 1 starts at S{first.span.start}; the deck must open with the article's "
            "first sentence (or its usable equivalent)",
            card_index=first.index,
        )
    subject = deck.article.subject or deck.article.title
    if not _mentions(subject, first.text) and not _mentions(deck.title, first.text):
        problems.add(
            "E-CARD-009",
            f"card 1 does not say what or who {subject!r} is",
            card_index=first.index,
        )

    # --- deck shape ------------------------------------------------------------
    target_min = int(cfg.get("cards.target_min_cards", 12))
    hard_min = int(min_cards if min_cards is not None else target_min)
    if deck.card_count < hard_min:
        problems.add(
            "E-CARD-006",
            f"deck has {deck.card_count} cards, below the minimum of {hard_min}",
        )
    elif deck.card_count < target_min:
        problems.add(
            "W-CARD-026",
            f"deck has {deck.card_count} cards, below the target minimum of {target_min}",
            severity="flag",
        )
    if deck.card_count > int(cfg.get("cards.target_max_cards", 30)):
        problems.add(
            "W-CARD-024",
            f"deck has {deck.card_count} cards, above the target maximum of "
            f"{cfg.get('cards.target_max_cards')}",
            severity="flag",
        )
    # An explicit min_cards is the small-deck mode (fixtures, truncation floors): a deck
    # that short cannot fill three chapters, so only the ceiling applies there.
    chapter_floor = int(cfg.get("cards.chapter_min", 3)) if min_cards is None else 1
    if not chapter_floor <= len(deck.chapters) <= int(cfg.get("cards.chapter_max", 8)):
        problems.add(
            "E-CARD-007",
            f"{len(deck.chapters)} chapters, expected {chapter_floor}..{cfg.get('cards.chapter_max')}",
        )

    # --- stage 2 bookkeeping ---------------------------------------------------
    # --- stage 2 bookkeeping (E-CARD-901, E-CARD-902) -------------------------
    # Every removal must be logged completely, and the log must reproduce the text.
    for sentence in article.sentences:
        if not sentence.edits:
            continue
        base = sentence.original or sentence.text
        records: list[EditRecord] = []
        for edit in sentence.edits:
            try:
                record = EditRecord.from_mapping(edit, sentence_id=sentence.id)
            except PlanError as exc:
                problems.add("E-CARD-901", f"S{sentence.id}: {exc}", sentence_id=sentence.id)
                continue
            records.append(record)
            window = base[record.start:record.end] if 0 <= record.start <= record.end <= len(base) else None
            if window != record.removed:
                problems.add(
                    "E-CARD-901",
                    f"S{sentence.id}: {record.rule_id} claims to remove {record.removed!r} but "
                    f"offsets {record.start}..{record.end} hold {window!r}",
                    sentence_id=sentence.id,
                )
        if not records:
            continue
        # The whole log, not one edit at a time: a sentence with two removals only
        # reproduces its cleaned form when both are replayed.
        replayed = replay_edits(base, records)
        if squash(replayed) != squash(sentence.text):
            problems.add(
                "E-CARD-901",
                f"S{sentence.id}: the edit log does not reproduce the cleaned sentence "
                f"(an unlogged removal, or offsets that drifted): {replayed!r} != {sentence.text!r}",
                sentence_id=sentence.id,
            )

    # Stage 2 warnings that are really deck-level problems ride along.
    for warning in deck.article.warnings:
        if warning.startswith("E-CARD-999"):
            problems.add(
                "E-CARD-999",
                warning[len("E-CARD-999:"):].strip(),
                card_index=first.index if first else None,
            )
    return problems


def _head_introduced(head: str, text: str) -> bool:
    """True when the role noun appears with a name after it ("President Adams")."""
    return bool(re.search(r"\b" + re.escape(head) + r"\s+[A-ZÀ-Þ][\w'’-]+", text))


#: Words that carry no identity of their own; matching on them proves nothing.
_GENERIC_NOUNS = frozenset((
    "the", "this", "that", "these", "those", "first", "second", "third", "same", "other",
    "following", "above", "below", "former", "later", "then", "here", "there", "it", "its",
))


def _content_words(text: str) -> set[str]:
    return {
        word.lower()
        for word in re.findall(r"[A-Za-z\u00c0-\u00de][\w'\u2019-]*", squash(text))
        if len(word) > 2 and word.lower() not in _GENERIC_NOUNS
    }


def _card_sentences(article: Article, span: ArticleSpan) -> list[str]:
    return [s.text for s in article.sentences if span.start <= s.id <= span.end]


def _id_of(article: Article, text: str) -> int | None:
    for s in article.sentences:
        if s.text == text:
            return s.id
    return None


def _mentions(name: str, text: str) -> bool:
    if not name:
        return True
    haystack = squash(text).lower()
    needle = squash(name).lower()
    if needle in haystack:
        return True
    short = re.split(r"\s*\(|\s+—\s+", needle)[0].strip()
    parts = [p for p in re.split(r"\s+", short) if len(p) > 3 and p not in NAME_STOPWORDS]
    if not parts:
        return False
    if all(p in haystack for p in parts):
        return True
    # Multi-word titles qualify an entity ("Chernobyl disaster", "Arctos (company)"), and
    # naming the entity is enough for rule 6; requiring every modifier would reject
    # "the Chernobyl Nuclear Power Plant" for the subject "Chernobyl disaster".
    return parts[0] in haystack


def summary(problems: Problems) -> dict[str, Any]:
    return {
        "passed": problems.passed,
        "errors": len(problems.errors),
        "flags": len(problems.flags),
        "codes": problems.codes,
    }
