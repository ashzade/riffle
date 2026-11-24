"""Stage 2 orchestration: URL/title -> cleaned, numbered Article.

``fetch_article`` hits the MediaWiki API; ``article_from_wikitext`` is the pure
half, which is what the tests and any cached-revision replay use.
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

from ..config import Config
from ..textutil import squash
from ..textutil import word_count as count_words
from .api import HttpError, MediaWikiClient, title_from_url
from .lede import extract_article_name, starts_with_article_entity
from .models import Article, ImageRef, Section
from .sentences import build_sentences, collect_paragraphs
from .wikitext import RawSection, heading_titles, split_sections


def article_from_wikitext(
    wikitext: str,
    *,
    title: str,
    revision_id: str,
    url: str,
    language: str = "en",
    strip_sections: Iterable[str] = (),
    clean_lede_sentence: bool = True,
    image_info: Callable[[list[str]], dict[str, dict[str, Any]]] | None = None,
    warnings: list[str] | None = None,
) -> Article:
    """Clean, section, and sentence-split wikitext. No network."""
    warnings = list(warnings or [])
    raw_sections: list[RawSection] = split_sections(wikitext, strip_sections=list(strip_sections))
    kept_titles = {s.title for s in raw_sections}
    dropped = sorted({t for t in heading_titles(wikitext) if t and t not in kept_titles})
    if dropped:
        warnings.append(f"stripped non-narrative sections: {', '.join(dropped)}")

    notes: list[str] = []
    paras = collect_paragraphs(raw_sections)

    # Rule 4/6 need the subject, and the subject is the text *before* rule 1 removes
    # the lifespan bracket, so extract it on an uncleaned pass.
    probe = build_sentences(paras, article_title=title, clean_lede_sentence=False)
    subject, lifespan, name_notes = extract_article_name(title, probe[0].text if probe else "")
    notes.extend(name_notes)

    sentences = build_sentences(
        paras,
        article_title=title,
        subject=subject,
        clean_lede_sentence=clean_lede_sentence,
        notes=notes,
    )
    if not sentences:
        raise HttpError(f"article {title!r} produced no sentences")
    notes.extend(_vanished_paragraphs(raw_sections))

    if not starts_with_article_entity(sentences[0].text, title, name=subject):
        warnings.append(
            "E-CARD-999: article entity not found in the first sentence; "
            "card 1 cannot satisfy rule 6"
        )

    # Section table, with the sentence range each one owns. Grouping is by
    # section index, not title, because long articles repeat headings.
    sections: list[Section] = []
    ids_by_index: dict[int, list[int]] = {}
    for sentence in sentences:
        ids_by_index.setdefault(sentence.section_index, []).append(sentence.id)
    for index, raw in enumerate(raw_sections):
        ids = ids_by_index.get(index, [])
        sections.append(
            Section(
                index=index,
                title=raw.title,
                level=raw.level,
                path=raw.path,
                para_start=ids[0] if ids else 0,
                para_end=ids[-1] if ids else 0,
                is_lead=not raw.title,
                image_titles=[t for t, _ in raw.images],
            )
        )

    images = _collect_images(raw_sections, image_info)
    text_all = " ".join(s.text for s in sentences)

    return Article(
        title=title,
        page=title,
        url=url,
        revision_id=str(revision_id),
        language=language,
        sections=sections,
        sentences=sentences,
        images=images,
        warnings=warnings,
        notes=notes,
        subject=subject,
        lifespan=lifespan,
        word_count=count_words(text_all),
        fetched_at=time.time(),
    )


_LISTISH = re.compile(r"^\s*[*#;:|{}`!]")


def _prose_words(source: str) -> int:
    """Words that live in narrative lines of a source paragraph.

    List items, wikitables and template bodies are markup and are *meant* to
    disappear, so counting them would report every bibliography as data loss.
    """
    from .wikitext import strip_templates

    total = 0
    for line in source.splitlines():
        if _LISTISH.match(line):
            continue
        total += len(squash(strip_templates(line)).split())
    return total


def _vanished_paragraphs(raw_sections: list[RawSection]) -> list[str]:
    """Safety net: markup that ate prose shows up as narrative that vanished.

    A paragraph with plenty of prose words in the source and almost none after
    cleaning means the stripper over-reached (an unclosed table, a template span
    that swallowed a paragraph). Better a loud note in the article JSON than a
    silently gutted deck.
    """
    notes: list[str] = []
    for raw in raw_sections:
        for para_index, para in enumerate(raw.paragraphs):
            source_words = _prose_words(para.source)
            kept_words = len(para.text.split())
            if source_words > 25 and kept_words < source_words * 0.25:
                notes.append(
                    f"paragraph lost prose in {raw.title or 'lead'} #{para_index}: "
                    f"{source_words} prose words in source -> {kept_words} kept"
                )
    return notes


def _collect_images(
    raw_sections: list[RawSection],
    image_info: Callable[[list[str]], dict[str, dict[str, Any]]] | None,
) -> list[ImageRef]:
    titles: list[str] = []
    placement: dict[str, str] = {}
    captions: dict[str, str] = {}
    for raw in raw_sections:
        for file_title, caption in raw.images:
            if file_title not in placement:
                titles.append(file_title)
                placement[file_title] = raw.title
                captions[file_title] = caption
    if not titles:
        return []
    info = image_info(titles) if image_info else {}
    out: list[ImageRef] = []
    for file_title in titles:
        meta = info.get(file_title, {})
        out.append(
            ImageRef(
                title=file_title,
                section=placement[file_title],
                url=meta.get("url", ""),
                thumb_url=meta.get("thumb_url", ""),
                width=int(meta.get("width", 0) or 0),
                height=int(meta.get("height", 0) or 0),
                caption=captions[file_title] or meta.get("caption", ""),
                license=meta.get("license", ""),
                attribution=meta.get("attribution", ""),
            )
        )
    return out


def fetch_article(cfg: Config, article_ref: str, *, client: MediaWikiClient | None = None) -> Article:
    """Fetch and clean one article. `article_ref` may be a title or a URL."""
    client = client or MediaWikiClient.create(cfg)
    title = title_from_url(article_ref)
    meta = client.meta(title)

    warnings: list[str] = []
    if meta.is_disambiguation:
        warnings.append("disambiguation page")
    if meta.is_list:
        warnings.append("list article")
    living_markers = ("category:living people", "living people")
    if any(cat.lower() in living_markers for cat in getattr(meta, "categories", ())):
        warnings.append("living person")

    wikitext, revision_id = client.wikitext(meta.title)
    if not revision_id:
        revision_id = meta.revision_id

    return article_from_wikitext(
        wikitext,
        title=meta.title,
        revision_id=revision_id or "unknown",
        url=client.page_url(meta.title),
        language=cfg.get("fetch.language", "en"),
        strip_sections=cfg.get("fetch.strip_sections", []),
        clean_lede_sentence=bool(cfg.get("fetch.clean_lede", True)),
        image_info=client.image_info,
        warnings=warnings,
    )


def save_article(article: Article, destination: Path) -> Path:
    """Persist the cleaned article so later stages are resumable (and cheap).

    `destination` is a directory (file named from the slug) or an explicit `.json`
    path. Written atomically: a crash mid-run must not leave a half article.
    """
    destination = Path(destination)
    directory = destination.parent if destination.suffix else destination
    directory.mkdir(parents=True, exist_ok=True)
    path = destination if destination.suffix else directory / f"{article.slug}.json"
    tmp = path.with_suffix(".json.tmp")
    payload = json.dumps(article.to_dict(), ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    tmp.write_text(payload, encoding="utf-8")
    tmp.replace(path)
    return path


def load_article(path: Path) -> Article:
    return Article.from_dict(json.loads(Path(path).read_text(encoding="utf-8")))


def prefilter_reason(article: Article, *, min_words: int, min_sections: int) -> str | None:
    """Stage 1 pre-filter without AI: length, section count, list/disambiguation."""
    if article.word_count < min_words:
        return f"too short: {article.word_count} words < {min_words}"
    prose_sections = [s for s in article.sections if not s.is_lead and s.para_end]
    if len(prose_sections) < min_sections:
        return f"too few sections: {len(prose_sections)} < {min_sections}"
    if "disambiguation page" in article.warnings:
        return "disambiguation page"
    if "list article" in article.warnings:
        return "list article"
    if "living person" in article.warnings:
        return "living person"
    return None


__all__ = [
    "Article",
    "ImageRef",
    "article_from_wikitext",
    "fetch_article",
    "heading_titles",
    "load_article",
    "prefilter_reason",
    "save_article",
]
