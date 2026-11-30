# The Qb-Series manuals

This directory is the documentation of the Qb-Series: one manual per product, written once and shown
per product.

| Directory | Component | What it is |
| --- | --- | --- |
| `base/` | `manual-base` | Every page. Not published itself. |
| `qbprotect/` | `manual-qbprotect` | The QbProtect manual: security. |
| `qbvolume/` | `manual-qbvolume` | The QbVolume manual: volume. |
| `qb2/` | `manual-qb2` | The Qb2 manual: traffic lanes, people counting, crowd management. |
| `qbbasic/` | `manual-qbbasic` | The QbBasic manual: the point cloud for your own software. |
| `start/` | `manuals` | The start page that lists the manuals. |

A manual consists of its navigation (`modules/ROOT/nav.adoc`), its start page
(`modules/ROOT/pages/index.adoc`), its product image and its `derive.yml`, which names `base` as the
source of every other page. `scripts/doc_i18n.py build` copies the pages of `base` into each manual
before Antora runs, so a page is written once and appears in every manual that lists it.
Navigation shared by all manuals (installation, connection, maintenance) is in
`base/modules/ROOT/partials/nav-*.adoc`.

## One page, several products

Each manual sets its application on the page body (`page-app` in its `antora.yml`): `security`,
`volume`, `qb2` or `basic`. A shared page marks the parts that belong to some products only with a
role on the block, a paragraph, list, table, admonition or section:

| Role | Shown in |
| --- | --- |
| `[.only-security]` | QbProtect |
| `[.only-volume]` | QbVolume |
| `[.only-traffic]`, `[.only-qb2]` | Qb2 (traffic lanes; people counting and crowd management) |
| `[.only-basic]` | QbBasic |
| `[.not-security]`, `[.not-volume]`, `[.not-qb2]`, `[.not-basic]` | every manual except that one |

Combine `not-` roles for "these products only": `[.not-volume.not-basic]`. Text without a role is
shown in every manual that lists the page, so it must be true for all of them.

The reader is in the manual of their product, so a page does not say which product or license has a
feature ("available on the QbProtect", "with a QbVolume license"). A feature that only some of the
manuals have goes under their roles instead; the feature matrix in `introduction` is the one place
that compares the products. A list right after a
list with a role needs a `//-` line between them, otherwise Asciidoctor joins the two.

What each product has: QbBasic delivers the point cloud only (no zones, processing, recording,
alignment, Flow, Push or ONVIF). QbProtect has security, exclusion and occupancy zones, the event
history, ONVIF and RTSP. QbVolume has volume, exclusion and occupancy zones. The Qb2 license includes
everything, and an admin can run it as one of the other products on the Maintenance page; its manual
covers what has no product of its own: traffic lane zones and people counting with the security
processing. One sensor runs one processing: security, volume or traffic.

Each manual's `derive.yml` excludes the base pages of other products, so they are neither built nor
searchable in it. A link from a shared page to such a page names the manual that has it
(`xref:manual-qbprotect:security:plan-site.adoc[]`); the build reports any other link into an
excluded page. The WebGUI help of a Qb2 looks up what its manual leaves out in the QbProtect and then
the QbVolume manual.

## WebGUI help

`doc/help-topics.yml` maps every WebGUI view to the page that documents it, and every definition list
entry with an anchor `[[help-<field>]]` documents the WebGUI field of that name. In a table, the anchor
goes into the first cell of the row, and the second cell is the help: `| [[help-<field>]]*Label* | What it does`. The build writes them
into `help.json` per manual and language; the WebGUI reads it on the device.

## API reference

`base/modules/protocol` holds the start page of the API reference by hand. The other pages are
generated from the protocol files of the firmware components and collected at the firmware build by
`scripts/doc_protocol.py`; the copy in this repository is a snapshot for previews.

## Keeping the manuals current

After every firmware release, `.claude/commands/doc-release.md` adapts the pages, the release
highlights and the translations, and opens a merge request. A person reviews it page by page, see
`doc/review/README.md`.
