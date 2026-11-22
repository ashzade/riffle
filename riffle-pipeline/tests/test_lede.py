"""Lede cleanup: fixed patterns on sentence 1 only, each one logged."""

from __future__ import annotations

from riffle.wiki.lede import (
    clean_lede,
    extract_article_name,
    pronunciation_edits,
    starts_with_article_entity,
)


def reasons(edits: list[dict]) -> list[str]:
    """The `reason` strings of a list of edit records (tests read better with them)."""
    return [e["reason"] for e in edits]


def test_parenthetical_pronunciation_is_removed_and_logged():
    text = "Pyotr Ilyich Tchaikovsky (Russian: Чорнобиль [tʃɔrˈnɔbilʲ]) was a composer."
    cleaned, notes = clean_lede(text)
    assert cleaned == "Pyotr Ilyich Tchaikovsky was a composer."
    assert "pronunciation" in reasons(notes)[0]


def test_slashed_ipa_is_removed():
    text = "Chernobyl /tʃɛrnəˈbɪl/ was a city."
    cleaned, notes = clean_lede(text)
    assert cleaned == "Chernobyl was a city."
    assert any("pronunciation" in r for r in reasons(notes))


def test_birth_and_death_dates_removed():
    text = "Leo Tolstoy (7 March 1828 – 20 November 1910) was a novelist."
    cleaned, notes = clean_lede(text)
    assert cleaned == "Leo Tolstoy was a novelist."
    assert any("birth/death" in r for r in reasons(notes))


def test_born_died_form_removed():
    text = "Ada Lovelace (born 10 December 1815; died 27 November 1852) was a mathematician."
    cleaned, notes = clean_lede(text)
    assert cleaned == "Ada Lovelace was a mathematician."
    assert any("birth/death" in r for r in reasons(notes))


def test_ordinary_parentheticals_are_kept():
    text = "The RBMK (a graphite-moderated reactor) exploded."
    cleaned, notes = clean_lede(text)
    assert cleaned == text
    assert notes == []


def test_years_alone_are_kept():
    text = "The programme (1986-1991) was cancelled."
    cleaned, notes = clean_lede(text)
    assert "(1986-1991)" in cleaned
    assert notes == []


def test_noop_when_nothing_matches():
    text = "On 26 April 1986, reactor 4 exploded."
    cleaned, notes = clean_lede(text)
    assert (cleaned, notes) == (text, [])


class TestRealWikipediaForms:
    """Cases taken from live articles; each one was a bug in an earlier draft."""

    def test_spaced_ndash_lifespan_is_recognised(self):
        text = "Srinivasa Ramanujan Iyengar (22 December 1887 – 26 April 1920) was an Indian mathematician."
        cleaned, notes = clean_lede(text, article_title="Srinivasa Ramanujan")
        assert cleaned == "Srinivasa Ramanujan Iyengar was an Indian mathematician."
        assert any("birth/death" in r for r in reasons(notes))

    def test_cyrillic_rendering_inside_the_lifespan_bracket(self):
        text = (
            "Fyodor Mikhailovich Dostoevsky (Фёдор Михайлович Достоевский; 11 November 1821 – "
            "9 February 1881) was a Russian philosopher."
        )
        cleaned, notes = clean_lede(text, article_title="Fyodor Dostoevsky")
        assert cleaned == "Fyodor Mikhailovich Dostoevsky was a Russian philosopher."
        assert any("birth/death" in r for r in reasons(notes))

    def test_month_first_born_date(self):
        text = "Barack Hussein Obama II (born August 4, 1961) is an American politician."
        cleaned, notes = clean_lede(text, article_title="Barack Obama")
        assert cleaned == "Barack Hussein Obama II is an American politician."
        assert any("birth/death" in r for r in reasons(notes))

    def test_era_range_is_kept_not_treated_as_a_lifespan(self):
        """`(1919–1933)` after a country is a period the narration needs."""
        text = "The Weimar Republic (1919–1933) was a parliamentary democracy."
        cleaned, _ = clean_lede(text, article_title="Weimar Republic")
        assert "1919" in cleaned

    def test_alias_gloss_is_removed_from_the_lede(self):
        text = (
            "The Ring of Fire (also known as the Pacific Ring of Fire, the Rim of Fire, "
            "and the Circum-Pacific belt) is a belt of earthquakes."
        )
        cleaned, notes = clean_lede(text, article_title="Ring of Fire")
        assert cleaned == "The Ring of Fire is a belt of earthquakes."
        assert any("disambiguation" in r for r in reasons(notes))

    def test_pronunciation_elsewhere_in_the_article(self):
        cleaned, notes = pronunciation_edits("Chernobyl (/ˌtʃɜːrnəˈbɪl/) is a city.")
        assert cleaned == "Chernobyl is a city." and notes

    def test_ordinary_brackets_elsewhere_are_left_alone(self):
        text = "The plant (unit 4 only) exploded."
        cleaned, notes = pronunciation_edits(text)
        assert cleaned == text and notes == []


class TestSubject:
    def test_name_before_a_lifespan(self):
        name, lifespan, _ = extract_article_name(
            "Leo Tolstoy", "Count Lev Nikolayevich Tolstoy (9 September 1828 – 20 November 1910) was a novelist."
        )
        assert name == "Lev Nikolayevich Tolstoy"
        assert "1828" in lifespan

    def test_title_is_the_fallback_when_the_lede_does_not_open_with_a_name(self):
        name, _, notes = extract_article_name(
            "Chernobyl disaster", "On 26 April 1986, reactor 4 exploded at the power plant."
        )
        assert name == "Chernobyl disaster"
        assert any("not a name" in n for n in notes)

    def test_entity_first_ignores_the_disambiguation_suffix(self):
        assert starts_with_article_entity("The Ring of Fire is a belt.", "Ring of Fire (seismic belt)")
        assert starts_with_article_entity(
            "On 26 April 1986, reactor 4 of the Chernobyl Nuclear Power Plant exploded.",
            "Chernobyl disaster",
        )
        assert not starts_with_article_entity("It was a bad day.", "Chernobyl disaster")
