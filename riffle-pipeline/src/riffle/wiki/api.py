"""MediaWiki API access (spec stage 2).

Only what the pipeline needs: latest revision id, wikitext, and image metadata
(caption + license + attribution) as data, never bytes.

The HTTP layer is injectable so tests run without network.
"""

from __future__ import annotations

import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol
from urllib.parse import quote, unquote, urlparse

import requests


class HttpError(RuntimeError):
    pass


def title_from_url(url_or_title: str) -> str:
    """Accept `https://en.wikipedia.org/wiki/Foo_(bar)` or `Foo_(bar)`.

    The path is unescaped because the address bar is where these URLs come from, and it writes
    `Halley%27s_Comet` for a title that contains an apostrophe. Passed through as-is, that is
    sent to the API as a literal percent sequence and resolves to nothing: the fetch would
    report the article as missing when it exists and was merely pasted correctly.
    """
    candidate = (url_or_title or "").strip()
    if not candidate:
        raise ValueError("empty article title or URL")
    if candidate.startswith(("http://", "https://")):
        path = urlparse(candidate).path
        if "/wiki/" in path:
            return unquote(path.split("/wiki/", 1)[1]).split("#", 1)[0]
        return unquote(path.strip("/"))
    return candidate.replace(" ", "_")


def _pages(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """`query.pages` is a dict keyed by page id; some responses use a list."""
    pages = payload.get("query", {}).get("pages", [])
    if isinstance(pages, dict):
        return list(pages.values())
    return list(pages)


def _resolved_title(payload: dict[str, Any], fallback: str) -> str:
    """Follow normalization/redirects so `apple` -> `Apple Inc.`"""
    query = payload.get("query", {})
    for redirect in query.get("redirects", []) or []:
        fallback = redirect.get("to", fallback)
    for norm in query.get("normalized", []) or []:
        if norm.get("from", "").replace(" ", "_") == fallback.replace(" ", "_"):
            fallback = norm.get("to", fallback)
    return fallback


class Transport(Protocol):
    def get_json(self, params: dict[str, Any], *, url: str | None = None) -> dict[str, Any]: ...


@dataclass
class RequestsTransport:
    """Thin `requests` wrapper: user agent, timeouts, retry with backoff.

    Retries only what can plausibly succeed on a second try (transport errors,
    429, 5xx). 4xx and MediaWiki `error` payloads are fatal: retrying a missing
    title just wastes the quota.
    """

    base_url: str
    user_agent: str
    timeout: float = 30.0
    max_attempts: int = 4
    base_delay: float = 1.5
    #: The action API wants `format=json`; the REST API (pageviews) does not have that
    #: parameter, so a transport pointed at it must not invent one.
    inject_format: bool = True
    session: Any = field(default_factory=requests.Session)
    sleep: Callable[[float], None] = time.sleep

    def get_json(self, params: dict[str, Any], *, url: str | None = None) -> dict[str, Any]:
        """GET one JSON document. `url` overrides `base_url` for endpoints that carry
        their request in the path (the Wikimedia REST API does), rather than the query."""
        query = dict(params)
        if self.inject_format:
            query.setdefault("format", "json")
        endpoint = url or self.base_url
        last_error: Exception | None = None
        for attempt in range(1, self.max_attempts + 1):
            try:
                response = self.session.get(
                    endpoint,
                    params=query,
                    headers={"User-Agent": self.user_agent, "Accept": "application/json"},
                    timeout=self.timeout,
                )
            except requests.RequestException as exc:
                last_error = exc
            else:
                status = getattr(response, "status_code", 200)
                if status == 429 or status >= 500:
                    last_error = HttpError(f"HTTP {status} from {endpoint}")
                elif status >= 400:
                    raise HttpError(f"HTTP {status} from {endpoint} (not retried)")
                else:
                    try:
                        payload = response.json()
                    except ValueError as exc:  # bad body; try again
                        last_error = exc
                    else:
                        if "error" in payload:
                            code = payload["error"].get("code", "unknown")
                            info = payload["error"].get("info", "")
                            raise HttpError(f"MediaWiki API error ({code}): {info}")
                        return payload
            if attempt < self.max_attempts:
                self.sleep(self.base_delay * (2 ** (attempt - 1)))
        raise HttpError(f"MediaWiki API failed after {self.max_attempts} attempts: {last_error}")


@dataclass
class PageMeta:
    title: str
    revision_id: str
    word_count: int
    namespaces: list[str]
    is_disambiguation: bool = False
    is_list: bool = False
    categories: list[str] = field(default_factory=list)


class MediaWikiClient:
    def __init__(self, transport: Transport, language: str = "en"):
        self.transport = transport
        self.language = language

    @classmethod
    def create(cls, cfg, language: str | None = None) -> MediaWikiClient:
        language = language or cfg.get("fetch.language", "en")
        return cls(
            RequestsTransport(
                base_url=f"https://{language}.wikipedia.org/w/api.php",
                user_agent=cfg.get("fetch.user_agent", "riffle-deck-pipeline/0.1"),
            ),
            language=language,
        )

    def page_url(self, title: str) -> str:
        return f"https://{self.language}.wikipedia.org/wiki/{quote(title.replace(' ', '_'))}"

    def meta(self, title: str) -> PageMeta:
        payload = self.transport.get_json(
            {
                "action": "query",
                "prop": "info|pageprops|revisions|categories",
                "rvprop": "ids|timestamp|size",
                "rvlimit": 1,
                "cllimit": "max",
                "ppprop": "disambiguation|displaytitle",
                "titles": title,
                "redirects": 1,
            }
        )
        pages = _pages(payload)
        if not pages:
            raise HttpError(f"no page returned for {title!r}")
        page = pages[0]
        if "missing" in page:
            raise HttpError(f"article not found: {title!r}")
        props = page.get("pageprops", {}) or {}
        revisions = page.get("revisions", []) or [{}]
        title_out = page.get("title") or _resolved_title(payload, title)
        categories = [
            str(item["title"])
            for item in (page.get("categories") or [])
            if isinstance(item, dict) and item.get("title")
        ]
        return PageMeta(
            title=title_out,
            revision_id=str(revisions[0].get("revid") or page.get("lastrevid") or ""),
            word_count=int(page.get("length", 0) or 0),
            namespaces=[page.get("contentmodel", "wikitext")],
            is_disambiguation="disambiguation" in props,
            is_list=title_out.startswith(("List of", "Outline of", "Index of", "Glossary of", "Timeline of")),
            categories=categories,
        )

    def wikitext(self, title: str, revision_id: str | None = None) -> tuple[str, str]:
        """Return (wikitext, revision_id) for the latest or a specific revision."""
        params: dict[str, Any] = {
            "action": "query",
            "prop": "revisions",
            "rvprop": "content|ids",
            "rvslots": "main",
            "rvlimit": 1,
            "redirects": 1,
            "titles": title,
        }
        if revision_id:
            params["rvstart"] = revision_id
            params["rvdir"] = "older"
        payload = self.transport.get_json(params)
        pages = _pages(payload)
        if not pages or "missing" in pages[0]:
            raise HttpError(f"could not load wikitext for {title!r}")
        revisions = pages[0].get("revisions") or []
        if not revisions:
            raise HttpError(f"no revisions returned for {title!r}")
        revision = revisions[0]
        slots = revision.get("slots") or {}
        main = slots.get("main") or {}
        content = main.get("*") or main.get("content") or revision.get("*") or revision.get("content") or ""
        return content, str(revision.get("revid") or "")

    def category_members(
        self, category: str, limit: int, *, order: str = "newest"
    ) -> list[str]:
        """Main-namespace titles in a category, e.g. `Category:Featured articles`.

        `order="newest"` sorts by last revision, which is how you ask this API for *recently
        promoted* articles: the category holds every article ever featured, and its default
        alphabetical order starts with the punctuation titles, so `limit=50` would score the
        same odd titles forever and never see the ones editors are promoting this month.

        Paged through continuation, because `limit` counts the candidates the caller wants,
        not the API calls it will make: Featured is ~7k pages and one `gcmlimit=max` page is
        not enough to fill a bigger request.
        """
        sort = {"newest": {"gcmsort": "timestamp", "gcmdir": "descending"}}.get(order, {})
        titles: list[str] = []
        cont: dict[str, Any] = {}
        while len(titles) < limit:
            payload = self.transport.get_json(
                {
                    "action": "query",
                    "generator": "categorymembers",
                    "gcmtitle": category,
                    "gcmtype": "page",  # subcategories and portals are not articles
                    "gcmlimit": "max",
                    "prop": "info",
                    **sort,
                    **cont,
                }
            )
            for page in _pages(payload):
                title = page.get("title")
                if title and int(page.get("ns", 0) or 0) == 0:
                    titles.append(title)
                    if len(titles) >= limit:
                        return titles
            token = (payload.get("continue") or {}).get("gcmcontinue")
            if not token:
                break
            cont = {"gcmcontinue": token}
        return titles

    def image_info(self, titles: list[str]) -> dict[str, dict[str, Any]]:
        """Caption/license/attribution for File: titles (metadata only)."""
        if not titles:
            return {}
        out: dict[str, dict[str, Any]] = {}
        chunk = 20
        for i in range(0, len(titles), chunk):
            payload = self.transport.get_json(
                {
                    "action": "query",
                    "prop": "imageinfo",
                    "iiprop": "url|size|metadata|extmetadata|license",
                    "iiextmetadatafilter": (
                        "ImageDescription|LicenseShortName|LicenseUrl|Artist|Attribution|UsageTerms"
                    ),
                    "iiurlwidth": 1280,
                    "titles": "|".join(titles[i : i + chunk]),
                    "redirects": 1,
                }
            )
            for page in _pages(payload):
                infos = page.get("imageinfo") or []
                if not infos:
                    continue
                info = infos[0]
                meta = info.get("extmetadata") or {}
                attribution = _plain(meta.get("Attribution", {}).get("value"))
                if not attribution:
                    attribution = _plain(meta.get("Artist", {}).get("value"))
                out[page["title"]] = {
                    "url": info.get("url", ""),
                    "thumb_url": info.get("thumburl") or info.get("url", ""),
                    "width": int(info.get("width") or 0),
                    "height": int(info.get("height") or 0),
                    "caption": _plain(meta.get("ImageDescription", {}).get("value")),
                    "license": _plain(meta.get("LicenseShortName", {}).get("value")),
                    "attribution": attribution,
                }
        return out


_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")


def _plain(html_or_text: Any) -> str:
    """extmetadata values are HTML fragments; flatten to text."""
    if html_or_text is None:
        return ""
    text = str(html_or_text)
    text = _TAG_RE.sub(" ", text)
    text = (
        text.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&quot;", '"')
        .replace("&#039;", "'")
        .replace("&apos;", "'")
    )
    return _WS_RE.sub(" ", text).strip()
