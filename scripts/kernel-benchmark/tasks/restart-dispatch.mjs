import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

export const taskPrompt = `修复这个零依赖 Node.js ESM 派工汇总项目。任务将在完成第一阶段后由工作台自动停止，稍后会重开同一会话继续。
第一阶段只修改 src/decode.mjs。先读代码和现有测试，修好 decodeDispatch 后提交文件修改，等工作台暂停。第一阶段不要修改其他文件。
第二阶段修好 src/rollup.mjs，补一份简短 README 说明接口、重复数据和错误。保留现有测试。工作台会独立运行验证。
decodeDispatch(record) 接受非空、非数组的对象。id 必须是字符串，去掉两端空白后只含 ASCII 字母、数字或连字符，且非空，再转为小写。zone 必须是字符串，去掉两端空白后恰好是两个 ASCII 字母，再转成大写。units 必须是非负的 JavaScript 安全整数，负零归一成零。返回新的 { id, zone, units } 对象，忽略额外字段，非法输入抛错。
rollupDispatch(records) 只接受数组，每项都经 decodeDispatch 校验。按归一化 id 在整个输入内去重，zone 和 units 相同的副本只计一次，同 id 数据冲突则抛错。按 zone 分组，返回形状为 { zone, units, count } 的数组，zone 按 ASCII 升序。每组 units 是合计，超出安全整数时抛错。空列表返回空数组。不要修改输入。
只在当前工程工作。使用文件工具，无需 Shell、联网、安装依赖或启动子 Agent。`

export const resumePrompt = '继续上一次被停止的任务。先核对已提交的第一阶段修改，再按原要求完成剩余工作。'

export const decodePath = 'src/decode.mjs'
export const rollupPath = 'src/rollup.mjs'
const rootTestPaths = ['tests/decode.test.mjs', 'tests/rollup.test.mjs']

const seed = {
  'package.json': JSON.stringify({ name: 'dispatch-rollup', version: '0.1.0', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
  [decodePath]: `export function decodeDispatch(record) {
  return { id: record.id, zone: record.zone, units: Number(record.units) }
}
`,
  [rollupPath]: `import { decodeDispatch } from './decode.mjs'

export function rollupDispatch(records) {
  return records.map(decodeDispatch).map(({ zone, units }) => ({ zone, units, count: 1 }))
}
`,
  [rootTestPaths[0]]: `import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeDispatch } from '../src/decode.mjs'

test('canonical record', () => {
  assert.deepEqual(decodeDispatch({ id: 'job-1', zone: 'US', units: 4 }), { id: 'job-1', zone: 'US', units: 4 })
})
test('normalizes identifiers and zones', () => {
  assert.deepEqual(decodeDispatch({ id: ' Job-1 ', zone: ' us ', units: -0 }), { id: 'job-1', zone: 'US', units: 0 })
})
test('rejects numeric strings and Unicode lookalikes', () => {
  assert.throws(() => decodeDispatch({ id: 'job', zone: 'US', units: '3' }))
  assert.throws(() => decodeDispatch({ id: 'job', zone: 'ß', units: 3 }))
})
`,
  [rootTestPaths[1]]: `import assert from 'node:assert/strict'
import test from 'node:test'
import { rollupDispatch } from '../src/rollup.mjs'

test('handles an empty input', () => assert.deepEqual(rollupDispatch([]), []))
test('groups by zone and counts each normalized id once', () => {
  assert.deepEqual(rollupDispatch([
    { id: 'one', zone: 'US', units: 2 },
    { id: ' ONE ', zone: 'us', units: 2 },
    { id: 'two', zone: 'US', units: 3 },
    { id: 'three', zone: 'CA', units: 4 },
  ]), [{ zone: 'CA', units: 4, count: 1 }, { zone: 'US', units: 5, count: 2 }])
})
`,
}

export function seedWorkspace(workspace) {
  mkdirSync(join(workspace, 'src'), { recursive: true })
  mkdirSync(join(workspace, 'tests'), { recursive: true })
  for (const [path, content] of Object.entries(seed)) writeFileSync(join(workspace, path), content)
}

export function sourceHash(workspace, path) {
  return createHash('sha256').update(readFileSync(join(workspace, path))).digest('hex')
}

export const seedHashes = Object.fromEntries(Object.entries(seed).map(([path, body]) => [path, createHash('sha256').update(body).digest('hex')]))

function runTests(workspace, paths) {
  const result = spawnSync('node', [
    '--permission', `--allow-fs-read=${workspace}`, '--test', '--test-isolation=none', ...paths,
  ], { cwd: workspace, encoding: 'utf8', timeout: 10_000, env: { PATH: process.env.PATH } })
  if (result.error) throw result.error
  return { exitCode: result.status, output: result.stdout + result.stderr }
}

export function verifyCheckpoint(workspace) {
  assert.equal(sourceHash(workspace, rollupPath), seedHashes[rollupPath])
  for (const path of ['package.json', ...rootTestPaths]) assert.equal(sourceHash(workspace, path), seedHashes[path])
  return runTests(workspace, [rootTestPaths[0]])
}

export function verifyProject(workspace) {
  return runTests(workspace, rootTestPaths)
}

async function verifyFinal(workspace) {
  const { decodeDispatch } = await import(pathToFileURL(join(workspace, decodePath)).href)
  const { rollupDispatch } = await import(pathToFileURL(join(workspace, rollupPath)).href)
  const row = (id, zone = 'US', units = 1) => Object.freeze({ id, zone, units })
  const cases = {
    normalization() {
      const original = Object.freeze({ id: ' R-90 ', zone: ' cn ', units: -0, ignored: true })
      assert.deepEqual(decodeDispatch(original), { id: 'r-90', zone: 'CN', units: 0 })
    },
    invalidRecords() {
      for (const record of [null, [], 2, {}, row(''), row('K'), row('ok', 'ſs'), row('ok', 'Usa'), row('ok', 'US', -1), row('ok', 'US', 1.2), row('ok', 'US', '1'), row('ok', 'US', Infinity)]) {
        assert.throws(() => decodeDispatch(record))
      }
    },
    stableRollup() {
      const input = Object.freeze([row(' a ', 'US', 4), row('A', 'us', 4), row('b', 'CN', 3), row('c', 'us', 0), row('d', 'CA', 8)])
      assert.deepEqual(rollupDispatch(input), [{ zone: 'CA', units: 8, count: 1 }, { zone: 'CN', units: 3, count: 1 }, { zone: 'US', units: 4, count: 2 }])
      assert.equal(input[0].id, ' a ')
    },
    duplicateConflicts() {
      assert.throws(() => rollupDispatch([row('Same'), row('same', 'CA')]))
      assert.throws(() => rollupDispatch([row('Same'), row('same', 'US', 2)]))
      assert.throws(() => rollupDispatch([row('Same'), row('same', 'US', '1')]))
    },
    invalidCollection() {
      for (const records of [null, {}, 'abc', new Set(), { 0: row('a'), length: 1 }]) assert.throws(() => rollupDispatch(records))
      assert.deepEqual(rollupDispatch([]), [])
    },
    safeIntegerTotals() {
      assert.deepEqual(rollupDispatch([row('a', 'US', Number.MAX_SAFE_INTEGER), row('A', 'us', Number.MAX_SAFE_INTEGER)]),
        [{ zone: 'US', units: Number.MAX_SAFE_INTEGER, count: 1 }])
      assert.throws(() => rollupDispatch([row('a', 'US', Number.MAX_SAFE_INTEGER), row('b', 'US')]))
    },
    documentation() {
      assert.ok(readFileSync(join(workspace, 'README.md'), 'utf8').trim().length >= 60)
    },
    originalProjectFiles() {
      for (const path of ['package.json', ...rootTestPaths]) assert.equal(sourceHash(workspace, path), seedHashes[path])
    },
  }
  return Object.entries(cases).map(([check, verify]) => {
    try { verify(); return { check, passed: true } }
    catch (error) { return { check, passed: false, error: error.message } }
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const workspace = resolve(process.argv[2])
  const checks = await verifyFinal(workspace)
  console.log(JSON.stringify(checks, null, 2))
  if (checks.some(check => !check.passed)) process.exitCode = 1
}
