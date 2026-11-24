"""Stage 2 end-to-end: fixture wikitext -> Article, plus save/load round trip."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from riffle.config import Config
from riffle.wiki import (
    article_from_wikitext,
    fetch_article,
    load_article,
    prefilter_reason,
    save_article,
)
from riffle.wiki.api import HttpError, MediaWikiClient

FIXTURE = Path(__file__).parent / "fixtures" / "chernobyl_sample.wikitext"

STRIP = ["See also", "Notes", "References", "External links"]


def build(image_info=None):
    return article_from_wikitext(
        FIXTURE.read_text(),
        title="Chernobyl disaster",
        revision_id="111",
        url="https://en.wikipedia.org/wiki/Chernobyl_disaster",
        strip_sections=STRIP,
        image_info=image_info,
    )


def test_fixture_article_shape():
    article = build()
    assert article.title == "Chernobyl disaster"
    assert article.slug == "chernobyl-disaster"
    assert [s.title for s in article.sections] == ["", "Background", "Reactor design", "Aftermath"]
    assert article.sentences[0].id == 1
    assert article.sentences[-1].id == len(article.sentences)
    # References/See also/External links are gone, and so is their prose.
    text = " ".join(s.text for s in article.sentences)
    assert "International Atomic Energy Agency" not in text
    assert "Nuclear power" not in text
    assert article.word_count > 100


def test_markup_never_reaches_a_sentence():
    article = build()
    for sentence in article.sentences:
        for junk in ("{{", "[[", "|}", "class=", "ref>", "http"):
            assert junk not in sentence.text, (sentence.id, junk, sentence.text)


def test_abbreviation_sentences_survive_in_order():
    article = build()
    texts = [s.text for s in article.sentences]
    assert any(t.startswith("St. Petersburg") for t in texts)
    assert any(t.startswith("Dr. Valery Legasov") for t in texts)
    assert any(t.startswith("J. R. Smith") for t in texts)
    assert any("3.2 gigawatts" in t for t in texts)
    assert any("1.9 km" in t for t in texts)


def test_section_ranges_are_contiguous_and_ordered():
    article = build()
    for section in article.sections:
        if section.para_start:
            ids = [s.id for s in article.sentences if s.section == section.title]
            assert section.para_start == min(ids)
            assert section.para_end == max(ids)


def test_images_are_metadata_with_captions():
    article = build()
    titles = [i.title for i in article.images]
    assert "File:Chernobyl - power plant - reactor 4 02.jpg" in titles
    lead = next(i for i in article.images if i.title.endswith("reactor 4 02.jpg"))
    assert lead.caption.startswith("Reactor 4 in 2013")
    assert lead.section == ""  # infobox lives in the lead
    gallery = [i for i in article.images if "NotReal" in i.title]
    assert gallery == []  # <gallery> contents are not article images


def test_image_info_callback_fills_license_and_urls():
    def fake_info(titles):
        return {t: {"url": f"http://x/{t}", "width": 800, "license": "CC BY-SA 4.0", "attribution": "Someone"} for t in titles}

    article = build(image_info=fake_info)
    assert article.images
    for image in article.images:
        assert image.license == "CC BY-SA 4.0"
        assert image.width == 800
        assert image.attribution == "Someone"
        assert "bytes" not in vars(image)  # metadata only; no image data is stored


def test_save_article_accepts_an_explicit_file_path(tmp_path: Path):
    article = build()
    path = save_article(article, tmp_path / "custom.json")
    assert path.name == "custom.json"
    assert load_article(path).title == article.title


def test_text_for_rebuilds_verbatim_cards():
    article = build()
    card = article.text_for(4, 6)
    assert card == " ".join(s.text for s in article.sentences[3:6])
    assert article.text_for(1, 1) == article.sentences[0].text
    assert article.text_for(0, 2) is None
    assert article.text_for(1, 10_000) is None


def test_lede_cleanup_is_deterministic_and_logged():
    wikitext = (
        "'''Ivan Petrov''' ({{IPA-ru|ɪˈvan pʲɪˈtrof}}; 7 March 1827 – 20 June 1894) was a poet.\n\n"
        "He wrote poems. (born 1827, died 1894) He died late."
    )
    article = article_from_wikitext(wikitext, title="Ivan Petrov", revision_id="1", url="u")
    assert article.sentences[0].text == "Ivan Petrov was a poet."
    assert any("birth/death" in n for n in article.notes)
    # Only sentence 1 is touched; identical clutter later in the article is kept.
    assert any("(born 1827, died 1894)" in s.text for s in article.sentences[1:])


def test_save_and_load_round_trip_is_lossless(tmp_path: Path):
    article = build()
    path = save_article(article, tmp_path / "articles")
    assert path.name == "chernobyl-disaster.json"
    reloaded = load_article(path)
    assert [(s.id, s.text, s.section, s.para_id) for s in reloaded.sentences] == [
        (s.id, s.text, s.section, s.para_id) for s in article.sentences
    ]
    assert [i.title for i in reloaded.images] == [i.title for i in article.images]
    assert reloaded.revision_id == article.revision_id
    assert json.loads(path.read_text())["revision_id"] == "111"


def test_prefilter_blocks_short_or_thin_articles():
    article = build()
    assert prefilter_reason(article, min_words=50, min_sections=2) is None
    assert prefilter_reason(article, min_words=5000, min_sections=2).startswith("too short:")
    assert prefilter_reason(article, min_words=50, min_sections=9).startswith("too few sections")


def test_prefilter_flags_disambiguation_and_list_pages(tmp_path: Path):
    article = build()
    article.warnings.append("disambiguation page")
    assert prefilter_reason(article, min_words=1, min_sections=1) == "disambiguation page"
    article.warnings = ["list article"]
    assert prefilter_reason(article, min_words=1, min_sections=1) == "list article"


def test_article_without_prose_fails_loudly():
    with pytest.raises(HttpError):
        article_from_wikitext("<!-- nothing -->", title="Empty", revision_id="1", url="u")


class FakeWikiTransport:
    """Minimal MediaWiki double: pages dict keyed by title, in API shape."""

    def __init__(self, wikitext: str, *, revid: str = "42", missing: bool = False, disambig: bool = False):
        self.wikitext = wikitext
        self.revid = revid
        self.missing = missing
        self.disambig = disambig
        self.calls: list[dict] = []

    def get_json(self, params):
        self.calls.append(params)
        page = {"title": "Chernobyl disaster", "length": 9000, "contentmodel": "wikitext"}
        if self.missing:
            page = {"title": "Chernobyl disaster", "missing": ""}
        if "rvprop" in params and "content" in params["rvprop"]:
            page["revisions"] = [{"revid": self.revid, "slots": {"main": {"*": self.wikitext}}}]
        else:
            page["revisions"] = [{"revid": self.revid}]
            page["pageprops"] = {"disambiguation": ""} if self.disambig else {}
        return {"query": {"pages": {"123": page}}}


def test_fetch_article_offline_with_double():
    transport = FakeWikiTransport(FIXTURE.read_text())
    client = MediaWikiClient(transport, language="en")
    cfg = Config.load(None, [])
    article = fetch_article(cfg, "https://en.wikipedia.org/wiki/Chernobyl_disaster", client=client)
    assert article.revision_id == "42"
    assert article.title == "Chernobyl disaster"
    assert article.url == "https://en.wikipedia.org/wiki/Chernobyl_disaster"
    assert article.sentences[0].text.startswith("The Chernobyl disaster")
    assert any("stripped non-narrative sections" in w for w in article.warnings)


def test_fetch_article_reports_missing_pages():
    client = MediaWikiClient(FakeWikiTransport("", missing=True))
    with pytest.raises(HttpError, match="not found"):
        fetch_article(Config.load(None, []), "Nope", client=client)


def test_fetch_article_flags_disambiguation():
    client = MediaWikiClient(FakeWikiTransport("May refer to:\n\n* Foo\n* Bar", disambig=True))
    article = fetch_article(Config.load(None, []), "Foo", client=client)
    assert "disambiguation page" in article.warnings


def test_fetch_article_flags_living_people_and_prefilters_it():
    class LivingTransport(FakeWikiTransport):
        def get_json(self, params):
            payload = super().get_json(params)
            if "cllimit" in params:
                payload["query"]["pages"]["123"]["categories"] = [{"title": "Category:Living people"}]
            return payload

    client = MediaWikiClient(LivingTransport(FIXTURE.read_text()))
    article = fetch_article(Config.load(None, []), "Chernobyl_disaster", client=client)
    assert "living person" in article.warnings
    assert prefilter_reason(article, min_words=1, min_sections=1) == "living person"
