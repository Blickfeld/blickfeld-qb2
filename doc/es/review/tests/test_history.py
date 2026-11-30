"""The reviews `doc_i18n.py` reads from the history of the review records, with squash merges.

    python3 -m pytest doc/review/tests/test_history.py

Builds a git repository in a temporary directory with the commits a review leaves behind.
"""

import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / "scripts"))

import doc_i18n  # noqa: E402

UNREACHABLE = "0123456789abcdef0123456789abcdef01234567"


def record(rel: str, blocks: list[str], reviewer: str, date: str) -> str:
    lines = [f"'{rel}':", "  blocks:", *(f"  - '{block}'" for block in blocks)]
    return "\n".join([*lines, f"  date: '{date}'", f"  reviewed_by: '{reviewer}'", ""])


class Repository:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.com")

    def git(self, *args: str) -> str:
        return subprocess.run(  # noqa: S603
            ["git", "-C", str(self.root), *args],  # noqa: S607
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()

    def commit(self, subject: str, files: dict[str, str], body: str = "") -> str:
        for name, content in files.items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")
            self.git("add", str(path))
        self.git("commit", "-q", "--allow-empty", "-m", subject, *(["-m", body] if body else []))
        return self.git("rev-parse", "HEAD")


@pytest.fixture
def repository(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Repository:
    monkeypatch.setattr(doc_i18n, "PROJECT_DIR", tmp_path)
    monkeypatch.setattr(doc_i18n, "REVIEW_DIR", tmp_path / "doc" / "review")
    monkeypatch.setattr(doc_i18n, "git_files", doc_i18n.GitFiles())
    doc_i18n.recorded_reviews.cache_clear()
    yield Repository(tmp_path)
    doc_i18n.recorded_reviews.cache_clear()


def reviews_of(repository: Repository) -> list[tuple[str, str, dict]]:
    return [(review["reviewer"], review["read"], review["files"]) for review in doc_i18n.recorded_reviews("en")]


def test_a_record_commit_reads_the_preview_it_names(repository: Repository) -> None:
    preview = repository.commit("Write the page", {"doc/a.adoc": "= A\n"})
    commit = repository.commit(
        "Record the documentation review by ana",
        {"doc/review/en.yml": record("a.adoc", ["aaaaaaaaaaaa"], "ana", "2026-01-01")},
        body=f"Reviewed in the preview of {preview}.",
    )
    assert commit != preview
    assert reviews_of(repository) == [("ana", preview, {"a.adoc": repository.git("log", "-1", "--format=%cs")})]


def test_a_record_commit_whose_preview_is_unreachable_reads_itself(repository: Repository) -> None:
    commit = repository.commit(
        "Record the documentation review by ana",
        {"doc/review/en.yml": record("a.adoc", ["aaaaaaaaaaaa"], "ana", "2026-01-01")},
        body=f"Reviewed in the preview of {UNREACHABLE}.",
    )
    [(reviewer, read, files)] = reviews_of(repository)
    assert (reviewer, read, list(files)) == ("ana", commit, ["a.adoc"])


def test_a_squash_merge_counts_per_reviewer_with_the_date_of_each_record(repository: Repository) -> None:
    repository.commit(
        "Record the documentation review by ana",
        {"doc/review/en.yml": record("a.adoc", ["aaaaaaaaaaaa"], "ana", "2026-01-01")},
    )
    squash = repository.commit(
        "blickfeld/blickfeld-qb2#838 A merge request",
        {
            "doc/review/en.yml": record("a.adoc", ["aaaaaaaaaaaa", "bbbbbbbbbbbb"], "zoe", "2026-02-02")
            + record("b.adoc", ["cccccccccccc"], "ben", "2026-02-03")
        },
    )
    assert sorted(review for review in reviews_of(repository) if review[1] == squash) == [
        ("ben", squash, {"b.adoc": "2026-02-03"}),
        ("zoe", squash, {"a.adoc": "2026-02-02"}),
    ]
    assert doc_i18n.review_baselines("en", Path("a.adoc"))["zoe"] == {"commit": squash, "date": "2026-02-02"}


def test_a_commit_that_adds_blocks_without_restamping_the_record_is_no_review(repository: Repository) -> None:
    review = repository.commit(
        "Record the documentation review by ana",
        {"doc/review/en.yml": record("a.adoc", ["aaaaaaaaaaaa"], "ana", "2026-01-01")},
    )
    repository.commit(
        "Keep the reviews of an earlier text",
        {"doc/review/en.yml": record("a.adoc", ["aaaaaaaaaaaa", "dddddddddddd"], "ana", "2026-01-01")},
    )
    assert [(reviewer, read) for reviewer, read, _ in reviews_of(repository)] == [("ana", review)]
    assert doc_i18n.review_baselines("en", Path("a.adoc"))["ana"]["commit"] == review
