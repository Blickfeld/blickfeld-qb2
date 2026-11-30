# Release highlights

One file per firmware release. `scripts/release_highlights.py fetch` creates it from the release
post on GitHub; the post's wording stays in `text`, `gallery` and `sections` as source material.

The documentation renders only what is written for it:

- per highlight: `title`, `application` (security, volume, traffic, basic or platform), `summary` in
  the documentation's voice, `see` (pages of the documentation to read next) and optionally `image`;
  a highlight that concerns only QbBasic, such as its boot time, gets `application: basic`, and a
  platform highlight that concerns only the products with zones, such as swarm, Flow, recording or
  motion detection, gets `qbbasic: false`;
- per release: `intro`, `breaking` (what to do before updating) and `fixes`. An entry of `breaking`
  or `fixes` is a sentence for every product, or `text` with `application` or `qbbasic: false` as
  for a highlight.

Every manual shows one product, and the pages hide what does not belong to it by role
(`[.only-security]`, `[.not-basic]` and so on). The renderer gives every highlight, fix and breaking
change the role of its manual (traffic highlights belong to the Qb2 manual, basic ones to the QbBasic manual), so a platform `summary` and its `see` pages must be true for every
product that sees them: link a platform highlight only to pages of every product, and an application
highlight only to its own pages and to shared ones. The intro of a release spans every application
and is not shown in the manuals.

After a release:

1. `python3 scripts/release_highlights.py fetch` adds the new release. With `--force` it also
   refreshes the post fields of the releases already there, such as a patch release added to a
   post, and keeps the highlights and everything written for the documentation.
2. Write the fields above, for example with an agent run per release: rewrite rather than copy,
   merge small items, move bug fixes to `fixes`, and link `see` only to existing pages.
3. `python3 scripts/release_highlights.py render doc/manuals/base` writes the "What's new" page: the
   latest three releases with their date, their highlights for the manual (each manual shows its own
   and the platform ones) or "Fixes and improvements", each linking its release post on GitHub (the
   list of releases while the post has no `url`), and the posts of the earlier releases. The manuals
   have no page per release: the release notes are on GitHub, so `intro`, `breaking`, `fixes` and
   `image` are not rendered, and the renderer removes any release page with its translations. It
   warns about every `see` target that is not a page.
