"""Small text helpers shared across stages."""

from __future__ import annotations

import hashlib
import re
import unicodedata

_WS = re.compile(r"\s+")
_SLUG = re.compile(r"[^a-z0-9]+")


def squash(text: str) -> str:
    """Collapse whitespace; keeps verbatim wording, fixes line wrapping."""
    return _WS.sub(" ", text).strip()


def slugify(text: str, max_length: int = 80) -> str:
    """`The Chernobyl disaster` -> `the-chernobyl-disaster`."""
    normalized = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    slug = _SLUG.sub("-", normalized.lower()).strip("-")
    slug = re.sub(r"-{2,}", "-", slug)
    return (slug[:max_length].rstrip("-")) or "untitled"


def sha16(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def word_count(text: str) -> int:
    return len(text.split())
