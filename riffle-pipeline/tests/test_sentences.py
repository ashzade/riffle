"""Sentence splitting: abbreviations must not create fragment cards."""

from __future__ import annotations

from riffle.wiki.fetch import article_from_wikitext
from riffle.wiki.lede import clean_lede
from riffle.wiki.sentences import Paragraph, build_sentences, collect_paragraphs, split_sentences
from riffle.wiki.wikitext import RawSection, paragraphs, split_sections


def test_abbreviation_heavy_paragraph_stays_intact():
    text = (
        "St. Petersburg engineers consulted Dr. Valery Legasov, who led the commission. "
        "J. R. Smith of the U.S. NRC replied, e.g. in No. 5 of the bulletin. "
        "The RBMK produced 3.2 gigawatts, or 1.9 times the design output."
    )
    sentences = split_sentences(text)
    assert sentences == [
        "St. Petersburg engineers consulted Dr. Valery Legasov, who led the commission.",
        "J. R. Smith of the U.S. NRC replied, e.g. in No. 5 of the bulletin.",
        "The RBMK produced 3.2 gigawatts, or 1.9 times the design output.",
    ]


def test_dates_and_ellipses():
    sentences = split_sentences("It began on 26 April 1986. Later ... much later, it ended.")
    assert sentences[0] == "It began on 26 April 1986."
    assert len(sentences) == 2


def test_quotes_and_questions_split_normally():
    sentences = split_sentences('He said, "We are doomed." Nobody listened. Was it true? Yes.')
    assert sentences == ['He said, "We are doomed."', 'Nobody listened.', 'Was it true?', 'Yes.']


def test_split_never_loses_or_invents_words():
    text = (
        "The plant was named after Lenin. Its control rods ended in boron \"tips\". "
        "However, the operators were poorly trained; a 30 km zone was set up."
    )
    joined = " ".join(split_sentences(text))
    assert joined == " ".join(text.split())


def test_ids_are_contiguous_across_paragraphs_and_sections():
    sections = [
        RawSection(title="", level=1, body="Lead one. Lead two.\n\nLead three."),
        RawSection(title="Background", level=2, body="First. Second.\n\nThird."),
    ]
    sentences = build_sentences(collect_paragraphs(sections))
    assert [s.id for s in sentences] == [1, 2, 3, 4, 5, 6]
    assert [s.label for s in sentences][:3] == ["S1", "S2", "S3"]
    assert [s.section for s in sentences] == ["", "", "", "Background", "Background", "Background"]
    assert [s.para_id for s in sentences] == [0, 0, 1, 0, 0, 1]
    assert [s.section_index for s in sentences] == [0, 0, 0, 1, 1, 1]


def test_section_path_is_recorded():
    wikitext = "Lead.\n\n== Accident sequence ==\nIntro sentence.\n\n=== Reactor design ===\nRods were flawed."
    sections = split_sections(wikitext, strip_sections=[])
    assert [s.path for s in sections] == ["", "Accident sequence", "Accident sequence > Reactor design"]
    sentences = build_sentences(collect_paragraphs(sections))
    assert [s.section_path for s in sentences] == ["", "Accident sequence", "Accident sequence > Reactor design"]


def test_empty_and_headingless_input():
    assert split_sentences("") == []
    assert paragraphs("") == []
    # A heading with no prose of its own survives as a container (its subsections
    # hold the text), but an empty lead does not.
    assert [s.title for s in split_sections("== Heading ==")] == ["Heading"]
    assert split_sections("") == []


class TestEditRecords:
    def test_every_edit_carries_the_record_fields(self):
        article = article_from_wikitext(
            "'''Ada Lovelace''' (10 December 1815 – 27 November 1852) was a mathematician.",
            title="Ada Lovelace",
            revision_id="1",
            url="u",
        )
        edits = article.sentences[0].edits
        assert edits, "the lifespan should have been recorded"
        for edit in edits:
            assert set(edit) == {
                "rule_id",
                "start",
                "end",
                "source_start",
                "source_end",
                "removed",
                "reason",
            }
            assert edit["rule_id"].startswith("E-LEDE-")
            assert edit["start"] >= 0 and edit["end"] > edit["start"]

    def test_offsets_index_the_cleaned_paragraph(self):
        """char_start/char_end and edit offsets share one coordinate system (E-CARD-901)."""
        wikitext = (
            "'''Ada Lovelace''' (10 December 1815 – 27 November 1852) was a mathematician.\n\n"
            "She wrote notes."
        )
        article_from_wikitext(wikitext, title="Ada Lovelace", revision_id="1", url="u")
        original = "Ada Lovelace (10 December 1815 – 27 November 1852) was a mathematician."
        for edit in clean_lede(original)[1]:
            assert original[edit["start"] : edit["end"]] == edit["removed"]

    def test_records_also_point_at_the_raw_wikitext(self):
        # The span in the paragraph source is where the markup was eaten; a wrong
        # offset is worse than a missing one, so the mapping is anchored, not guessed.
        article = article_from_wikitext(
            "'''Ada Lovelace''' (10 December 1815 – 27 November 1852) was a mathematician.",
            title="Ada Lovelace",
            revision_id="1",
            url="u",
        )
        first = article.sentences[0]
        source = first.source_text or ""
        edit = first.edits[0]
        assert edit["source_start"] >= 0
        assert "1815" in source[edit["source_start"] : edit["source_end"]]

    def test_pronunciation_in_a_later_sentence_is_recorded_too(self):
        article = article_from_wikitext(
            "The city is large.\n\nChernobyl [tʃɔrˈnɔbilʲ] was nearby.",
            title="Chernobyl",
            revision_id="1",
            url="u",
        )
        later = [s for s in article.sentences if s.id != 1][0]
        assert [e["rule_id"] for e in later.edits] == ["E-LEDE-002"]
        assert "[tʃɔrˈnɔbilʲ]" in later.edits[0]["removed"]

    def test_the_edit_note_names_the_sentence(self):
        notes: list[str] = []
        build_sentences(
            [
                Paragraph(
                    text="Leo Tolstoy (9 September 1828 – 20 November 1910) was a novelist.",
                    source="x",
                    section="",
                    para_id=0,
                    section_index=0,
                    section_path="",
                )
            ],
            article_title="Leo Tolstoy",
            notes=notes,
        )
        assert any(n.startswith("S1: removed birth/death date clutter") for n in notes)
