'use strict'

module.exports = ({ data: { root } }) => {
  const current = root.site.keys.lang
  return (root.site.keys.languages || '')
    .split(',')
    .filter(Boolean)
    .map((entry) => {
      const [code, name] = entry.split(':')
      return { code, name, current: code === current }
    })
}
