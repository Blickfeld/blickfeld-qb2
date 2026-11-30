'use strict'

// The roles review-layer.js gives a table whose rows are blocks of their own and a listing of an included file,
// with the Asciidoctor of Antora: node --test doc/review/tests/*.test.js, with NODE_PATH at the node_modules of
// Antora. Skipped without it.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const layer = require('../review-layer.js')

function asciidoctor () {
  try {
    const loader = path.dirname(require.resolve('@antora/asciidoc-loader'))
    return require(require.resolve('@asciidoctor/core', { paths: [loader] }))()
  } catch (error) {
    return undefined
  }
}

const Asciidoctor = asciidoctor()
const PAGE = `= Page

[cols="1,2"]
|===
| Port | Used for

| TCP 443
| HTTPS.

| [.only-security]#TCP 554#
| RTSP.

| TCP 80
| HTTP.
|===
`
const FILE = 'doc/manuals/base/modules/x/pages/page.adoc'

function render (app, unreviewed) {
  const sources = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'review-layer-')), 'sources.json')
  fs.writeFileSync(sources, JSON.stringify({
    [FILE]: { lang: 'en', file: FILE, inserted: [], unreviewed, flags: {}, source_reviewed: true, history: {} },
  }))
  const registry = Asciidoctor.Extensions.create()
  layer.register(registry)
  const html = Asciidoctor.convert(PAGE, {
    safe: 'safe',
    sourcemap: true,
    extension_registry: registry,
    attributes: {
      docfile: 'modules/x/pages/page.adoc',
      'page-origin-start-path': 'doc/manuals/base',
      'page-module': 'x',
      'page-relative-src-path': 'page.adoc',
      'page-app': app,
      'review-sources': sources,
    },
  })
  const data = html.match(/data-review="([^"]*)"/)[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  return { table: html.match(/<table class="([^"]*)"/)[1].split(' '), files: JSON.parse(data).files }
}

const OPEN = [[10, 11, 'rtsp'], [13, 14, 'http']]

test('a table reports the source line of each of its rows', { skip: !Asciidoctor && 'needs the Asciidoctor of Antora' }, () => {
  const { table, files } = render('security', OPEN)
  assert.ok(table.includes('rv-0-4'))
  assert.ok(table.includes('rv-rows-5_7_10_13'))
  assert.deepEqual(files[0].unreviewed, OPEN)
})

test('a row the product roles remove is neither among the rows nor waiting on the page', { skip: !Asciidoctor && 'needs the Asciidoctor of Antora' }, () => {
  const { table, files } = render('qb2', OPEN)
  assert.ok(table.includes('rv-rows-5_7_13'))
  assert.deepEqual(files[0].unreviewed, [[13, 14, 'http']])
})

const LISTING_PAGE = `= Page

Run the example:

[source,python]
.example.py
----
include::example$example.py[]
----

Output:

----
include::example$example.out[]
----
`

// Includes as Antora resolves them: the file below the start path of the component
function antoraIncludes (registry) {
  registry.includeProcessor(function () {
    this.process(function (doc, reader, target, attributes) {
      const name = target.slice(target.indexOf('$') + 1)
      reader.pushInclude(`print('${name}')`, `modules/x/examples/${name}`, name, 1, attributes)
    })
  })
}

test('a listing that starts with an include belongs to its own lines', { skip: !Asciidoctor && 'needs the Asciidoctor of Antora' }, () => {
  const sources = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'review-layer-')), 'sources.json')
  const includes = [[8, 'example$example.py'], [14, 'example$example.out']]
  fs.writeFileSync(sources, JSON.stringify({
    [FILE]: { lang: 'en', file: FILE, inserted: [], includes, unreviewed: [[5, 9, 'py'], [13, 15, 'out']], flags: {}, source_reviewed: true, history: {} },
  }))
  const registry = Asciidoctor.Extensions.create()
  antoraIncludes(registry)
  layer.register(registry)
  const html = Asciidoctor.convert(LISTING_PAGE, {
    safe: 'safe',
    sourcemap: true,
    extension_registry: registry,
    attributes: {
      docfile: 'modules/x/pages/page.adoc',
      'page-origin-start-path': 'doc/manuals/base',
      'page-module': 'x',
      'page-relative-src-path': 'page.adoc',
      'page-app': 'security',
      'review-sources': sources,
    },
  })
  const listings = [...html.matchAll(/<div class="(listingblock[^"]*)"/g)].map((match) => match[1].split(' '))
  assert.deepEqual(listings.map((roles) => roles.filter((role) => /^rv-\d/.test(role))), [['rv-0-7'], ['rv-0-13']])
  assert.ok(listings.every((roles) => roles.includes('rv-new')))
})
