"""Wikitext -> clean text with section structure (spec stage 2).

Deliberately deterministic and tested on hand-written markup: the deck must be
reconstructable from the same revision, so cleaning cannot be fuzzy. It also has
to be structure-aware rather than regex-happy, because Wikipedia nests links
inside captions inside templates: `[[File:x.jpg|thumb|Reactor [[decay heat]]
shown]]`.
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass, field

from ..textutil import clean_section_title, squash

_COMMENT = re.compile(r"<!--(?:(?!-->)[\s\S]){0,8000}?-->")
_REF = re.compile(r"<ref\b[^>/]*>.*?</ref\s*>", re.DOTALL | re.IGNORECASE)
_SELF_REF = re.compile(r"<ref\b[^>]*/?>", re.IGNORECASE)
_REFERENCES = re.compile(r"<references\b[^>]*/?>", re.IGNORECASE)
_TABLE_START = re.compile(r"^\s*\{\|")
_TABLE_END = re.compile(r"^\s*\|\}")
_GALLERY = re.compile(r"<gallery\b.*?</gallery\s*>", re.DOTALL | re.IGNORECASE)
_MATH = re.compile(r"<math\b.*?</math\s*>", re.DOTALL | re.IGNORECASE)
_CODE = re.compile(r"<(code|source|syntaxhighlight)\b.*?</\1\s*>", re.DOTALL | re.IGNORECASE)
_BLOCK_TAG = re.compile(r"</?\s*[a-zA-Z][a-zA-Z0-9]*(?:\s+[^<>]{0,200}?)?/?>", re.IGNORECASE)
# `<sup>32</sup>` in "2<sup>32</sup> addresses" must not become "232": use real
# Unicode super/subscripts, and fall back to a caret/underscore form the card reader
# can still parse. Both forms are deterministic and never rewrite words.
_SUP = {
    "-": "\u207b", "0": "\u2070", "1": "\u00b9", "2": "\u00b2", "3": "\u00b3", "4": "\u2074",
    "5": "\u2075", "6": "\u2076", "7": "\u2077", "8": "\u2078", "9": "\u2079", "+": "\u207a",
    "=": "\u207c", "(": "\u207d", ")": "\u207e", "n": "\u207f", "a": "\u1d43", "b": "\u1d47",
    "c": "\u1d9c", "d": "\u1d48", "e": "\u1d49", "f": "\u1da0", "g": "\u1d4d", "h": "\u1d40",
    "i": "\u026a", "j": "\u1da2", "k": "\u1d4f", "l": "\u2113", "m": "\u1d50", "o": "\u1d52",
    "p": "\u1d57", "r": "\u02b3", "s": "\u02e2", "t": "\u1d5b", "u": "\u1d62", "v": "\u1d65",
    "w": "\u1d5c", "x": "\u02e3", "y": "\u028f", "z": "\u1dbb",
}
_SUB = {
    "0": "\u2080", "1": "\u2081", "2": "\u2082", "3": "\u2083", "4": "\u2084", "5": "\u2085",
    "6": "\u2086", "7": "\u2087", "8": "\u2088", "9": "\u2089", "+": "\u208a", "-": "\u208b",
    "=": "\u208c", "(": "\u208d", ")": "\u208e", "a": "\u2090", "e": "\u2091", "h": "\u2095",
    "i": "\u1d62", "j": "\u2c7c", "k": "\u2096", "l": "\u2097", "m": "\u2098", "n": "\u2099",
    "o": "\u209c", "p": "\u209a", "s": "\u209b", "x": "\u2093",
}
_SUPERSCRIPT = re.compile(r"<sup[^>]*>((?:(?!</sup>).){0,60}?)</sup>", re.IGNORECASE | re.DOTALL)
_SUBSCRIPT = re.compile(r"<sub[^>]*>((?:(?!</sub>).){0,60}?)</sub>", re.IGNORECASE | re.DOTALL)


def _script(match: re.Match[str], table: dict[str, str], marker: str) -> str:
    inner = _TAG_STRIP.sub("", match.group(1)).strip()
    if not inner:
        return ""
    if all(ch in table for ch in inner):
        return "".join(table[ch] for ch in inner)
    return f"{marker}{inner}" if len(inner) <= 6 else inner


_TAG_STRIP = re.compile(r"<[^>]+>")
#: Inline style/class markup that carries no reading text (editors' helpers,
#: print-only spans). Bounded so an unclosed tag cannot eat the paragraph.
_HIDDEN_BLOCK = re.compile(
    r"<(?:div|span)\b[^>]*(?:display\s*:\s*none|mw-empty-elt|noprint)[^>]*>"
    r"(?:(?!</(?:div|span)>).){0,3000}?</(?:div|span)>",
    re.IGNORECASE | re.DOTALL,
)
_CITATION_MARKER = re.compile(r"\[(?:\d{1,3}|[a-zA-Z]|\d{1,3}[a-z]|note \d+|citation needed|update\b[^]]*)\]")
# One `=` is a valid level-1 heading on MediaWiki, and a leftover `= Foo =` line
# inside a paragraph would otherwise reach a card as literal markup.
_HEADING = re.compile(r"^(?P<marks>={1,6})\s*(?P<title>.*?)\s*={1,6}\s*$", re.MULTILINE)
_LIST_LINE = re.compile(r"^[ \t]*[*#;:]+[ \t]*", re.MULTILINE)
_MULTI_NL = re.compile(r"\n{3,}")
_EMPHASIS = re.compile(r"'{2,5}")
# Wikipedia bodies contain raw HTML entities (&nbsp;, &thinsp;, &amp;) and, from
# sloppy edits, entities without their semicolon (&nbsp text). Decode the real
# ones and neutralise the rest so `&` never reaches a card.
_NAMED_ENTITY = re.compile(r"&(?![a-zA-Z]+;|#\d+;|#x[0-9A-Fa-f]+;)([a-zA-Z]{2,10})(?=[\s.,;:)])")
_BAD_AMP = re.compile(r"&(?:nbsp|thinsp|mdash|ndash|amp|quot|apos|lt|gt|#\d+)")
_WEIRD_SPACE = re.compile(r"[\u00a0\u2000-\u200f\u202f\u205f\u3000\ufeff\u200b]")
_EXT_LINK = re.compile(r"\[(https?://[^\s\]]+)(?:[ \t]+([^\]]*))?\]")
_BARE_URL = re.compile(r"<(https?://[^>]+)>")
_SLUG_STRIP = re.compile(r"[^a-z0-9]+")
#: Unwrapping markup leaves spaces before punctuation: `disaster {{lang|en|word}}.`
_SPACE_BEFORE_PUNCT = re.compile(r"\s+([,.;:!?)\]])")
_EMPTY_PARENS = re.compile(r"\(\s*\)")

#: Templates that are really just punctuation, and must not vanish into a space:
#: `1887{{spaced ndash}}1920` collapsing to `1887 1920` destroys the only thing
#: that made it read as a lifespan.
_TEMPLATE_CHAR = {
    "nbsp": " ", "nb sp": " ", "sp": " ", "space": " ", "thinsp": " ", "~": " ",
    "\u00a0": " ", "&#160;": " ",
    "ndash": "\u2013", "ndash+": "\u2013", "en dash": "\u2013", "spaced ndash": " \u2013 ",
    "en-dash": "\u2013", "\u2013": "\u2013",
    "mdash": "\u2014", "em dash": "\u2014", "spaced mdash": " \u2014 ", "\u2014": "\u2014",
    "snd": " \u2013 ", "ndash-spaced": " \u2013 ", "spaced dash": " \u2013 ",
    "degc": "\u00b0C", "degf": "\u00b0F", "celsius": "\u00b0C", "display": " ",
}
_SPACE_TEMPLATES = re.compile(
    r"\{\{\s*(" + "|".join(re.escape(k) for k in sorted(_TEMPLATE_CHAR, key=len, reverse=True)) + r")\s*\}\}",
    re.IGNORECASE,
)

#: Templates whose body *is* the visible text, so they are unwrapped rather than
#: deleted. Without this, `after the {{lang|en|disaster}}.` loses a real word.
#: Value is the index of the parameter to keep, in `{{name|p1|p2|...}}`.
_CONTENT_TEMPLATES = {
    "lang": -1,
    "langx": -1,
    "notr": -1,
    "abarc": 1,
    "ill": 1,
    "interlanguage link": 1,
    "no bold": 1,
    "nobold": 1,
    "noitalics": 1,
    "visible anchor": 1,
    "nihongo": 1,
    "nihongo2": 1,
    "nihont": 1,
    "transliteration": -1,
    # Julian/Gregorian date wrappers: `({{New Style to Old Style (Russian)|11 November
    # 1821}}{{snd}}…)` — deleting the wrapper would delete the lifespan itself.
    "new style to old style": 1,
    "new style to old style (russian)": 1,
    "old style to new style": 1,
    "old style to new style (russian)": 1,
}


_FILE_TAG_OPEN = re.compile(r"^\s*(?:File|Image)\s*:", re.IGNORECASE)
_IMAGE_EXT = re.compile(r"\.(?:jpg|jpeg|png|gif|svg|webp|tiff?)$", re.IGNORECASE)
_SIZE_PARAM = re.compile(r"^\d+(x\d+)?px$", re.IGNORECASE)

#: Image layout keywords that are not captions.
_THUMB_PARAMS = {
    "thumb", "thumbnail", "frame", "frameless", "left", "right", "center", "centre",
    "top", "bottom", "none", "middle", "border", "upright", "alt", "link", "lang",
}


@dataclass
class RawParagraph:
    """One paragraph: cleaned text plus the span it came from.

    Keeping the source next to the cleaned text is what makes stage 2 auditable
    (spec: `source_text` in the article JSON), and cleaning *per paragraph* rather
    than per section keeps that pairing exact.
    """

    text: str
    source: str


@dataclass
class RawSection:
    """A section as it appears in the source, before sentence splitting."""

    title: str
    level: int
    body: str
    images: list[tuple[str, str]] = field(default_factory=list)  # (File: title, caption)
    path: str = ""  # `Accident sequence > Reactor design`
    paragraphs: list[RawParagraph] = field(default_factory=list)


# --------------------------------------------------------------------------
# balanced scanning
# --------------------------------------------------------------------------

def _match_balanced(text: str, start: int, open_tok: str, close_tok: str) -> int | None:
    """Index just past the token that closes the one at `start`, or None.

    Handles the `{{{1}}}` transclusion form so its braces do not confuse the
    count for an enclosing `{{...}}`.
    """
    depth, i = 1, start + len(open_tok)
    while i < len(text):
        # `{{{1}}}` (parameter transclusion) is `{{` + literal `{ ... }` + `}}`:
        # consume two braces and let the third fall through as content, otherwise
        # an infobox containing one never closes and the whole article leaks.
        if text.startswith(open_tok, i):
            depth += 1
            i += len(open_tok)
        elif text.startswith(close_tok, i):
            depth -= 1
            i += len(close_tok)
            if depth == 0:
                return i
        else:
            i += 1
    # Unbalanced (a template that was never closed). Treating the remainder as
    # inside the template silently deletes prose, so give up and let the caller
    # leave the text alone: rule 20 (no markup left) will flag the sentence.
    return None


def iter_wiki_links(text: str):
    """Yield `(start, end, inner)` for every `[[...]]`, outermost first."""
    i = 0
    while True:
        start = text.find("[[", i)
        if start == -1:
            return
        end = _match_balanced(text, start, "[[", "]]")
        if end is None:
            # Unbalanced token: leave it for the validators to flag and keep
            # scanning, otherwise one bad link hides every link after it.
            i = start + 2
            continue
        yield start, end, text[start + 2 : end - 2]
        i = start + 2  # continue inside, so nested links are surfaced too


def iter_templates(text: str):
    """Yield `(start, end, inner)` for every `{{...}}`, outermost first."""
    i = 0
    while True:
        start = text.find("{{", i)
        if start == -1:
            return
        end = _match_balanced(text, start, "{{", "}}")
        if end is None:
            # Unbalanced token: leave it for the validators to flag and keep
            # scanning, otherwise one bad link hides every link after it.
            i = start + 2
            continue
        yield start, end, text[start + 2 : end - 2]
        i = start + 2


def split_top_level(text: str, sep: str = "|") -> list[str]:
    """Split on `sep` outside `[[...]]` and `{{...}}`."""
    parts: list[str] = []
    depth = 0
    current: list[str] = []
    i = 0
    while i < len(text):
        two = text[i : i + 2]
        if two in ("[[", "{{"):
            depth += 1
            current.append(two)
            i += 2
            continue
        if two in ("]]", "}}"):
            depth = max(0, depth - 1)
            current.append(two)
            i += 2
            continue
        if text[i] == sep and depth == 0:
            parts.append("".join(current))
            current = []
            i += 1
            continue
        current.append(text[i])
        i += 1
    parts.append("".join(current))
    return parts


def _link_kind(inner: str) -> str:
    """`article` for prose links; `file`/`category`/`other` for everything else."""
    head = inner.split("|", 1)[0]
    if ":" not in head:
        return "article"
    prefix = head.split(":", 1)[0].strip().lower().replace(" ", "_")
    if prefix in ("file", "image"):
        return "file"
    if prefix in ("category", "категория"):
        return "category"
    if prefix in ("http", "https", "mailto"):
        return "other"
    # `[[de:Tschernobyl]]`, `[[wikt:foo]]`, `[[Help:Footnote]]`
    return "other" if re.fullmatch(r"[a-z][a-z0-9\-_]*", prefix) else "article"


# --------------------------------------------------------------------------
# stripping
# --------------------------------------------------------------------------

def _template_name(inner: str) -> str:
    """`{{#invoke:Cite Q|x}}`, `{{Template:Lang|en|y}}` and `{{ lang |...}}` -> `lang`."""
    head = inner.split("|", 1)[0].strip().lower().replace("_", " ")
    if "#" in head:
        head = head.rsplit("#invoke:", 1)[-1]
    if ":" in head:
        head = head.rsplit(":", 1)[-1]
    return head.strip()


def _is_pronunciation(name: str) -> bool:
    return bool(PRONUNCIATION_NAME.match(name))


def _render_ipa(inner: str) -> str:
    """`{{IPAc-en|ˈ|eɪ|də| |_alsoUK|_|ˌ|h|iː|m|eɪ|dʒ|iː|-|j|ə}}` -> `/ˈeɪdə/`.

    Wikipedia's pronunciation templates take the IPA as a pipe list, so the visible
    rendering is the parameters concatenated. Junk that some of them accept (audio
    links, `|nouns=`, locale labels like `UK`/`US`) is dropped. Stage 2 then removes
    the result and logs it under E-LEDE-002, which is where the spec wants that
    decision recorded.
    """
    parts: list[str] = []
    for raw in split_top_level(inner)[1:]:
        if "=" in raw and not raw.strip().startswith(("1=", "2=")):
            continue
        piece = raw.strip()
        if not piece or piece in {"_", "-", "|"}:
            continue
        if re.fullmatch(r"[A-Za-z]{2}(-[A-Za-z]{2,3})?", piece):  # locale or language code
            continue
        if piece.startswith(("File:", "Image:", "listen", "help")):
            continue
        piece = re.sub(r"\?\{\{.*?\}\}", "", piece)  # nested templates around a phoneme
        parts.append(piece)
    rendered = "".join(parts).strip("_- ")
    return f"/{rendered}/" if rendered else " "


#: Markup wrappers that only change how text looks; their content is the sentence.
_STYLE_TEMPLATES = frozenset((
    "small", "smaller", "big", "u", "ul", "b", "i", "em", "strong", "tt", "kbd", "sup", "sub",
    "nowrap", "nobr", "nowrap begin", "mono", "monospace", "span", "abbr", "abbrev", "acro",
    "acronym", "caps", "caption", "color", "colour", "font", "fontcolor", "textcolor", "ui",
    "bdi", "bdo", "lang-braille", "raise", "lower", "trim", "only strip",
))
_ALIGNMENT_WORDS = frozenset(("left", "right", "center", "centre", "justify", "inline", "block"))


def _render_style(inner: str) -> str:
    """Keep the visible text of `{{small|text}}` / `{{color|red|text}}`-style wrappers."""
    pieces: list[str] = []
    for raw in split_top_level(inner)[1:]:
        piece = raw.strip()
        if not piece or piece.lower() in _ALIGNMENT_WORDS:
            continue
        if "=" in piece and not re.match(r"^[12]\s*=", piece):
            continue  # a named parameter (style, size, title=...) is not content
        pieces.append(piece)
    # {{color|red|Chernobyl}} keeps its last argument; {{small|Chernobyl}} keeps the only one.
    if len(pieces) > 1 and re.fullmatch(r"#[0-9a-f]{3,8}|[a-z]+", pieces[0], re.IGNORECASE):
        pieces = pieces[1:]
    return " ".join(pieces)


PRONUNCIATION_NAME = re.compile(
    r"^(?:ipac?-?[a-z]{2}$|^ipa$|^resp$|^enpr$|^aod$|^de-ipa$|^noidxipa$|^audio-pron-?2?$)",
    re.IGNORECASE,
)


def strip_templates(text: str) -> str:
    """Remove `{{...}}`, innermost first, so nested templates go too.

    Hatnotes ({{about}}, {{dablink}}), citations and notes disappear with them,
    which is what makes rule 3's "or its equivalent" case workable. A handful of
    content templates ({{lang|en|word}}) are unwrapped instead, because deleting
    them would delete a real word of the sentence.
    """
    out = text
    for _pass in range(60):  # depth guard; nothing real nests this deep
        innermost = [span for span in iter_templates(out) if "{{" not in span[2]]
        if not innermost:
            break
        for start, end, inner in reversed(innermost):
            name = _template_name(inner)
            replacement = " "
            if name.startswith("lang-"):  # {{lang-ru|Чорнобиль}} carries real text
                name = "lang"
            if _is_pronunciation(name):
                replacement = " " + _render_ipa(inner) + " "
            elif name in _STYLE_TEMPLATES:
                rendered = _render_style(inner)
                replacement = " " + rendered + " " if rendered else " "
            elif name in _CONTENT_TEMPLATES:
                params = split_top_level(inner)
                index = _CONTENT_TEMPLATES[name]
                if 0 <= abs(index) < len(params):
                    candidate = params[index].strip()
                    if candidate:
                        replacement = " " + candidate + " "
            out = out[:start] + replacement + out[end:]
    return out


def strip_links(text: str) -> str:
    """Unwrap article links, drop file/category/interwiki links. Bracket-safe."""
    out: list[str] = []
    i = 0
    while i < len(text):
        if text.startswith("[[", i):
            end = _match_balanced(text, i, "[[", "]]")
            if end is None:
                out.append(text[i])
                i += 1
                continue
            inner = text[i + 2 : end - 2]
            if _link_kind(inner) == "article":
                target, _pipe, display = inner.partition("|")
                visible = display if display.strip() else target
                out.append(strip_links(visible) if "[[" in visible else visible.strip())
            else:
                out.append(" ")
            i = end
            continue
        out.append(text[i])
        i += 1
    joined = "".join(out)
    joined = _EXT_LINK.sub(lambda m: (m.group(2) or "").strip(), joined)
    joined = _BARE_URL.sub("", joined)
    return joined


def strip_inline_markup(text: str) -> str:
    """Sentence-level noise, without touching newlines."""
    text = _CITATION_MARKER.sub("", text)
    text = _EMPHASIS.sub("", text)
    text = _HIDDEN_BLOCK.sub("", text)
    text = _SUPERSCRIPT.sub(lambda m: _script(m, _SUP, "^"), text)
    text = _SUBSCRIPT.sub(lambda m: _script(m, _SUB, "_"), text)
    text = _BLOCK_TAG.sub(" ", text)
    text = _NAMED_ENTITY.sub(r"\1;", text)
    text = html.unescape(text)
    text = _WEIRD_SPACE.sub(" ", text)
    text = text.replace("&", " and ") if "&" in text and _BAD_AMP.search(text) else text
    return text


def tidy(text: str) -> str:
    """Undo the spacing artefacts of stripping, then collapse whitespace."""
    text = _EMPTY_PARENS.sub(" ", text)
    text = _SPACE_BEFORE_PUNCT.sub(r"\1", text)
    return squash(text)


def inline_clean(text: str) -> str:
    """`inline_strip` plus tidying; used per paragraph."""
    return tidy(inline_strip(text))


def _drop_tables(text: str) -> str:
    r"""Remove wikitables line-by-line, tracking nesting.

    A regex is wrong here: one table with an indented or missing `|}` makes a
    lazy `^\{\|.*?^\|\}` span the rest of the article and silently delete prose.
    """
    kept: list[str] = []
    depth = 0
    for line in text.split("\n"):
        if depth:
            if _TABLE_START.match(line):
                depth += 1
            elif _TABLE_END.match(line):
                depth -= 1
                if depth == 0:
                    kept.append(" ")
            continue
        if _TABLE_START.match(line):
            depth = 1
            continue
        kept.append(line)
    return "\n".join(kept)


def own_line_breaks(text: str) -> str:
    """Put a blank line around every block of markup that owns whole lines.

    Wikipedia editors separate paragraphs with blank lines, but a `{{Blockquote}}` or a
    standalone `[[File:...]]` often sits between two sentences of prose with no blank
    line around it. Once that markup is deleted the prose either side merges into one
    paragraph and then into one runaway sentence, so a line owned by block markup
    becomes a paragraph break. The markup itself stays in place — it is removed later,
    along with the empty paragraph it now forms.
    """
    spans = [(start, end) for start, end, _inner in iter_templates(text)]
    spans += [(m.start(), m.end()) for m in re.finditer(r"\[\[[^\n]*\]\]|<!--.*?-->", text, re.S)]
    spans = [(a, b) for a, b in spans if not any(c <= a and b <= d and (c, d) != (a, b) for c, d in spans)]
    if not spans:
        return text

    out: list[str] = []
    cursor = 0
    for start, end in sorted(spans):
        if start < cursor:
            continue  # already inside a block that was cut out
        line_start = text.rfind("\n", 0, start) + 1
        line_end = text.find("\n", end)
        line_end = len(text) if line_end < 0 else line_end
        if text[line_start:start].strip() or text[end:line_end].strip():
            continue  # the markup shares its line with prose: not a block
        out.append(text[cursor:start])
        out.append("\n\n")
        cursor = line_end + 1 if line_end < len(text) else len(text)
    out.append(text[cursor:])
    return "".join(out)


def structural_strip(wikitext: str) -> str:
    """Remove block-level constructs (tables, comments, refs, galleries) first.

    Templates are left in place: an infobox is markup for prose purposes but it is
    where article images live, so image extraction runs on structural-stripped text.

    This has to happen before heading detection: a wide table can contain
    `===Land areas===` and other wiki-markup that only *looks* like structure,
    and its cells would otherwise leak into the prose. Idempotent, so section
    bodies can safely be passed through it again.
    """
    text = _drop_tables(wikitext)
    text = _COMMENT.sub(" ", text)
    text = _REF.sub("", text)
    text = _SELF_REF.sub("", text)
    text = _REFERENCES.sub("", text)
    text = _GALLERY.sub(" ", text)
    text = _MATH.sub(" ", text)
    text = _CODE.sub(" ", text)
    text = _drop_tables(text)
    return text


def drop_block_templates(text: str) -> tuple[str, int]:
    """Remove templates that span a blank line, and report how many went.

    Splitting paragraphs on `\n\n` cuts such a template in half, and neither half can
    be parsed afterwards — this is what leaked `{{Quote box` and `{{multiple image`
    into cards. A template spanning paragraphs is markup, never prose.
    """
    out = text
    dropped = 0
    while True:
        blocks = [
            (start, end)
            for start, end, inner in iter_templates(out)
            if _BLANK_LINE.search(inner) or _own_line(out, start, end)
        ]
        if not blocks:
            return out, dropped
        outermost: list[tuple[int, int]] = []
        for start, end in blocks:  # keep only non-overlapping, widest-first
            if not any(a <= start and end <= b for a, b in outermost):
                outermost.append((start, end))
        for start, end in reversed(outermost):
            # A template containing a blank line, or sitting on a line of its own, is
            # block-level: prose on the line before it and prose on the line after it
            # are different paragraphs. Replacing it with a space would glue them into
            # one paragraph, and then into one runaway sentence.
            out = out[:start] + "\n\n" + out[end:]
            dropped += 1
        if dropped > 2000:  # a runaway page must not hang the pipeline
            return out, dropped


_BLANK_LINE = re.compile(r"\n[ \t]*\n")


def _own_line(text: str, start: int, end: int) -> bool:
    """True when `text[start:end]` occupies a line by itself (ignoring indentation)."""
    line_start = text.rfind("\n", 0, start) + 1
    line_end = text.find("\n", end)
    if line_end < 0:
        line_end = len(text)
    return not text[line_start:start].strip() and not text[end:line_end].strip()


def inline_strip(text: str) -> str:
    """Remove templates, links, emphasis and list markup from already-stripped text.

    Split out from `structural_strip` so section boundaries can be found on text
    where block junk is gone but offsets into the *same* string are still valid.
    """
    text, _dropped = drop_block_templates(text)
    text = _SPACE_TEMPLATES.sub(lambda m: _TEMPLATE_CHAR[m.group(1).strip().lower()], text)
    text = strip_templates(text)
    text = strip_links(text)
    text = strip_inline_markup(text)
    text = _LIST_LINE.sub("", text)
    text = _MULTI_NL.sub("\n\n", text)
    # Space-before-punctuation is per line so paragraph breaks survive.
    return "\n".join(_SPACE_BEFORE_PUNCT.sub(r"\1", line) for line in text.split("\n"))


def strip_markup(wikitext: str) -> str:
    """Wikitext -> plain text. Structural first, then inline."""
    return inline_strip(structural_strip(wikitext))


# --------------------------------------------------------------------------
# images (metadata only, per spec stage 2)
# --------------------------------------------------------------------------

def extract_images(wikitext: str) -> list[tuple[str, str]]:
    """`(File: title, caption)` for every `[[File:...]]` tag, in source order.

    The caption is the `caption=` parameter or the last free parameter; size and
    layout keywords are not captions.
    """
    found: list[tuple[str, str]] = []
    for _start, _end, inner in iter_wiki_links(wikitext):
        if not _FILE_TAG_OPEN.match(inner):
            continue
        parts = split_top_level(inner.split(":", 1)[1])
        name = parts[0].strip() if parts else ""
        if not name:
            continue
        caption = ""
        for part in parts[1:]:
            key, sep, value = part.partition("=")
            if sep and key.strip().lower() == "caption":
                caption = value.strip()
            elif sep:
                continue
            else:
                candidate = part.strip()
                lowered = candidate.lower()
                if (
                    not sep
                    and candidate
                    and lowered not in _THUMB_PARAMS
                    and not _SIZE_PARAM.match(candidate)
                    and not lowered.startswith("upright")
                ):
                    caption = candidate
        caption = tidy(strip_templates(strip_links(caption)))
        found.append(("File:" + name, caption))
    return found


def extract_infobox_images(wikitext: str) -> list[tuple[str, str]]:
    """Bare filenames from infobox `| image =` parameters, with `image_caption`.

    These carry no `[[File:]]` markup, so a bracket scan alone would miss the lead
    image entirely.
    """
    out: list[tuple[str, str]] = []
    for _start, _end, inner in iter_templates(wikitext):
        parts = split_top_level(inner)
        name = parts[0].strip().lower().replace("_", "").replace(" ", "")
        if not name.startswith("infobox"):
            continue
        params: dict[str, str] = {}
        for part in parts[1:]:
            key, sep, value = part.partition("=")
            if sep:
                params[key.strip().lower()] = value.strip()
        for key in ("image", "imagename", "photo", "imagefile", "image_flag"):
            value = params.get(key, "")
            if "://" in value or value.startswith("//") or "{{" in value or not _IMAGE_EXT.search(value):
                continue
            caption = tidy(strip_templates(strip_links(params.get("image_caption", ""))))
            out.append(("File:" + value, caption))
    return out


def section_images(body: str) -> list[tuple[str, str]]:
    """All images in a section body: wikilinked tags first, then infobox names."""
    images = list(extract_images(body))
    seen = {title for title, _ in images}
    for title, caption in extract_infobox_images(body):
        if title not in seen:
            seen.add(title)
            images.append((title, caption))
    return images


def heading_titles(wikitext: str) -> list[str]:
    """Every heading title in the source, in order (used to report what was dropped)."""
    return [heading_title(m.group("title")) for m in _HEADING.finditer(structural_strip(wikitext))]


def heading_title(raw: str) -> str:
    """`== [[Reactor design]] (RBMK) ==` -> `Reactor design (RBMK)`."""
    title = raw.strip()
    title = re.sub(r"^=+\s*", "", title)
    title = re.sub(r"\s*=+\s*$", "", title)
    # `clean_section_title` drops parser artifacts (anchor spans) so the stored title,
    # the planner rendering and the validator's valid set all agree on one form.
    return clean_section_title(tidy(strip_templates(strip_links(title))))


# --------------------------------------------------------------------------
# sections and paragraphs
# --------------------------------------------------------------------------

def split_sections(wikitext: str, *, strip_sections: list[str] | None = None) -> list[RawSection]:
    """Split wikitext into sections, dropping the configured non-narrative ones.

    The lead (text before the first `==`) becomes a section titled `""` at level
    1, because card 1 normally comes from there. A dropped section also drops its
    subsections, so `== Notes ==` takes `=== Footnotes ===` with it.
    """
    strip_lower = {s.strip().lower() for s in (strip_sections or [])}
    source = structural_strip(wikitext)
    marks = list(_HEADING.finditer(source))

    pieces: list[tuple[str, int, str]] = []
    lead = source[: marks[0].start()] if marks else source
    pieces.append(("", 1, lead))
    for i, mark in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(source)
        pieces.append(
            (heading_title(mark.group("title")), len(mark.group("marks")), source[mark.end() : end])
        )

    sections: list[RawSection] = []
    skip_level: int | None = None
    stack: list[tuple[int, str]] = []
    for title, level, body in pieces:
        if title and skip_level is not None and level > skip_level:
            continue  # subsection of a stripped section
        if title and title.lower() in strip_lower:
            skip_level = level
            continue
        skip_level = None
        while stack and stack[-1][0] >= level:
            stack.pop()
        path = " > ".join([*(t for _l, t in stack), title]) if title else ""
        if title:
            stack.append((level, title))
        paras = [
            RawParagraph(text=cleaned, source=raw)
            for raw in (block for block in own_line_breaks(body).split("\n\n") if squash(block))
            for cleaned in [inline_clean(raw)]
            if cleaned.strip()
        ]
        sections.append(
            RawSection(
                title=title,
                level=level,
                body=inline_strip(body),
                images=section_images(body),
                path=path,
                paragraphs=paras,
            )
        )
    return [s for s in sections if s.title or squash(s.body)]


def paragraphs(text: str) -> list[str]:
    """Clean section body -> paragraphs (each paragraph is one `para_id`)."""
    out: list[str] = []
    for block in text.split("\n\n"):
        block = inline_clean(block)
        if block:
            out.append(block)
    return out


def slugify_title(title: str) -> str:
    return _SLUG_STRIP.sub("-", (title or "untitled").lower()).strip("-") or "untitled"
