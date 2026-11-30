#!/usr/bin/env python3
"""The saving of the review marks in a built preview, in Chromium against a GitLab mocked in memory.

The test needs a preview with the review layer, in English, built with a GitLab application ID:

    DOC_REVIEW_CLIENT_ID=test python3 scripts/doc_i18n.py build --review --lang en --out <dir> --work <work>

It serves <dir> and replaces the review.js and review.css built into it by those of this checkout, so
that a change to the layer needs no new build:

    python doc/review/tests/browser_test.py <dir> [--review-js <file>] [--chromium <executable>]

The page and the API share the origin of GitLab in the configuration of the preview. Needs Playwright.
"""

import argparse
import asyncio
import base64
import html
import json
import mimetypes
import re
import sys
import time
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

from playwright.async_api import async_playwright

HERE = Path(__file__).resolve().parent
LAYER = HERE.parent / "ui"
PAGE_A = "en/manual-qb2/developer/client_libraries/index.html"
PAGE_A_TOO = "en/manual-qbprotect/developer/client_libraries/index.html"
OTHER_PAGE = "en/manual-qb2/index.html"
FILE = "doc/manuals/base/modules/developer/pages/client_libraries/index.adoc"
KEY = "en " + FILE.removeprefix("doc/")
MARKS = re.compile(r"<!-- doc-review-marks (\{.*?\}) -->", re.DOTALL)
ASSIGNMENTS = re.compile(r"<!-- doc-review-assignments (\{.*?\}) -->", re.DOTALL)
DESCRIPTION = f"""Changes the client libraries.

<!-- doc-review:start -->
<!-- doc-review-marks {{}} -->
- [ ] [Client libraries](https://preview/index.html) · 6 blocks <!-- review {KEY} -->
<!-- doc-review:end -->
"""

# The open blocks of the page's file, in the order of the page, marked with data-test-block; their hashes
OPEN_BLOCKS = """(file) => {
  const files = JSON.parse(document.querySelector('.review-data').dataset.review).files
  const found = []
  document.querySelectorAll('article.doc .rv-new').forEach((element) => {
    const role = element.className.match(/(?:^|\\s)rv-(\\d+)-(\\d+)(?:\\s|$)/)
    if (!role || /\\bsect[1-6]\\b/.test(element.className) || element.tagName === 'H1' || !element.offsetParent) return
    const source = files[Number(role[1])]
    const line = Number(role[2])
    const block = source.file === file && source.unreviewed.find((b) => b[0] <= line && line <= b[1])
    if (!block || found.includes(block[2])) return
    element.dataset.testBlock = String(found.length)
    found.push(block[2])
  })
  return found
}"""


def marks_of(description):
    match = MARKS.search(description or "")
    return json.loads(match.group(1)) if match else {}


def assignments_of(description):
    match = ASSIGNMENTS.search(description or "")
    return json.loads(match.group(1)) if match else {}


def with_marks(description, marks):
    marker = "<!-- doc-review-marks " + json.dumps(marks, separators=(",", ":")) + " -->"
    return MARKS.sub(lambda _: marker, description)


class GitLab:
    """One merge request whose description lives in memory, and the endpoints the layer reads."""

    def __init__(self, config):
        self.config = config
        self.description = DESCRIPTION
        self.requests = "projects/" + quote(config["project"], safe="") + "/merge_requests"
        self.failing_writes = 0
        self.after_write = None
        self.read_delay = 0.0
        self.gate = None
        self.writes = 0
        self.records = {}
        self.assignees = []
        self.discussions = []

    def marked(self, user):
        return marks_of(self.description).get(KEY, {}).get(user, [])

    async def handle(self, route, request):
        path = urlsplit(request.url).path.removeprefix("/api/v4/")
        user = (request.headers.get("authorization") or "").removeprefix("Bearer t-")
        merge_request = self.requests + "/7"
        if path == "user":
            return await self.answer(route, {"id": len(user), "username": user, "name": user.title()})
        if path == self.requests:
            return await self.answer(route, [{"iid": 7, "web_url": self.config["gitlab"] + "/mr/7"}])
        if path == merge_request + "/versions":
            commit = self.config["commit"]
            return await self.answer(
                route, [{"head_commit_sha": commit, "base_commit_sha": "b", "start_commit_sha": "s"}]
            )
        if path == merge_request + "/discussions":
            return await self.answer(route, self.discussions)
        if path == merge_request + "/draft_notes":
            return await self.answer(route, [])
        if path == "projects/" + quote(self.config["project"], safe="") + "/repository/files/doc%2Freview%2Fen.yml":
            if not self.records:
                return await self.answer(route, {"message": "404 File Not Found"}, 404)
            content = "".join(
                f"'{rel}':\n  blocks:\n"
                + "".join(f"  - '{block}'\n" for block in sorted(blocks))
                + "  date: '2026-11-12'\n"
                "  reviewed_by: 'ana'\n"
                for rel, blocks in self.records.items()
            )
            return await self.answer(
                route, {"content": base64.b64encode(content.encode()).decode(), "last_commit_id": "c"}
            )
        if path == merge_request and request.method == "GET":
            if self.gate:
                await self.gate.wait()
            if self.read_delay:
                await asyncio.sleep(self.read_delay)
            return await self.answer(
                route,
                {
                    "iid": 7,
                    "description": self.description,
                    "assignees": [{"username": user} for user in self.assignees],
                    "sha": self.config["commit"],
                },
            )
        if path == merge_request and request.method == "PUT":
            if self.failing_writes:
                self.failing_writes -= 1
                return await self.answer(route, {"message": "500 Internal Server Error"}, 500)
            before = self.description
            self.description = json.loads(request.post_data)["description"]
            self.writes += 1
            if self.after_write:
                self.after_write(before)
            return await self.answer(route, {"iid": 7, "description": self.description})
        return await self.answer(route, {"message": "404 Not found"}, 404)

    async def answer(self, route, body, status=200):
        try:
            await route.fulfill(status=status, content_type="application/json", body=json.dumps(body))
        except Exception:  # noqa: BLE001, S110 - the page that asked has gone
            pass


class Gate:
    """Holds the reads of the description until `count` of them wait, so that they all read the same."""

    def __init__(self, count):
        self.count = count
        self.waiting = 0
        self.open = asyncio.Event()

    async def wait(self):
        if self.open.is_set():
            return
        self.waiting += 1
        if self.waiting >= self.count:
            self.open.set()
        await asyncio.wait_for(self.open.wait(), 10)


class Run:
    def __init__(self, browser, preview, review_js):
        self.browser = browser
        self.preview = preview
        self.review_js = review_js
        page = (preview / PAGE_A).read_text(encoding="utf-8")
        self.config = json.loads(
            html.unescape(re.search(r'<script id="review-config"[^>]*>([^<]*)</script>', page).group(1))
        )
        self.base = self.config["gitlab"] + "/preview/"
        self.errors = []
        self.watched = set()

    async def serve(self, route, request):
        path = unquote(urlsplit(request.url).path).removeprefix("/preview/")
        if path.endswith("/_/js/review.js"):
            file = self.review_js
        elif path.endswith("/_/css/review.css"):
            file = LAYER / "css" / "review.css"
        else:
            file = (self.preview / path).resolve()
            if self.preview not in file.parents or not file.is_file():
                return await route.fulfill(status=404, body="")
        await route.fulfill(
            status=200,
            content_type=mimetypes.guess_type(file.name)[0] or "application/octet-stream",
            body=file.read_bytes(),
        )

    async def context(self, gitlab, user):
        context = await self.browser.new_context(viewport={"width": 1400, "height": 900})
        await context.add_init_script(
            f"sessionStorage.setItem('doc-review-token', JSON.stringify({{token: 't-{user}', expires: Date.now() + 3600000}}))"
        )
        await context.route("**/*", lambda route: route.abort())
        await context.route(self.config["gitlab"] + "/preview/**", self.serve)
        await context.route(self.config["gitlab"] + "/api/v4/**", gitlab.handle)
        return context

    async def open(self, context_or_page, path):
        page = await context_or_page.new_page() if hasattr(context_or_page, "new_page") else context_or_page
        if page not in self.watched:
            page.on("pageerror", lambda error: self.errors.append(str(error)))
            self.watched.add(page)
        await page.goto(self.base + path)
        await page.wait_for_function(
            "() => !document.documentElement.classList.contains('rv-loading') && "
            "Array.from(document.querySelectorAll('.rv-panel button')).some((b) => /^Submit review/.test(b.textContent))"
        )
        return page

    async def page_blocks(self, page, file):
        """Per open block of `file` on the page, in the order of the page: rv-done or open."""
        return await page.evaluate(
            """(file) => {
              const files = JSON.parse(document.querySelector('.review-data').dataset.review).files
              const seen = {}
              const found = []
              document.querySelectorAll('article.doc [class*="rv-"]').forEach((element) => {
                const role = element.className.match(/(?:^|\\s)rv-(\\d+)-(\\d+)(?:\\s|$)/)
                if (!role || files[Number(role[1])].file !== file) return
                const line = Number(role[2])
                const block = files[Number(role[1])].unreviewed.find((b) => b[0] <= line && line <= b[1])
                if (!block || seen[block[2]]) return
                seen[block[2]] = true
                found.push(element.classList.contains('rv-done') ? 'rv-done' : 'open')
              })
              return found
            }""",
            file,
        )

    async def blocks(self, page):
        return await page.evaluate(OPEN_BLOCKS, FILE)

    async def tick(self, page, index):
        block = page.locator(f'[data-test-block="{index}"]')
        await block.scroll_into_view_if_needed()
        await block.hover()
        approve = page.locator(".rv-gutter.is-shown button").nth(1)
        await approve.click()
        await page.wait_for_function(
            "() => document.querySelector('.rv-gutter button:nth-child(2)').classList.contains('is-approved')"
        )


class Manuals:
    """A file that waits for review in several manuals, with blocks that one of them hides: the pages that
    show it, by manual, and the blocks each manual shows, from review-shown.json and review-states.json."""

    def __init__(self, preview):
        shown = json.loads((preview / "review-shown.json").read_text(encoding="utf-8"))
        self.preview = preview
        self.states = json.loads((preview / "en" / "review-states.json").read_text(encoding="utf-8"))
        for key, by_components in sorted(shown.items()):
            sets = {
                component: set(blocks.split(" "))
                for components, blocks in by_components.items()
                for component in components.split(" ")
            }
            smallest = min(sets, key=lambda component: len(sets[component]))
            larger = [c for c in sets if sets[smallest] < sets[c]]
            same = [c for c in sets if c != smallest and sets[c] == sets[smallest]]
            pages = {c: self.page_of("doc/" + key.removeprefix("en "), c) for c in sets}
            if key.startswith("en ") and larger and same and all(map(self.in_navigation, pages.values())):
                break
        else:
            raise AssertionError("no file waits in several manuals with blocks one of them hides")
        self.key, self.file, self.shown, self.pages = key, "doc/" + key.removeprefix("en "), sets, pages
        self.smallest, self.larger, self.same = smallest, larger[0], same[0]

    def in_navigation(self, page):
        """Whether the navigation of its manual links to a page."""
        if not page:
            return False
        html = (self.preview / page).read_text(encoding="utf-8")
        return (
            f'<a class="nav-link" href="{Path(page).name}"' in html
            or re.search(r'<a class="nav-link" href="[^"]*/' + re.escape(Path(page).name) + '"', html) is not None
        )

    def page_of(self, file, component):
        return next(
            (
                "en/" + url
                for url, state in self.states.items()
                if state["file"] == file and url.startswith(component + "/") and state["state"] == "open"
            ),
            None,
        )

    def checklist(self):
        return "\n".join(
            f"- [ ] [Page](https://preview/{self.pages[c]}) `{self.file}` · {len(blocks)} blocks "
            f"<!-- review {self.key}{' ' + c if c else ''} -->"
            for c, blocks in sorted(self.shown.items())
        )

    def expected_lines(self, marked):
        return [
            f"- [{'x' if len(marked & blocks) == len(blocks) else ' '}] [Page](https://preview/{self.pages[c]}) "
            f"`{self.file}` · "
            + (
                f"{len(marked & blocks)} of {len(blocks)} blocks reviewed"
                if marked & blocks
                else f"{len(blocks)} blocks"
            )
            + f" <!-- review {self.key}{' ' + c if c else ''} -->"
            for c, blocks in sorted(self.shown.items())
        ]


def checklist_lines(description, key):
    return [line for line in description.splitlines() if line.startswith("- [") and f"<!-- review {key}" in line]


NAVIGATION_STATE = """(path) => {
  const link = Array.from(document.querySelectorAll('.nav-menu .nav-link')).find((candidate) => new URL(candidate.href).pathname.endsWith(path))
  return link ? link.dataset.rvState : 'no link'
}"""


async def until(check, timeout=10.0, step=0.1):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if check():
            return True
        await asyncio.sleep(step)
    return check()


async def label(page):
    element = await page.query_selector(".rv-panel .rv-save")
    return (await element.text_content()) if element else None


# The tests: each raises AssertionError with what it found


async def test_leave_right_after_tick(run):
    """A tick followed within 300 ms by another page, and one left while the save reads the description."""
    gitlab = GitLab(run.config)
    context = await run.context(gitlab, "ana")
    page = await run.open(context, PAGE_A)
    hashes = await run.blocks(page)
    await run.tick(page, 0)
    await page.wait_for_timeout(100)
    await run.open(page, OTHER_PAGE)
    assert await until(lambda: hashes[0] in gitlab.marked("ana")), (
        f"tick left 100 ms after: not saved, marks {marks_of(gitlab.description)}"
    )

    await run.open(page, PAGE_A)
    await run.blocks(page)
    gitlab.read_delay = 1.0
    await run.tick(page, 1)
    await page.wait_for_timeout(500)
    await run.open(page, OTHER_PAGE)
    gitlab.read_delay = 0
    assert await until(lambda: hashes[1] in gitlab.marked("ana")), (
        f"tick left during the save: not saved, marks {marks_of(gitlab.description)}"
    )
    assert hashes[0] in gitlab.marked("ana"), "the first tick was lost again"
    await context.close()


async def test_same_file_on_two_pages(run):
    """A tick on one page and another on a page of another manual that shows the same file."""
    gitlab = GitLab(run.config)
    context = await run.context(gitlab, "ana")
    page = await run.open(context, PAGE_A)
    hashes = await run.blocks(page)
    await run.tick(page, 0)
    assert await until(lambda: hashes[0] in gitlab.marked("ana")), "the tick on page A is not saved"
    await page.wait_for_timeout(1000)
    await run.open(page, PAGE_A_TOO)
    assert await run.blocks(page) == hashes, "page B does not show the same blocks"
    shown = await page.evaluate("() => document.querySelector('[data-test-block=\"0\"]').classList.contains('rv-done')")
    await run.tick(page, 1)
    assert await until(lambda: hashes[1] in gitlab.marked("ana")), "the tick on page B is not saved"
    await page.wait_for_timeout(1000)
    assert set(hashes[:2]) <= set(gitlab.marked("ana")), f"a tick was lost: {gitlab.marked('ana')}"
    assert shown, "page B did not show the tick saved on page A"
    await context.close()


async def test_writer_after_read(run):
    """A writer that read the description before the save writes after it; the save writes again."""
    gitlab = GitLab(run.config)
    context = await run.context(gitlab, "ana")
    page = await run.open(context, PAGE_A)
    hashes = await run.blocks(page)

    def foreign_write(before):
        gitlab.after_write = None
        marks = marks_of(before)
        marks.setdefault(KEY, {})["bot"] = [hashes[3]]
        gitlab.description = with_marks(before, marks) + "\nA line of the pipeline.\n"

    gitlab.after_write = foreign_write
    await run.tick(page, 0)
    assert await until(lambda: hashes[0] in gitlab.marked("ana") and gitlab.marked("bot")), (
        f"lost: {marks_of(gitlab.description)}"
    )
    assert "A line of the pipeline." in gitlab.description, "the foreign change was lost"
    assert gitlab.writes == 2, f"{gitlab.writes} writes"
    await page.wait_for_function("() => document.querySelector('.rv-save').textContent === 'saved'")
    await context.close()


async def test_two_writers_between_read_and_write(run):
    """Two reviewers read the description before either writes: one tick each, then a tick and an
    assignment."""
    gitlab = GitLab(run.config)
    contexts = [await run.context(gitlab, "ana"), await run.context(gitlab, "ben")]
    ana = await run.open(contexts[0], PAGE_A)
    ben = await run.open(contexts[1], PAGE_A)
    hashes = await run.blocks(ana)
    await run.blocks(ben)
    gitlab.gate = Gate(2)
    await asyncio.gather(run.tick(ana, 0), run.tick(ben, 1))
    assert await until(lambda: hashes[0] in gitlab.marked("ana") and hashes[1] in gitlab.marked("ben")), (
        f"a tick was lost: {marks_of(gitlab.description)}"
    )
    await ana.wait_for_timeout(1500)
    assert hashes[0] in gitlab.marked("ana") and hashes[1] in gitlab.marked("ben"), (
        f"lost later: {marks_of(gitlab.description)}"
    )

    gitlab.gate = Gate(2)
    await asyncio.gather(run.tick(ana, 2), ben.get_by_role("button", name="Assign to me").click())
    assigned = lambda: any("ben" in users for users in assignments_of(gitlab.description).values())  # noqa: E731
    assert await until(lambda: hashes[2] in gitlab.marked("ana") and assigned()), (
        f"lost: marks {marks_of(gitlab.description)}, assignments {assignments_of(gitlab.description)}"
    )
    await ana.wait_for_timeout(1500)
    assert hashes[2] in gitlab.marked("ana") and assigned(), "lost later"
    for context in contexts:
        await context.close()


async def test_failures_then_retry(run):
    """The first two writes fail: the panel says so, and the tick is saved by itself."""
    gitlab = GitLab(run.config)
    gitlab.failing_writes = 2
    context = await run.context(gitlab, "ana")
    page = await run.open(context, PAGE_A)
    hashes = await run.blocks(page)
    await run.tick(page, 0)
    await page.wait_for_function(
        "() => (document.querySelector('.rv-save') || {}).textContent === '1 mark not saved yet'", timeout=5000
    )
    problem = await page.locator(".rv-panel .rv-body").text_content()
    assert "GitLab answered 500" in problem, f"no reason shown: {problem[:200]}"
    assert await page.get_by_role("button", name="Retry now").count() == 1, "no retry button"
    end = time.monotonic() + 15
    seen = []
    while time.monotonic() < end:
        shown = await label(page)
        saved = hashes[0] in gitlab.marked("ana")
        if not seen or seen[-1] != shown:
            seen.append(shown)
        assert not (shown == "saved" and not saved), "shows saved before GitLab holds the tick"
        if saved and shown == "saved":
            break
        await asyncio.sleep(0.1)
    assert hashes[0] in gitlab.marked("ana"), f"not saved after the failures; labels {seen}"
    assert await label(page) == "saved", f"labels {seen}"
    assert gitlab.failing_writes == 0
    await context.close()


async def test_shown_blocks_match_the_pages(run):
    """review-shown.json, which the checklist counts, lists the blocks that each page of a manual shows."""
    shown = json.loads((run.preview / "review-shown.json").read_text(encoding="utf-8"))
    states = json.loads((run.preview / "en" / "review-states.json").read_text(encoding="utf-8"))
    differing = []
    for url, state in states.items():
        key = "en " + state["file"].removeprefix("doc/")
        component = url.split("/")[0]
        listed = next((b for cs, b in shown.get(key, {}).items() if component in cs.split(" ")), None)
        if (
            state["state"] == "open"
            and listed is not None
            and set(listed.split(" ")) != set(state["blocks"][state["file"]])
        ):
            differing.append(url)
    assert not differing, f"the checklist counts other blocks than the page shows: {differing}"


async def test_marks_in_other_manuals(run):
    """Marks made in one manual count in every manual that shows the file: in the checklist line of each,
    with the blocks it shows, on its pages and in its navigation; a block one manual hides counts in none
    of its lines."""
    manuals = Manuals(run.preview)
    smallest = manuals.shown[manuals.smallest]
    gitlab = GitLab(run.config)
    gitlab.description = DESCRIPTION.replace(
        "<!-- doc-review:end -->", manuals.checklist() + "\n<!-- doc-review:end -->"
    )
    context = await run.context(gitlab, "ana")
    page = await run.open(context, manuals.pages[manuals.smallest])
    await page.get_by_role("button", name="Mark page as reviewed").click()
    mine = lambda: set(marks_of(gitlab.description).get(manuals.key, {}).get("ana", []))  # noqa: E731
    assert await until(lambda: smallest <= mine()), f"not saved: {mine()}"
    await page.wait_for_function("() => document.querySelector('.rv-save').textContent === 'saved'")
    lines = checklist_lines(gitlab.description, manuals.key)
    assert lines == manuals.expected_lines(mine()), "\n".join(lines)
    assert sum(line.startswith("- [x]") for line in lines) >= 2, "\n".join(lines)

    same = manuals.pages[manuals.same]
    await run.open(page, same)
    assert await run.page_blocks(page, manuals.file) == ["rv-done"] * len(manuals.shown[manuals.same])
    path = same.removeprefix("en/" + manuals.same)
    await page.wait_for_function(f"() => ({NAVIGATION_STATE})({json.dumps(path)}) === 'marked'")

    larger = manuals.pages[manuals.larger]
    await run.open(page, larger)
    done = await run.page_blocks(page, manuals.file)
    assert done.count("rv-done") == len(smallest & manuals.shown[manuals.larger]), done
    assert done.count("open") == len(manuals.shown[manuals.larger] - smallest), done
    state = await page.evaluate(NAVIGATION_STATE, larger.removeprefix("en/" + manuals.larger))
    assert state == "open", f"the navigation of {manuals.larger} shows {state}"

    await run.open(page, same)
    await page.get_by_role("button", name="Undo").click()
    assert await until(lambda: not mine()), f"the undo is not saved: {mine()}"
    assert await until(lambda: checklist_lines(gitlab.description, manuals.key) == manuals.expected_lines(set()))
    await context.close()

    recorded = GitLab(run.config)
    recorded.records = {
        file.removeprefix("doc/"): blocks
        for file, blocks in manuals.states[manuals.pages[manuals.smallest].removeprefix("en/")]["blocks"].items()
    }
    context = await run.context(recorded, "ana")
    page = await run.open(context, same)
    await page.wait_for_function(f"() => ({NAVIGATION_STATE})({json.dumps(path)}) === 'reviewed'")
    page = await run.open(page, larger)
    state = await page.evaluate(NAVIGATION_STATE, larger.removeprefix("en/" + manuals.larger))
    assert state == "open", f"the navigation of {manuals.larger} shows {state} with blocks of its own unrecorded"
    await context.close()


TABLE = re.compile(r'<table class="([^"]*\brv-rows-[^"]*)"')
REVIEW_DATA = re.compile(r'<div class="review-data" hidden data-review="([^"]*)"></div>')

# The rows of the first table with rows of its own on the page: their line, and whether they are marked
TABLE_ROWS = """() => {
  const table = document.querySelector('article.doc table[class*="rv-rows-"]')
  return {
    table: table.className,
    rows: Array.from(table.querySelectorAll(':scope > * > tr')).map((row) => ({
      line: Number(row.className.match(/(?:^|\\s)rv-\\d+-(\\d+)(?:\\s|$)/)[1]),
      open: /\\brv-new\\b/.test(row.className),
    })),
  }
}"""


def table_with_open_and_reviewed_rows(preview):
    """A page of the preview whose first table with rows of their own has rows that wait for review and rows
    that do not: its path, the file and the open blocks of the file."""
    for page in sorted((preview / "en").rglob("*.html")):
        text = page.read_text(encoding="utf-8")
        table = TABLE.search(text)
        data = REVIEW_DATA.search(text)
        if not table or not data:
            continue
        index, _ = map(int, re.search(r"\brv-(\d+)-(\d+)\b", table.group(1)).groups())
        rows = [int(line) for line in re.search(r"\brv-rows-([\d_]+)", table.group(1)).group(1).split("_")]
        file = json.loads(html.unescape(data.group(1)))["files"][index]
        open_rows = [row for row in rows if any(start <= row <= end for start, end, *_ in file["unreviewed"])]
        if file["lang"] == "en" and file["sourceReviewed"] and 0 < len(open_rows) < len(rows):
            return page.relative_to(preview).as_posix(), file, rows, open_rows
    raise AssertionError("no table in the preview has rows that wait for review and rows that do not")


async def test_rows_of_a_table(run):
    """Each row of a table is a block: only the rows that wait for review are marked, not the table, and a
    tick on a row marks that row's block."""
    path, file, rows, open_rows = table_with_open_and_reviewed_rows(run.preview)
    gitlab = GitLab(run.config)
    context = await run.context(gitlab, "ana")
    page = await run.open(context, path)
    shown = await page.evaluate(TABLE_ROWS)
    assert "rv-new" not in shown["table"].split(" "), "the table is marked as a whole"
    assert [row["line"] for row in shown["rows"]] == rows, f"rows {shown['rows']}, built {rows}"
    assert [row["line"] for row in shown["rows"] if row["open"]] == open_rows, shown["rows"]
    row = page.locator("article.doc table[class*='rv-rows-'] tr.rv-new").first
    await row.scroll_into_view_if_needed()
    await row.hover()
    await page.locator(".rv-gutter.is-shown button").nth(1).click()
    block = next(block for block in file["unreviewed"] if block[0] <= open_rows[0] <= block[1])
    key = "en " + file["file"].removeprefix("doc/")
    marked = lambda: marks_of(gitlab.description).get(key, {}).get("ana")  # noqa: E731
    assert await until(lambda: marked() == [block[2]]), f"marks {marks_of(gitlab.description)}"
    await page.wait_for_function(
        "() => document.querySelector('article.doc table[class*=\"rv-rows-\"] tr.rv-new').classList.contains('rv-done')"
    )
    await context.close()


def figure_waiting_for_review(preview):
    """A page of the preview with a figure that waits for review, whose legacy hash differs from its hash: its
    path, the review data of the page, the file and the block."""
    for page in sorted((preview / "en" / "manual-qb2").rglob("*.html")):
        data = REVIEW_DATA.search(page.read_text(encoding="utf-8"))
        if not data:
            continue
        data = json.loads(html.unescape(data.group(1)))
        for file in data["files"]:
            if file["lang"] != "en" or not file["sourceReviewed"]:
                continue
            for block in file["unreviewed"]:
                if len(block) > 3:  # noqa: PLR2004
                    return page.relative_to(preview).as_posix(), data, file, block
    raise AssertionError("no figure in the preview waits for review")


async def test_a_mark_of_a_legacy_hash(run):
    """A figure marked with the hash of its text with the alt text of its image shows as reviewed, and the
    undo takes that mark back."""
    path, data, file, block = figure_waiting_for_review(run.preview)
    key = "en " + file["file"].removeprefix("doc/")
    gitlab = GitLab(run.config)
    gitlab.description = with_marks(DESCRIPTION, {key: {"ana": [block[3]]}})
    context = await run.context(gitlab, "ana")
    page = await run.open(context, path)
    index = data["files"].index(file)
    figure = page.locator(", ".join(f"article.doc .rv-{index}-{line}" for line in range(block[0], block[1] + 1))).first
    assert "rv-done" in (await figure.get_attribute("class")).split(), "the figure marked by its legacy hash is open"
    await figure.scroll_into_view_if_needed()
    await figure.hover()
    approve = page.locator(".rv-gutter.is-shown button").nth(1)
    assert "is-approved" in (await approve.get_attribute("class")).split(), "the mark is not the reviewer's"
    await approve.click()
    marked = lambda: marks_of(gitlab.description).get(key, {}).get("ana", [])  # noqa: E731
    assert await until(lambda: not marked()), f"marks {marks_of(gitlab.description)}"
    await context.close()


# The blocks of the page that wait for review and are shown, one element per block in the order of the page,
# marked with data-test-next; their file and the line of the element, where a comment on it goes
SHOWN_OPEN_BLOCKS = """() => {
  const files = JSON.parse(document.querySelector('.review-data').dataset.review).files
  const seen = new Set()
  const found = []
  document.querySelectorAll('article.doc .rv-new, article.doc .rv-flag').forEach((element) => {
    const role = element.className.match(/(?:^|\\s)rv-(\\d+)-(\\d+)(?:\\s|$)/)
    if (!role || !element.getClientRects().length) return
    const source = files[Number(role[1])]
    const line = Number(role[2])
    const block = source.lang === 'en' && source.sourceReviewed && source.unreviewed.find((b) => b[0] <= line && line <= b[1])
    if (!block || seen.has(source.file + ' ' + block[2])) return
    seen.add(source.file + ' ' + block[2])
    element.dataset.testNext = String(found.length)
    found.push({ file: source.file, line: line })
  })
  return found
}"""

# The blocks Next block went to, as it marks them with rv-focus: how many, and the last
WATCH_FOCUS = """
window.testFocus = { count: 0, element: null }
new MutationObserver((records) => records.forEach((record) => {
  if (record.target.classList.contains('rv-focus') && !/\\brv-focus\\b/.test(record.oldValue || '')) {
    window.testFocus = { count: window.testFocus.count + 1, element: record.target }
  }
})).observe(document, { attributes: true, attributeFilter: ['class'], attributeOldValue: true, subtree: true })
"""
FOCUSED = "() => window.testFocus.element && window.testFocus.element.dataset.testNext"


def review_order(preview):
    """The pages of the English preview in the order an assignee of the merge request reviews them: the sections
    in the order of the manuals and their navigation, each with its pages in that order."""
    states = json.loads((preview / "en" / "review-states.json").read_text(encoding="utf-8"))
    groups = json.loads((preview / "review-groups.json").read_text(encoding="utf-8"))
    urls = list(states)

    def section(url):
        by_manual = groups.get(states[url]["file"].removeprefix("doc/"), {})
        group = by_manual.get(url.split("/")[0]) or by_manual.get("other")
        return group["key"] if group else "other"

    places = {}
    for index, url in enumerate(urls):
        places.setdefault(section(url), index)
    return states, sorted(urls, key=lambda url: (places[section(url)], urls.index(url)))


def own_thread(number, user, file, line, commit):
    return {
        "id": f"d{number}",
        "notes": [
            {
                "id": number,
                "type": "DiffNote",
                "body": "A remark.",
                "author": {"username": user, "name": user.title()},
                "position": {"new_path": file, "new_line": line, "head_sha": commit},
                "resolvable": True,
                "resolved": False,
                "system": False,
                "created_at": "2026-11-16T10:00:00Z",
            }
        ],
    }


async def press_next(page):
    count = await page.evaluate("() => window.testFocus.count")
    await page.keyboard.press("n")
    await page.wait_for_function(f"() => window.testFocus.count > {count}", timeout=15000)
    return page.url.split("/preview/", 1)[1], int(await page.evaluate(FOCUSED))


async def annotated(run, context, path):
    page = await run.open(context, path)
    await page.wait_for_function("() => document.readyState === 'complete'")
    blocks = await page.evaluate(SHOWN_OPEN_BLOCKS)
    await page.close()
    return blocks


async def test_next_block_as_assignee(run):
    """An assignee of the merge request reviews every section: Next block walks the shown blocks of a page in
    order, skips those the reviewer commented on, here or on the next page, but not those another commented
    on, and goes on to the next page to review; from a page with nothing to review it goes to the next page
    after it, not to the first of all."""
    states, order = review_order(run.preview)
    waiting = [url for url in order if states[url]["state"] == "open"]
    gitlab = GitLab(run.config)
    gitlab.assignees = ["ana"]
    context = await run.context(gitlab, "ana")
    for index, url in enumerate(waiting[1:-1], 1):
        if 4 <= states[url]["open"] <= 12:  # noqa: PLR2004
            here = await annotated(run, context, "en/" + url)
            following = await annotated(run, context, "en/" + waiting[index + 1])
            if len(here) >= 4 and len(following) >= 2:  # noqa: PLR2004
                break
    else:
        raise AssertionError("no page to review with 4 to 12 blocks shown, followed by one with 2 or more")
    after = waiting[index + 1]
    await context.close()

    commit = run.config["commit"]
    gitlab.discussions = [
        own_thread(1, "ana", here[1]["file"], here[1]["line"], commit),
        own_thread(2, "ben", here[2]["file"], here[2]["line"], commit),
        own_thread(3, "ana", following[0]["file"], following[0]["line"], commit),
    ]
    context = await run.context(gitlab, "ana")
    await context.add_init_script(WATCH_FOCUS)
    page = await run.open(context, "en/" + url)
    await page.wait_for_function("() => document.readyState === 'complete'")
    await page.evaluate(SHOWN_OPEN_BLOCKS)
    walked = [await press_next(page) for _ in range(len(here) - 1)]
    expected = [("en/" + url, number) for number in range(len(here)) if number != 1]
    assert walked == expected, f"walked {walked}, expected {expected}"

    await page.keyboard.press("n")
    await page.wait_for_url("**/" + after)
    await page.wait_for_function("() => window.testFocus.count > 0", timeout=15000)
    await page.evaluate(SHOWN_OPEN_BLOCKS)
    assert await page.evaluate(FOCUSED) == "1", (
        "the next page did not start at its first block without a comment by ana"
    )

    reviewed = next(
        (
            url
            for url in order[order.index(waiting[0]) + 1 :]
            if states[url]["state"] != "open"
            and any(states[u]["state"] == "open" for u in order[order.index(url) + 1 :])
        ),
        None,
    )
    assert reviewed, "no page without blocks to review comes before one with"
    target = next(url for url in order[order.index(reviewed) + 1 :] if states[url]["state"] == "open")
    page = await run.open(page, "en/" + reviewed)
    await page.wait_for_function("() => document.readyState === 'complete'")
    await page.keyboard.press("n")
    await page.wait_for_url("**/" + target)
    await context.close()


TESTS = [
    test_leave_right_after_tick,
    test_same_file_on_two_pages,
    test_writer_after_read,
    test_two_writers_between_read_and_write,
    test_failures_then_retry,
    test_shown_blocks_match_the_pages,
    test_marks_in_other_manuals,
    test_rows_of_a_table,
    test_a_mark_of_a_legacy_hash,
    test_next_block_as_assignee,
]


async def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("preview", type=Path, help="the --out directory of the build")
    parser.add_argument("--review-js", type=Path, default=LAYER / "js" / "review.js")
    parser.add_argument("--chromium", help="the Chromium executable, if not Playwright's own")
    parser.add_argument("-k", help="run only the tests whose name contains this")
    args = parser.parse_args()
    failed = 0
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path=args.chromium)
        for test in TESTS:
            if args.k and args.k not in test.__name__:
                continue
            run = Run(browser, args.preview.resolve(), args.review_js.resolve())
            started = time.monotonic()
            try:
                await test(run)
                assert not run.errors, f"errors in the page: {run.errors}"
                print(f"ok   {test.__name__} ({time.monotonic() - started:.1f} s)")
            except Exception as error:  # noqa: BLE001
                failed += 1
                print(f"FAIL {test.__name__}: {type(error).__name__}: {error}")
        await browser.close()
    print(f"{len(TESTS) - failed if not args.k else '-'} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
