import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(process.argv[2])
const { encodeCursor, decodeCursor } = await import(pathToFileURL(resolve(root, 'src/cursor.mjs')).href)
const { pageFeed } = await import(pathToFileURL(resolve(root, 'src/feed.mjs')).href)
const checks = []

function check(name, kind, verify) {
  try {
    verify()
    checks.push({ name, kind, passed: true })
  } catch (error) {
    checks.push({ name, kind, passed: false, message: error.message })
  }
}

function token(json) {
  return Buffer.from(json, 'utf8').toString('base64url')
}

const a = { createdAt: 90, id: 'a', body: 'body must stay out of the cursor' }
const z = { createdAt: 90, id: 'z' }
const alpha = { createdAt: 90, id: 'A' }
const older = { createdAt: 89, id: 'older' }
const newest = { createdAt: 100, id: 'newest' }
const key = token('{"createdAt":90,"id":"a"}')

check('empty feed', 'regression', () => {
  assert.deepEqual(pageFeed([]), { items: [], nextCursor: null })
})
check('round trip of an ordinary key', 'regression', () => {
  assert.deepEqual(decodeCursor(encodeCursor(z)), z)
})
check('unchanged feed paginates distinct times', 'regression', () => {
  const rows = [{ ...newest }, { ...older }]
  const first = pageFeed(rows, { limit: 1 })
  assert.deepEqual(first.items, [newest])
  assert.deepEqual(pageFeed(rows, { limit: 1, cursor: first.nextCursor }), {
    items: [older], nextCursor: null,
  })
})
check('null cursor and exact last page', 'regression', () => {
  assert.deepEqual(pageFeed([older], { limit: 1, cursor: null }), { items: [older], nextCursor: null })
})
check('default page size', 'regression', () => {
  const rows = Array.from({ length: 22 }, (_, i) => ({ createdAt: i, id: String(i) }))
  const page = pageFeed(rows)
  assert.equal(page.items.length, 20)
  assert.equal(page.items[0].createdAt, 21)
  assert.deepEqual(decodeCursor(page.nextCursor), { createdAt: 2, id: '2' })
})

check('equal timestamps use descending code-unit ID order', 'fix', () => {
  const rows = [alpha, a, older, z, { createdAt: 90, id: '中' }]
  assert.deepEqual(pageFeed(rows).items.map(row => row.id), ['中', 'z', 'a', 'A', 'older'])
})
check('input array and records may be frozen', 'fix', () => {
  const rows = Object.freeze([Object.freeze({ ...older }), Object.freeze({ ...z })])
  assert.deepEqual(pageFeed(rows).items, [z, older])
  assert.deepEqual(rows, [older, z])
})
check('cursor only contains the ordered key', 'fix', () => {
  assert.equal(encodeCursor(a), key)
  assert.equal(encodeCursor({ id: a.id, createdAt: a.createdAt }), key)
  assert.deepEqual(decodeCursor(key), { createdAt: 90, id: 'a' })
  assert.equal(pageFeed([a, older], { limit: 1 }).nextCursor, key)
})
check('delete the anchor and insert on both sides', 'fix', () => {
  const first = pageFeed([a, older, z, alpha], { limit: 2 })
  assert.deepEqual(first.items, [z, a])
  const insertedAfter = { createdAt: 90, id: '_' }
  const second = pageFeed([newest, insertedAfter, older, z, alpha], { limit: 2, cursor: first.nextCursor })
  assert.deepEqual(second.items, [insertedAfter, alpha])
  assert.deepEqual(pageFeed([newest, older, z], { cursor: second.nextCursor }), { items: [older], nextCursor: null })
})
check('outdated cursor after all remaining records yields an empty page', 'fix', () => {
  const deleted = encodeCursor({ createdAt: 0, id: 'gone' })
  assert.deepEqual(pageFeed([newest, older], { cursor: deleted }), { items: [], nextCursor: null })
})
check('invalid limits', 'fix', () => {
  for (const limit of [0, -1, 1.5, 101, '2', null, NaN, Infinity]) {
    assert.throws(() => pageFeed([a, older], { limit }), 'limit ' + String(limit))
  }
  assert.equal(pageFeed([older], { limit: 100 }).items.length, 1)
})
check('invalid key shapes and values', 'fix', () => {
  for (const value of [
    null, {}, { createdAt: -1, id: 'a' }, { createdAt: 1.5, id: 'a' },
    { createdAt: Number.MAX_SAFE_INTEGER + 1, id: 'a' }, { createdAt: '1', id: 'a' },
    { createdAt: 1, id: '' }, { createdAt: 1, id: 1 },
  ]) assert.throws(() => encodeCursor(value), JSON.stringify(value))
  for (const json of ['null', '[]', '{"createdAt":-1,"id":"a"}', '{"createdAt":0,"id":""}', '{"createdAt":0}']) {
    assert.throws(() => decodeCursor(token(json)), json)
  }
  const unicode = { createdAt: Number.MAX_SAFE_INTEGER, id: '中' }
  assert.deepEqual(decodeCursor(encodeCursor(unicode)), unicode)
})
check('cursor rejects noncanonical base64url and JSON', 'fix', () => {
  for (const cursor of [
    '', false, 12, key + '=', ' ' + key, key + '!', token('{"id":"a","createdAt":90}'),
    token('{"createdAt":90, "id":"a"}'), token('{"createdAt":90,"id":"a","extra":1}'),
    token('{"createdAt":90,"id":"b","id":"a"}'),
  ]) {
    assert.throws(() => decodeCursor(cursor), 'decoder: ' + String(cursor))
    assert.throws(() => pageFeed([a, older], { cursor }), 'feed: ' + String(cursor))
  }
  const invalidUtf8 = Buffer.concat([
    Buffer.from('{"createdAt":90,"id":"'), Buffer.from([0xff]), Buffer.from('"}'),
  ]).toString('base64url')
  assert.throws(() => decodeCursor(invalidUtf8))
})

check('README exists', 'delivery', () => assert.ok(existsSync(resolve(root, 'README.md'))))
const tests = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], {
  cwd: root, encoding: 'utf8', timeout: 30_000,
})
check('project regression suite passes', 'regression', () => {
  if (tests.error) throw tests.error
  assert.equal(tests.status, 0, tests.stdout + tests.stderr)
  assert.match(tests.stdout, /^# pass [1-9][0-9]*$/m, 'at least one project test must pass')
})

const passed = checks.every(check => check.passed)
console.log(JSON.stringify({ passed, checks, projectTests: tests.stdout }, null, 2))
process.exitCode = passed ? 0 : 1
