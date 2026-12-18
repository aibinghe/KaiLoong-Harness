import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSameSources, captureSources } from './desktop-source-provenance.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = resolve(process.argv[2] || join(root, 'apps/desktop/generated/p1-offline-regression'))
mkdirSync(output, { recursive: true })
const sources = captureSources()
// These are deterministic product regressions, not measurements of model ability.
const families = [
  { name: 'engineering', root, files: ['scripts/integration/toolResultContractReplay.test.ts', 'packages/workbench/src/workbench/runCompletion.test.ts'] },
  { name: 'research', root: resolve(root, '../KaiLoongOs'), files: ['packages/tools/src/webResearchService.test.ts', 'packages/tools/src/webSourceStore.test.ts'] },
  { name: 'deliverables', root: resolve(root, '../KaiLoongOs'), files: ['packages/tools/src/nodeToolExecutor.test.ts', 'packages/tools/src/fileByteRange.test.ts'] },
  { name: 'desktop-interaction', root, args: ['--config', 'apps/desktop/vitest.config.mjs'], files: ['computer/computerSystem.test.ts', 'computer/computerPolicy.test.ts'] },
]
const results = []
for (const family of families) {
  const report = join(output, `${family.name}.json`)
  const started = Date.now()
  let status = 0, log = ''
  try {
    log = execFileSync(join(family.root, 'node_modules/.bin/vitest'), ['run', ...(family.args || []), ...family.files, '--reporter=json', `--outputFile=${report}`],
      { cwd: family.root, encoding: 'utf8', timeout: 90_000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) { status = error.status || 1; log = `${error.stdout || ''}\n${error.stderr || ''}` }
  writeFileSync(join(output, `${family.name}.log`), log)
  let result
  try { result = JSON.parse(readFileSync(report, 'utf8')) } catch { result = { success: false } }
  results.push({ family: family.name, passed: status === 0 && result.success === true && result.numPassedTests > 0,
    elapsedMs: Date.now() - started, tests: result.numTotalTests, passedTests: result.numPassedTests, failedTests: result.numFailedTests })
}
assertSameSources(sources, captureSources())
const report = { schemaVersion: 1, kind: 'offline-product-regression', externalModelCalls: 0,
  environment: { node: process.version, platform: process.platform, arch: process.arch, osRelease: release(), cpu: cpus()[0]?.model },
  repositories: Object.fromEntries(Object.entries(sources).map(([name, value]) => [name, { commit: value.commit, digest: value.digest }])),
  results, passed: results.every(result => result.passed),
  limitations: ['Deterministic fixtures and negative assertions; no live model ability score.', 'PDF/Office/OCR parsing and visual quality are not covered by text-reading checks.', 'Account login, payment and system permissions require separate front-end evidence.', 'The full static desktop-contract suite has a pre-existing welcome-profile-avatar assertion failure; it is not part of these runtime suites.'] }
writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report))
process.exitCode = report.passed ? 0 : 1
