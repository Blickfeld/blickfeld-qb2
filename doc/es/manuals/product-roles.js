'use strict'

// Removes the parts of a shared page that belong to other products than the manual's (page-app),
// so that they appear neither in the page nor in its table of contents or the search index.

const HIDDEN = {
  security: ['only-volume', 'only-traffic', 'only-qb2', 'only-basic', 'not-security'],
  volume: ['only-security', 'only-traffic', 'only-qb2', 'only-basic', 'not-volume'],
  qb2: ['only-security', 'only-volume', 'only-basic', 'not-qb2'],
  basic: ['only-security', 'only-volume', 'only-traffic', 'only-qb2', 'not-basic'],
}

function hiddenRoles (doc) {
  return HIDDEN[doc.getAttribute('page-app')] || []
}

function isHidden (roles, hidden) {
  return roles.some((role) => hidden.includes(role))
}

function removeBlocks (parent, hidden) {
  const blocks = parent.getBlocks()
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]
    if (Array.isArray(block)) {
      block.forEach((entry) => (Array.isArray(entry) ? entry : [entry]).forEach((item) => item && item.getBlocks && removeBlocks(item, hidden)))
    } else if (isHidden(block.getRoles(), hidden)) {
      blocks.splice(i, 1)
    } else if (block.getContext() === 'table') {
      removeRows(block, hidden)
      tableCells(block)
        .filter((cell) => cell.getStyle() === 'asciidoc')
        .forEach((cell) => removeBlocks(cell.getInnerDocument(), hidden))
    } else {
      removeBlocks(block, hidden)
    }
  }
}

// Captions are numbered while the page is parsed, before the blocks of other products are removed.
function renumberCaptions (doc) {
  for (const [context, label] of [['image', 'figure-caption'], ['table', 'table-caption']]) {
    const prefix = doc.getAttribute(label)
    if (!prefix) continue
    let numeral = 0
    for (const block of doc.findBy({ context, traverse_documents: true })) {
      if (!block.getCaption()) continue
      numeral++
      block.setNumeral(numeral)
      block.setCaption(`${prefix} ${numeral}. `)
    }
  }
}

// A body row whose first cell starts with a product role, as in [.not-basic]#text#, belongs to those products.
const ROW_ROLE = /^<span class="([^"]*)">/

function removeRows (table, hidden) {
  const body = table.getRows().getBody()
  for (let i = body.length - 1; i >= 0; i--) {
    const first = body[i][0]
    const match = first && first.getStyle() !== 'asciidoc' && ROW_ROLE.exec(first.getText().trim())
    if (match && isHidden(match[1].split(' '), hidden)) body.splice(i, 1)
  }
}

function tableCells (table) {
  const rows = table.getRows()
  return [...rows.getHead(), ...rows.getBody(), ...rows.getFoot()].flat()
}

const SPAN = /<span class="([^"]*)">|<span\b[^>]*>|<\/span>/g

function removeSpans (html, hidden) {
  let output = ''
  let copied = 0
  let start = -1
  let depth = 0
  for (const match of html.matchAll(SPAN)) {
    if (start >= 0) {
      if (match[0] === '</span>') depth--
      else depth++
      if (depth === 0) {
        copied = match.index + match[0].length
        start = -1
        if (/^[\s.,;:!?)]/.test(html.slice(copied))) output = output.replace(/ $/, '')
      }
    } else if (match[1] !== undefined && isHidden(match[1].split(' '), hidden)) {
      output += html.slice(copied, match.index)
      start = match.index
      depth = 1
    }
  }
  return output + html.slice(copied)
}

module.exports.register = function (registry) {
  registry.treeProcessor(function () {
    this.process(function (doc) {
      const hidden = hiddenRoles(doc)
      if (hidden.length) {
        removeBlocks(doc, hidden)
        renumberCaptions(doc)
      }
      return doc
    })
  })
  registry.postprocessor(function () {
    this.process(function (doc, output) {
      const hidden = hiddenRoles(doc)
      return hidden.length ? removeSpans(output, hidden) : output
    })
  })
}
