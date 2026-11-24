"""MediaWiki HTTP layer: URL forms, retries, error mapping, image metadata."""

from __future__ import annotations

import pytest
import requests

from riffle.wiki.api import HttpError, MediaWikiClient, PageMeta, RequestsTransport, _pages, title_from_url


class FakeResponse:
    def __init__(self, payload, status=200):
        self._payload, self.status_code = payload, status

    def json(self):
        return self._payload

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"status {self.status_code}")


class FakeSession:
    """Returns canned responses in order; records every request."""

    def __init__(self, responses):
        self.responses = list(responses)
        self.calls: list[dict] = []

    def get(self, url, params=None, headers=None, timeout=None):
        self.calls.append({"url": url, "params": params, "headers": headers, "timeout": timeout})
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


def transport(responses, **kwargs) -> RequestsTransport:
    """Build a transport whose session replays `responses` (payloads or fakes)."""
    wrapped = [r if not isinstance(r, dict) else FakeResponse(r) for r in responses]
    return RequestsTransport(
        base_url="https://en.wikipedia.org/w/api.php",
        user_agent="riffle-test",
        session=FakeSession(wrapped),
        sleep=lambda _seconds: None,
        **kwargs,
    )


def test_title_from_url_forms():
    assert title_from_url("https://en.wikipedia.org/wiki/Chernobyl_disaster") == "Chernobyl_disaster"
    assert title_from_url("https://en.wikipedia.org/wiki/Barack_Obama?action=edit") == "Barack_Obama"
    assert title_from_url("  The Ring (film) ") == "The_Ring_(film)"  # canonical form
    assert title_from_url("Ring_of_fire") == "Ring_of_fire"
    with pytest.raises(ValueError):
        title_from_url("")


def test_a_title_copied_from_the_address_bar_is_unescaped():
    """The browser shows `Halley%27s_Comet` for a title with an apostrophe.

    Passed through as-is, that is sent to the API as a literal percent sequence and resolves to
    nothing, so an article that exists and was pasted correctly would be reported missing — which
    in the golden set would look like a pipeline failure.
    """
    assert title_from_url("https://en.wikipedia.org/wiki/Halley%27s_Comet") == "Halley's_Comet"
    assert title_from_url("https://en.wikipedia.org/wiki/Pripyat#History") == "Pripyat"


def test_retries_then_succeeds():
    ok = FakeResponse({"query": {"pages": {"1": {"title": "X"}}}})
    t = transport([FakeResponse({}, 500), FakeResponse({}, 429), ok])
    assert t.get_json({"action": "query"}) == {"query": {"pages": {"1": {"title": "X"}}}}
    assert len(t.session.calls) == 3  # type: ignore[arg-type]


def test_backoff_grows_and_gives_up():
    t = transport([FakeResponse({}, 500)] * 4, max_attempts=4, base_delay=0.5)
    delays: list[float] = []
    t.sleep = delays.append
    with pytest.raises(HttpError, match="failed after 4 attempts"):
        t.get_json({"action": "query"})
    assert delays == [0.5, 1.0, 2.0]


def test_network_errors_are_retried_but_api_errors_are_not():
    t = transport([requests.ConnectionError("boom"), FakeResponse({"error": {"code": "missingtitle", "info": "no page"}})])
    with pytest.raises(HttpError, match="missingtitle"):
        t.get_json({"action": "query"})
    assert len(t.session.calls) == 2  # type: ignore[arg-type]


def test_pages_handles_dict_and_list_shapes():
    assert _pages({"query": {"pages": {"7": {"title": "A"}}}}) == [{"title": "A"}]
    assert _pages({"query": {"pages": [{"title": "A"}]}}) == [{"title": "A"}]
    assert _pages({}) == []


def test_meta_follows_redirects_and_flags_disambiguation():
    payload = {
        "query": {
            "redirects": [{"from": "apple", "to": "Apple Inc."}],
            "pages": {"1": {"title": "Apple Inc.", "length": 40000, "pageprops": {}, "revisions": [{"revid": 99}]}},
        }
    }
    client = MediaWikiClient(transport([payload]))
    meta = client.meta("apple")
    assert isinstance(meta, PageMeta)
    assert meta.title == "Apple Inc."
    assert meta.revision_id == "99"
    assert not meta.is_disambiguation

    disambig = {"query": {"pages": {"2": {"title": "Java", "pageprops": {"disambiguation": ""}, "revisions": [{"revid": 1}]}}}}
    assert MediaWikiClient(transport([disambig])).meta("Java").is_disambiguation

    listing = {"query": {"pages": {"3": {"title": "List of nuclear accidents", "pageprops": {}, "revisions": [{"revid": 2}]}}}}
    assert MediaWikiClient(transport([listing])).meta("List of nuclear accidents").is_list


def test_wikitext_reads_main_slot_content():
    payload = {
        "query": {
            "pages": {
                "1": {
                    "title": "X",
                    "revisions": [{"revid": 7, "slots": {"main": {"*": "== A ==\nText."}}}],
                }
            }
        }
    }
    content, revid = MediaWikiClient(transport([payload])).wikitext("X")
    assert content == "== A ==\nText."
    assert revid == "7"


def test_pinned_revision_asks_for_older_direction():
    payload = {"query": {"pages": {"1": {"title": "X", "revisions": [{"revid": 5, "slots": {"main": {"*": "old"}}}]}}}}
    t = transport([payload])
    MediaWikiClient(t).wikitext("X", revision_id="5")
    assert t.session.calls[0]["params"]["rvstart"] == "5"  # type: ignore[index]
    assert t.session.calls[0]["params"]["rvdir"] == "older"  # type: ignore[index]


def test_missing_page_raises():
    payload = {"query": {"pages": {"-1": {"title": "Nope", "missing": ""}}}}
    with pytest.raises(HttpError, match="not found"):
        MediaWikiClient(transport([payload])).meta("Nope")


def test_image_info_flattens_html_metadata_and_chunks():
    titles = [f"File:{i}.jpg" for i in range(25)]
    first_chunk = {
        "query": {
            "pages": {
                "1": {
                    "title": "File:0.jpg",
                    "imageinfo": [
                        {
                            "url": "http://upload/0.jpg",
                            "thumburl": "http://upload/0-thumb.jpg",
                            "width": 1200,
                            "height": 800,
                            "extmetadata": {
                                "ImageDescription": {"value": "A <a href='#'>reactor</a> photo"},
                                "LicenseShortName": {"value": "CC BY-SA 4.0"},
                                "Attribution": {"value": '<span property="cred:Person">Jane&nbsp;Doe</span>'},
                            },
                        }
                    ],
                }
            }
        }
    }
    empty = {"query": {"pages": {}}}
    t = transport([first_chunk, empty])
    info = MediaWikiClient(t).image_info(titles)
    assert len(t.session.calls) == 2  # 25 titles -> 2 chunks of 20  # type: ignore[arg-type]
    entry = info["File:0.jpg"]
    assert entry["url"] == "http://upload/0.jpg"
    assert entry["thumb_url"] == "http://upload/0-thumb.jpg"
    assert entry["caption"] == "A reactor photo"
    assert entry["license"] == "CC BY-SA 4.0"
    assert entry["attribution"] == "Jane Doe"
    assert entry["width"] == 1200


def test_image_info_falls_back_to_artist_and_url():
    payload = {
        "query": {
            "pages": {
                "1": {
                    "title": "File:A.png",
                    "imageinfo": [{"url": "http://u/a.png", "extmetadata": {"Artist": {"value": "Someone"}}}],
                }
            }
        }
    }
    info = MediaWikiClient(transport([payload])).image_info(["File:A.png"])
    assert info["File:A.png"]["attribution"] == "Someone"
    assert info["File:A.png"]["thumb_url"] == "http://u/a.png"
    assert info["File:A.png"]["license"] == ""


def test_image_info_on_no_titles_skips_the_request():
    t = transport([])
    assert MediaWikiClient(t).image_info([]) == {}
    assert not t.session.calls  # type: ignore[attr-defined]


def test_page_url_and_user_agent():
    client = MediaWikiClient(transport([]), language="en")
    assert client.page_url("The Ring (film)") == "https://en.wikipedia.org/wiki/The_Ring_%28film%29"
    t = RequestsTransport("https://x/api.php", user_agent="riffle/1.0 (contact: tests@example.org)")
    assert MediaWikiClient(t).transport.user_agent.startswith("riffle/")


def test_meta_parses_page_categories():
    payload = {
        "query": {
            "pages": {
                "9": {
                    "title": "Jane Doe",
                    "length": 4000,
                    "revisions": [{"revid": 99}],
                    "categories": [{"title": "Category:Living people"}],
                }
            }
        }
    }
    t = transport([payload])
    meta = MediaWikiClient(t).meta("Jane Doe")
    assert meta.categories == ["Category:Living people"]
    assert "categories" in t.session.calls[0]["params"]["prop"]  # type: ignore[index]
