"""Lede cleanup: fixed patterns on sentence 1 only, each one logged."""

from __future__ import annotations

from riffle.wiki.lede import clean_lede


def test_parenthetical_pronunciation_is_removed_and_logged():
    text = "Pyotr Ilyich Tchaikovsky (Russian: Чорнобиль [tʃɔrˈnɔbilʲ]) was a composer."
    cleaned, notes = clean_lede(text)
    assert cleaned == "Pyotr Ilyich Tchaikovsky was a composer."
    assert notes and "pronunciation" in notes[0]


def test_slashed_ipa_is_removed():
    text = "Chernobyl /tʃɛrnəˈbɪl/ was a city."
    cleaned, notes = clean_lede(text)
    assert cleaned == "Chernobyl was a city."
    assert any("pronunciation" in n for n in notes)


def test_birth_and_death_dates_removed():
    text = "Leo Tolstoy (7 March 1828 – 20 November 1910) was a novelist."
    cleaned, notes = clean_lede(text)
    assert cleaned == "Leo Tolstoy was a novelist."
    assert any("birth/death" in n for n in notes)


def test_born_died_form_removed():
    text = "Ada Lovelace (born 10 December 1815; died 27 November 1852) was a mathematician."
    cleaned, notes = clean_lede(text)
    assert cleaned == "Ada Lovelace was a mathematician."
    assert any("birth/death" in n for n in notes)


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
