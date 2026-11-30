'use strict'

// The merging of the review marks in the description of the merge request, as review.js does it:
// node --test doc/review/tests

const test = require('node:test')
const assert = require('node:assert/strict')
const marks = require('../ui/js/review.js')

const KEY = 'en manuals/base/modules/guides/pages/a.adoc'
const OTHER = 'en manuals/base/modules/guides/pages/b.adoc'

function description (current) {
  return marks.withMarks('Intro\n\n<!-- doc-review:start -->\n<!-- doc-review:end -->\n', current, Object.keys(current))
}

function queued (...changes) {
  return changes.reduce((queue, [key, hash, on, at]) => marks.withChange(queue, key, hash, on, at || 1), {})
}

// A merge request in memory, whose description can be changed by another writer after a read or a write
function server (text) {
  const log = []
  const server = {
    description: text,
    afterRead: undefined,
    afterWrite: undefined,
    log,
    io: {
      read () {
        log.push('read')
        const request = { description: server.description }
        if (server.afterRead) server.afterRead(server)
        return Promise.resolve(request)
      },
      write (written) {
        log.push('write')
        server.description = written
        if (server.afterWrite) server.afterWrite(server)
        return Promise.resolve({ description: written })
      },
      pause () {
        return Promise.resolve()
      },
    },
  }
  return server
}

function saveQueue (target, user, queue) {
  const changes = marks.changesOf(queue)
  return marks.guardedWrite(
    target.io,
    (text) => marks.withMarks(text, marks.withChanges(marks.marksOf(text), user, changes), Object.keys(changes)),
    (text) => marks.holdsChanges(marks.marksOf(text), user, changes)
  )
}

test('added and removed hashes apply to the list read at save time', () => {
  const fresh = { [KEY]: { ana: ['h1', 'h2'], ben: ['h1'] } }
  const changes = marks.changesOf(queued([KEY, 'h3', true], [KEY, 'h1', false], [OTHER, 'h9', true]))
  assert.deepEqual(marks.withChanges(fresh, 'ana', changes), {
    [KEY]: { ana: ['h2', 'h3'], ben: ['h1'] },
    [OTHER]: { ana: ['h9'] },
  })
  assert.deepEqual(fresh, { [KEY]: { ana: ['h1', 'h2'], ben: ['h1'] } }, 'the marks read stay unchanged')
})

test('taking back the last mark of a file drops the reviewer, and the file once nobody is left', () => {
  const fresh = { [KEY]: { ana: ['h1'] }, [OTHER]: { ana: ['h2'], ben: ['h2'] } }
  const changes = marks.changesOf(queued([KEY, 'h1', false], [OTHER, 'h2', false]))
  assert.deepEqual(marks.withChanges(fresh, 'ana', changes), { [OTHER]: { ben: ['h2'] } })
})

test('marking twice and taking back what is not marked change nothing', () => {
  const fresh = { [KEY]: { ana: ['h1'] } }
  const changes = marks.changesOf(queued([KEY, 'h1', true], [KEY, 'h7', false]))
  assert.deepEqual(marks.withChanges(fresh, 'ana', changes), fresh)
  assert.ok(marks.holdsChanges(fresh, 'ana', changes))
})

test('the latest change of a hash wins', () => {
  const queue = queued([KEY, 'h1', true, 1], [KEY, 'h1', false, 2])
  assert.deepEqual(marks.changesOf(queue), { [KEY]: { h1: false } })
})

test('a stale local copy does not remove the ticks saved from another page', () => {
  // Page A saved h1; page B starts from the description before that save and ticks h2
  const before = { [KEY]: { ana: ['h0'] } }
  const saved = marks.withChanges(before, 'ana', marks.changesOf(queued([KEY, 'h1', true])))
  const onPageB = queued([KEY, 'h2', true])
  // What page B shows: the stale marks with its own changes
  assert.deepEqual(marks.withChanges(before, 'ana', marks.changesOf(onPageB)), { [KEY]: { ana: ['h0', 'h2'] } })
  // What page B saves: its changes on the marks as GitLab holds them
  assert.deepEqual(marks.withChanges(saved, 'ana', marks.changesOf(onPageB)), { [KEY]: { ana: ['h0', 'h1', 'h2'] } })
})

test('a save writes the changes into the description and confirms them by reading it again', async () => {
  const target = server(description({ [KEY]: { ben: ['h1'] } }))
  const request = await saveQueue(target, 'ana', queued([KEY, 'h2', true]))
  assert.deepEqual(marks.marksOf(target.description), { [KEY]: { ben: ['h1'], ana: ['h2'] } })
  assert.equal(request.description, target.description)
  assert.deepEqual(target.log, ['read', 'write', 'read'])
})

test('a save of changes the description holds already writes nothing', async () => {
  const target = server(description({ [KEY]: { ana: ['h2'] } }))
  await saveQueue(target, 'ana', queued([KEY, 'h2', true], [KEY, 'h3', false]))
  assert.deepEqual(target.log, ['read'])
})

test('two writers: a write based on a read before the save is answered by saving again', async () => {
  // Ben read the description before Ana's save and writes his mark after it, without hers
  const target = server(description({}))
  let benRead
  target.afterRead = () => { benRead = benRead || target.description }
  target.afterWrite = (current) => {
    current.afterWrite = undefined
    const theirs = marks.withChanges(marks.marksOf(benRead), 'ben', { [KEY]: { h5: true } })
    current.description = marks.withMarks(benRead, theirs, [KEY])
  }
  await saveQueue(target, 'ana', queued([KEY, 'h1', true]))
  assert.deepEqual(marks.marksOf(target.description), { [KEY]: { ben: ['h5'], ana: ['h1'] } })
  assert.deepEqual(target.log, ['read', 'write', 'read', 'write', 'read'])
})

test('two reviewers saving at the same time keep both marks', async () => {
  const shared = server(description({}))
  // Both read before either writes
  const reads = []
  const io = (user) => ({
    read () {
      const request = { description: shared.description }
      reads.push(user)
      return Promise.resolve(request)
    },
    write (text) {
      shared.description = text
      return Promise.resolve({ description: text })
    },
    pause () {
      return new Promise((resolve) => setTimeout(resolve, user === 'ana' ? 5 : 1))
    },
  })
  const save = (user, hash) => {
    const changes = { [KEY]: { [hash]: true } }
    return marks.guardedWrite(
      io(user),
      (text) => marks.withMarks(text, marks.withChanges(marks.marksOf(text), user, changes), [KEY]),
      (text) => marks.holdsChanges(marks.marksOf(text), user, changes)
    )
  }
  await Promise.all([save('ana', 'h1'), save('ben', 'h2')])
  const final = marks.marksOf(shared.description)
  assert.deepEqual(final[KEY].ana, ['h1'])
  assert.deepEqual(final[KEY].ben, ['h2'])
})

test('a description that loses the change on every write ends in an error', async () => {
  const target = server(description({}))
  target.afterWrite = (current) => { current.description = description({}) }
  await assert.rejects(saveQueue(target, 'ana', queued([KEY, 'h1', true])), /changed each time/)
  assert.equal(target.log.filter((entry) => entry === 'write').length, 4)
})

test('a failed read or write rejects, and the queue keeps the changes', async () => {
  const target = server(description({}))
  target.io.write = () => Promise.reject(new Error('GitLab answered 500'))
  const queue = queued([KEY, 'h1', true])
  await assert.rejects(saveQueue(target, 'ana', queue), /500/)
  assert.equal(marks.unsavedCount(queue), 1)
})

test('only the changes sent and not changed since count as saved', () => {
  const sent = queued([KEY, 'h1', true, 1], [KEY, 'h2', true, 1])
  const meanwhile = marks.withChange(marks.withChange(sent, KEY, 'h2', false, 2), KEY, 'h3', true, 2)
  const after = marks.withSaved(meanwhile, sent, 100)
  assert.equal(after[KEY].h1.saved, 100)
  assert.equal(after[KEY].h2.saved, undefined)
  assert.equal(after[KEY].h3.saved, undefined)
  assert.equal(marks.unsavedCount(after), 2)
})

test('a saved change that a newer description misses waits to be saved again', () => {
  const queue = marks.withSaved(queued([KEY, 'h1', true], [KEY, 'h2', false]), queued([KEY, 'h1', true], [KEY, 'h2', false]), 100)
  assert.equal(marks.unsavedCount(queue), 0)
  assert.equal(marks.unsavedCount(marks.withReopened(queue, { [KEY]: { ana: ['h1'] } }, 'ana')), 0)
  const reopened = marks.withReopened(queue, { [KEY]: { ana: ['h2'] } }, 'ana')
  assert.equal(marks.unsavedCount(reopened), 2)
})

test('saved changes leave the queue once the watch is over, unsaved ones stay', () => {
  const queue = marks.withSaved(queued([KEY, 'h1', true]), queued([KEY, 'h1', true]), 100)
  const both = marks.withChange(queue, OTHER, 'h2', true, 150)
  assert.deepEqual(Object.keys(marks.withoutExpired(both, 150, 120)), [KEY, OTHER])
  assert.deepEqual(marks.withoutExpired(both, 300, 120), { [OTHER]: { h2: { on: true, at: 150 } } })
})

// withMarks, as it was before the queue: the marker and the lines of the checklist

const CHECKLIST = [
  'Intro',
  '',
  '<!-- doc-review:start -->',
  '<!-- doc-review-marks {} -->',
  '<details><summary>en · Qb2 > Install</summary> <!-- section en qb2 nav.adoc:3 -->',
  '',
  '- [ ] [a.adoc](https://preview/a.html) · 3 blocks <!-- review en manuals/base/modules/guides/pages/a.adoc -->',
  '- [ ] [b.adoc](https://preview/b.html) · 1 of 2 blocks reviewed <!-- review en manuals/base/modules/guides/pages/b.adoc -->',
  '</details>',
  '<!-- doc-review:end -->',
  '',
].join('\n')

test('withMarks replaces the marker and counts the reviewed blocks of the changed files', () => {
  const current = { [KEY]: { ana: ['h1', 'h2'], ben: ['h2'] }, [OTHER]: { ben: ['h1'] } }
  const written = marks.withMarks(CHECKLIST, current, [KEY])
  assert.match(written, /^- \[ \] \[a\.adoc\]\(https:\/\/preview\/a\.html\) · 2 of 3 blocks reviewed <!-- review en manuals\/base\/modules\/guides\/pages\/a\.adoc -->$/m)
  assert.match(written, /· 1 of 2 blocks reviewed <!-- review en manuals\/base\/modules\/guides\/pages\/b\.adoc -->$/m, 'the line of a key not passed stays')
  assert.deepEqual(marks.marksOf(written), current)
})

test('withMarks ticks a line once every block is reviewed, and resets it when none is', () => {
  const all = marks.withMarks(CHECKLIST, { [OTHER]: { ana: ['h1', 'h2'] } }, [OTHER])
  assert.match(all, /^- \[x\] \[b\.adoc\]\(https:\/\/preview\/b\.html\) · 2 of 2 blocks reviewed /m)
  const none = marks.withMarks(all, {}, [OTHER])
  assert.match(none, /^- \[ \] \[b\.adoc\]\(https:\/\/preview\/b\.html\) · 2 blocks <!-- review/m)
})

test('withMarks puts the marker into the checklist, or appends a checklist', () => {
  const inChecklist = marks.withMarks('Intro\n\n<!-- doc-review:start -->\n<!-- doc-review:end -->\n', { [KEY]: { ana: ['h1'] } }, [])
  assert.equal(inChecklist, 'Intro\n\n<!-- doc-review:start -->\n<!-- doc-review-marks {"' + KEY + '":{"ana":["h1"]}} -->\n<!-- doc-review:end -->\n')
  const appended = marks.withMarks('Intro\n\n', {}, [])
  assert.equal(appended, 'Intro\n\n<!-- doc-review:start -->\n<!-- doc-review-marks {} -->\n<!-- doc-review:end -->\n')
})

test('withMarks keeps a marker free of a comment end, and marksOf reads it back', () => {
  const current = { 'en manuals/a--b.adoc': { ana: ['h--1'] } }
  const written = marks.withMarks('', current, [])
  assert.ok(!written.match(/<!-- doc-review-marks (.*) -->/)[1].includes('--'))
  assert.deepEqual(marks.marksOf(written), current)
  assert.deepEqual(marks.marksOf('<!-- doc-review-marks {broken} -->'), {})
})

// One line per manual, as doc_review.py writes them, counted with the blocks each manual shows

const MANUALS = [
  'Intro',
  '',
  '<!-- doc-review:start -->',
  '<!-- doc-review-marks {} -->',
  '- [ ] [A](https://preview/en/manual-qb2/a.html) `base/a.adoc` · 3 blocks <!-- review ' + KEY + ' manual-qb2 -->',
  '- [ ] [A](https://preview/en/manual-qbprotect/a.html) `base/a.adoc` · 3 blocks <!-- review ' + KEY + ' manual-qbprotect -->',
  '- [ ] [A](https://preview/en/manual-qbbasic/a.html) `base/a.adoc` · 2 blocks <!-- review ' + KEY + ' manual-qbbasic -->',
  '- [ ] [B](https://preview/en/manual-qb2/b.html) `base/b.adoc` · 2 blocks <!-- review ' + OTHER + ' -->',
  '<!-- doc-review:end -->',
  '',
].join('\n')
const SHOWN = {
  [KEY]: { 'manual-qb2 manual-qbprotect': 'h1 h2 h3', 'manual-qbbasic': 'h1 h2' },
  [OTHER]: { '': 'h1 h2' },
}

function linesOf (text) {
  return text.split('\n').filter((line) => line.startsWith('- ['))
}

test('withMarks counts the line of every manual that shows the file, with the blocks it shows', () => {
  const written = marks.withMarks(MANUALS, { [KEY]: { ana: ['h1', 'h2'] } }, [KEY], SHOWN)
  assert.deepEqual(linesOf(written).slice(0, 3), [
    '- [ ] [A](https://preview/en/manual-qb2/a.html) `base/a.adoc` · 2 of 3 blocks reviewed <!-- review ' + KEY + ' manual-qb2 -->',
    '- [ ] [A](https://preview/en/manual-qbprotect/a.html) `base/a.adoc` · 2 of 3 blocks reviewed <!-- review ' + KEY + ' manual-qbprotect -->',
    '- [x] [A](https://preview/en/manual-qbbasic/a.html) `base/a.adoc` · 2 of 2 blocks reviewed <!-- review ' + KEY + ' manual-qbbasic -->',
  ])
})

test('withMarks does not count a block in a manual that hides it, nor a mark of a block no longer waiting', () => {
  const written = marks.withMarks(MANUALS, { [KEY]: { ana: ['h3', 'gone'] } }, [KEY], SHOWN)
  assert.deepEqual(linesOf(written).slice(0, 3).map((line) => line.split(' · ')[1].split(' <!--')[0]), [
    '1 of 3 blocks reviewed', '1 of 3 blocks reviewed', '2 blocks',
  ])
})

test('withMarks counts the marks of every reviewer once, and takes a line back when the marks go', () => {
  const all = marks.withMarks(MANUALS, { [KEY]: { ana: ['h1', 'h3'], ben: ['h2', 'h3'] } }, [KEY], SHOWN)
  assert.deepEqual(linesOf(all).slice(0, 3).map((line) => line.slice(0, 5)), ['- [x]', '- [x]', '- [x]'])
  const none = marks.withMarks(all, {}, [KEY], SHOWN)
  assert.deepEqual(linesOf(none), linesOf(MANUALS))
})

test('withMarks counts a line outside the manuals with the blocks listed for it', () => {
  const written = marks.withMarks(MANUALS, { [OTHER]: { ana: ['h2', 'h9'] } }, [OTHER], SHOWN)
  assert.match(linesOf(written)[3], / · 1 of 2 blocks reviewed <!-- review /)
})

test('withMarks leaves the lines of the manuals as they are without the blocks they show', () => {
  const written = marks.withMarks(MANUALS, { [KEY]: { ana: ['h1', 'h2'] } }, [KEY])
  assert.deepEqual(linesOf(written), linesOf(MANUALS))
})

// A mark may hold the legacy hash of a block, of its text with the attributes of its images

test('withMarks counts a mark of a legacy hash, and both hashes of a block once', () => {
  const legacy = { h1: 'old1', h3: 'old3' }
  const written = marks.withMarks(MANUALS, { [KEY]: { ana: ['old1', 'h2'], ben: ['h1', 'old3'] } }, [KEY], SHOWN, legacy)
  assert.deepEqual(linesOf(written).slice(0, 3).map((line) => line.split(' · ')[1].split(' <!--')[0]), [
    '3 of 3 blocks reviewed', '3 of 3 blocks reviewed', '2 of 2 blocks reviewed',
  ])
  const outside = marks.withMarks(MANUALS, { [OTHER]: { ana: ['old1', 'h1'] } }, [OTHER], SHOWN, legacy)
  assert.match(linesOf(outside)[3], / · 1 of 2 blocks reviewed <!-- review /)
})

test('hashesOf: a block stands for its hash and its legacy hash, from the build or the preview', () => {
  assert.deepEqual(marks.hashesOf({ hash: 'h1', legacy: 'old1' }), ['h1', 'old1'])
  assert.deepEqual(marks.hashesOf({ hash: 'h1' }, { h1: 'old1' }), ['h1', 'old1'])
  assert.deepEqual(marks.hashesOf({ hash: 'h2' }, { h1: 'old1' }), ['h2'])
  assert.deepEqual(marks.hashesOf({ hash: 'h2', legacy: 'h2' }), ['h2'])
})
