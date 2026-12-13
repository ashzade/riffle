"""Wikitext cleaning: hand-written markup, exact expectations."""

from __future__ import annotations

import re

from riffle.textutil import squash
from riffle.wiki.wikitext import (
    extract_images,
    extract_infobox_images,
    heading_title,
    inline_clean,
    paragraphs,
    split_sections,
    split_top_level,
    strip_links,
    strip_markup,
    strip_templates,
)

_DASH = re.compile(r"[\u2013\u2014-]")


def test_strip_templates_removes_nested():
    text = "Outer {{a|inner {{b|deep}} tail}} end"
    out = strip_templates(text)
    assert "{{" not in out and "}" not in out
    assert squash(out) == "Outer end"


def test_strip_templates_removes_hatnotes():
    text = "{{about|the 1986 accident|the town|Chernobyl}}\n{{Short description|1986 nuclear accident}}\nThe plant exploded."
    assert strip_templates(text).strip() == "The plant exploded."


def test_strip_templates_survives_unbalanced():
    assert "still here" in strip_markup("{{Infobox event\n| name = X\nstill here")


def test_strip_links_piped_and_plain():
    assert strip_links("the [[Chernobyl Nuclear Power Plant]] in [[Ukrainian SSR|Ukraine]]") == "the Chernobyl Nuclear Power Plant in Ukraine"


def test_strip_links_drops_files_categories_interwiki():
    text = "Prose [[File:x.jpg|thumb|cap]] and [[Category:Nuclear accidents]] plus [[de:Tschernobyl]]"
    out = strip_links(text)
    assert "File" not in out and "Category" not in out and "de:" not in out
    assert "Prose" in out and "and" in out


def test_strip_links_handles_link_inside_caption():
    text = "[[File:x.jpg|thumb|Reactor [[decay heat]] shown]]"
    assert strip_links(text).strip() == ""


def test_whitespace_template_keeps_the_space():
    assert "18 billion rubles" in strip_markup("cost an estimated 18{{nbsp}}billion [[Soviet ruble|rubles]]")


def test_refs_and_citation_markers_gone():
    text = "Claim one.<ref name=a>{{cite web|url=http://x|title=y}}</ref> Claim two.<ref>note</ref>[1]"
    out = strip_markup(text)
    assert "cite web" not in out and "note" not in out and "[1]" not in out
    assert "Claim one." in out and "Claim two." in out


def test_tables_and_galleries_removed():
    text = "Before.\n{| class=wikitable\n|- ! H !! X\n|-\n| a || b\n|}\nAfter.\n<gallery>\nFile:a.jpg|x\n</gallery>"
    out = strip_markup(text)
    assert "Before." in out and "After." in out
    assert "wikitable" not in out and "File:a.jpg" not in out


def test_emphasis_and_list_markers_removed():
    out = strip_markup("The '''Chernobyl disaster''' was ''bad''.\n* first item\n# second item")
    assert "'''" not in out and "''" not in out
    assert "first item" in out and "second item" in out


def test_split_top_level_respects_nesting():
    parts = split_top_level("File:a.jpg|thumb|A [[link|caption]] with {{tpl|inner|pipe}} tail|alt=x")
    assert parts[0] == "File:a.jpg"
    assert parts[1] == "thumb"
    assert parts[2] == "A [[link|caption]] with {{tpl|inner|pipe}} tail"
    assert parts[3] == "alt=x"


def test_extract_images_caption_forms():
    text = (
        "[[File:A.jpg|thumb|left|upright=1.2|Reactor 4 in 2013, seven years later]]\n"
        "[[File:B.png|Frame|caption=A positional free [[decay heat]] one]]\n"
        "[[File:C.jpg|250px]]"
    )
    images = dict(extract_images(text))
    assert images["File:A.jpg"] == "Reactor 4 in 2013, seven years later"
    assert images["File:B.png"] == "A positional free decay heat one"
    assert images["File:C.jpg"] == ""


def test_extract_infobox_images_with_caption():
    text = (
        "{{Infobox event\n"
        "| name = Chernobyl disaster\n"
        "| image = IAEA 02790015 (5613115146).jpg\n"
        "| image_upright = 1.1\n"
        "| image_caption = Reactor 4 several months after the {{lang|en|disaster}}.\n"
        "}}"
    )
    images = extract_infobox_images(text)
    assert images == [("File:IAEA 02790015 (5613115146).jpg", "Reactor 4 several months after the disaster.")]


def test_infobox_url_and_template_values_are_not_images():
    text = "{{Infobox person\n| image = http://example.com/a.jpg\n| photo = {{ubl|a.png|b.png}}\n}}"
    assert extract_infobox_images(text) == []


def test_heading_title_is_cleaned():
    assert heading_title("== 1986 events ==") == "1986 events"
    assert heading_title("1986 events") == "1986 events"
    assert heading_title("=== [[Reactor design]] (RBMK) ===") == "Reactor design (RBMK)"


def test_heading_title_strips_anchor_span_markup():
    """Titles reach the planner (and the validator's valid set) in one canonical
    form: parser artifacts like anchor spans are display markup, not the title."""
    assert heading_title('== <span class="anchor" id="History"></span> History ==') == "History"
    assert heading_title('== Liber\'s civil war<span class="anchor" id="x"></span> ==') == (
        "Liber's civil war"
    )


def test_split_sections_lead_and_levels():
    wikitext = "Lead sentence.\n\n== A ==\nA text.\n\n=== A.1 ===\nDeep text.\n\n== B ==\nB text."
    sections = split_sections(wikitext)
    assert [s.title for s in sections] == ["", "A", "A.1", "B"]
    assert [s.level for s in sections] == [1, 2, 3, 2]
    assert sections[0].body.startswith("Lead sentence.")


def test_strip_sections_takes_subsections_with_it():
    wikitext = "Lead.\n\n== References ==\nSome refs.\n\n=== Footnotes ===\nNotes.\n\n== Legacy ==\nLegacy text."
    titles = [s.title for s in split_sections(wikitext, strip_sections=["References"])]
    assert titles == ["", "Legacy"]


def test_paragraphs_from_clean_body():
    body = strip_markup("First para.\nStill first.\n\nSecond para.\n\n\nThird para.")
    paras = paragraphs(body)
    assert paras == ["First para. Still first.", "Second para.", "Third para."]


def test_html_markup_flattened():
    out = strip_markup("<span class=\"nowrap\">Born</span> 1903<br>Dead 1980")
    assert "Born" in out and "Dead" in out and "<span" not in out


class TestBlockMarkup:
    def test_template_spanning_a_blank_line_is_removed_whole(self):
        """A `{{Quote box}}` with a blank line inside must not split into two paragraphs."""
        wikitext = (
            "The lead sentence.\n\n"
            "{{Quote box\n| quote = A long quote that\n\n spans a blank line.\n"
            "| author = Someone\n}}\n\nSecond real paragraph."
        )
        sections = split_sections(wikitext)
        texts = [p.text for s in sections for p in s.paragraphs]
        assert texts == ["The lead sentence.", "Second real paragraph."]

    def test_multiline_image_templates_do_not_leak(self):
        wikitext = (
            "== Awards ==\nText.\n\n{{multiple image\n| align = center\n"
            "| image1 = A.jpg\n| caption1 = One\n\n| image2 = B.jpg\n| caption2 = Two\n}}\n\nAfter."
        )
        article_text = " ".join(p.text for s in split_sections(wikitext) for p in s.paragraphs)
        assert "{{" not in article_text and "| image1" not in article_text and "After." in article_text

    def test_empty_parentheses_never_reach_a_card(self):
        """Stripping a template from inside a bracket used to leave `( )` behind."""
        cleaned = inline_clean("The volcano is Ojos del Salado ({{convert|6893|m|ft}}), in the Andes.")
        assert "(" not in cleaned and ")" not in cleaned
        assert "Ojos del Salado, in the Andes." in cleaned


class TestPunctuationTemplates:
    def test_spaced_ndash_survives_as_a_dash(self):
        """`{{spaced ndash}}` is the only thing marking a bracket as a lifespan."""
        cleaned = inline_clean("Ramanujan (22 December 1887{{spaced ndash}}26 April 1920) was a mathematician.")
        assert "1887" in cleaned and "1920" in cleaned
        assert _DASH.search(cleaned), cleaned

    def test_nbsp_keeps_the_words_apart(self):
        assert inline_clean("18{{nbsp}}billion people") == "18 billion people"

    def test_nihongo_keeps_the_subject(self):
        """Rule 6: the name lives inside the wrapper template, so the wrapper must unwrap."""
        cleaned = inline_clean(
            "{{nihongo|'''Himeji Castle'''|姫路城|Himeji-jō|{{IPA|ja|çime̞(d)ʑiꜜ(d)ʑo̞ː||a.ogg}}}} is a castle."
        )
        assert cleaned.startswith("Himeji Castle is a castle.")

    def test_lang_carries_visible_text(self):
        assert "disaster" in inline_clean("after the {{lang|en|disaster}}.")
        assert "Чорнобиль" in inline_clean("Chernobyl ({{lang-uk|Чорнобиль}}) exploded.")

    def test_julian_gregorian_date_wrapper_keeps_the_date(self):
        cleaned = inline_clean(
            "Dostoevsky ({{New Style to Old Style (Russian)|11 November 1821}}{{snd}}"
            "{{New Style to Old Style (Russian)|9 February 1881}}) was a novelist."
        )
        assert "11 November 1821" in cleaned and "9 February 1881" in cleaned
