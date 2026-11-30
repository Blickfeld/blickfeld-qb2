"""The blocks of a file that a review records, in `doc_i18n.py`: a table has one per row.

    python3 -m pytest doc/review/tests/test_blocks.py

Builds its pages in a temporary directory, with the history of a file mocked.
"""

import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / "scripts"))

import doc_i18n  # noqa: E402
import doc_review  # noqa: E402
from doc_i18n import block_hash, table_blocks, text_blocks, with_table_rows  # noqa: E402

TABLE = """= Page

Before the table.

.The ports
[cols="1,2",options="header"]
|===
| Port | Used for

| TCP 443
| HTTPS.

| [.only-security]#TCP 554#
| RTSP.

| TCP 80
| HTTP.
|===

After the table.
"""


def spans(text: str) -> list[tuple[int, int]]:
    return [(block.start, block.end) for block in text_blocks(text)]


def test_a_table_has_a_block_per_row_with_its_title_and_attributes_in_the_first():
    assert spans(TABLE) == [(1, 1), (3, 3), (5, 8), (10, 11), (13, 14), (16, 17), (18, 18), (20, 20)]
    lines = TABLE.splitlines()
    rows = [block for block in text_blocks(TABLE) if block.table]
    assert [block.table for block in rows] == [5, 5, 5, 5]
    assert doc_i18n.is_technical(lines[17:18]), "the end of the table waits for no review"


def test_compact_rows_and_column_specs():
    compact = '[cols="2*,1"]\n|===\n|A |B |C\n|d |e |f\n|g |h |i\n|===\n'
    assert spans(compact) == [(1, 3), (4, 4), (5, 5), (6, 6)]
    implicit = "|===\n|A |B\n|c |d\n|e |f\n|===\n"
    assert spans(implicit) == [(1, 2), (3, 3), (4, 4), (5, 5)]
    spanned = "[cols=3]\n|===\n|A |B |C\n\n2+|wide |c\n\n3*|x\n|==="
    assert spans(spanned) == [(1, 3), (5, 5), (7, 7), (8, 8)]


def test_a_row_of_asciidoc_cells_with_blank_lines_and_listings_stays_one_block():
    text = (
        '[cols="1,3"]\n|===\n|Name |Text\n\n|one\na|\n[,console]\n----\nls\n----\n\nSecond paragraph.\n\n'
        "|two\n|plain\n|==="
    )
    assert spans(text) == [(1, 3), (5, 12), (14, 15), (16, 16)]


@pytest.mark.parametrize(
    "table",
    [
        "|===\n|A |B\n\n.2+|a |b\n|c\n|===",  # a cell spanning rows
        "|===\n|A |B\n// a comment Asciidoctor drops before it counts the lines\n|a |b\n|===",
        "[cols=2]\n|===\n|A |B |a |b\n|c |d\n|===",  # two rows on one line
        "[format=csv]\n|===\nA,B\na,b\n|===",
        "[cols=3]\n|===\n|A |B\n|===",  # cells that do not fill a row
        "|===\n|A |B\n|===",  # a single row
    ],
)
def test_a_table_it_cannot_split_safely_stays_whole(table):
    assert spans(table) == [(1, len(table.splitlines()))]


def test_a_review_of_the_whole_table_covers_its_rows():
    ((whole, parts),) = table_blocks(TABLE)
    assert whole.hash == block_hash(TABLE.splitlines()[4:18])
    assert with_table_rows(TABLE, {whole.hash}) == {whole.hash} | {part.hash for part in parts}
    assert with_table_rows(TABLE, {"other"}) == {"other"}


@pytest.fixture
def page(tmp_path, monkeypatch):
    """A page of the manuals in a checkout of its own, with the review records of a language."""
    rel = Path("manuals/base/modules/x/pages/page.adoc")
    monkeypatch.setattr(doc_i18n, "PROJECT_DIR", tmp_path)
    monkeypatch.setattr(doc_i18n, "DOC_DIR", tmp_path / "doc")
    monkeypatch.setattr(doc_review, "DOC_DIR", tmp_path / "doc")
    monkeypatch.setattr(doc_i18n, "REVIEW_DIR", tmp_path / "doc" / "review")
    records = {}

    def reviews(lang):
        return records

    reviews.cache_clear = lambda: None
    monkeypatch.setattr(doc_i18n, "reviews", reviews)
    file = tmp_path / "doc" / rel
    file.parent.mkdir(parents=True)
    return rel, file, records


def test_a_row_changed_since_the_review_of_the_whole_table_is_the_only_one_open(page, monkeypatch):
    rel, file, records = page
    ((whole, _),) = table_blocks(TABLE)
    changed = TABLE.replace("| HTTP.", "| HTTP, without encryption.")
    file.write_text(changed, encoding="utf-8")
    records[rel.as_posix()] = {"blocks": [whole.hash, *(block.hash for block in text_blocks(TABLE)[:2])]}
    versions = {"c2": changed, "c1": TABLE}
    monkeypatch.setattr(doc_i18n, "git_output", lambda *args: "c2\nc1\n")
    monkeypatch.setattr(doc_i18n.git_files, "read", lambda commit, path: versions[commit])
    doc_i18n.earlier_blocks.cache_clear()
    lines = changed.splitlines()
    open_text = ["\n".join(lines[block.start - 1 : block.end]) for block in doc_i18n.unreviewed_blocks("en", rel)]
    assert open_text == ["| TCP 80\n| HTTP, without encryption.", "After the table."]


def test_without_history_every_row_of_a_changed_table_is_open(page, monkeypatch):
    rel, file, records = page
    ((whole, _),) = table_blocks(TABLE)
    file.write_text(TABLE.replace("| HTTP.", "| HTTP!"), encoding="utf-8")
    records[rel.as_posix()] = {"blocks": [whole.hash]}
    monkeypatch.setattr(doc_i18n, "git_output", lambda *args: None)
    doc_i18n.earlier_blocks.cache_clear()
    rows = [block for block in doc_i18n.unreviewed_blocks("en", rel) if block.start >= 5 and block.end <= 17]
    assert len(rows) == 4


def test_recording_turns_the_whole_table_into_its_rows(page, monkeypatch):
    rel, file, records = page
    file.write_text(TABLE, encoding="utf-8")
    ((whole, parts),) = table_blocks(TABLE)
    written = {}
    monkeypatch.setattr(doc_review, "dump_yaml", lambda data, path: written.update(data))
    records[rel.as_posix()] = {"blocks": [whole.hash]}
    after = text_blocks(TABLE)[-1]
    assert doc_review.record(doc_review.Page("en", rel), "ana", {after.hash}) == 1
    assert set(written[rel.as_posix()]["blocks"]) == {part.hash for part in parts} | {after.hash}


def test_a_mark_of_the_whole_table_records_its_rows(page, monkeypatch):
    rel, file, records = page
    file.write_text(TABLE, encoding="utf-8")
    ((whole, parts),) = table_blocks(TABLE)
    written = {}
    monkeypatch.setattr(doc_review, "dump_yaml", lambda data, path: written.update(data))
    assert doc_review.record(doc_review.Page("en", rel), "ana", {whole.hash}) == len(parts)
    assert set(written[rel.as_posix()]["blocks"]) == {part.hash for part in parts}


def test_a_manual_does_not_show_the_rows_its_product_roles_remove(page, monkeypatch):
    rel, file, records = page
    file.write_text(TABLE, encoding="utf-8")
    monkeypatch.setattr(doc_review, "hidden_roles", lambda: {"qb2": {"only-security"}, "security": set()})
    lines = TABLE.splitlines()
    hidden = next(block.hash for block in text_blocks(TABLE) if "TCP 554" in lines[block.start - 1])
    shown = doc_review.shown_blocks(doc_review.Page("en", rel), "qb2")
    assert hidden not in shown
    assert hidden in doc_review.shown_blocks(doc_review.Page("en", rel), "security")
    assert len(shown) == len(doc_i18n.unreviewed_blocks("en", rel)) - 1


def test_a_manual_that_hides_a_table_hides_its_rows(page, monkeypatch):
    rel, file, records = page
    text = TABLE.replace(".The ports\n", "[.only-security]\n.The ports\n")
    file.write_text(text, encoding="utf-8")
    monkeypatch.setattr(doc_review, "hidden_roles", lambda: {"qb2": {"only-security"}})
    shown = doc_review.shown_blocks(doc_review.Page("en", rel), "qb2")
    lines = text.splitlines()
    assert sorted(lines[block.start - 1] for block in text_blocks(text) if block.hash in shown) == [
        "= Page",
        "After the table.",
        "Before the table.",
    ]


FIGURE = """= Page

Before the figure.

.The settings
image::ROOT:webgui/settings.png["The settings with the name Lane 1",800]

The icon image:state-ok.svg[OK,24] shows the state.
"""
RETAKEN = FIGURE.replace(
    '"The settings with the name Lane 1",800', '"The settings with the name Lane 2 and a speed",640'
)


def test_the_attributes_of_an_image_leave_the_hash_of_its_block_alone():
    retaken = text_blocks(RETAKEN.replace("[OK,24]", "[Fine]"))
    assert [block.hash for block in retaken] == [block.hash for block in text_blocks(FIGURE)]
    assert [block.legacy for block in retaken] != [block.legacy for block in text_blocks(FIGURE)]
    for changed in (
        FIGURE.replace(".The settings", ".The lane settings"),
        FIGURE.replace("webgui/settings.png", "webgui/lane.png"),
        FIGURE.replace("image::ROOT", "[.only-qb2]\nimage::ROOT"),
    ):
        assert text_blocks(changed)[2].hash != text_blocks(FIGURE)[2].hash
    assert block_hash(["Plain text."]) == doc_i18n.legacy_block_hash(["Plain text."])


def test_a_record_of_the_legacy_hash_covers_its_block(page, monkeypatch):
    rel, file, records = page
    file.write_text(FIGURE, encoding="utf-8")
    records[rel.as_posix()] = {"blocks": [block.legacy for block in text_blocks(FIGURE)]}
    monkeypatch.setattr(doc_i18n, "git_output", lambda *args: None)
    assert doc_i18n.unreviewed_blocks("en", rel) == []


def test_a_figure_retaken_after_its_review_stays_reviewed(page, monkeypatch):
    rel, file, records = page
    file.write_text(RETAKEN, encoding="utf-8")
    records[rel.as_posix()] = {"blocks": [block.legacy for block in text_blocks(FIGURE)]}
    versions = {"c2": RETAKEN, "c1": FIGURE}
    monkeypatch.setattr(doc_i18n, "git_output", lambda *args: "c2\nc1\n")
    monkeypatch.setattr(doc_i18n.git_files, "read", lambda commit, path: versions[commit])
    doc_i18n.earlier_blocks.cache_clear()
    assert doc_i18n.unreviewed_blocks("en", rel) == []
    file.write_text(RETAKEN.replace(".The settings", ".The lane settings"), encoding="utf-8")
    assert [block.start for block in doc_i18n.unreviewed_blocks("en", rel)] == [5]


def test_a_mark_of_a_legacy_hash_is_recorded_as_its_block(page, monkeypatch):
    rel, file, _ = page
    file.write_text(RETAKEN, encoding="utf-8")
    figure = text_blocks(FIGURE)[2]
    written = {}
    monkeypatch.setattr(doc_review, "dump_yaml", lambda data, path: written.update(data))
    monkeypatch.setattr(doc_i18n, "git_output", lambda *args: "c1\n")
    monkeypatch.setattr(doc_i18n.git_files, "read", lambda commit, path: FIGURE)
    doc_i18n.earlier_blocks.cache_clear()
    assert doc_review.record(doc_review.Page("en", rel), "ana", {figure.legacy}) == 1
    assert written[rel.as_posix()]["blocks"] == [figure.hash]
    marks = {doc_review.mark_key(doc_review.Page("en", rel)): {"ana": [text_blocks(RETAKEN)[2].legacy]}}
    pages = [doc_review.Page("en", rel)]
    monkeypatch.setattr(doc_review, "sections_of", lambda page: [(doc_review.OTHER, set())])
    kept = doc_review.marks_of(doc_review.checklist(pages, "https://preview", marks))
    assert kept == {doc_review.mark_key(pages[0]): {"ana": [figure.hash]}}


def test_a_legacy_whole_table_record_covers_its_rows():
    ((whole, parts),) = table_blocks(TABLE)
    assert with_table_rows(TABLE, {whole.legacy}) == {whole.legacy} | {part.hash for part in parts}
