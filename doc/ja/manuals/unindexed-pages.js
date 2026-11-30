'use strict'

// Leaves the pages listed in the attribute unindexed-pages of their component descriptor out of the
// search: it sets noindex, which the lunr extension reads, after the pages are converted.

module.exports.register = function () {
  this.on('documentsConverted', ({ contentCatalog }) => {
    for (const page of contentCatalog.getPages((candidate) => candidate.out && candidate.asciidoc)) {
      const attributes = page.asciidoc.attributes
      const unindexed = attributes['unindexed-pages']
      if (unindexed && unindexed.split(',').includes(`${page.src.module}/${page.src.relative}`)) {
        attributes.noindex = ''
      }
    }
  })
}
