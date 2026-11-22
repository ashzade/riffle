"""Wikitext cleaning: hand-written markup, exact expectations."""

from __future__ import annotations

from riffle.textutil import squash
from riffle.wiki.wikitext import (
    extract_images,
    extract_infobox_images,
    heading_title,
    paragraphs,
    split_sections,
    split_top_level,
    strip_links,
    strip_markup,
    strip_templates,
)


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
