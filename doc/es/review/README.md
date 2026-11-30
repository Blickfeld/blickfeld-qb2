# Reviewing the manuals

Every page of the manuals is written or translated with AI, and stays marked as such until a person
has read it: an English page shows "This page was written with the help of AI and has not been
reviewed yet", a translation "This page was translated automatically and has not been reviewed yet".

The review is recorded per block, the runs of lines between blank lines (a delimited block, such as
an admonition, counts as one): `doc/review/<lang>.yml` holds, for each file of a language,
the hashes of the blocks a person read, and who recorded the last of them and when. A table has a
block per row, its title and attributes going with its first row; a table whose rows cannot be told
apart safely, such as one with a cell spanning rows or a comment between its rows, stays one block. A
review recorded for a table as one block covers each of its rows as long as that row is unchanged. A
page is reviewed once every block of it is. A changed block waits for review again, the rest of the
page stays reviewed, so after a correction only the corrected blocks are read again. The attribute
lists of images, their alt text and size, which the page does not show, leave a block unchanged: a
retaken screenshot keeps the review of its figure, while a changed caption or another image file
reopens it. A review recorded or marked for the text of a block with the attributes of its images
counts as well. A translation a person wrote, stamped `origin: human` in its manifest, counts as
reviewed.

The pipeline holds a merge to that: `test doc review` fails while an English page waits for review,
`test doc translations` while a translation is missing or stale. A current translation made with AI
may wait for review, as its page says.

## Review in the preview

The preview of a merge request (`build doc`, deployed by `deploy doc`) carries a review layer that
works on the merge request of its branch, as the reviewer, after **Log in with GitLab**:

- The blocks that wait for review are marked yellow, red where the check before the review (below)
  found something, with its note under the block, and green once a review marks them as reviewed.
- **Comment**: select text, or click the **+** that appears left of the block under the pointer; the
  same works for an entry of the navigation, with the **+** at its right. **Comment on page** and
  **Comment on navigation** take comments on the page or the navigation as a whole. A comment is a
  draft note of the reviewer's pending GitLab review, on the line of the source file it is about, or
  on the file, in the version of the merge request the preview was built from; GitLab keeps it on that
  line as the branch moves on.
- The open threads of the merge request on the page's files are shown under their block, a thread on
  a section under its heading, and those on the page or the navigation at the top of the page; in a
  preview of another commit than the thread's, the block is found by the text the comment quotes.
  **Show** > **Resolved threads** adds the resolved ones. They refresh every 30 seconds. **Reply** adds a
  draft reply to the pending review, **Resolve** and **Reopen** act at once, and the pending notes can
  be edited and deleted.
- **✓**, next to the **+** of a block that waits for review, marks that block as reviewed with one
  click, and a second click takes it back, for an entry of the navigation the block of its navigation
  file; **Mark page as reviewed** marks every block of the page in
  its language that waits for review, as you saw it. The blocks the manual hides for its product are
  not among them; they are reviewed in their own manual. Neither is English shown in place of a
  stale or missing translation; it is reviewed in the English preview. The marks go at once into the
  checklist of the merge request description (below), per reviewer, where the line of a file in each
  manual counts the reviewed blocks that manual shows and is ticked once all are. Until GitLab holds them they are kept in the browser
  and saved from any page of the preview; the header of the panel says whether they are saved.
- The review state comes from the branch as it is now, not from the build of the preview: a block
  recorded in `doc/review/<lang>.yml` shows as reviewed, and a page whose blocks are all recorded
  loses its notice, before the pipeline of the record has deployed a new preview. The panel says
  when the branch is ahead of the preview.
- The navigation marks each page: ✓ reviewed, a light ✓ marked as reviewed in a review that is not
  recorded yet, a yellow dot waiting for review, a grey ring waiting for its English page, and the
  number of open threads.
- **Next block** (key N), in the panel on every page, goes to the next block shown on the page that
  waits for you, and after the last one to the first such block of the next page that waits, through
  the sections assigned to you in the order of the manuals and their navigation. While the navigation of a
  manual waits, its pages say so in the panel, naming its files, with **Show**, which expands and
  outlines the whole navigation, and **Mark navigation as reviewed**. The start page of the manual is
  among the pages that wait while its navigation does: there Next block goes on from the blocks of the
  page to the navigation, shows it and points at that row of the panel. An assignee of the
  merge request, and a reviewer without a section, goes through every section with pages that wait,
  their own first. The panel says how many blocks wait for you, navigation included, a block that
  several pages show once. A block you commented on, in an open
  thread or a pending note, no longer waits for you, though it stays unreviewed until it is marked; once
  the thread is resolved, it waits for you again. The
  assignees of the merge request also see **Sections to assign**: the sections with pages that wait for
  review and nobody assigned.
- **Sections** are the top-level entries of a manual's navigation, such as *Plan the installation* or
  *Install the sensor*, in one manual and language: *QbProtect > Install the sensor* and *Qb2 > Install
  the sensor* are two sections. A page that several manuals share is in the section of each, with the
  blocks that manual shows; a block reviewed in one manual counts in all of them. A file outside the
  navigation, such as a release page or a partial, belongs in each manual to the section of the first
  page that links to it or includes it. The checklist is grouped
  by sections, and names the assignees in the heading of each, which notifies them. The panel shows
  who a page's section is assigned to, and assigns it to you or to a member of the project; the
  navigation shows the assignees next to the entry of a section and marks the pages of your sections
  with a bar.
- **Show** > **English original**, on a translation, shows the English original under each block or
  section, and **Show** > **Review marks** turns the marks off.
- **Show** > **Changes since a review or against main** shows, under each block that waits for review,
  what changed in its source since a review or against the target branch: deletions struck through,
  insertions highlighted. The blocks removed since
  then are listed under the title, and a block or page that is new is marked as such. The baseline is
  chosen below the switch: the latest review of the page by the reader or by another reviewer, with
  the text of the preview it was made in, or the target branch of the merge request (`main`), with the
  text at its merge base, so that the changes of the branch show the way GitLab's diff does. The
  reader's own review comes first, the target branch when the reader has none. The preview only knows
  the reviews recorded before its build, so a later one counts from the review before; a page that
  nobody has reviewed and that the branch does not change has no switch. The build finds the earlier
  text of a block by its similarity, so a block rewritten beyond recognition shows as new.
- **Submit review** publishes the pending comments, like **Submit review** in GitLab, where they are
  listed as well, and records the reviewer's marks: it adds them to `doc/review/<lang>.yml` in one
  commit to the branch by the reviewer, so that the next build of the preview drops the notice of
  every page whose blocks are then all reviewed.

English comes first: a translation can be marked as reviewed only once every block of its English
page is reviewed and recorded, so that it is checked against an English text that stays. Until then
the preview takes comments on it but offers no **✓** or **Mark page reviewed**, leaves it out of
**Next**, and the checklist only counts it.

The manual job `doc review apply` records the rest, for the approvers of the merge request: the
marks of reviewers who did not submit them, every block of a file whose line was ticked by hand
without marks, and the marks of the notes that earlier versions of the preview posted. It
records the English pages first and skips a translation whose English page is still not reviewed.

The login keeps its token in the tab only (session storage), for the GitLab scope `api`. The previews of
this project have an origin of their own, `blickfeld-blickfeld-qb2-doc.sites.muc.blickfeld.com`, which
no other project's pages share; the previews of all its branches do share it. Close the tab when you are
done.

### Setting the login up

1. Create a GitLab application (group or user settings, Applications): any name, redirect URI
   `https://blickfeld-blickfeld-qb2-doc.sites.muc.blickfeld.com/review-login.html`, **not**
   confidential, scope `api`.
2. Put its application ID into the CI/CD variable `DOC_REVIEW_CLIENT_ID` of this project. It is not
   a secret: the browser sends it.

`deploy doc` places `review-login.html` at the redirect URI, from the default branch, or from any
branch while it is missing there. Without the variable the preview shows the marks but takes no review.

A preview served from somewhere else, such as a development workspace forwarded by Coder, logs in
through the same page: it opens `review-login.html` on the project's preview host with `?start`, which
runs the login there and hands the token back in the fragment of the preview's address. The page
returns tokens only to its own origin and to `*.coder.muc.blickfeld.com`, so GitLab needs no
redirect URI per workspace. `deploy doc` also replaces the page when a branch brings a newer
`review-login-version`.

## The checklist in the merge request

Every merge request that changes the manuals carries a checklist in its description, between the
`doc-review` markers: per language and section, one line per file that the merge request changes and
that waits for review, with the number of blocks to read and a link to the preview. The
`doc review checklist` job keeps it current, with the marks of the preview in a hidden
`doc-review-marks` marker and the assignees of the sections in `doc-review-assignments`. Ticking a line by hand stands for every block of the file that its manual shows, which is how
navigations and partials that have no page of their own are reviewed. Editing the description, as
the preview does for the marks, needs the Developer role in this project.

## Review rounds

A merge request reviews the pages it changes. What waits for review beyond that, for example the
translations of pages whose English was reviewed and merged, is reviewed in a review round: the manual
job `doc review round` of a pipeline on the default branch creates the branch `review/<date>` from it
and a merge request back into it, labelled `doc-review`. Its checklist lists every file that waits for
review, not only those it changes, and its preview works as the one of any merge request. Comments on
files the round has not changed are threads of the merge request that link to their line. Fixes and the
records of the review are committed to the branch; merge the merge request when the round is done, and
start the next round the same way. The job needs `DOC_REVIEW_TOKEN`, as the other review jobs.

## Squash merges

Merge requests into `main` are squash-merged, so `main` keeps neither the commits that recorded the
reviews nor the commits of the previews they were made in. The records hold the hashes of the blocks as
they are, so what is reviewed stays reviewed. For **Changes since a review**, a commit that adds blocks
to `doc/review/<lang>.yml` without being a record of the review, such as a squash merge, counts as a
review at that commit for each record whose reviewer or date it sets, by that reviewer and on that date:
on `main` the baseline of a page is its text as merged. A commit that only adds hashes to a record and
keeps its reviewer and date is not a review.

## The check before the review

A page can be checked before a person reads it, a translation against its English source and English
against the code of the product, with the Claude command `/doc-review-precheck <lang> [paths]`. It
posts what it finds as discussions of the merge request, on the line of the block, which the
preview shows under the block like every thread. Without a merge request it writes them to
`doc/review/flags/<lang>.yml`, which the preview shows as notes under the blocks until they are
reviewed or changed.

## Commands

    python3 scripts/doc_review.py status                       # files waiting for review, per language
    python3 scripts/doc_review.py checklist --base origin/main # the checklist of this branch
    python3 scripts/doc_review.py checklist --all              # every file that waits for review
    python3 scripts/doc_review.py sync --mr <iid>              # write it into the merge request
    python3 scripts/doc_review.py apply --mr <iid> --commit    # record the reviewed blocks
    python3 scripts/doc_review.py round --target main          # open a review round
    python3 scripts/doc_review.py blocks --lang de <files>     # the blocks waiting for review, as JSON
    python3 scripts/doc_i18n.py build --review --out public    # a preview with the review layer, against origin/main
    node --test doc/review/tests/*.test.js                     # the merging of the marks, the rows of tables
    python3 -m pytest doc/review/tests/test_checklist.py      # the same checklist lines as doc_review.py
    python3 -m pytest doc/review/tests/test_blocks.py         # the blocks of a file, a table's per row
    python3 doc/review/tests/browser_test.py <preview>         # their saving, in a preview, see the file

On a workstation the commands reach GitLab through `glab`. In CI they use the variable
`DOC_REVIEW_TOKEN`, a project access token with `api` scope and the Developer role, which also pushes
the commit of `apply`.
