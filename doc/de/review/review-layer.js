'use strict'

// Marks the blocks of a page with the source line they come from, for the review layer of the preview
// (see README.md). Every block gets the role rv-<file>-<line>, where <file> indexes the files listed in
// the review data appended to the page, and an unreviewed one also rv-new, or rv-flag when the check
// before the review found something in it. A list or a table whose items or rows are blocks of their own
// also gets the source lines of these. Wraps product-roles.js so that it can tell the blocks that
// product hides from the ones that only have no output of their own.

const fs = require('fs')
const path = require('path')
const productRoles = require('../manuals/product-roles.js')

const SKIPPED = ['document', 'preamble']
const sourcesByFile = new Map()

function sources (doc) {
  const file = doc.getAttribute('review-sources')
  if (!file) return undefined
  if (!sourcesByFile.has(file)) sourcesByFile.set(file, JSON.parse(fs.readFileSync(file, 'utf8')))
  return sourcesByFile.get(file)
}

// The file below the start path that an include directive of the file `key` names, as Antora resolves it
function includedFile (start, key, target) {
  const own = key.slice(start.length + 1)
  const family = target.match(/^(?:.*:)?([\w-]+)\$(.*)$/)
  if (!family) return path.posix.join(path.posix.dirname(own), target)
  const coordinates = target.slice(0, target.indexOf('$')).split(':')
  const module = coordinates.length > 1 ? coordinates[coordinates.length - 2] : own.split('/')[1]
  return `modules/${module}/${family[1]}s/${family[2]}`
}

// A block whose content starts with an include, such as a listing of an example file, is located in the
// included file before its first line. It belongs to the line before the include directive, the delimiter
// of the block: of the files of the page, the first one with such an include not taken by an earlier block
const includedBlocks = new WeakMap()
const pageIncludes = new WeakMap()

function locateInclude (doc, block, start, included) {
  if (includedBlocks.has(block)) return includedBlocks.get(block)
  const all = sources(doc)
  if (!pageIncludes.has(doc)) {
    const files = new Set()
    doc.findBy((candidate) => !SKIPPED.includes(candidate.getContext())).forEach((candidate) => {
      const location = candidate.getSourceLocation()
      const key = location && path.posix.join(start, String(location.getFile()))
      if (all[key]) files.add(key)
    })
    pageIncludes.set(doc, { files, taken: new Set() })
  }
  const { files, taken } = pageIncludes.get(doc)
  let found
  for (const key of files) {
    const include = (all[key].includes || []).find(([line, target]) =>
      !taken.has(`${key}:${line}`) && includedFile(start, key, target) === included)
    if (include) {
      taken.add(`${key}:${include[0]}`)
      found = { key, source: all[key], line: include[0] - 1 }
      break
    }
  }
  includedBlocks.set(block, found)
  return found
}

function locate (doc, block) {
  const location = block.getSourceLocation()
  const start = doc.getAttribute('page-origin-start-path')
  if (!location || !start) return undefined
  const key = path.posix.join(start, String(location.getFile()))
  const source = sources(doc)[key]
  const written = location.getLineNumber()
  if (!source || written < 1) return locateInclude(doc, block, start, String(location.getFile()))
  return { key, source, line: written - source.inserted.filter((number) => number < written).length }
}

function lines (doc) {
  const found = new Map()
  doc.findBy((block) => !SKIPPED.includes(block.getContext())).forEach((block) => {
    const located = locate(doc, block)
    if (!located) return
    if (!found.has(located.key)) found.set(located.key, new Set())
    found.get(located.key).add(located.line)
  })
  return found
}

function escape (text) {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function within (blocks, line) {
  return blocks.find(([start, end]) => start <= line && line <= end)
}

// The source lines of the items of a list, which the HTML has no roles for, so that the review layer
// can tell them apart where blank lines make each item a block of its own
function itemLines (doc, block, key) {
  const context = block.getContext()
  if (!['ulist', 'olist', 'colist', 'dlist'].includes(context)) return []
  const items = context === 'dlist' ? block.getItems().map(([terms]) => terms[0]) : block.getItems()
  return items.map((item) => {
    const located = item && locate(doc, item)
    return located && located.key === key ? located.line : 0
  })
}

// The source lines of the rows of a table, by their first cell, in the order of the HTML: head, body,
// foot. Runs after product-roles.js, so that the rows it removed are not among them.
function rowLines (doc, block, key) {
  if (block.getContext() !== 'table') return []
  const rows = block.getRows()
  return [...rows.getHead(), ...rows.getBody(), ...rows.getFoot()].map((row) => {
    const located = row[0] && locate(doc, row[0])
    return located && located.key === key ? located.line : 0
  })
}

function reviewData (doc, before, after) {
  const files = []
  const index = new Map()
  doc.findBy((block) => !SKIPPED.includes(block.getContext())).forEach((block) => {
    const located = locate(doc, block)
    if (!located) return
    if (!index.has(located.key)) {
      index.set(located.key, files.length)
      files.push(located)
    }
    block.addRole(`rv-${index.get(located.key)}-${located.line}`)
    const open = within(located.source.unreviewed, located.line)
    if (open) block.addRole(located.source.flags[open[2]] ? 'rv-flag' : 'rv-new')
    const items = itemLines(doc, block, located.key)
    if (items.length > 1) block.addRole(`rv-items-${items.join('_')}`)
    const rows = rowLines(doc, block, located.key)
    if (rows.length > 1) block.addRole(`rv-rows-${rows.join('_')}`)
  })
  const page = path.posix.join(
    doc.getAttribute('page-origin-start-path'), 'modules', doc.getAttribute('page-module'), 'pages', doc.getAttribute('page-relative-src-path')
  )
  return files.map(({ key, source }) => {
    const all = before.get(key) || new Set()
    const shown = after.get(key) || new Set()
    const hidden = [...all].filter((line) => !shown.has(line))
    return {
      lang: source.lang,
      file: source.file,
      // The page's own blocks unless its manual hides them; of an included file only those shown here
      unreviewed: source.unreviewed.filter(([start, end]) => {
        const own = (line) => start <= line && line <= end
        if (key !== page) return [...shown].some(own)
        return !hidden.some(own) || [...shown].some(own)
      }),
      flags: source.flags,
      sourceReviewed: source.source_reviewed,
      history: source.history,
    }
  })
}

module.exports.register = function (registry) {
  const before = new WeakMap()
  registry.treeProcessor(function () {
    this.process(function (doc) {
      if (sources(doc)) before.set(doc, lines(doc))
      return doc
    })
  })
  productRoles.register(registry)
  registry.treeProcessor(function () {
    this.process(function (doc) {
      if (!before.has(doc)) return doc
      const files = reviewData(doc, before.get(doc), lines(doc))
      doc.getBlocks().push(this.createBlock(doc, 'pass', `<div class="review-data" hidden data-review="${escape(JSON.stringify({ files }))}"></div>`))
      return doc
    })
  })
}
