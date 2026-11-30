;(function () {
  'use strict'

  // The review layer of a preview, see doc/review/README.md. It works on the merge request of the branch:
  // comments are draft notes of the reviewer's pending GitLab review, placed on the line of the source
  // file they are about, and the threads of the merge request are shown next to the blocks they belong to.

  // The marks of the reviewers in the checklist of the merge request description: by file key and
  // reviewer, the hashes of the blocks marked as reviewed

  var MARKS = /<!-- doc-review-marks (\{[\s\S]*?\}) -->/
  var CHECKLIST_START = '<!-- doc-review:start -->'
  var CHECKLIST_END = '<!-- doc-review:end -->'
  var WRITE_ATTEMPTS = 4
  var CONFIRM_PAUSE = 400

  function marksOf (description) {
    var match = (description || '').match(MARKS)
    try {
      return match ? JSON.parse(match[1]) : {}
    } catch (error) {
      return {}
    }
  }

  function escapeRegExp (text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  // The blocks of a file that a manual shows, from the review-shown.json of the preview, which
  // `doc_review.py` writes as `shown_by_manual`; undefined where it does not list them
  function shownIn (shown, key, component) {
    var byComponents = (shown || {})[key] || {}
    var found
    Object.keys(byComponents).forEach(function (components) {
      if (components.split(' ').indexOf(component) >= 0) found = byComponents[components].split(' ')
    })
    return found
  }

  // The description with the marks, and the lines of the changed files, one per manual, telling how many
  // of the blocks that manual shows are reviewed, ticked once all are, as `doc_review.py` writes them.
  // Without `shown` for a file, its line outside the manuals counts every mark, and those of the manuals
  // stay as they are. A mark of a block's legacy hash, from `legacy` by its hash, counts for the block
  function withMarks (description, current, keys, shown, legacy) {
    var hashOf = {}
    Object.keys(legacy || {}).forEach(function (hash) { hashOf[legacy[hash]] = hash })
    var marker = '<!-- doc-review-marks ' + JSON.stringify(current).replace(/--/g, '-\\u002d') + ' -->'
    if (MARKS.test(description)) {
      description = description.replace(MARKS, function () { return marker })
    } else if (description.indexOf(CHECKLIST_START) >= 0) {
      description = description.replace(CHECKLIST_START, function () { return CHECKLIST_START + '\n' + marker })
    } else {
      description = description.replace(/\s*$/, '') + '\n\n' + CHECKLIST_START + '\n' + marker + '\n' + CHECKLIST_END + '\n'
    }
    keys.forEach(function (key) {
      var space = key.indexOf(' ')
      var line = new RegExp('^- \\[[ xX]\\] (.*?) · (?:\\d+ of )?(\\d+) blocks(?: reviewed)? (<!-- review ' +
        escapeRegExp(key.slice(0, space)) + ' ' + escapeRegExp(key.slice(space + 1)) + '(?: (\\S+))? -->)[ \\t]*$', 'gm')
      var reviewed = {}
      Object.keys(current[key] || {}).forEach(function (user) {
        current[key][user].forEach(function (hash) { reviewed[hashOf[hash] || hash] = true })
      })
      description = description.replace(line, function (all, head, total, comment, component) {
        var blocks = Number(total)
        var own = shownIn(shown, key, component || '')
        if (!own && component) return all
        var count = Math.min(own ? own.filter(function (hash) { return reviewed[hash] }).length : Object.keys(reviewed).length, blocks)
        return '- [' + (count && count >= blocks ? 'x' : ' ') + '] ' + head + ' · ' +
          (count ? count + ' of ' + blocks + ' blocks reviewed' : blocks + ' blocks') + ' ' + comment
      })
    })
    return description
  }

  function copyOf (value) {
    return JSON.parse(JSON.stringify(value))
  }

  // A reviewer's changes to the marks are queued by file key and block hash: marked (on) or taken back,
  // when, and once GitLab holds the change, since when (saved)
  function withChange (queue, key, hash, on, at) {
    var copy = copyOf(queue)
    copy[key] = copy[key] || {}
    copy[key][hash] = { on: on, at: at }
    return copy
  }

  // The changes of a queue, by file key and hash: true to mark, false to take back
  function changesOf (queue) {
    var changes = {}
    Object.keys(queue).forEach(function (key) {
      Object.keys(queue[key]).forEach(function (hash) {
        changes[key] = changes[key] || {}
        changes[key][hash] = queue[key][hash].on
      })
    })
    return changes
  }

  function unsavedCount (queue) {
    return Object.keys(queue).reduce(function (sum, key) {
      return sum + Object.keys(queue[key]).filter(function (hash) { return !queue[key][hash].saved }).length
    }, 0)
  }

  // The marks with a reviewer's changes applied to them; the marks of the others stay as they are
  function withChanges (current, user, changes) {
    var copy = copyOf(current)
    Object.keys(changes).forEach(function (key) {
      var byUser = copy[key] || {}
      var list = byUser[user] || []
      Object.keys(changes[key]).forEach(function (hash) {
        if (changes[key][hash] && list.indexOf(hash) < 0) list.push(hash)
        if (!changes[key][hash]) list = list.filter(function (other) { return other !== hash })
      })
      if (list.length) byUser[user] = list
      else delete byUser[user]
      if (Object.keys(byUser).length) copy[key] = byUser
      else delete copy[key]
    })
    return copy
  }

  function holdsChanges (current, user, changes) {
    return Object.keys(changes).every(function (key) {
      var list = (current[key] || {})[user] || []
      return Object.keys(changes[key]).every(function (hash) { return changes[key][hash] === list.indexOf(hash) >= 0 })
    })
  }

  // The queue with the changes of `sent` saved at `at`, those that have not been changed again since
  function withSaved (queue, sent, at) {
    var copy = copyOf(queue)
    Object.keys(sent).forEach(function (key) {
      Object.keys(sent[key]).forEach(function (hash) {
        var entry = (copy[key] || {})[hash]
        if (entry && entry.on === sent[key][hash].on && entry.at === sent[key][hash].at) entry.saved = entry.saved || at
      })
    })
    return copy
  }

  // The queue with the saved changes that the marks no longer hold waiting to be saved again
  function withReopened (queue, current, user) {
    var copy = copyOf(queue)
    Object.keys(copy).forEach(function (key) {
      var list = (current[key] || {})[user] || []
      Object.keys(copy[key]).forEach(function (hash) {
        var entry = copy[key][hash]
        if (entry.saved && entry.on !== list.indexOf(hash) >= 0) delete entry.saved
      })
    })
    return copy
  }

  // The queue without the changes saved longer than `watch` ago
  function withoutExpired (queue, now, watch) {
    var copy = copyOf(queue)
    Object.keys(copy).forEach(function (key) {
      Object.keys(copy[key]).forEach(function (hash) {
        if (copy[key][hash].saved && now - copy[key][hash].saved > watch) delete copy[key][hash]
      })
      if (!Object.keys(copy[key]).length) delete copy[key]
    })
    return copy
  }

  // Writes a change into the description as GitLab holds it, and reads the description again, after a
  // pause, until it holds the change: what another writer put in between is kept and the change written
  // again, up to WRITE_ATTEMPTS times with a growing pause. Resolves with the merge request read last.
  // `io` reads the merge request, writes a description and pauses
  function guardedWrite (io, change, held) {
    function attempt (number) {
      return io.read().then(function (request) {
        var description = request.description || ''
        if (held(description)) return request
        if (number > WRITE_ATTEMPTS) throw new Error('The description of the merge request changed each time it was written.')
        return io.write(change(description)).then(function () {
          return io.pause(CONFIRM_PAUSE * number)
        }).then(function () {
          return attempt(number + 1)
        })
      })
    }
    return attempt(1)
  }

  // The hashes a mark or a record of an open block may hold: its own, and its legacy hash, from the build
  // or from `legacy` by its hash, which older marks and records hold
  function hashesOf (open, legacy) {
    var older = open.legacy || (legacy || {})[open.hash]
    return older && older !== open.hash ? [open.hash, older] : [open.hash]
  }

  // In Node, for the tests in doc/review/tests, the file only exports the functions above
  if (typeof document === 'undefined') {
    module.exports = {
      marksOf: marksOf,
      withMarks: withMarks,
      withChange: withChange,
      changesOf: changesOf,
      unsavedCount: unsavedCount,
      withChanges: withChanges,
      holdsChanges: holdsChanges,
      withSaved: withSaved,
      withReopened: withReopened,
      withoutExpired: withoutExpired,
      guardedWrite: guardedWrite,
      hashesOf: hashesOf,
    }
    return
  }

  var script = document.getElementById('review-config')
  var config = JSON.parse(script.textContent)
  var lang = script.dataset.lang
  var siteRoot = script.dataset.siteRoot
  var page = { url: location.href.split('#')[0], title: script.dataset.title || document.title, path: script.dataset.pageUrl }
  var article = document.querySelector('article.doc')
  var dataElement = document.querySelector('.review-data')
  var files = dataElement ? JSON.parse(dataElement.dataset.review).files : []
  var component = page.path.split('/')[1]
  var pageFile = files.find(function (file) { return /\/pages\//.test(file.file) }) || files[0]
  var navigation = {}
  var states = {}
  var statesLoaded = false
  var LINE_ROLE = /(?:^|\s)rv-(\d+)-(\d+)(?:\s|$)/
  var MARKER = /<!-- doc-review (\{[\s\S]*?\}) -->/
  var REFRESH = 30000
  var prefsKey = 'doc-review:prefs'
  var tokenKey = 'doc-review-token'
  if (location.hash.indexOf('#doc-review-token=') === 0) {
    sessionStorage.setItem(tokenKey, decodeURIComponent(location.hash.slice('#doc-review-token='.length)))
    history.replaceState(null, '', location.pathname + location.search)
  }
  var stateKey = 'doc-review:state'
  var loadedAt = 0

  function loadPrefs () {
    try {
      return JSON.parse(localStorage.getItem(prefsKey)) || { open: true, highlight: true }
    } catch (error) {
      return { open: true, highlight: true }
    }
  }

  var prefs = loadPrefs()

  function savePrefs () {
    localStorage.setItem(prefsKey, JSON.stringify(prefs))
  }

  // The merge request, as far as it is loaded

  var review = {
    user: undefined,
    request: undefined,
    webUrl: undefined,
    version: undefined,
    diff: {},
    records: {},
    notice: undefined,
    description: '',
    discussions: [],
    drafts: [],
    assignees: [],
    error: undefined,
  }

  // Where an element of the page comes from

  function sourceOf (element) {
    for (var node = element; node && node !== article; node = node.parentElement) {
      var match = node.className && typeof node.className === 'string' && node.className.match(LINE_ROLE)
      if (match) return { element: node, file: files[Number(match[1])], line: Number(match[2]) }
    }
    return undefined
  }

  function blocks () {
    return Array.prototype.filter.call(article.querySelectorAll('[class*="rv-"]'), function (element) {
      return LINE_ROLE.test(element.className)
    })
  }

  // What notes, forms and threads go under: a row of a table takes none, they go under the table
  function below (element) {
    return /^(TR|CAPTION)$/.test(element.tagName) ? element.closest('table') : element
  }

  function blockText (element) {
    var heading = /\bsect[1-6]\b/.test(element.className) && element.querySelector(':scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6')
    return (heading || element).textContent.trim().replace(/\s+/g, ' ')
  }

  function blobUrl (file, line) {
    return config.gitlab + '/' + config.project + '/-/blob/' + config.commit + '/' + file + (line ? '#L' + line : '')
  }

  // The element that shows a line of a file: the last block of the file that starts at or before it
  function elementAt (file, line) {
    var found
    var start = 0
    blocks().forEach(function (element) {
      var source = sourceOf(element)
      if (source.file.file === file && source.line <= line && source.line >= start) {
        found = element
        start = source.line
      }
    })
    return found
  }

  // What a comment is about: a block, the whole page, or an entry of the navigation

  var LABELS = { block: '', page: 'The whole page', navigation: 'Navigation' }

  function blockTarget (source) {
    return { kind: 'block', file: source.file.file, line: source.line, quote: blockText(source.element).slice(0, 160), element: source.element }
  }

  function pageTarget (quote) {
    return pageFile && { kind: 'page', file: pageFile.file, line: null, quote: quote || page.title }
  }

  function siteKey (href) {
    return href.split('#')[0].slice(new URL(siteRoot + '/', location.href).href.length)
  }

  function navigationTarget (item, quote) {
    var own = navigation[component]
    if (!own) return undefined
    var link = item.querySelector(':scope > .nav-link')
    var label = (link || item.querySelector(':scope > .nav-text') || item).textContent.trim()
    var entry
    if (link) {
      var target = siteKey(link.href)
      entry = own.entries.find(function (candidate) { return candidate.target && component + '/' + candidate.target === target })
    } else {
      entry = own.entries.find(function (candidate) { return candidate.text === label })
    }
    entry = entry || { file: own.file, line: null }
    return { kind: 'navigation', file: entry.file, line: entry.line, quote: quote || label }
  }

  function navigationLabel (file, line) {
    var own = navigation[component]
    var entry = own && own.entries.find(function (candidate) { return candidate.file === file && candidate.line === line })
    if (!entry) return undefined
    if (entry.text) return entry.text
    var link = Array.prototype.find.call(document.querySelectorAll('.nav-menu .nav-link'), function (candidate) {
      return siteKey(candidate.href) === component + '/' + entry.target
    })
    return link ? link.textContent.trim() : entry.target
  }

  function isNavigationFile (file) {
    var own = navigation[component]
    return Boolean(own && own.entries.some(function (entry) { return entry.file === file }))
  }

  // The blocks of a manual's navigation files that wait for review in the page's language and may be
  // reviewed now, with their lines
  function navigationOpens (name) {
    var found = []
    var own = navigation[name]
    ;((own && own.files) || []).forEach(function (file) {
      if (file.lang !== lang || !file.sourceReviewed) return
      file.unreviewed.forEach(function (block) {
        found.push({ file: file, hash: block[2], legacy: block[3], start: block[0], end: block[1] })
      })
    })
    return found
  }

  function navigationOpenAt (file, line) {
    return navigationOpens(component).find(function (open) {
      return open.file.file === file && open.start <= line && line <= open.end
    })
  }

  // What a navigation file is called in the panel: the manual's own navigation, or a shared part by its
  // first entry
  function navigationName (file) {
    var own = navigation[component]
    if (file === own.file) return 'navigation of ' + own.title
    var first = own.entries.find(function (entry) { return entry.file === file && entry.text })
    return first ? first.text : file.split('/').pop().replace(/^nav-|\.adoc$/g, '')
  }

  // Reviewed blocks: the marks of the reviewers in the checklist of the merge request description, and
  // those of the notes earlier versions of this layer posted

  function markerOf (body) {
    var match = (body || '').match(MARKER)
    if (!match) return undefined
    try {
      return JSON.parse(match[1])
    } catch (error) {
      return undefined
    }
  }

  // Who reviews which section of the checklist, by language and section as `doc_review.py` groups them

  var ASSIGNMENTS = /<!-- doc-review-assignments (\{[\s\S]*?\}) -->/
  var assignments = {}

  function assignmentsOf (description) {
    var match = (description || '').match(ASSIGNMENTS)
    try {
      return match ? JSON.parse(match[1]) : {}
    } catch (error) {
      return {}
    }
  }

  // A section is a top-level entry of a manual's navigation, by its manual, navigation file and line, in
  // one language; the build lists the section of every file in each manual as the checklist groups them
  var groups = {}

  // The blocks waiting for review that each manual shows of a file, which the checklist counts per manual
  var shownBlocks = {}
  // The legacy hashes of the blocks waiting for review, by their hash, where they differ
  var legacyHashes = {}
  var previewLoaded = Promise.resolve()

  function sectionOf (file, manual) {
    var match = file.match(/^doc\/i18n\/([a-z]{2})\//)
    var byManual = groups[file.replace(/^doc\/(i18n\/[a-z]{2}\/)?/, '')] || {}
    var group = byManual[manual || component] || byManual.other
    return (match ? match[1] : 'en') + ' ' + (group ? group.key : 'other')
  }

  function sectionTitle (key) {
    var navKey = key.slice(key.indexOf(' ') + 1)
    var title
    Object.keys(groups).some(function (file) {
      return Object.keys(groups[file]).some(function (manual) {
        if (groups[file][manual].key === navKey) title = groups[file][manual].title
        return title
      })
    })
    return title || navKey
  }

  function assigneesOf (key) {
    return assignments[key] || []
  }

  function isMineSection (key) {
    return assigneesOf(key).indexOf(me()) >= 0
  }

  function mySections () {
    return Object.keys(assignments).filter(isMineSection).sort()
  }

  // Assignments are saved into the description as it is then, like the marks
  function setAssignees (key, users) {
    assignments[key] = users
    if (!users.length) delete assignments[key]
    render()
    saving = saving.then(function () {
      return writeDescription(function (description) {
        var current = assignmentsOf(description)
        if (users.length) current[key] = users
        else delete current[key]
        return withAssignments(description, current, key)
      }, function (description) {
        return (assignmentsOf(description)[key] || []).join(' ') === users.join(' ')
      }).then(render)
    }).catch(showError)
    return saving
  }

  function withAssignments (description, current, key) {
    var marker = '<!-- doc-review-assignments ' + JSON.stringify(current).replace(/--/g, '-\\u002d') + ' -->'
    if (ASSIGNMENTS.test(description)) {
      description = description.replace(ASSIGNMENTS, function () { return marker })
    } else if (description.indexOf(CHECKLIST_START) >= 0) {
      description = description.replace(CHECKLIST_START, function () { return CHECKLIST_START + '\n' + marker })
    } else {
      description = description.replace(/\s*$/, '') + '\n\n' + CHECKLIST_START + '\n' + marker + '\n' + CHECKLIST_END + '\n'
    }
    var summary = new RegExp('^(<details><summary>[^<]*?)(?: · assigned to [^<]*)?</summary>( <!-- section ' + escapeRegExp(key) + ' -->)[ \\t]*$', 'm')
    var users = current[key] || []
    return description.replace(summary, function (all, head, comment) {
      return head + (users.length ? ' · assigned to ' + users.map(function (user) { return '@' + user }).join(', ') : '') + '</summary>' + comment
    })
  }

  // A file in the marks: its language and its path below doc/, or below its translation directory
  function keyOf (file) {
    var match = file.match(/^doc\/i18n\/([a-z]{2})\/(.*)$/)
    return match ? match[1] + ' ' + match[2] : 'en ' + file.replace(/^doc\//, '')
  }

  var marks = {}

  function me () {
    return review.user ? review.user.username : ''
  }

  // The marks of the description shown, with the reviewer's queued changes, built anew only when the marks,
  // the queue or the reviewer changed; per file key also as a set of hashes per user
  var marked = { marks: undefined, queue: undefined, user: undefined, current: {}, sets: {} }

  function currentMarks () {
    if (marked.marks !== marks || marked.queue !== queue || marked.user !== me()) {
      marked = { marks: marks, queue: queue, user: me(), current: withChanges(marks, me(), changesOf(queue)), sets: {} }
    }
    return marked.current
  }

  function markSetsOf (key) {
    var current = currentMarks()
    if (!marked.sets[key]) {
      var sets = {}
      Object.keys(current[key] || {}).forEach(function (user) { sets[user] = new Set(current[key][user]) })
      marked.sets[key] = sets
    }
    return marked.sets[key]
  }

  var noted = { discussions: undefined, entries: [] }

  function notedApprovals () {
    if (noted.discussions === review.discussions) return noted.entries
    var entries = []
    review.discussions.forEach(function (discussion) {
      discussion.notes.forEach(function (note) {
        var marker = markerOf(note.body)
        if (marker) entries = entries.concat(marker.approved || [])
      })
    })
    noted = { discussions: review.discussions, entries: entries }
    return entries
  }

  function holds (hashes, open) {
    return hashesOf(open, legacyHashes).some(function (hash) { return hashes.indexOf(hash) >= 0 })
  }

  function markedBy (open) {
    var sets = markSetsOf(keyOf(open.file.file))
    var hashes = hashesOf(open, legacyHashes)
    return Object.keys(sets).filter(function (user) {
      return hashes.some(function (hash) { return sets[user].has(hash) })
    })
  }

  function isMine (open) {
    return markedBy(open).indexOf(me()) >= 0
  }

  // Recorded in the review records of the branch, which the preview reads from GitLab, so that a
  // record shows before the preview is built again
  function isRecorded (open) {
    var key = keyOf(open.file.file)
    var space = key.indexOf(' ')
    var record = (review.records[key.slice(0, space)] || {})[key.slice(space + 1)]
    return Boolean(record && holds(record.blocks, open))
  }

  function isApproved (open) {
    return isRecorded(open) || markedBy(open).length > 0 || notedApprovals().some(function (entry) {
      return entry.file === open.file.file && holds(entry.blocks, open)
    })
  }

  // The open block of the page's language that a source line belongs to, if it may be reviewed now
  function openBlockOf (source) {
    if (!source || source.file.lang !== lang || !source.file.sourceReviewed) return undefined
    var block = source.file.unreviewed.find(function (candidate) { return candidate[0] <= source.line && source.line <= candidate[1] })
    return block && { file: source.file, hash: block[2], legacy: block[3] }
  }

  function openBlocks () {
    var found = []
    files.filter(function (file) { return file.lang === lang && file.sourceReviewed }).forEach(function (file) {
      file.unreviewed.forEach(function (block) { found.push({ file: file, hash: block[2], legacy: block[3] }) })
    })
    return found
  }

  function waitingForEnglish () {
    return files.some(function (file) { return file.lang === lang && !file.sourceReviewed && file.unreviewed.length })
  }

  function setApproved (opens, approved) {
    var at = Date.now()
    updateQueue(function (current) {
      opens.forEach(function (open) {
        (approved ? [open.hash] : hashesOf(open, legacyHashes)).forEach(function (hash) {
          current = withChange(current, keyOf(open.file.file), hash, approved, at)
        })
      })
      return current
    })
    render()
    scheduleSave(SAVE_DELAY)
  }

  // The reviewer's changes to the marks wait in the local storage of the browser, per merge request and
  // reviewer, until GitLab holds them, so that every page of the merge request, in this tab or another,
  // shows them and saves them. A saved change stays queued for WATCH, so that a read of the description
  // that misses it, after a writer that had read the description before the save, saves it again
  var SAVE_DELAY = 300
  var RETRY_FIRST = 2000
  var RETRY_MAX = 60000
  var OTHER_TAB_DELAY = 5000
  var WATCH = 120000
  var queue = {}
  var queueStored = true
  var saveTimer
  var saveDue = 0
  var saving = Promise.resolve()
  var saveStatus = { busy: false, failures: 0, error: undefined, savedAt: 0 }

  function queueKey () {
    return 'doc-review:queue ' + config.gitlab + '/' + review.request + ' ' + me()
  }

  function loadQueue () {
    if (!review.request || !me() || !queueStored) return queue
    try {
      queue = JSON.parse(localStorage.getItem(queueKey())) || {}
    } catch (error) {
      queueStored = false
    }
    return queue
  }

  function updateQueue (change) {
    queue = withoutExpired(change(loadQueue()), Date.now(), WATCH)
    try {
      if (Object.keys(queue).length) localStorage.setItem(queueKey(), JSON.stringify(queue))
      else localStorage.removeItem(queueKey())
      queueStored = true
    } catch (error) {
      queueStored = false
    }
  }

  // Saves after `delay`, or earlier if a save is due earlier already
  function scheduleSave (delay) {
    var due = Date.now() + delay
    if (saveTimer && saveDue <= due) return
    clearTimeout(saveTimer)
    saveDue = due
    saveTimer = setTimeout(function () {
      saveTimer = undefined
      saveMarks()
    }, delay)
  }

  // The queued changes are applied to the reviewer's marks in the description as GitLab holds it, so
  // that the marks of others stay as they are. A failed save is tried again, later each time
  function saveMarks () {
    clearTimeout(saveTimer)
    saveTimer = undefined
    saving = saving.then(function () {
      return previewLoaded.catch(function () {})
    }).then(function () {
      var sent = loadQueue()
      if (!unsavedCount(sent) || !reviewing()) return undefined
      var changes = changesOf(sent)
      saveStatus.busy = true
      showSaveStatus()
      return writeDescription(function (description) {
        return withMarks(description, withChanges(marksOf(description), me(), changes), Object.keys(changes), shownBlocks, legacyHashes)
      }, function (description) {
        var current = marksOf(description)
        var counted = withMarks(description, current, Object.keys(changes), shownBlocks, legacyHashes)
        return holdsChanges(current, me(), changes) && counted.replace(MARKS, '') === description.replace(MARKS, '')
      }).then(function () {
        updateQueue(function (current) { return withSaved(current, sent, Date.now()) })
        saveStatus = { busy: false, failures: 0, error: undefined, savedAt: Date.now() }
        if (unsavedCount(queue)) scheduleSave(SAVE_DELAY)
      }, function (error) {
        var wait = Math.min(RETRY_FIRST * Math.pow(2, saveStatus.failures), RETRY_MAX)
        saveStatus = { busy: false, failures: saveStatus.failures + 1, error: error.message, savedAt: 0 }
        scheduleSave(wait)
      }).then(render)
    })
    return saving
  }

  // The saved changes that a newer description misses are saved again
  function saveUnheld () {
    var before = unsavedCount(queue)
    updateQueue(function (current) { return withReopened(current, marks, me()) })
    if (unsavedCount(queue) > before) scheduleSave(SAVE_DELAY)
  }

  // Leaving or hiding the page starts the save at once; what does not get through is saved by the next
  // page from the queue
  function saveNow () {
    if (review.request && unsavedCount(loadQueue())) saveMarks()
  }

  window.addEventListener('pagehide', saveNow)
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) saveNow()
  })

  // Changes queued in another tab show here, and are saved from here if that tab does not save them
  window.addEventListener('storage', function (event) {
    if (!review.request || !me() || event.key !== queueKey()) return
    loadQueue()
    render()
    if (unsavedCount(queue)) scheduleSave(OTHER_TAB_DELAY)
  })

  // The description is shown as read last, so that the answer to an earlier read does not replace it
  var readCount = 0
  var shownRead = 0

  function showDescription (description, read) {
    if (read < shownRead) return false
    shownRead = read
    review.description = description || ''
    marks = marksOf(review.description)
    assignments = assignmentsOf(review.description)
    return true
  }

  function writeDescription (change, held) {
    var read
    return guardedWrite({
      read: function () {
        read = ++readCount
        return api(review.request)
      },
      write: function (description) {
        return api(review.request, { method: 'PUT', body: { description: description } })
      },
      pause: function (ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms) })
      },
    }, change, held).then(function (request) {
      if (showDescription(request.description, read)) cacheDescription()
      return request
    })
  }

  // Marks on the page and in the navigation

  // The review layer shows nothing in the page but for a reviewer who is logged in
  function reviewing () {
    return Boolean(config.clientId && token())
  }

  function showNotice () {
    var notice = document.querySelector('article.doc > .translation-notice.is-machine')
    if (!notice || !pageFile || pageFile.lang !== lang) return
    var recorded = pageFile.unreviewed.length && pageFile.unreviewed.every(function (block) {
      return isRecorded({ file: pageFile, hash: block[2], legacy: block[3] })
    })
    notice.hidden = Boolean(recorded)
  }

  function showMarks () {
    document.documentElement.classList.toggle('rv-on', reviewing() && prefs.highlight)
    document.documentElement.classList.toggle('rv-english', reviewing() && Boolean(prefs.english))
    blocks().forEach(function (element) {
      var open = openBlockOf(sourceOf(element))
      element.classList.toggle('rv-done', Boolean(open && isApproved(open)))
    })
  }

  var STATE_TITLES = {
    reviewed: 'Reviewed',
    marked: 'Marked as reviewed in the checklist, not recorded yet',
    open: 'Waits for review',
    blocked: 'Waits for the review of its English page',
  }

  // The assignees of a section next to its top-level entry in the navigation
  function showNavigationAssignees () {
    var own = navigation[component]
    document.querySelectorAll('.nav-menu .nav-item[data-depth="1"]').forEach(function (item) {
      var label = item.querySelector(':scope > .nav-link, :scope > .nav-text')
      var shown = item.querySelector(':scope > .rv-nav-assignee')
      if (shown) shown.remove()
      if (!label || !own || !review.request) return
      var entry = own.entries.find(function (candidate) {
        if (candidate.level !== 1) return false
        if (label.classList.contains('nav-link')) return candidate.target && siteKey(label.href) === component + '/' + candidate.target
        return candidate.text === label.textContent.trim()
      })
      if (!entry) return
      var key = lang + ' ' + component + ' ' + entry.file.replace(/^doc\/(i18n\/[a-z]{2}\/)?/, '') + ':' + entry.line
      var users = assigneesOf(key)
      if (!users.length) return
      var badge = document.createElement('span')
      badge.className = 'rv-nav-assignee' + (users.indexOf(me()) >= 0 ? ' is-mine' : '')
      badge.textContent = users.map(function (user) { return user === me() ? 'you' : '@' + user }).join(', ')
      badge.title = 'Assigned to ' + users.map(function (user) { return '@' + user }).join(', ')
      label.insertAdjacentElement('afterend', badge)
    })
  }

  function showNavigationMarks () {
    showNavigationAssignees()
    function all (state, check) {
      return Object.keys(state.blocks || {}).every(function (file) {
        return state.blocks[file].every(function (hash) { return check({ file: { file: file }, hash: hash }) })
      })
    }
    var threads = {}
    items().forEach(function (item) {
      if (item.position && !(item.discussion && item.notes[0].resolved)) threads[item.position.file] = (threads[item.position.file] || 0) + 1
    })
    document.querySelectorAll('.nav-menu .nav-link').forEach(function (link) {
      var state = states[siteKey(link.href)]
      if (!state) return
      var shown = state.state !== 'open' ? state.state
        : all(state, isRecorded) ? 'reviewed' : all(state, isApproved) ? 'marked' : 'open'
      link.dataset.rvState = shown
      link.title = STATE_TITLES[shown] + (state.open && shown === 'open' ? ': ' + state.open + ' blocks' : '')
      var badge = link.nextElementSibling && link.nextElementSibling.classList.contains('rv-nav-threads') ? link.nextElementSibling : undefined
      if (threads[state.file]) {
        if (!badge) {
          badge = document.createElement('span')
          badge.className = 'rv-nav-threads'
          link.insertAdjacentElement('afterend', badge)
        }
        badge.textContent = String(threads[state.file])
        badge.title = threads[state.file] === 1 ? '1 open thread' : threads[state.file] + ' open threads'
      } else if (badge) {
        badge.remove()
      }
      var assignees = assigneesOf(sectionOf(state.file, siteKey(link.href).split('/')[0]))
      if (assignees.length) link.title += ' · assigned to ' + assignees.map(function (user) { return '@' + user }).join(', ')
      if (assignees.indexOf(me()) >= 0) link.dataset.rvMine = ''
      else delete link.dataset.rvMine
    })
  }

  function showFlags () {
    var shown = {}
    blocks().forEach(function (element) {
      var source = sourceOf(element)
      if (!/\brv-flag\b/.test(element.className)) return
      var open = source.file.unreviewed.find(function (block) { return block[0] <= source.line && source.line <= block[1] })
      var flag = open && source.file.flags[open[2]]
      if (!flag || shown[open[2]]) return
      shown[open[2]] = true
      var note = document.createElement('div')
      note.className = 'rv-note'
      note.textContent = 'Check before the review: ' + flag
      below(element).insertAdjacentElement('afterend', note)
    })
  }

  // The + and the ✓ in the margin, next to the block or navigation entry under the pointer

  var gutter = document.createElement('div')
  gutter.className = 'rv-gutter'
  var gutterTarget
  var gutterOpen
  var commentButton = button('+', function () {
    if (gutterTarget) openForm(gutterTarget)
    hideGutter()
  })
  commentButton.title = 'Comment'
  var approveButton = button('✓', function () {
    if (!gutterOpen) return
    setApproved([gutterOpen], !isMine(gutterOpen))
    showGutterState()
  })
  gutter.append(commentButton, approveButton)
  document.body.appendChild(gutter)

  function showGutterState () {
    var approved = gutterOpen && isMine(gutterOpen)
    approveButton.hidden = !gutterOpen || (!approved && isApproved(gutterOpen))
    approveButton.classList.toggle('is-approved', Boolean(approved))
    approveButton.title = approved ? 'You marked this block as reviewed; click to undo' : 'Mark this block as reviewed'
  }

  var gutterElement
  var gutterPlace
  var gutterTimer
  var REST = 200

  // place() tells where the buttons go, so that they follow their block when the page scrolls
  function showGutter (target, place, open, element) {
    gutterTarget = target
    gutterOpen = open
    gutterPlace = place
    if (gutterElement) gutterElement.classList.remove('rv-target')
    gutterElement = element
    if (element) element.classList.add('rv-target')
    showGutterState()
    placeGutter()
    gutter.classList.add('is-shown')
  }

  function placeGutter () {
    if (!gutterPlace) return
    var at = gutterPlace()
    gutter.style.top = at.top + 'px'
    gutter.style.left = at.left + 'px'
  }

  function hideGutter () {
    clearTimeout(gutterTimer)
    if (gutterElement) gutterElement.classList.remove('rv-target')
    gutterElement = undefined
    gutterPlace = undefined
    gutter.classList.remove('is-shown')
  }

  // What the + and the ✓ would belong to at a point: the innermost block, a section only by its heading,
  // or an entry of the navigation
  function gutterChoice (event) {
    if (article.contains(event.target) && !event.target.closest('.rv-threads, .rv-form, .rv-source, .rv-note')) {
      var source = sourceOf(event.target)
      if (!source) return undefined
      if (/\bsect[1-6]\b/.test(source.element.className) && !event.target.closest('h2, h3, h4, h5, h6')) return undefined
      return {
        element: source.element,
        show: function () {
          showGutter(blockTarget(source), function () {
            return { top: Math.max(source.element.getBoundingClientRect().top, 0), left: article.getBoundingClientRect().left - 30 }
          }, openBlockOf(source), source.element)
        },
      }
    }
    var item = event.target.closest('.nav-menu .nav-item')
    var label = item && item.querySelector(':scope > .nav-link, :scope > .nav-text')
    var target = item && navigationTarget(item)
    if (!label || !target) return undefined
    return {
      element: label,
      show: function () {
        showGutter(target, function () {
          return { top: label.getBoundingClientRect().top, left: item.closest('.nav-menu').getBoundingClientRect().right - 30 }
        }, target.line ? navigationOpenAt(target.file, target.line) : undefined, label)
      },
    }
  }

  var lastPoint

  // Whether the pointer moves left towards the buttons, from where it was at the last move
  function towardsGutter (event) {
    if (!lastPoint || !gutter.classList.contains('is-shown')) return false
    var box = gutter.getBoundingClientRect()
    var x = box.left + box.width / 2
    var y = box.top + box.height / 2
    var before = Math.hypot(lastPoint.x - x, lastPoint.y - y)
    var now = Math.hypot(event.clientX - x, event.clientY - y)
    return event.clientX < lastPoint.x && now < before - 0.5
  }

  // The buttons follow the pointer at once, except while it moves towards them: then they stay with
  // their block, and move only if the pointer comes to rest on another one
  document.addEventListener('mousemove', function (event) {
    var towards = towardsGutter(event)
    lastPoint = { x: event.clientX, y: event.clientY }
    if (!review.request || !prefs.highlight || !event.target.closest) return
    clearTimeout(gutterTimer)
    if (event.target.closest('.rv-gutter')) return
    var choice = gutterChoice(event)
    if (!choice || choice.element === gutterElement) return
    if (towards) gutterTimer = setTimeout(choice.show, REST)
    else choice.show()
  })

  var placing = false
  window.addEventListener('scroll', function () {
    if (placing) return
    placing = true
    requestAnimationFrame(function () {
      placing = false
      placeGutter()
    })
  }, true)

  // Selecting text offers a comment on it

  var selectionButton

  function hideSelectionButton () {
    if (selectionButton) selectionButton.remove()
    selectionButton = undefined
  }

  document.addEventListener('mouseup', function (event) {
    if (!review.request || (event.target.closest && event.target.closest('.rv-form, .rv-panel, .rv-selection, .rv-threads'))) return
    setTimeout(function () {
      hideSelectionButton()
      var selection = window.getSelection()
      var quote = selection.toString().trim().replace(/\s+/g, ' ')
      if (!quote || !selection.rangeCount) return
      var range = selection.getRangeAt(0)
      var container = range.commonAncestorContainer
      var element = container.nodeType === 1 ? container : container.parentElement
      var item = element.closest('.nav-menu .nav-item')
      var source = article.contains(element) && sourceOf(element)
      var target = item ? navigationTarget(item, quote)
        : source ? Object.assign(blockTarget(source), { quote: quote })
          : article.contains(element) ? pageTarget(quote) : undefined
      if (!target) return
      var box = range.getBoundingClientRect()
      selectionButton = button('Comment', function () {
        hideSelectionButton()
        openForm(target)
      }, true)
      selectionButton.className = 'rv-selection'
      selectionButton.style.top = (window.scrollY + box.bottom + 6) + 'px'
      selectionButton.style.left = (window.scrollX + box.left) + 'px'
      document.body.appendChild(selectionButton)
    })
  })

  // Forms: a new comment, an edit of a pending one, or a reply

  var form
  var panelForm

  // The panel folds while a form is open in the page, so that it covers none of it
  function foldPanel () {
    panel.classList.toggle('is-closed', !prefs.open || Boolean(form && form !== panelForm))
  }

  function closeForm () {
    hideGutter()
    if (form) form.remove()
    form = undefined
    if (panelForm) {
      panelForm = undefined
      render()
    }
    foldPanel()
  }

  function textForm (heading, value, label, onSave) {
    closeForm()
    form = document.createElement('div')
    form.className = 'rv-form'
    if (heading) {
      var cite = document.createElement('blockquote')
      cite.textContent = heading
      form.appendChild(cite)
    }
    var text = document.createElement('textarea')
    text.placeholder = 'What is wrong, and what should it say?'
    text.value = value || ''
    var buttons = document.createElement('div')
    buttons.className = 'rv-buttons'
    var keep = button(label, function () {
      if (!text.value.trim()) return
      keep.disabled = true
      onSave(text.value.trim()).then(closeForm, function (error) {
        keep.disabled = false
        showError(error)
      })
    }, true)
    buttons.append(button('Cancel', closeForm), keep)
    form.append(text, buttons)
    text.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) keep.click()
      if (event.key === 'Escape') closeForm()
    })
    setTimeout(function () {
      foldPanel()
      text.focus()
    })
    return form
  }

  function place (element, after) {
    if (after) {
      below(after).insertAdjacentElement('afterend', element)
      element.scrollIntoView({ block: 'center' })
    } else {
      panelForm = element
      prefs.open = true
      render()
    }
  }

  function openForm (target) {
    if (!target) return
    var heading = (LABELS[target.kind] ? LABELS[target.kind] + ': ' : '') + target.quote
    place(textForm(heading, '', 'Add to review', function (text) { return addComment(target, text) }), target.element)
  }

  // A comment is the quote it is about, the text and a link to the page; a reply is the text alone
  function commentBody (target, text, where) {
    var label = LABELS[target.kind]
    return quoted((label ? label + ': ' : '') + target.quote) + '\n\n' + text + '\n\n' + link(page.title, page.url) + (where || '')
  }

  function editableText (draft) {
    if (draft.discussion_id) return draft.note
    var parts = draft.note.split('\n\n')
    return parts.slice(1, -1).join('\n\n')
  }

  function withText (draft, text) {
    if (draft.discussion_id) return text
    var parts = draft.note.split('\n\n')
    return [parts[0], text, parts[parts.length - 1]].join('\n\n')
  }

  function addLinkedComment (target, text) {
    var where = '`' + target.file.replace(/^doc\//, '') + '`' + (target.line ? ' line ' + target.line : '')
    return api(review.request + '/draft_notes', {
      method: 'POST',
      body: { note: commentBody(target, text, ' · ' + link(where, blobUrl(target.file, target.line))) },
    })
  }

  function addComment (target, text) {
    var diff = review.version && review.diff.base === review.version.base_commit_sha && review.diff.files[target.file]
    if (!diff) return addLinkedComment(target, text).then(reload)
    var position = Object.assign({
      position_type: target.line ? 'text' : 'file',
      base_sha: review.version.base_commit_sha,
      start_sha: review.version.start_commit_sha,
      head_sha: review.version.head_commit_sha,
      old_path: diff.old_path,
      new_path: target.file,
    }, target.line ? linePosition(diff, target.line) : {})
    return api(review.request + '/draft_notes', { method: 'POST', body: { note: commentBody(target, text), position: position } })
      .catch(function () { return addLinkedComment(target, text) })
      .then(reload)
  }

  // The position of a line of the new version in the diff of its file, as GitLab expects it: an added
  // line by its new number, an unchanged one by both
  function linePosition (diff, line) {
    if (diff.status === 'A') return { new_line: line }
    var offset = 0
    for (var i = 0; i < diff.hunks.length; i++) {
      var hunk = diff.hunks[i]
      if (hunk[3] ? line < hunk[2] : line <= hunk[2]) break
      if (hunk[3] && line < hunk[2] + hunk[3]) return { new_line: line }
      offset = hunk[0] + Math.max(hunk[1], 1) - (hunk[2] + Math.max(hunk[3], 1))
    }
    return { new_line: line, old_line: line + offset }
  }

  // Threads and pending notes

  function positionOf (position) {
    if (!position || !position.new_path) return undefined
    return { file: position.new_path, line: position.new_line, current: position.head_sha === config.commit }
  }

  // A comment that could not sit on its line ends with a link to it
  var LINE_LINK = /\/-\/blob\/([0-9a-f]+)\/([^)#\s]+)(?:#L(\d+))?\)\s*$/

  function linkedPositionOf (body) {
    var match = !markerOf(body) && (body || '').match(LINE_LINK)
    return match ? { file: match[2], line: match[3] ? Number(match[3]) : null, current: match[1] === config.commit } : undefined
  }

  function items () {
    var found = review.discussions.map(function (discussion) {
      var first = discussion.notes[0]
      var position = first.type === 'DiffNote' ? positionOf(first.position) : linkedPositionOf(first.body)
      return { discussion: discussion, notes: discussion.notes, pending: [], position: position }
    }).filter(function (item) { return item.position })
    review.drafts.filter(function (draft) { return draft.id && !markerOf(draft.note) }).forEach(function (draft) {
      var thread = draft.discussion_id && found.find(function (item) { return item.discussion.id === draft.discussion_id })
      if (thread) thread.pending.push(draft)
      else found.push({ notes: [], pending: [draft], position: positionOf(draft.position) || linkedPositionOf(draft.note) })
    })
    return found
  }

  function belongsHere (item) {
    if (!item.position) return false
    return files.some(function (file) { return file.file === item.position.file }) || isNavigationFile(item.position.file)
  }

  function time (iso) {
    return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''
  }

  function noteElement (author, when, body, pending) {
    var element = document.createElement('div')
    element.className = 'rv-thread-note' + (pending ? ' is-pending' : '')
    var head = document.createElement('div')
    head.className = 'rv-thread-head'
    var name = document.createElement('strong')
    name.textContent = author
    head.append(name, document.createTextNode(pending ? ' · pending in your review' : ' · ' + time(when)))
    element.appendChild(head)
    var parts = (body || '').replace(/<!--[\s\S]*?-->/g, '').trim().split('\n\n')
    if (parts.length > 1 && /^> /.test(parts[0])) {
      var quote = document.createElement('div')
      quote.className = 'rv-thread-quote'
      quote.textContent = parts.shift().replace(/^> /gm, '')
      element.appendChild(quote)
    }
    if (parts.length > 1 && /^\[[^\]]*\]\(https?:[^)]*\)/.test(parts[parts.length - 1])) parts.pop()
    var text = document.createElement('div')
    text.className = 'rv-thread-text'
    text.innerHTML = markdown(parts.join('\n\n'))
    element.appendChild(text)
    return element
  }

  // The Markdown of a note that reads differently when shown as text: code, links, bold and italics
  function markdown (text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\s][^*\n]*?)\*(?=[\s).,;:!?]|$)/gm, '$1<em>$2</em>')
  }

  // A form in a thread follows the thread when the threads are shown again
  function formIn (host, element) {
    element.dataset.rvHost = host.dataset.rvKey
    host.appendChild(element)
  }

  function keepThreadForm () {
    if (!form || !form.dataset.rvHost || form.isConnected) return
    var host = document.querySelector('[data-rv-key="' + form.dataset.rvHost + '"]')
    if (host) host.appendChild(form)
    else form = undefined
  }

  function threadElement (item, where) {
    var element = document.createElement('div')
    var resolved = item.discussion && item.notes[0].resolved
    element.className = 'rv-thread' + (resolved ? ' is-resolved' : '')
    if (where) {
      var location = document.createElement('div')
      location.className = 'rv-thread-where'
      location.textContent = where
      element.appendChild(location)
    }
    var body = document.createElement('div')
    body.className = 'rv-thread-body'
    item.notes.forEach(function (note) {
      if (!note.system) body.appendChild(noteElement(note.author.name, note.created_at, note.body))
    })
    item.pending.forEach(function (draft) {
      var note = noteElement(review.user ? review.user.name : 'You', undefined, draft.note, true)
      note.dataset.rvKey = 'draft-' + draft.id
      var actions = document.createElement('div')
      actions.className = 'rv-thread-actions'
      actions.append(button('Edit', function () {
        formIn(note, textForm('', editableText(draft), 'Update', function (text) {
          return api(review.request + '/draft_notes/' + draft.id, { method: 'PUT', body: { note: withText(draft, text) } }).then(reload)
        }))
      }), button('Delete', function () {
        api(review.request + '/draft_notes/' + draft.id, { method: 'DELETE' }).then(reload, showError)
      }))
      note.appendChild(actions)
      body.appendChild(note)
    })
    element.appendChild(body)
    if (item.discussion) {
      element.dataset.rvKey = 'discussion-' + item.discussion.id
      var actions = document.createElement('div')
      actions.className = 'rv-thread-actions'
      actions.appendChild(button('Reply', function () {
        formIn(element, textForm('', '', 'Add to review', function (text) {
          return api(review.request + '/draft_notes', { method: 'POST', body: { note: text, in_reply_to_discussion_id: item.discussion.id } }).then(reload)
        }))
      }))
      if (item.notes[0].resolvable) {
        actions.appendChild(button(resolved ? 'Reopen' : 'Resolve', function () {
          api(review.request + '/discussions/' + item.discussion.id + '?resolved=' + !resolved, { method: 'PUT' }).then(reload, showError)
        }))
      }
      var open = document.createElement('a')
      open.href = review.webUrl + '#note_' + item.notes[0].id
      open.target = '_blank'
      open.rel = 'noopener'
      open.textContent = 'Open in GitLab'
      actions.appendChild(open)
      element.appendChild(actions)
      if (resolved) {
        element.addEventListener('click', function (event) {
          if (event.target.closest('button, a, textarea')) return
          element.classList.toggle('is-expanded')
        })
      }
    }
    return element
  }

  // Threads on a block of this preview go under the block; the panel lists the others of this page
  // The text a comment quotes, without the label of a page or navigation comment
  function quoteOf (item) {
    var first = item.notes[0] ? item.notes[0].body : item.pending[0] && item.pending[0].note
    var head = (first || '').split('\n\n')[0]
    if (!/^> /.test(head)) return undefined
    return head.replace(/^> /gm, '').replace(/^(The whole page|Navigation): /, '').trim()
  }

  // The block a thread is about: by its line in the commit of this preview, by the text it quotes
  // where the thread is positioned in another commit, or by its line there
  function blockFor (item) {
    var position = item.position
    if (!position.line || isNavigationFile(position.file)) return undefined
    if (position.current) return elementAt(position.file, position.line)
    var quote = quoteOf(item)
    var quoting = quote && blocks().filter(function (element) {
      return sourceOf(element).file.file === position.file && blockText(element).indexOf(quote.slice(0, 80)) >= 0
    }).sort(function (a, b) { return a.textContent.length - b.textContent.length })[0]
    return quoting || elementAt(position.file, position.line)
  }

  function threadBox (after) {
    after = below(after)
    var next = after.nextElementSibling
    if (next && next.classList.contains('rv-threads')) return next
    var box = document.createElement('div')
    box.className = 'rv-threads'
    after.insertAdjacentElement('afterend', box)
    return box
  }

  // Open threads go under their block, those on the page or the navigation to the top of the page
  function showThreads () {
    article.querySelectorAll('.rv-threads').forEach(function (element) { element.remove() })
    var top = article.querySelector(':scope > .translation-notice') || article.querySelector(':scope > h1')
    items().filter(belongsHere).filter(function (item) {
      return prefs.resolved || !(item.discussion && item.notes[0].resolved)
    }).forEach(function (item) {
      var element = blockFor(item)
      if (element && /\bsect[1-6]\b/.test(element.className)) {
        element = element.querySelector(':scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6') || element
      }
      if (element) {
        threadBox(element).appendChild(threadElement(item))
      } else if (top) {
        threadBox(top).appendChild(threadElement(item, whereOf(item)))
      }
    })
  }

  function whereOf (item) {
    var position = item.position
    if (isNavigationFile(position.file)) {
      var label = position.line && navigationLabel(position.file, position.line)
      return 'Navigation' + (label ? ': ' + label : '')
    }
    return position.line ? 'Line ' + position.line : 'The whole page'
  }

  // GitLab

  function token () {
    try {
      var stored = JSON.parse(sessionStorage.getItem(tokenKey))
      return stored && stored.expires > Date.now() ? stored.token : undefined
    } catch (error) {
      return undefined
    }
  }

  function base64url (bytes) {
    return btoa(String.fromCharCode.apply(null, new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }

  function login () {
    if (new URL(config.redirect).origin !== location.origin) {
      location.href = config.redirect + '?' + new URLSearchParams({
        start: '', back: location.href, gitlab: config.gitlab, client_id: config.clientId,
      })
      return
    }
    var verifier = base64url(crypto.getRandomValues(new Uint8Array(48)))
    var nonce = base64url(crypto.getRandomValues(new Uint8Array(16)))
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)).then(function (digest) {
      sessionStorage.setItem('doc-review-login', JSON.stringify({
        verifier: verifier, state: nonce, back: location.href, gitlab: config.gitlab, clientId: config.clientId, redirect: config.redirect,
      }))
      location.href = config.gitlab + '/oauth/authorize?' + new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirect,
        response_type: 'code',
        scope: 'api',
        state: nonce,
        code_challenge: base64url(digest),
        code_challenge_method: 'S256',
      })
    })
  }

  function api (path, options) {
    options = options || {}
    var headers = { Authorization: 'Bearer ' + token() }
    if (options.body) headers['Content-Type'] = 'application/json'
    return fetch(config.gitlab + '/api/v4/' + path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    }).then(function (response) {
      if (response.status === 401) {
        sessionStorage.removeItem(tokenKey)
        sessionStorage.removeItem(stateKey)
      }
      if (!response.ok) {
        return response.text().then(function (text) { throw new Error('GitLab answered ' + response.status + ': ' + text.slice(0, 200)) })
      }
      if (response.status === 204) return undefined
      if (!options.paged) return response.json()
      return response.json().then(function (found) {
        return { found: found, next: response.headers.get('X-Next-Page'), total: response.headers.get('X-Total-Pages') }
      })
    })
  }

  // The pages after the first load at once when GitLab gives their number in X-Total-Pages. Without it,
  // the next page comes from X-Next-Page, as a page that is not the last may hold fewer than per_page
  // entries. An endpoint without either header, such as the draft notes, is not paged and answers every
  // page with the same list, so it is read as one page unless that page is full
  function allPages (path) {
    function page (number) {
      return api(path + (path.indexOf('?') < 0 ? '?' : '&') + 'per_page=100&page=' + number, { paged: true })
    }
    var results = []
    function next (number, response) {
      results = results.concat(response.found)
      if (number >= 50) return results
      if (response.next !== null) return response.next ? page(Number(response.next)).then(next.bind(null, Number(response.next))) : results
      return response.found.length === 100 ? page(number + 1).then(next.bind(null, number + 1)) : results
    }
    return page(1).then(function (first) {
      var total = Math.min(Number(first.total) || 0, 50)
      if (total < 2) return next(1, first)
      var rest = []
      for (var number = 2; number <= total; number++) rest.push(page(number))
      return Promise.all(rest).then(function (pages) {
        return pages.reduce(function (all, response) { return all.concat(response.found) }, first.found)
      })
    })
  }

  function connect (restored) {
    var project = encodeURIComponent(config.project)
    if (restored && restored.version && restored.commit === config.commit) {
      review.user = restored.user
      review.request = restored.request
      review.webUrl = restored.webUrl
      review.version = restored.version
      return loadJson('../review-diff.json').then(function (diff) {
        review.diff = Object.assign({ files: {} }, diff)
      })
    }
    return Promise.all([
      api('user'),
      api('projects/' + project + '/merge_requests?state=opened&source_branch=' + encodeURIComponent(config.branch)),
    ]).then(function (results) {
      review.user = results[0]
      if (!results[1].length) throw new Error('There is no open merge request for ' + config.branch + ' to review.')
      review.request = 'projects/' + project + '/merge_requests/' + results[1][0].iid
      review.webUrl = results[1][0].web_url
      return api(review.request + '/versions')
    }).then(function (versions) {
      review.version = versions.find(function (version) { return version.head_commit_sha === config.commit })
      return loadJson('../review-diff.json')
    }).then(function (diff) {
      review.diff = Object.assign({ files: {} }, diff)
    })
  }

  function reload () {
    if (!review.request) return Promise.resolve()
    var read = ++readCount
    return Promise.all([
      api(review.request),
      allPages(review.request + '/discussions'),
      allPages(review.request + '/draft_notes'),
      loadRecords(lang === 'en' ? ['en'] : ['en', lang]),
    ]).then(function (results) {
      loadedAt = Date.now()
      var shown = applyState(results[0], results[1], results[2], results[3], read)
      saveState(results[0], results[3])
      if (shown) saveUnheld()
      render()
    })
  }

  // Tells whether the description of `request` is shown, as the one read last
  function applyState (request, discussions, drafts, records, read) {
    var shown = showDescription(request.description, read)
    review.assignees = (request.assignees || []).map(function (user) { return user.username })
    review.head = request.sha
    review.discussions = discussions
    review.drafts = drafts
    records.forEach(function (entry) { review.records[entry.language] = entry.records })
    review.error = undefined
    return shown
  }

  // The loaded merge request is kept for the tab, so that the next page shows it at once and only
  // fetches it again once it is older than the refresh interval
  function saveState (request, records) {
    try {
      sessionStorage.setItem(stateKey, JSON.stringify({
        at: loadedAt, branch: config.branch, commit: config.commit, lang: lang, session: session(),
        user: review.user, request: review.request, webUrl: review.webUrl, version: review.version,
        mergeRequest: { description: review.description, assignees: request.assignees, sha: request.sha },
        discussions: review.discussions, drafts: review.drafts, records: records,
      }))
    } catch (error) {
      sessionStorage.removeItem(stateKey)
    }
  }

  function cacheDescription () {
    var state = restoreState()
    if (!state) return
    state.mergeRequest.description = review.description
    try {
      sessionStorage.setItem(stateKey, JSON.stringify(state))
    } catch (error) {
      sessionStorage.removeItem(stateKey)
    }
  }

  // Tells the sign-ins of a tab apart, so that state loaded for one reviewer is not shown to the next
  function session () {
    return (token() || '').slice(-8)
  }

  function restoreState () {
    try {
      var state = JSON.parse(sessionStorage.getItem(stateKey))
      return state && state.branch === config.branch && state.lang === lang && state.session === session() ? state : undefined
    } catch (error) {
      return undefined
    }
  }

  function showError (error) {
    review.error = error.message
    render()
  }

  // The review records of a language, doc/review/<lang>.yml, read and written as doc_review.py does
  function unquote (value) {
    value = value.trim()
    if (/^'.*'$/.test(value)) return value.slice(1, -1).replace(/''/g, "'")
    if (/^".*"$/.test(value)) return JSON.parse(value)
    return value
  }

  function quote (value) {
    return "'" + String(value).replace(/'/g, "''") + "'"
  }

  function parseRecords (text) {
    var records = {}
    var current
    var inBlocks = false
    text.split('\n').forEach(function (line) {
      var top = line.match(/^([^\s#-].*):\s*$/)
      if (top) {
        current = records[unquote(top[1])] = { blocks: [] }
        inBlocks = false
        return
      }
      var field = current && line.match(/^ {2}([a-z_]+):\s*(.*)$/)
      if (field) {
        inBlocks = field[1] === 'blocks'
        if (!inBlocks) current[field[1]] = unquote(field[2])
        return
      }
      var item = current && inBlocks && line.match(/^ {0,2}- (.+)$/)
      if (item) current.blocks.push(unquote(item[1]))
    })
    return records
  }

  function writeRecords (records) {
    return Object.keys(records).sort().map(function (path) {
      var entry = records[path]
      return [quote(path) + ':', '  blocks:'].concat(entry.blocks.map(function (hash) { return '  - ' + quote(hash) }), [
        '  date: ' + quote(entry.date),
        '  reviewed_by: ' + quote(entry.reviewed_by),
      ]).join('\n')
    }).join('\n') + '\n'
  }

  // The block a marked hash stands for: the open block whose legacy hash it is, as far as the preview
  // knows them, or the block of that hash
  function blockOf (hash) {
    var found = Object.keys(legacyHashes).find(function (own) { return legacyHashes[own] === hash })
    return { hash: found || hash }
  }

  // The reviewer's marks that the records of the branch do not hold yet, by language and file
  function unrecorded () {
    var all = currentMarks()
    var found = {}
    Object.keys(all).forEach(function (key) {
      var mine = (all[key] || {})[me()] || []
      var space = key.indexOf(' ')
      var language = key.slice(0, space)
      var path = key.slice(space + 1)
      var known = ((review.records[language] || {})[path] || { blocks: [] }).blocks
      var missing = []
      mine.forEach(function (hash) {
        var block = blockOf(hash)
        if (!holds(known, block) && missing.indexOf(block.hash) < 0) missing.push(block.hash)
      })
      if (!missing.length) return
      found[language] = found[language] || {}
      found[language][path] = missing
    })
    return found
  }

  function unrecordedCount () {
    var found = unrecorded()
    return Object.keys(found).reduce(function (sum, language) {
      return sum + Object.keys(found[language]).reduce(function (inner, path) { return inner + found[language][path].length }, 0)
    }, 0)
  }

  function recordsPath (language) {
    return 'doc/review/' + language + '.yml'
  }

  function loadRecords (languages) {
    var project = encodeURIComponent(config.project)
    return Promise.all(languages.map(function (language) {
      return api('projects/' + project + '/repository/files/' + encodeURIComponent(recordsPath(language)) + '?ref=' + encodeURIComponent(config.branch))
        .then(function (file) {
          var text = new TextDecoder().decode(Uint8Array.from(atob(file.content), function (c) { return c.charCodeAt(0) }))
          return { language: language, file: file, records: parseRecords(text) }
        }, function (error) {
          if (!/ 404/.test(error.message)) throw error
          return { language: language, file: undefined, records: {} }
        })
    }))
  }

  // Records the reviewer's marks in the review records of the branch, in one commit by the reviewer
  function recordMarks () {
    var found = unrecorded()
    var languages = Object.keys(found)
    if (!languages.length) return Promise.resolve(0)
    var today = new Date().toISOString().slice(0, 10)
    var count = 0
    return loadRecords(languages).then(function (loaded) {
      var actions = loaded.map(function (entry) {
        Object.keys(found[entry.language]).forEach(function (path) {
          var record = entry.records[path] || { blocks: [] }
          found[entry.language][path].forEach(function (hash) {
            if (record.blocks.indexOf(hash) < 0) {
              record.blocks.push(hash)
              count++
            }
          })
          record.blocks.sort()
          record.date = today
          record.reviewed_by = me()
          entry.records[path] = record
        })
        review.records[entry.language] = entry.records
        return Object.assign({
          action: entry.file ? 'update' : 'create',
          file_path: recordsPath(entry.language),
          content: writeRecords(entry.records),
        }, entry.file ? { last_commit_id: entry.file.last_commit_id } : {})
      })
      var files = loaded.reduce(function (sum, entry) { return sum + Object.keys(found[entry.language]).length }, 0)
      return api('projects/' + encodeURIComponent(config.project) + '/repository/commits', {
        method: 'POST',
        body: {
          branch: config.branch,
          commit_message: 'Record the documentation review by ' + me() + '\n\nMarked as reviewed in the preview of ' +
            config.commit.slice(0, 8) + ': ' + count + ' blocks of ' + files + ' files.',
          actions: actions,
        },
      })
    }).then(function () { return count })
  }

  function submit () {
    return saveMarks().then(recordMarks).then(function (count) {
      // Recorded marks leave the checklist, so the saved changes are no longer watched
      updateQueue(function (current) { return withoutExpired(current, Infinity, 0) })
      review.notice = count
        ? count + ' reviewed blocks are recorded in a commit by you; the preview shows them once its pipeline has run.'
        : undefined
      if (!review.drafts.some(function (draft) { return draft.id })) return undefined
      return api(review.request + '/draft_notes/bulk_publish', { method: 'POST' })
    }).then(reload)
  }

  // Markdown

  function link (title, url) {
    return '[' + String(title).replace(/[[\]]/g, '') + '](' + url + ')'
  }

  function quoted (text) {
    return text.split('\n').map(function (line) { return '> ' + line }).join('\n')
  }

  // The English original next to a translation

  var englishLoaded

  function directBlocks (container) {
    if (!container) return []
    return Array.prototype.filter.call(container.children, function (child) {
      return !/^(H[1-6]|NAV|SCRIPT)$/.test(child.tagName) && !/\bsect[1-6]\b/.test(child.className) &&
        !child.classList.contains('rv-source') && !child.classList.contains('rv-note') &&
        !child.classList.contains('rv-form') && !child.classList.contains('rv-threads') &&
        !child.classList.contains('rv-diff') && !child.classList.contains('rv-removed') &&
        !child.classList.contains('review-data') && !child.classList.contains('translation-notice')
    })
  }

  function sectionContainers (root) {
    var found = {}
    var preamble = root.querySelector('#preamble > .sectionbody')
    if (preamble) found['#preamble'] = preamble
    else if (!root.querySelector('.sect1')) found['#article'] = root
    root.querySelectorAll('h2[id], h3[id], h4[id], h5[id], h6[id]').forEach(function (heading) {
      var section = heading.parentElement
      found[heading.id] = section.classList.contains('sect1') ? section.querySelector(':scope > .sectionbody') : section
    })
    return found
  }

  function twin (originals) {
    var source = document.createElement('div')
    source.className = 'rv-source'
    source.lang = 'en'
    source.dir = 'ltr'
    originals.forEach(function (block) {
      var copy = block.cloneNode(true)
      copy.querySelectorAll('.rv-note, .rv-form, .rv-threads, .review-data').forEach(function (element) { element.remove() })
      ;[copy].concat(Array.prototype.slice.call(copy.querySelectorAll('*'))).forEach(function (element) {
        element.removeAttribute('id')
        if (typeof element.className === 'string') element.className = element.className.replace(/(^|\s)rv-\S+/g, '')
      })
      source.appendChild(copy)
    })
    return source
  }

  function showEnglish () {
    if (englishLoaded) return englishLoaded
    var url = siteRoot + '/../en' + page.path
    englishLoaded = fetch(url).then(function (response) {
      if (!response.ok) throw new Error('No English page at ' + url)
      return response.text()
    }).then(function (html) {
      var english = new DOMParser().parseFromString(html, 'text/html').querySelector('article.doc')
      var theirs = sectionContainers(english)
      var ours = sectionContainers(article)
      var paired = 0
      Object.keys(ours).forEach(function (id) {
        var translated = directBlocks(ours[id])
        var original = directBlocks(theirs[id])
        if (!original.length) return
        paired++
        if (translated.length === original.length) {
          translated.forEach(function (block, index) { block.insertAdjacentElement('afterend', twin([original[index]])) })
        } else {
          var last = translated[translated.length - 1]
          if (last) last.insertAdjacentElement('afterend', twin(original))
          else ours[id].appendChild(twin(original))
        }
      })
      if (!paired) throw new Error('The English page has no text to show next to this one.')
      render()
    }).catch(function (error) {
      englishLoaded = undefined
      throw error
    })
    return englishLoaded
  }

  // What changed since a review: for the latest recorded review of each reviewer this preview knows, and for
  // the merge base of the target branch, the build gives the earlier text of the open blocks that changed,
  // the open blocks that are new and the blocks that are gone

  function historyOf (file) {
    return file && file.history && file.history.versions ? file.history : undefined
  }

  function baselines () {
    var history = historyOf(pageFile) || files.map(historyOf).find(Boolean)
    if (!history) return []
    var reviews = Object.keys(history.reviewers).map(function (user) {
      return { key: user, user: user, commit: history.reviewers[user].commit, date: history.reviewers[user].date }
    }).sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0 })
    var withTarget = history.target ? history : files.map(historyOf).find(function (candidate) { return candidate && candidate.target })
    if (!withTarget) return reviews
    return reviews.concat({ key: ':target', branch: withTarget.target.branch, commit: withTarget.target.commit })
  }

  // The baseline chosen in the panel, else the reader's own latest review, else the target branch, else
  // the latest review of anybody
  function baseline () {
    var all = baselines()
    return all.find(function (entry) { return entry.key === prefs.since }) ||
      all.find(function (entry) { return entry.user && entry.user === me() }) ||
      all.find(function (entry) { return entry.branch }) || all[0]
  }

  function baselineLabel (entry) {
    if (entry.branch) return 'the target branch ' + entry.branch + ' (' + entry.commit.slice(0, 8) + ')'
    return (entry.user === me() ? 'your review' : '@' + entry.user + '\u2019s review') + ' of ' + entry.date
  }

  function sinceLabel (entry) {
    return (entry.branch ? 'compared with ' : 'since ') + baselineLabel(entry)
  }

  function newLabel (entry, what) {
    return entry.branch ? what + ' is not in ' + baselineLabel(entry) : what + ' is new since ' + baselineLabel(entry)
  }

  function changesLabel (all) {
    var target = all.find(function (entry) { return entry.branch })
    if (!target) return 'Changes since a review'
    return 'Changes ' + (all.length > 1 ? 'since a review or ' : '') + 'against ' + target.branch
  }

  function newNote (text) {
    var note = document.createElement('div')
    note.className = 'rv-diff rv-added'
    var ins = document.createElement('ins')
    ins.textContent = text
    note.appendChild(ins)
    return note
  }

  function versionOf (file, entry) {
    var history = historyOf(file)
    var index = history && history.since[entry.commit]
    return index === undefined ? undefined : history.versions[index]
  }

  function diffWords (before, after) {
    var a = before.split(/(\s+)/)
    var b = after.split(/(\s+)/)
    if (a.length * b.length > 1000000) return [['-', before], ['+', after]]
    var table = []
    for (var i = 0; i <= a.length; i++) table.push(new Uint16Array(b.length + 1))
    for (i = a.length - 1; i >= 0; i--) {
      for (var j = b.length - 1; j >= 0; j--) {
        table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
      }
    }
    var parts = []
    function push (kind, text) {
      var last = parts[parts.length - 1]
      if (last && last[0] === kind) last[1] += text
      else parts.push([kind, text])
    }
    i = 0
    j = 0
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { push('=', a[i]); i++; j++ } else if (table[i + 1][j] >= table[i][j + 1]) push('-', a[i++])
      else push('+', b[j++])
    }
    while (i < a.length) push('-', a[i++])
    while (j < b.length) push('+', b[j++])
    return parts
  }

  function diffElement (before, after) {
    var element = document.createElement('div')
    element.className = 'rv-diff'
    diffWords(before, after).forEach(function (part) {
      var node = document.createElement(part[0] === '=' ? 'span' : part[0] === '-' ? 'del' : 'ins')
      node.textContent = part[1]
      element.appendChild(node)
    })
    return element
  }

  function showChanges () {
    article.querySelectorAll('.rv-diff, .rv-removed').forEach(function (element) { element.remove() })
    var since = reviewing() && prefs.changes && baseline()
    if (!since) return
    var shown = {}
    blocks().forEach(function (element) {
      if (!/\brv-(new|flag)\b/.test(element.className)) return
      var open = openBlockOf(sourceOf(element))
      if (!open || shown[open.hash] || isApproved(open)) return
      var version = versionOf(open.file, since)
      var before = version && version.changed && version.changed[open.hash]
      var added = version && version.added && version.added.indexOf(open.hash) >= 0
      if (before === undefined && !added) return
      shown[open.hash] = true
      var heading = /\bsect[1-6]\b/.test(element.className) && element.querySelector(':scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6')
      var list = /^(LI|DT|DD)$/.test(element.tagName) && element.closest('.ulist, .olist, .colist, .dlist')
      ;(heading || list || below(element)).insertAdjacentElement('afterend',
        added ? newNote(newLabel(since, 'This block')) : diffElement(before, historyOf(open.file).texts[open.hash]))
    })
    var title = article.querySelector(':scope > h1')
    function atTop (element) {
      if (title) title.insertAdjacentElement('afterend', element)
      else article.insertBefore(element, article.firstChild)
    }
    var pageVersion = versionOf(pageFile, since)
    if (pageVersion && pageVersion.absent && pageFile.lang === lang) atTop(newNote(newLabel(since, 'This page')))
    var removed = []
    files.filter(function (file) { return file.lang === lang }).forEach(function (file) {
      var version = versionOf(file, since)
      if (version && version.removed) removed = removed.concat(version.removed)
    })
    if (!removed.length) return
    var list = document.createElement('details')
    list.className = 'rv-removed'
    var summary = document.createElement('summary')
    summary.textContent = removed.length + (removed.length === 1 ? ' block' : ' blocks') + ' removed ' + sinceLabel(since)
    list.appendChild(summary)
    removed.forEach(function (text) {
      var block = document.createElement('div')
      block.className = 'rv-diff'
      var gone = document.createElement('del')
      gone.textContent = text
      block.appendChild(gone)
      list.appendChild(block)
    })
    atTop(list)
  }

  function goTo (entry) {
    location.href = siteRoot + '/' + entry.url
  }

  // Panel

  var panel = document.createElement('aside')
  panel.className = 'rv-panel'
  document.body.appendChild(panel)

  function button (label, onClick, primary) {
    var element = document.createElement('button')
    element.type = 'button'
    element.textContent = label
    if (primary) element.className = 'is-primary'
    element.addEventListener('click', onClick)
    return element
  }

  function section (title) {
    var element = document.createElement('section')
    if (title) {
      var heading = document.createElement('h4')
      heading.textContent = title
      element.appendChild(heading)
    }
    return element
  }

  function row () {
    var element = document.createElement('div')
    element.className = 'rv-row'
    for (var i = 0; i < arguments.length; i++) if (arguments[i]) element.appendChild(arguments[i])
    return element
  }

  function message (text, error, hint) {
    var element = document.createElement('div')
    element.className = 'rv-message' + (error ? ' is-error' : '') + (hint ? ' is-hint' : '')
    element.textContent = text
    return element
  }

  function toggle (label, checked, onChange) {
    var element = document.createElement('label')
    element.className = 'rv-toggle'
    var box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = Boolean(checked)
    box.addEventListener('change', function () { onChange(box.checked) })
    element.append(box, document.createTextNode(' ' + label))
    return element
  }

  function progress (done, total) {
    var bar = document.createElement('div')
    bar.className = 'rv-progress'
    var fill = document.createElement('span')
    fill.style.width = (total ? Math.round(100 * done / total) : 100) + '%'
    bar.appendChild(fill)
    return bar
  }

  function pageSection () {
    var thisPage = section('This page')
    var open = openBlocks()
    var done = open.filter(isApproved)
    var mine = open.filter(isMine)
    if (!open.length && waitingForEnglish()) {
      var englishPage = document.createElement('a')
      englishPage.href = siteRoot + '/../en' + page.path
      englishPage.textContent = 'Open the English page'
      thisPage.append(message('Review the English page first; then this translation can be marked as reviewed. Comments are welcome now.'), row(englishPage))
    } else if (!open.length) {
      thisPage.append(message(files.length ? 'Nothing on this page waits for review.' : 'This page has no text to review.'))
    } else {
      thisPage.append(message(done.length + ' of ' + open.length + ' blocks reviewed'), progress(done.length, open.length))
      if (done.length === open.length) {
        if (mine.length) thisPage.appendChild(row(button('Undo', function () { setApproved(mine, false) })))
      } else if (review.request) {
        var rest = open.filter(function (candidate) { return !isApproved(candidate) })
        thisPage.appendChild(row(button(done.length ? 'Mark the rest as reviewed' : 'Mark page as reviewed', function () {
          setApproved(rest, true)
        }, true)))
      }
    }
    var navigationRow = navigationSection()
    if (navigationRow) thisPage.appendChild(navigationRow)
    if (review.request) {
      // A block of a file that several pages show, such as a shared page or navigation, counts once
      var waitingBlocks = {}
      reviewPages().forEach(function (entry) {
        entry.blocks.forEach(function (block) { waitingBlocks[block] = true })
      })
      var left = Object.keys(waitingBlocks).length
      var nextBlock = button('Next block \u203a', goToNextBlock, true)
      nextBlock.title = 'The next block that waits for your review, on this page or the following ones (key N)'
      nextBlock.disabled = !left && !waitingBlockElements().length && !navigationWaitsHere()
      thisPage.appendChild(row(nextBlock, message(left ? left + (left === 1 ? ' block waits' : ' blocks wait') + ' for you' : 'Nothing waits for you')))
    }
    if (review.request) {
      thisPage.append(row(
        pageTarget() && button('Comment on page', function () { openForm(pageTarget()) }),
        navigation[component] && button('Comment on navigation', function () {
          var own = navigation[component]
          openForm({ kind: 'navigation', file: own.file, line: null, quote: own.title })
        })
      ), message('Point at a block: + comments on it, \u2713 marks it as reviewed. Or select text to comment on it.', false, true))
    }
    return thisPage
  }

  // The navigation of this manual, on every page while it waits for review: its files, a button that shows
  // the whole navigation, and one that marks its blocks as reviewed
  function navigationSection () {
    var opens = navigation[component] ? navigationOpens(component) : []
    if (!opens.length || !review.request) return undefined
    var rest = opens.filter(function (open) { return !isApproved(open) })
    var mine = opens.filter(isMine)
    var element = document.createElement('div')
    element.className = 'rv-navigation-waits'
    var names = []
    rest.forEach(function (open) {
      var name = navigationName(open.file.file)
      if (names.indexOf(name) < 0) names.push(name)
    })
    var own = names.filter(function (name) { return /^navigation of /.test(name) })
    var shared = names.filter(function (name) { return !/^navigation of /.test(name) })
    var what = own.concat(shared.length ? ['shared parts ' + shared.join(', ')] : []).join(', ')
    element.appendChild(message(rest.length
      ? 'The navigation of this manual waits for review: ' + what + ' (' + rest.length + (rest.length === 1 ? ' block)' : ' blocks)')
      : 'The navigation of this manual is marked as reviewed.'))
    element.appendChild(row(
      button('Show', showNavigation),
      rest.length ? button('Mark navigation as reviewed', function () { setApproved(rest, true) }, true)
        : mine.length && button('Undo', function () { setApproved(mine, false) })
    ))
    var since = Date.now() - focused.at
    if (focused.navigation && since < SCROLLING) {
      element.classList.add('rv-focus')
      setTimeout(function () { element.classList.remove('rv-focus') }, SCROLLING - since)
    }
    return element
  }

  // Expands every entry of the navigation and outlines it for a moment
  function showNavigation () {
    var menu = document.querySelector('.nav-menu')
    if (!menu) return
    menu.querySelectorAll('.nav-item').forEach(function (item) {
      if (item.querySelector(':scope > .nav-list')) item.classList.add('is-active')
    })
    var scroller = menu.closest('.nav-panel-menu')
    if (scroller) scroller.scrollTop = 0
    menu.scrollIntoView({ block: 'nearest' })
    menu.classList.add('rv-focus')
    setTimeout(function () { menu.classList.remove('rv-focus') }, SCROLLING)
  }

  // The section of this page: who reviews it, and assigning it
  function assignmentRow () {
    if (!review.request || !pageFile) return undefined
    var key = sectionOf(pageFile.file)
    var users = assigneesOf(key)
    var element = document.createElement('div')
    element.className = 'rv-assignment'
    var label = message('Section ' + sectionTitle(key) + ': ' +
      (users.length ? 'assigned to ' + users.map(function (user) { return '@' + user }).join(', ') : 'not assigned'))
    element.appendChild(label)
    var mine = users.indexOf(me()) >= 0
    var buttons = row(
      button(mine ? 'Unassign me' : 'Assign to me', function () {
        setAssignees(key, mine ? users.filter(function (user) { return user !== me() }) : users.concat(me()))
      }),
      button('Assign someone', function () { element.appendChild(assignForm(key, users)) })
    )
    element.appendChild(buttons)
    return element
  }

  function assignForm (key, users) {
    var form = document.createElement('div')
    form.className = 'rv-row rv-assign-form'
    var input = document.createElement('input')
    input.type = 'search'
    input.placeholder = 'Name or username'
    var list = document.createElement('datalist')
    list.id = 'rv-members'
    input.setAttribute('list', list.id)
    var timer
    input.addEventListener('input', function () {
      clearTimeout(timer)
      if (input.value.length < 2) return
      timer = setTimeout(function () {
        api('projects/' + encodeURIComponent(config.project) + '/members/all?per_page=10&query=' + encodeURIComponent(input.value))
          .then(function (members) {
            list.textContent = ''
            members.forEach(function (member) {
              var option = document.createElement('option')
              option.value = member.username
              option.label = member.name
              list.appendChild(option)
            })
          }).catch(showError)
      }, 250)
    })
    var assign = button('Assign', function () {
      var user = input.value.trim().replace(/^@/, '')
      if (user && users.indexOf(user) < 0) setAssignees(key, users.concat(user))
    }, true)
    form.append(input, list, assign)
    setTimeout(function () { input.focus() })
    return form
  }

  // The blocks the reviewer commented on, in an unresolved thread they started or replied to or in a pending
  // note, by file and hash: on this page the block the thread shows under, elsewhere the open block at its line
  var commented = { discussions: undefined, drafts: undefined, states: undefined, blocks: {} }

  function commentedBlocks () {
    if (commented.discussions === review.discussions && commented.drafts === review.drafts && commented.states === states) {
      return commented.blocks
    }
    var found = {}
    items().forEach(function (item) {
      var resolved = Boolean(item.discussion && item.notes[0].resolved)
      var own = item.pending.length || (!resolved && item.notes.some(function (note) {
        return !note.system && note.author && note.author.username === me()
      }))
      if (!own || !item.position || !item.position.line) return
      var file = item.position.file
      var line = item.position.line
      var hash
      if (files.some(function (candidate) { return candidate.file === file })) {
        var element = blockFor(item)
        var open = element && openBlockOf(sourceOf(element))
        hash = open && open.hash
      } else {
        Object.keys(states).some(function (url) {
          var lines = (states[url].lines || {})[file] || []
          var index = lines.findIndex(function (range) { return range[0] <= line && line <= range[1] })
          hash = index >= 0 ? states[url].blocks[file][index] : undefined
          return hash
        })
        Object.keys(navigation).some(function (name) {
          var open = !hash && navigationOpens(name).find(function (candidate) {
            return candidate.file.file === file && candidate.start <= line && line <= candidate.end
          })
          if (open) hash = open.hash
          return hash
        })
      }
      if (hash) found[file + ' ' + hash] = true
    })
    commented = { discussions: review.discussions, drafts: review.drafts, states: states, blocks: found }
    return found
  }

  // Whether an open block waits for the reviewer: neither marked or recorded as reviewed nor commented on
  // by them. Next block, the pages to review and the sections of an assignee of the merge request go by it
  function waitsForReviewer (open) {
    return !isApproved(open) && !commentedBlocks()[open.file.file + ' ' + open.hash]
  }

  // The blocks of a manual's navigation are reviewed on its start page
  function startPage (name) {
    return name + '/index.html'
  }

  // The navigation blocks of a section that wait for the reviewer, if the page is the start page of their manual
  function waitingInNavigation (url, key) {
    var name = url.split('/')[0]
    if (url !== startPage(name)) return []
    return navigationOpens(name).filter(function (open) {
      return sectionOf(open.file.file, name) === key && waitsForReviewer(open)
    })
  }

  // The pages of this language in a section that have blocks waiting for the reviewer, in the order of
  // the navigation, with the number of these blocks and these blocks, by file and hash
  function waitingPages (key) {
    var found = []
    Object.keys(states).forEach(function (url) {
      var state = states[url]
      var blocks = waitingInNavigation(url, key).map(function (open) { return open.file.file + ' ' + open.hash })
      if (state.state === 'open' && sectionOf(state.file, url.split('/')[0]) === key) {
        Object.keys(state.blocks || {}).forEach(function (file) {
          state.blocks[file].forEach(function (hash) {
            if (waitsForReviewer({ file: { file: file }, hash: hash })) blocks.push(file + ' ' + hash)
          })
        })
      }
      if (blocks.length) found.push({ url: url, title: state.title || url, open: blocks.length, blocks: blocks })
    })
    return found
  }

  // The sections of this language: those of the pages, in the order of the manuals and their navigation,
  // and those of the navigation files with blocks that wait for review
  function sectionKeys () {
    var keys = []
    function add (key) {
      if (key.indexOf(lang + ' ') === 0 && keys.indexOf(key) < 0) keys.push(key)
    }
    Object.keys(states).forEach(function (url) { add(sectionOf(states[url].file, url.split('/')[0])) })
    Object.keys(navigation).forEach(function (name) {
      navigationOpens(name).forEach(function (open) { add(sectionOf(open.file.file, name)) })
    })
    return keys
  }

  // The sections of this language with pages that wait, whoever they are assigned to
  function waitingSections () {
    return sectionKeys().filter(function (key) { return waitingPages(key).length })
  }

  function isRequestAssignee () {
    return Boolean(review.request) && review.assignees.indexOf(me()) >= 0
  }

  // Sections in the order a reviewer works through them: their own first, then in the order of the
  // manuals and their navigation, which the pages of review-states.json follow
  function sortedSections (keys) {
    var places = {}
    var urls = Object.keys(states)
    urls.forEach(function (url, index) {
      var key = sectionOf(states[url].file, url.split('/')[0])
      if (!(key in places)) places[key] = index
    })
    // A section with blocks of the navigation comes no later than the start page, which shows them
    function place (key) {
      var start = urls.indexOf(startPage(key.split(' ')[1]))
      var navigationPlace = start >= 0 && waitingInNavigation(urls[start], key).length ? start : Infinity
      return Math.min(key in places ? places[key] : Infinity, navigationPlace)
    }
    return keys.sort(function (one, other) {
      return (isMineSection(other) - isMineSection(one)) || (place(one) - place(other)) ||
        (one < other ? -1 : one > other ? 1 : 0)
    })
  }

  // The sections a reviewer works through: their own, and for an assignee of the merge request every
  // section of this language with pages that wait
  function reviewSections () {
    var keys = mySections()
    if (isRequestAssignee() || !keys.length) {
      waitingSections().forEach(function (key) { if (keys.indexOf(key) < 0) keys.push(key) })
    }
    return sortedSections(keys)
  }

  // The pages to review, each once, where it first comes, with the blocks of all these sections it shows
  function reviewPages () {
    var pages = []
    reviewSections().forEach(function (key) {
      if (key.indexOf(lang + ' ') !== 0) return
      waitingPages(key).forEach(function (entry) {
        var listed = pages.find(function (candidate) { return candidate.url === entry.url })
        if (listed) {
          listed.open += entry.open
          listed.blocks = listed.blocks.concat(entry.blocks)
        } else {
          pages.push(entry)
        }
      })
    })
    return pages
  }

  // Every page of this language in the sections the reviewer works through, waiting or not, in the order
  // of the pages to review
  function reviewOrder () {
    var urls = Object.keys(states)
    var keys = mySections()
    if (isRequestAssignee()) {
      urls.forEach(function (url) {
        var key = sectionOf(states[url].file, url.split('/')[0])
        if (keys.indexOf(key) < 0) keys.push(key)
      })
    }
    var order = []
    sortedSections(keys).forEach(function (key) {
      urls.forEach(function (url) {
        if (sectionOf(states[url].file, url.split('/')[0]) === key) order.push(url)
      })
    })
    return order
  }

  // The page to review after this one; from a page that is not to review, the first one after it, or the
  // first of all from a page outside the reviewer's sections
  function nextReviewPage () {
    var pages = reviewPages()
    var here = page.path.replace(/^\//, '')
    var index = pages.findIndex(function (entry) { return entry.url === here })
    if (index >= 0) return pages[index + 1]
    var order = reviewOrder()
    var place = order.indexOf(here)
    if (place < 0) return pages[0]
    return pages.find(function (entry) { return order.indexOf(entry.url) > place })
  }

  // Next block: the next block of the page that waits for the reviewer and is shown, after the block it
  // went to last while that is in view or still being scrolled to, else after the top of the window;
  // without one, the first such block of the next page to review, which that page scrolls to once it has
  // loaded, going on to the page after it when it has none, up to NEXT_PAGE_HOPS pages
  var NEXT_BLOCK_KEY = 'doc-review:next-block'
  var NEXT_PAGE_HOPS = 10
  var HANDOFF_AGE = 60000
  var SCROLLING = 1500
  var focused = { element: undefined, at: 0 }

  function waitingBlockElements () {
    var seen = {}
    return blocks().filter(function (element) {
      var open = openBlockOf(sourceOf(element))
      if (!open || seen[open.hash] || element.classList.contains('rv-parted') || !element.getClientRects().length) return false
      if (!waitsForReviewer(open)) return false
      seen[open.hash] = true
      return true
    })
  }

  // Whether this is the start page of the manual and its navigation waits for the reviewer
  function navigationWaitsHere () {
    return page.path.replace(/^\//, '') === startPage(component) && navigationOpens(component).some(waitsForReviewer)
  }

  // Next block at the navigation: shows it and points at its row in the panel
  function focusNavigation () {
    prefs.open = true
    savePrefs()
    focused = { element: undefined, navigation: true, at: Date.now() }
    render()
    showNavigation()
    var element = panel.querySelector('.rv-navigation-waits')
    if (element) element.scrollIntoView({ block: 'nearest' })
  }

  function focusBlock (target) {
    focused = { element: target, at: Date.now() }
    target.scrollIntoView({ block: 'center', behavior: 'smooth' })
    target.classList.add('rv-focus')
    setTimeout(function () { target.classList.remove('rv-focus') }, SCROLLING)
  }

  function lastFocused () {
    var element = focused.element
    if (!element || !element.isConnected) return undefined
    var rect = element.getBoundingClientRect()
    var inView = rect.bottom > 0 && rect.top < window.innerHeight
    return inView || Date.now() - focused.at < SCROLLING ? element : undefined
  }

  // After the blocks of the page, the navigation, on the start page of the manual
  function goToNextBlock () {
    if (focused.navigation) {
      goToNextPage(0)
      return
    }
    var waiting = waitingBlockElements()
    var from = lastFocused()
    var target = from
      ? waiting.find(function (element) { return from.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING })
      : waiting.find(function (element) { return element.getBoundingClientRect().top >= 0 })
    if (target) focusBlock(target)
    else if (navigationWaitsHere()) focusNavigation()
    else goToNextPage(0)
  }

  function goToNextPage (hops) {
    var next = nextReviewPage()
    if (!next) return
    sessionStorage.setItem(NEXT_BLOCK_KEY, JSON.stringify({ url: next.url, hops: hops, at: Date.now() }))
    goTo(next)
  }

  // On the page Next block went on to, once the marks, the pages to review and the page itself have loaded
  function continueToFirstBlock () {
    var handoff
    try {
      handoff = JSON.parse(sessionStorage.getItem(NEXT_BLOCK_KEY))
    } catch (error) {
      handoff = undefined
    }
    if (!handoff || handoff.url !== page.path.replace(/^\//, '') || Date.now() - handoff.at > HANDOFF_AGE) return
    if (!review.request || !loadedAt || !statesLoaded) return
    if (document.readyState !== 'complete') {
      window.addEventListener('load', continueToFirstBlock, { once: true })
      return
    }
    sessionStorage.removeItem(NEXT_BLOCK_KEY)
    var first = waitingBlockElements()[0]
    if (first) focusBlock(first)
    else if (navigationWaitsHere()) focusNavigation()
    else if (handoff.hops < NEXT_PAGE_HOPS) goToNextPage(handoff.hops + 1)
  }

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'n' || event.ctrlKey || event.metaKey || event.altKey || !reviewing()) return
    var target = event.target
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
    event.preventDefault()
    goToNextBlock()
  })

  // For the assignees of the merge request: the sections of this language with pages that wait for review
  // and nobody assigned
  function unassignedSection () {
    if (!review.request || review.assignees.indexOf(me()) < 0) return undefined
    var keys = sectionKeys().filter(function (key) { return !assigneesOf(key).length && waitingPages(key).length })
    var element = section('Sections to assign')
    if (!keys.length) {
      element.appendChild(message('Every section with pages that wait for review is assigned.', false, true))
      return element
    }
    var manuals = []
    keys.forEach(function (key) {
      var manual = key.split(' ')[1]
      if (manuals.indexOf(manual) < 0) manuals.push(manual)
    })
    manuals.forEach(function (manual) {
      var own = keys.filter(function (key) { return key.split(' ')[1] === manual })
      var group = document.createElement('details')
      group.className = 'rv-assign-group'
      group.open = manual === component
      var summary = document.createElement('summary')
      summary.textContent = sectionTitle(own[0]).split(' > ')[0] + ' \u00b7 ' + own.length + (own.length === 1 ? ' section' : ' sections')
      var list = document.createElement('ul')
      list.className = 'rv-sections'
      own.forEach(function (key) {
        var item = document.createElement('li')
        var count = waitingPages(key).length
        var name = document.createElement('strong')
        name.textContent = sectionTitle(key).split(' > ').slice(1).join(' > ') || sectionTitle(key)
        item.append(name, document.createTextNode(' \u00b7 ' + count + (count === 1 ? ' page ' : ' pages ')))
        var assign = document.createElement('a')
        assign.href = '#'
        assign.textContent = 'assign'
        assign.addEventListener('click', function (event) {
          event.preventDefault()
          if (!item.querySelector('.rv-assign-form')) item.appendChild(assignForm(key, []))
        })
        item.appendChild(assign)
        list.appendChild(item)
      })
      group.append(summary, list)
      element.appendChild(group)
    })
    return element
  }

  function viewSection () {
    var view = section('Show')
    var toggles = [
      toggle('Review marks', prefs.highlight, function (on) { prefs.highlight = on; savePrefs(); render() }),
      lang !== 'en' && toggle('English original', prefs.english, function (on) {
        prefs.english = on
        savePrefs()
        if (on) showEnglish().catch(showError)
        render()
      }),
      review.request && toggle('Resolved threads', prefs.resolved, function (on) { prefs.resolved = on; savePrefs(); render() }),
      baselines().length && toggle(changesLabel(baselines()), prefs.changes, function (on) { prefs.changes = on; savePrefs(); render() }),
    ]
    view.appendChild(row.apply(null, toggles))
    var since = prefs.changes && baseline()
    if (since) {
      var choice = document.createElement('select')
      choice.className = 'rv-since'
      baselines().forEach(function (entry) {
        var option = document.createElement('option')
        option.value = entry.key
        option.textContent = sinceLabel(entry).replace(/^./, function (first) { return first.toUpperCase() })
        option.selected = entry.key === since.key
        choice.appendChild(option)
      })
      choice.addEventListener('change', function () { prefs.since = choice.value; savePrefs(); render() })
      view.appendChild(row(choice))
      if (review.head && review.head !== config.commit) {
        view.appendChild(message('The branch is ahead of this preview: changes are shown up to this preview, and a review ' +
          'recorded after it counts from the latest one the preview knows.', false, true))
      }
    }
    return view
  }

  // How the saving of the reviewer's marks stands, in the header of the panel, and after a failure its
  // reason and a retry in the panel
  var saveLabel
  var saveProblem

  function notSaved (count) {
    return count === 1 ? '1 mark not saved yet' : count + ' marks not saved yet'
  }

  function showSaveStatus () {
    if (!saveLabel) return
    var count = review.request && me() ? unsavedCount(queue) : 0
    var failed = Boolean(count && saveStatus.error)
    saveLabel.className = 'rv-save' + (failed ? ' is-error' : '')
    saveLabel.textContent = failed ? notSaved(count) : count || saveStatus.busy ? 'saving' : saveStatus.savedAt ? 'saved' : ''
    saveLabel.title = count ? notSaved(count) : saveStatus.savedAt ? 'Your marks are saved in the merge request' : ''
    saveProblem.textContent = ''
    if (failed && reviewing()) {
      saveProblem.append(
        message(notSaved(count) + ': ' + saveStatus.error + ' They are kept in this browser and saved again in a moment.', true),
        row(button('Retry now', function () { saveMarks() }))
      )
    } else if (count && !reviewing()) {
      saveProblem.appendChild(message(notSaved(count) + '. Log in again to save them; they are kept in this browser.', true))
    }
  }

  function render () {
    showMarks()
    showNotice()
    showChanges()
    if (review.request) showThreads()
    showNavigationMarks()
    var pending = review.drafts.filter(function (draft) { return draft.id }).length
    var open = items().filter(function (item) { return item.discussion && !item.notes[0].resolved }).length
    panel.textContent = ''
    foldPanel()
    var header = document.createElement('header')
    var title = document.createElement('strong')
    title.textContent = 'Review'
    var summary = document.createElement('span')
    summary.className = 'rv-summary'
    summary.textContent = review.request ? (pending ? pending + ' pending' : '') + (pending && open ? ' \u00b7 ' : '') + (open ? open + ' open' : '') : 'Log in to review'
    var chevron = document.createElement('span')
    chevron.className = 'rv-chevron'
    chevron.textContent = prefs.open ? '\u25be' : '\u25b4'
    saveLabel = document.createElement('span')
    header.append(title, saveLabel, summary, chevron)
    header.title = prefs.open ? 'Collapse' : 'Expand'
    header.addEventListener('click', function () { prefs.open = !prefs.open; savePrefs(); render() })
    panel.appendChild(header)
    var body = document.createElement('div')
    body.className = 'rv-body'
    panel.appendChild(body)
    if (review.error) body.appendChild(message(review.error, true))
    saveProblem = document.createElement('div')
    body.appendChild(saveProblem)
    showSaveStatus()
    if (panelForm) body.appendChild(panelForm)

    if (!reviewing()) {
      var account = section()
      account.append(message(config.clientId
        ? 'Log in with GitLab to review: to see what waits for review, comment, mark blocks as reviewed and see the threads of the merge request.'
        : 'Reviewing needs the GitLab application of the preview, see doc/review/README.md.'))
      if (config.clientId) account.appendChild(row(button('Log in with GitLab', login, true)))
      body.appendChild(account)
      return
    }

    body.appendChild(pageSection())
    var assignment = assignmentRow()
    if (assignment) body.lastChild.appendChild(assignment)
    var unassigned = unassignedSection()
    if (unassigned) body.appendChild(unassigned)

    if (review.request) {
      var send = section('Your review')
      var toRecord = unrecordedCount()
      var parts = [pending && pending + (pending === 1 ? ' comment' : ' comments'), toRecord && toRecord + (toRecord === 1 ? ' block' : ' blocks')].filter(Boolean)
      var publish = button(parts.length ? 'Submit review (' + parts.join(', ') + ')' : 'Submit review', function () {
        publish.disabled = true
        submit().catch(function (error) {
          publish.disabled = false
          showError(error)
        })
      }, true)
      publish.disabled = !parts.length
      var mergeRequest = document.createElement('a')
      mergeRequest.href = review.webUrl
      mergeRequest.target = '_blank'
      mergeRequest.rel = 'noopener'
      mergeRequest.textContent = 'Open merge request'
      send.append(
        message('Only you see your comments until you submit them. Marks show in the checklist of the merge ' +
          'request at once; submitting records them in a commit by you, which removes the not-reviewed notice ' +
          'of pages that are then completely reviewed.', false, true),
        row(publish, mergeRequest)
      )
      if (review.notice) send.appendChild(message(review.notice))
      if (review.head && review.head !== config.commit) {
        send.appendChild(message('The branch is ahead of this preview: its text follows once the pipeline has deployed the new one. ' +
          'Marks, records and threads shown here are current.', false, true))
      }
      if (!review.version) {
        send.appendChild(message('This preview is not of a version of the merge request, so comments link to their line instead of sitting on it.', true))
      }
      body.appendChild(send)
    }
    body.appendChild(viewSection())
    keepThreadForm()
    continueToFirstBlock()
  }

  function loadJson (name) {
    return fetch(siteRoot + '/' + name).then(function (response) {
      return response.ok ? response.json() : {}
    }).catch(function () { return {} })
  }

  // The title of a page stands for the first block of its file, the header with the title
  function markTitle () {
    var title = article.querySelector(':scope > h1')
    var index = files.indexOf(pageFile)
    var header = pageFile && pageFile.unreviewed.find(function (block) { return block[0] === 1 })
    if (!title || index < 0) return
    title.classList.add('rv-' + index + '-1')
    if (header) title.classList.add(pageFile.flags[header[2]] ? 'rv-flag' : 'rv-new')
  }

  // The items of a list whose items are blocks of their own get the role of their source line, as
  // the build reports it in the role rv-items-<lines> of the list
  var ITEMS_ROLE = /(?:^|\s)rv-items-([\d_]+)(?:\s|$)/

  function itemElements (list) {
    var inner = list.querySelector(':scope > ul, :scope > ol, :scope > dl')
    if (!inner) return []
    if (inner.tagName !== 'DL') {
      return Array.prototype.filter.call(inner.children, function (child) { return child.tagName === 'LI' })
        .map(function (child) { return [child] })
    }
    var groups = []
    Array.prototype.forEach.call(inner.children, function (child) {
      var last = groups[groups.length - 1]
      if (child.tagName === 'DT' && (!last || last.described)) groups.push({ elements: [child] })
      else if (last) {
        last.elements.push(child)
        if (child.tagName === 'DD') last.described = true
      }
    })
    return groups.map(function (group) { return group.elements })
  }

  // The rows of a table likewise, as the build reports them in the role rv-rows-<lines> of the table; its
  // title goes with its first row
  var ROWS_ROLE = /(?:^|\s)rv-rows-([\d_]+)(?:\s|$)/

  function rowElements (table) {
    var rows = Array.prototype.map.call(table.querySelectorAll(':scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr'), function (row) {
      return [row]
    })
    var caption = table.querySelector(':scope > caption')
    if (caption && rows.length) rows[0].unshift(caption)
    return rows
  }

  // Marks the parts of a block that are blocks of their own; the block itself then stands only for the
  // first of them, so that Next block goes to the parts
  function markParts (selector, partsRole, partElements) {
    article.querySelectorAll(selector).forEach(function (container) {
      var role = container.className.match(LINE_ROLE)
      if (!role) return
      var lines = container.className.match(partsRole)[1].split('_').map(Number)
      var file = files[Number(role[1])]
      var parts = partElements(container)
      if (parts.length !== lines.length) return
      container.classList.remove('rv-new', 'rv-flag')
      if (lines[0]) container.classList.add('rv-parted')
      parts.forEach(function (elements, index) {
        if (!lines[index]) return
        var open = file.unreviewed.find(function (block) { return block[0] <= lines[index] && lines[index] <= block[1] })
        elements.forEach(function (element) {
          element.classList.add('rv-' + role[1] + '-' + lines[index])
          if (open) element.classList.add(file.flags[open[2]] ? 'rv-flag' : 'rv-new')
        })
      })
    })
  }

  markParts('[class*="rv-items-"]', ITEMS_ROLE, itemElements)
  markParts('table[class*="rv-rows-"]', ROWS_ROLE, rowElements)
  markTitle()
  if (reviewing()) {
    showFlags()
    if (prefs.english && lang !== 'en') showEnglish().catch(function () {})
  }
  render()
  previewLoaded = Promise.all([
    loadJson('review-navigation.json'), loadJson('review-states.json'), loadJson('../review-groups.json'), loadJson('../review-shown.json'),
    loadJson('../review-legacy.json'),
  ]).then(function (results) {
    navigation = results[0]
    states = results[1]
    statesLoaded = true
    groups = results[2]
    shownBlocks = results[3]
    legacyHashes = results[4]
    render()
  })
  // Until the marks of the merge request are loaded, the blocks are marked neutrally, not as waiting
  if (config.clientId && token()) {
    document.documentElement.classList.add('rv-loading')
    var restored = restoreState()
    if (restored) {
      review.user = restored.user
      review.request = restored.request
      review.webUrl = restored.webUrl
      applyState(restored.mergeRequest, restored.discussions, restored.drafts, restored.records, 0)
      loadedAt = restored.at
      loadQueue()
      document.documentElement.classList.remove('rv-loading')
      render()
    }
    var fresh = restored && Date.now() - restored.at < REFRESH
    connect(restored).then(function () {
      loadQueue()
      if (unsavedCount(queue)) scheduleSave(0)
      return fresh ? render() : reload()
    }).finally(function () { document.documentElement.classList.remove('rv-loading') }).then(function () {
      // Reloads as soon as what is shown is older than the refresh interval, also when it came from
      // the state of the tab or the tab was hidden for a while
      function refreshIfStale () {
        if (!document.hidden && !form && !panelForm && Date.now() - loadedAt >= REFRESH) reload().catch(showError)
      }
      setInterval(refreshIfStale, 5000)
      document.addEventListener('visibilitychange', refreshIfStale)
    }).catch(showError)
  }
})()
