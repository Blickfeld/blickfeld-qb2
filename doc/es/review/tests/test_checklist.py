"""The checklist lines of `doc_review.py` and those `withMarks` in review.js writes, for the same marks.

    python3 -m pytest doc/review/tests/test_checklist.py

Takes pages of this checkout that wait for review, and needs Node.
"""

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / "scripts"))

import doc_review  # noqa: E402
from doc_i18n import unreviewed_blocks  # noqa: E402
from doc_review import OTHER, checklist, mark_key, ready, sections_of, shown_by_manual, waiting  # noqa: E402

REVIEW_JS = HERE.parent / "ui" / "js" / "review.js"
PREVIEW = "https://preview"
WITH_MARKS = """
const marks = require(process.argv[1])
const input = JSON.parse(require('fs').readFileSync(0, 'utf8'))
process.stdout.write(marks.withMarks(input.description, input.marks, input.keys, input.shown, input.legacy))
"""


def with_marks(description: str, marks: dict, shown: dict, legacy: dict | None = None) -> str:
    """The description as review.js writes it after saving `marks`."""
    node = shutil.which("node")
    if not node:
        pytest.skip("needs Node")
    return subprocess.run(  # noqa: S603
        [node, "-e", WITH_MARKS, str(REVIEW_JS)],
        input=json.dumps(
            {"description": description, "marks": marks, "keys": list(marks), "shown": shown, "legacy": legacy}
        ),
        capture_output=True,
        text=True,
        check=True,
    ).stdout


def without_marker(text: str) -> list[str]:
    return [line for line in text.splitlines() if not doc_review.MARKS.search(line)]


@pytest.fixture(scope="module")
def pages() -> list[doc_review.Page]:
    """Pages whose manuals show different blocks, a page outside the navigation and a translation."""
    found = []
    english = [page for page in waiting("en") if ready(page)]
    differing = [page for page in english if len({frozenset(shown) for _, shown in sections_of(page)}) > 1]
    found += differing[:4]
    found += [page for page in english if sections_of(page)[:1] and sections_of(page)[0][0] == OTHER][:1]
    for lang in doc_review.languages():
        if lang != "en":
            found += [page for page in waiting(lang) if ready(page)][:1]
    if not differing:
        pytest.skip("no page that waits for review shows different blocks in its manuals")
    return found


def marks_for(pages: list[doc_review.Page]) -> dict:
    """Marks of two reviewers: blocks some manuals hide, blocks every manual shows, a block no longer
    waiting, every block of the smallest manual, and every block of the last page."""
    marks = {}
    for index, page in enumerate(pages):
        sets = [shown for _, shown in sections_of(page)]
        everywhere = set.intersection(*sets)
        somewhere = set.union(*sets)
        smallest = min(sets, key=len)
        if index == len(pages) - 1:
            marks[mark_key(page)] = {"ana": sorted(somewhere)}
            continue
        marks[mark_key(page)] = {
            "ana": sorted(somewhere - everywhere)[:2] + sorted(everywhere)[:1] + ["000000000000"],
            "ben": sorted(smallest)[1:],
        }
    return marks


def test_withmarks_writes_the_lines_of_the_checklist(pages):
    marks = marks_for(pages)
    shown = shown_by_manual(pages)
    expected = checklist(pages, PREVIEW, marks)
    written = with_marks(checklist(pages, PREVIEW, {}), marks, shown)
    assert without_marker(written) == without_marker(expected)


def test_the_lines_differ_by_manual(pages):
    """The comparison above covers lines that a manual's hidden blocks make differ from the others."""
    expected = checklist(pages, PREVIEW, marks_for(pages))
    items = list(doc_review.ITEM.finditer(expected))
    counts = {}
    for item in items:
        counts.setdefault(item["path"], set()).add(item[0].split(" · ")[-1].split(" <!--")[0])
    assert any(len(found) > 1 for found in counts.values()), counts
    assert any(item["done"] == "x" for item in items)
    assert any(item["done"] == " " and "of" in item[0].split(" · ")[-1] for item in items)


def test_hidden_blocks_do_not_count(pages):
    page = pages[0]
    sections = sections_of(page)
    hidden_somewhere = set.union(*(shown for _, shown in sections)) - set.intersection(
        *(shown for _, shown in sections)
    )
    marks = {mark_key(page): {"ana": sorted(hidden_somewhere)}}
    written = with_marks(checklist([page], PREVIEW, {}), marks, shown_by_manual([page]))
    for group, shown in sections:
        line = next(
            item[0]
            for item in doc_review.ITEM.finditer(written)
            if item["component"] == group.component or (not item["component"] and not group.component)
        )
        reviewed = len(hidden_somewhere & shown)
        assert (f"· {reviewed} of {len(shown)} blocks reviewed" if reviewed else f"· {len(shown)} blocks") in line


def test_marks_of_legacy_hashes_count_as_their_blocks():
    """A mark may hold the legacy hash of a block, of its text with the attributes of its images."""
    figures = {
        page: {
            block.hash: block.legacy for block in unreviewed_blocks(page.lang, page.rel) if block.legacy != block.hash
        }
        for page in waiting("en")
        if ready(page)
    }
    pages = [page for page, legacy in figures.items() if legacy][:3]
    if not pages:
        pytest.skip("no page that waits for review has a figure")
    marks = {mark_key(page): {"ana": sorted(figures[page].values())} for page in pages}
    expected = checklist(pages, PREVIEW, marks)
    assert doc_review.marks_of(expected) == {mark_key(page): {"ana": sorted(figures[page])} for page in pages}
    legacy = {block: older for page in pages for block, older in figures[page].items()}
    written = with_marks(checklist(pages, PREVIEW, {}), marks, shown_by_manual(pages), legacy)
    assert without_marker(written) == without_marker(expected)


SHARED_PAGE = """= A page

Intro.

First term::
Shown everywhere.

[.only-volume]
Volume term::
Only in QbVolume.

Next term::
In the list of the term before, so only in QbVolume as well.

Text after the list.

[.only-volume]
* A volume item

* The next item of that list

. An ordered list
"""


def test_the_roles_of_a_list_hold_for_its_later_items(monkeypatch, tmp_path):
    file = tmp_path / "page.adoc"
    file.write_text(SHARED_PAGE, encoding="utf-8")
    monkeypatch.setattr(doc_review.Page, "file", property(lambda _: file))
    blocks = doc_review.doc_i18n.text_blocks(SHARED_PAGE)
    monkeypatch.setattr(doc_review.doc_i18n, "unreviewed_blocks", lambda *_: blocks)
    monkeypatch.setattr(doc_review, "hidden_roles", lambda: {"protect": {"only-volume"}})
    text = {block.hash: SHARED_PAGE.splitlines()[block.start - 1] for block in blocks}
    shown = doc_review.shown_blocks(doc_review.Page("en", Path("manuals/base/page.adoc")), "protect")
    assert sorted(text[block] for block in shown) == sorted(
        ["= A page", "Intro.", "First term::", "Text after the list.", ". An ordered list"]
    )
    everything = doc_review.shown_blocks(doc_review.Page("en", Path("manuals/base/page.adoc")), "volume")
    assert len(everything) == len(blocks)


def test_a_manual_has_no_section_for_the_files_it_leaves_out():
    tracking = Path("manuals/base/modules/operation/pages/object_tracking/index.adoc")
    assert doc_review.leaves_out("qbvolume", tracking)
    assert not doc_review.leaves_out("qbprotect", tracking)
    components = {group.component for group in doc_review.groups_of(doc_review.Page("en", tracking))}
    assert "manual-qbvolume" not in components
    assert "manual-qbprotect" in components


def test_a_block_that_no_manual_having_its_page_shows_is_dead(monkeypatch, tmp_path):
    file = tmp_path / "page.adoc"
    file.write_text(SHARED_PAGE, encoding="utf-8")
    rel = Path("manuals/base/page.adoc")
    monkeypatch.setattr(doc_review.Page, "file", property(lambda _: file))
    monkeypatch.setattr(doc_review, "reviewable", lambda: [rel])
    monkeypatch.setattr(doc_review, "hidden_roles", lambda: {"protect": {"only-volume"}, "volume": set()})
    protect = doc_review.Group("protect", "QbProtect > Section", 0, "manual-qbprotect", "protect")
    volume = doc_review.Group("volume", "QbVolume > Section", 1, "manual-qbvolume", "volume")
    monkeypatch.setattr(doc_review, "groups_of", lambda page: [protect, volume])
    assert doc_review.dead_blocks() == []
    monkeypatch.setattr(doc_review, "groups_of", lambda page: [protect])
    dead = [line.split(": ", 1)[1] for line in doc_review.dead_blocks()]
    assert dead == ["[.only-volume]", "Next term::", "[.only-volume]", "* The next item of that list"]
    blocks = doc_review.doc_i18n.text_blocks(SHARED_PAGE)
    monkeypatch.setattr(doc_review.doc_i18n, "unreviewed_blocks", lambda *_: blocks)
    ((group, shown),) = doc_review.sections_of(doc_review.Page("en", rel))
    assert group == protect
    assert len(shown) == len(blocks) - len(dead)
