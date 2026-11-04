/** Current React streaming contract, exercised in the shared real Electron harness. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { repositoryRoot } from './workspace-packages.mjs'

const output = resolve(process.env.FLUXAGENT_STREAMING_TEXT_QA_DIR || resolve(repositoryRoot, 'apps/desktop/generated/streaming-text-ui-qa'))
await mkdir(output, { recursive: true })
const paths = ['packages/renderer/src/richContent.ts', 'packages/renderer/src/richContentReact.ts', 'packages/renderer/src/streamingMarkdown.ts', 'packages/renderer/src/taskExecutionFlowReact.tsx', 'scripts/fixtures/streaming-text.ts']
const hashes = Object.fromEntries(await Promise.all(paths.map(async path => [path, createHash('sha256').update(await readFile(resolve(repositoryRoot, path))).digest('hex')])))
await writeFile(resolve(output, 'manifest.json'), JSON.stringify({ frozenAt: new Date().toISOString(), contract: 'React streaming text and disclosure lifecycle', sources: hashes }, null, 2))
const env = { ...process.env, FLUXAGENT_RENDERER_QA_DIR: output }
delete env.ELECTRON_RUN_AS_NODE
const child = spawnSync(process.execPath, [resolve(repositoryRoot, 'scripts/qa-renderer.mjs'), 'scripts/fixtures/streaming-text.ts'], { cwd: repositoryRoot, env, stdio: 'inherit', timeout: 90_000 })
if (child.error) throw child.error
if (child.status !== 0) process.exit(child.status || 1)
const result = JSON.parse(await readFile(resolve(output, 'result.json'), 'utf8'))
assert.equal(result.ok, true, 'React streaming text checks failed')
