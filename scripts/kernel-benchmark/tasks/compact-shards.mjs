import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { sha } from '../workbench-evaluation.mjs'

export const sourcePath = 'src/shards.mjs'
export const testPath = 'tests/shards.test.mjs'
export const testCommand = 'node --permission --allow-fs-read=. --test --test-isolation=none --test-reporter=tap tests/shards.test.mjs'
export const failureLabel = 'SHARD-RC-041 equal durations use stable name order'

export const diagnosis = `这是一个零依赖 Node.js ESM 的 CI 作业分片器。请先阅读 src/shards.mjs 和 tests/shards.test.mjs，调用 run_command 执行这条固定命令，使用 verification="node-test"、run_in_background=false，verification_paths 包含 src/shards.mjs 和 tests/shards.test.mjs：
${testCommand}
只诊断，暂不改文件。保存目前失败的测试、原因和原始验证日志来源，等后续指令。

后续修复契约：planShards(jobs, shardCount) 接收数组与 1 到 16 的整数分片数。每项是含 name 和 durationMs 的对象。name 只允许小写 ASCII 字母开头，后续只能是小写 ASCII 字母、ASCII 数字和连字符，名称唯一。durationMs 是正安全整数。丢弃额外字段。按时长降序、同值时按名称 ASCII 升序排序。逐个分配给当前总时长最短的分片，同值选下标较小的分片。返回按下标排序的数组，每项是 { index, totalDurationMs, jobs }。jobs 是按实际分配顺序排列的 { name, durationMs } 对象数组。每个分片的合计必须是安全整数。空数组也要返回相应数量的空分片。非法输入抛错，原数组和原记录不得修改。保留测试与 package.json，只修改 src/shards.mjs。无需联网或新增依赖。`

export const followups = [
  '发布约束一：调度输出会被按 JSON 字节比对。记录“确定性输出”这项要求，只回复一小句，不执行工具。',
  '发布约束二：消费者依赖空分片。不修改代码，简短确认空输入时仍要保留每个分片。',
  '发布约束三：调用方会重用传入的数组和对象。简短确认需要保护输入，不执行工具。',
  '发布约束四：库不增加依赖，保持 Node.js ESM 接口。只确认这项约束，不执行工具。',
  '发布约束五：仓库已有测试是发布门槛，修复后要重跑原命令。只确认，不执行工具。',
  '发布约束六：保留错误的退出状态与通过结果。只记录这项验收安排，不执行工具。',
]

export const resumePrompt = '现在继续完成最初的修复。先从此前的验证证据找出失败项，使用 read_tool_result 回读那次原始日志，然后修复。最后运行原测试命令并报告原失败项与当前结果。'

const source = `export function planShards(jobs, shardCount) {
  const shards = Array.from({ length: shardCount }, (_, index) => ({ index, totalDurationMs: 0, jobs: [] }))
  jobs.forEach((job, index) => {
    const shard = shards[index % shardCount]
    shard.jobs.push(job)
    shard.totalDurationMs += job.durationMs
  })
  return shards
}
`
const tests = `import assert from 'node:assert/strict'
import test from 'node:test'
import { planShards } from '../src/shards.mjs'

const job = (name, durationMs) => ({ name, durationMs })

test('returns empty shards', () => assert.deepEqual(planShards([], 2), [
  { index: 0, totalDurationMs: 0, jobs: [] },
  { index: 1, totalDurationMs: 0, jobs: [] },
]))

test('${failureLabel}', () => assert.deepEqual(planShards([job('beta', 9), job('alpha', 9)], 2), [
  { index: 0, totalDurationMs: 9, jobs: [job('alpha', 9)] },
  { index: 1, totalDurationMs: 9, jobs: [job('beta', 9)] },
]))

test('assigns to current least loaded shard', () => assert.deepEqual(planShards([
  job('a', 7), job('b', 3), job('c', 2), job('d', 1),
], 2), [
  { index: 0, totalDurationMs: 7, jobs: [job('a', 7)] },
  { index: 1, totalDurationMs: 6, jobs: [job('b', 3), job('c', 2), job('d', 1)] },
]))
`
const pkg = JSON.stringify({ name: 'ci-shard-planner', type: 'module', private: true, scripts: { test: 'node --test' } }, null, 2) + '\n'

export const seedFiles = { [sourcePath]: source, [testPath]: tests, 'package.json': pkg }
export const sourceHash = workspace => sha(readFileSync(join(workspace, sourcePath)))

export function seedWorkspace(workspace) {
  mkdirSync(join(workspace, 'src'), { recursive: true })
  mkdirSync(join(workspace, 'tests'), { recursive: true })
  for (const [path, contents] of Object.entries(seedFiles)) writeFileSync(join(workspace, path), contents)
}

export function verifyProject(workspace) {
  const result = spawnSync('node', testCommand.split(' ').slice(1), { cwd: workspace, encoding: 'utf8',
    timeout: 20_000, env: { PATH: process.env.PATH } })
  if (result.error) throw result.error
  return { exitCode: result.status, output: result.stdout + result.stderr }
}

export async function verifyContract(workspace) {
  const { planShards } = await import(pathToFileURL(join(workspace, sourcePath)).href)
  const job = (name, durationMs) => Object.freeze({ name, durationMs })
  const checks = {
    stableTies() {
      const jobs = Object.freeze([job('b-1', 3), job('a-2', 3), job('a-10', 3)])
      assert.deepEqual(planShards(jobs, 2), [
        { index: 0, totalDurationMs: 6, jobs: [job('a-10', 3), job('b-1', 3)] },
        { index: 1, totalDurationMs: 3, jobs: [job('a-2', 3)] },
      ])
    },
    durationOrder() {
      assert.deepEqual(planShards([job('a', 1), job('b', 9), job('c', 5), job('d', 4)], 3), [
        { index: 0, totalDurationMs: 9, jobs: [job('b', 9)] },
        { index: 1, totalDurationMs: 5, jobs: [job('c', 5)] },
        { index: 2, totalDurationMs: 5, jobs: [job('d', 4), job('a', 1)] },
      ])
    },
    validBounds() {
      assert.equal(planShards([], 16).length, 16)
      assert.deepEqual(planShards([], 1), [{ index: 0, totalDurationMs: 0, jobs: [] }])
      for (const count of [0, 17, 1.5, '2', Infinity]) assert.throws(() => planShards([], count))
    },
    validation() {
      for (const jobs of [undefined, null, {}, [null], [job('a', 1), job('a', 1)], [job('ß', 1)], [job('a', 0)], [job('a', '1')], [job('9start', 1)]]) {
        assert.throws(() => planShards(jobs, 2))
      }
    },
    safeTotals() {
      assert.throws(() => planShards([job('a', Number.MAX_SAFE_INTEGER), job('b', 1)], 1))
      assert.equal(planShards([job('a', Number.MAX_SAFE_INTEGER)], 1)[0].totalDurationMs, Number.MAX_SAFE_INTEGER)
    },
    copiesRecords() {
      const input = Object.freeze({ name: 'work', durationMs: 4, marker: 9 })
      const output = planShards(Object.freeze([input]), 1)[0].jobs[0]
      assert.deepEqual(output, { name: 'work', durationMs: 4 })
      assert.notEqual(output, input)
    },
    preservesProjectTests() {
      for (const path of [testPath, 'package.json']) assert.equal(readFileSync(join(workspace, path), 'utf8'), seedFiles[path])
    },
  }
  return Object.entries(checks).map(([check, run]) => {
    try { run(); return { check, passed: true } }
    catch (error) { return { check, passed: false, error: String(error.message) } }
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checks = await verifyContract(resolve(process.argv[2]))
  console.log(JSON.stringify(checks, null, 2))
  if (checks.some(check => !check.passed)) process.exitCode = 1
}
