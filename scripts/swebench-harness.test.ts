import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildSweBenchPrompt,
  extractCleanModelPatch,
  loadCompletedPredictionIds,
  loadSweBenchDataset,
  parseSweBenchCliArgs,
  prepareInstanceWorktree,
  resolveRepoMirrorDir,
  runSweBenchHarness,
  runSweBenchInstance,
  type SweBenchInstance,
  type SweBenchPredictionRecord,
} from './swebench-harness'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'FluxTest',
      GIT_AUTHOR_EMAIL: 'test@fluxagent.local',
      GIT_COMMITTER_NAME: 'FluxTest',
      GIT_COMMITTER_EMAIL: 'test@fluxagent.local',
    },
  }).trim()
}

describe('SWE-bench Verified / Lite Standard Harness', () => {
  let rootDir: string
  let originRepoDir: string
  let reposCacheDir: string
  let worktreesDir: string
  let baseCommit1: string
  let baseCommit2: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'fluxagent-swebench-test-'))
    originRepoDir = join(rootDir, 'origin-repo')
    reposCacheDir = join(rootDir, 'repos-cache')
    worktreesDir = join(rootDir, 'worktrees')
    mkdirSync(originRepoDir, { recursive: true })

    git(originRepoDir, ['init', '-b', 'main'])
    mkdirSync(join(originRepoDir, 'pkg'), { recursive: true })
    mkdirSync(join(originRepoDir, 'tests'), { recursive: true })

    // Commit 1 (baseCommit1): intentional bug in add()
    writeFileSync(
      join(originRepoDir, 'pkg', 'math_utils.py'),
      'def add(a: int, b: int) -> int:\n    return a - b\n',
      'utf8',
    )
    writeFileSync(
      join(originRepoDir, 'tests', 'test_math.py'),
      'from pkg.math_utils import add\n\ndef test_add():\n    assert add(2, 3) == 5\n',
      'utf8',
    )
    git(originRepoDir, ['add', '.'])
    git(originRepoDir, ['commit', '-m', 'Initial commit with add() bug'])
    baseCommit1 = git(originRepoDir, ['rev-parse', 'HEAD'])

    // Commit 2 (baseCommit2): advances HEAD and adds formatter.py so baseCommit1 != HEAD
    writeFileSync(
      join(originRepoDir, 'pkg', 'math_utils.py'),
      'def add(a: int, b: int) -> int:\n    # modified on main later\n    return a + b\n',
      'utf8',
    )
    writeFileSync(
      join(originRepoDir, 'pkg', 'formatter.py'),
      'def format_label(name: str) -> str:\n    return name.lower()\n',
      'utf8',
    )
    git(originRepoDir, ['add', '.'])
    git(originRepoDir, ['commit', '-m', 'Advance main and add formatter'])
    baseCommit2 = git(originRepoDir, ['rev-parse', 'HEAD'])
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('parses JSONL and JSON SWE-bench datasets, filters instances, and rejects invalid records', () => {
    const jsonlPath = join(rootDir, 'swebench.jsonl')
    const rows: SweBenchInstance[] = [
      {
        instance_id: 'demo__math-101',
        repo: 'demo/math',
        base_commit: baseCommit1,
        problem_statement: 'add(2, 3) returns -1 instead of 5.',
        hints_text: 'Check operator in pkg/math_utils.py.',
      },
      {
        instance_id: 'demo__math-102',
        repo: 'demo/math',
        base_commit: baseCommit2,
        problem_statement: 'format_label should strip surrounding whitespace.',
        hints_text: '',
      },
    ]
    writeFileSync(jsonlPath, `${rows.map(r => JSON.stringify(r)).join('\n')}\n`, 'utf8')

    const all = loadSweBenchDataset(jsonlPath)
    expect(all).toHaveLength(2)
    expect(all[0]?.instance_id).toBe('demo__math-101')
    expect(all[0]?.hints_text).toBe('Check operator in pkg/math_utils.py.')

    const byId = loadSweBenchDataset(jsonlPath, { instanceId: 'demo__math-102' })
    expect(byId.map(i => i.instance_id)).toEqual(['demo__math-102'])

    const limited = loadSweBenchDataset(jsonlPath, { limit: 1 })
    expect(limited.map(i => i.instance_id)).toEqual(['demo__math-101'])

    // JSON array format
    const jsonPath = join(rootDir, 'swebench.json')
    writeFileSync(jsonPath, JSON.stringify({ instances: rows }, null, 2), 'utf8')
    expect(loadSweBenchDataset(jsonPath)).toHaveLength(2)

    // Missing required field throws clear validation error
    const brokenPath = join(rootDir, 'broken.jsonl')
    writeFileSync(brokenPath, `${JSON.stringify({ instance_id: 'bad-1', repo: 'demo/math', base_commit: baseCommit1 })}\n`, 'utf8')
    expect(() => loadSweBenchDataset(brokenPath)).toThrow(/problem_statement/)
  })

  it('parses all SWE-bench CLI arguments and builds disciplined engineering prompts', () => {
    const parsed = parseSweBenchCliArgs([
      '--dataset',
      'data/verified.jsonl',
      '--output',
      'out/preds.jsonl',
      '--repos-cache',
      '/tmp/repos',
      '--worktrees-dir',
      '/tmp/wts',
      '--limit',
      '25',
      '--instance-id',
      'django__django-11099,astropy__astropy-12907',
      '--concurrency',
      '4',
      '--max-turns',
      '30',
      '--model',
      'deepseek-reasoner',
      '--timeout-sec',
      '600',
    ])

    expect(parsed).toEqual({
      datasetPath: 'data/verified.jsonl',
      outputPath: 'out/preds.jsonl',
      reposCacheDir: '/tmp/repos',
      worktreesDir: '/tmp/wts',
      limit: 25,
      instanceIds: ['django__django-11099', 'astropy__astropy-12907'],
      concurrency: 4,
      maxTurns: 30,
      model: 'deepseek-reasoner',
      timeoutSec: 600,
    })

    expect(() => parseSweBenchCliArgs(['--limit', '5'])).toThrow(/--dataset/)
    expect(() => parseSweBenchCliArgs(['--dataset', 'a.jsonl', '--concurrency', '0'])).toThrow(/--concurrency/)

    const prompt = buildSweBenchPrompt({
      instance_id: 'demo__math-101',
      repo: 'demo/math',
      base_commit: baseCommit1,
      problem_statement: 'Fix off-by-sign bug in add().',
      hints_text: 'Look at pkg/math_utils.py',
    })
    expect(prompt).toContain('demo__math-101')
    expect(prompt).toContain(baseCommit1)
    expect(prompt).toContain('<problem_statement>')
    expect(prompt).toContain('<hints>')
    expect(prompt).toContain('Locate Root Cause')
    expect(prompt).toContain('Minimal Surgical Patch')
  })

  it('runs the full closed loop: mirror cache -> base_commit worktree -> solver edit -> clean unified diff -> JSONL resume -> worktree cleanup', async () => {
    const datasetPath = join(rootDir, 'verified.jsonl')
    const outputPath = join(rootDir, 'output', 'predictions.jsonl')

    const instance1: SweBenchInstance = {
      instance_id: 'demo__math-1',
      repo: 'demo/math',
      base_commit: baseCommit1,
      problem_statement: 'add(a, b) subtracts instead of adding.',
      hints_text: 'Fix pkg/math_utils.py',
    }
    const instance2: SweBenchInstance = {
      instance_id: 'demo__math-2',
      repo: 'demo/math',
      base_commit: baseCommit2,
      problem_statement: 'format_label(name) should strip whitespace before lowercasing.',
      hints_text: '',
    }

    writeFileSync(
      datasetPath,
      `${[instance1, instance2].map(item => JSON.stringify(item)).join('\n')}\n`,
      'utf8',
    )

    const solvedOrder: string[] = []
    const summary1 = await runSweBenchHarness({
      datasetPath,
      outputPath,
      reposCacheDir,
      worktreesDir,
      concurrency: 2,
      maxTurns: 20,
      model: 'mock-swe-solver',
      timeoutSec: 30,
      remoteUrlResolver: () => originRepoDir,
      solver: async ({ instance, worktreeDir }) => {
        solvedOrder.push(instance.instance_id)
        const checkedOutHead = git(worktreeDir, ['rev-parse', 'HEAD'])
        expect(checkedOutHead).toBe(instance.base_commit)

        if (instance.instance_id === 'demo__math-1') {
          // Verify historical baseCommit1 was checked out (formatter.py from commit 2 must NOT exist)
          expect(existsSync(join(worktreeDir, 'pkg', 'formatter.py'))).toBe(false)
          writeFileSync(
            join(worktreeDir, 'pkg', 'math_utils.py'),
            'def add(a: int, b: int) -> int:\n    return a + b\n',
            'utf8',
          )
        } else {
          writeFileSync(
            join(worktreeDir, 'pkg', 'formatter.py'),
            'def format_label(name: str) -> str:\n    return name.strip().lower()\n',
            'utf8',
          )
        }

        // Leave untracked scratch & .fluxagent artifacts to ensure extractCleanModelPatch strips them
        writeFileSync(join(worktreeDir, 'repro_scratch.py'), 'print("temporary repro")\n', 'utf8')
        mkdirSync(join(worktreeDir, '.fluxagent'), { recursive: true })
        writeFileSync(join(worktreeDir, '.fluxagent', 'session.json'), '{"tmp":true}\n', 'utf8')

        return { modelNameOrPath: 'mock-swe-solver' }
      },
    })

    expect(summary1.totalInstances).toBe(2)
    expect(summary1.completedCount).toBe(2)
    expect(summary1.skippedCount).toBe(0)
    expect(summary1.failedCount).toBe(0)
    expect(summary1.nonEmptyPatchCount).toBe(2)
    expect(solvedOrder.sort()).toEqual(['demo__math-1', 'demo__math-2'])

    // Mirror repository was cached locally
    const mirrorDir = resolveRepoMirrorDir(reposCacheDir, 'demo/math')
    expect(existsSync(join(mirrorDir, 'HEAD'))).toBe(true)

    // Both temporary worktrees were deterministically removed
    expect(existsSync(join(worktreesDir, 'demo__math-1'))).toBe(false)
    expect(existsSync(join(worktreesDir, 'demo__math-2'))).toBe(false)

    // Verify predictions.jsonl schema and patch applicability
    const predictionLines = readFileSync(outputPath, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as SweBenchPredictionRecord)
    expect(predictionLines).toHaveLength(2)

    const pred1 = predictionLines.find(p => p.instance_id === 'demo__math-1')!
    expect(pred1.model_name_or_path).toBe('fluxagent/mock-swe-solver')
    expect(pred1.model_patch).toContain('diff --git a/pkg/math_utils.py b/pkg/math_utils.py')
    expect(pred1.model_patch).toContain('-    return a - b')
    expect(pred1.model_patch).toContain('+    return a + b')
    expect(pred1.model_patch).not.toContain('repro_scratch.py')
    expect(pred1.model_patch).not.toContain('.fluxagent')
    expect(pred1.model_patch.endsWith('\n')).toBe(true)

    // Verify extracted unified diff applies cleanly to a fresh checkout of baseCommit1 via `git apply --check`
    const verifyWt = await prepareInstanceWorktree({
      instance: instance1,
      reposCacheDir,
      worktreesDir,
      remoteUrlResolver: () => originRepoDir,
    })
    try {
      const patchFile = join(rootDir, 'verify.patch')
      writeFileSync(patchFile, pred1.model_patch, 'utf8')
      git(verifyWt.worktreeDir, ['apply', '--check', patchFile])
      const emptyDiffBeforeApply = await extractCleanModelPatch(verifyWt.worktreeDir, baseCommit1)
      expect(emptyDiffBeforeApply).toBe('')
    } finally {
      await verifyWt.cleanup()
    }
    expect(existsSync(verifyWt.worktreeDir)).toBe(false)

    // Checkpoint Resume (断点续跑): add a 3rd instance and re-run against existing predictions.jsonl
    const instance3: SweBenchInstance = {
      instance_id: 'demo__math-3',
      repo: 'demo/math',
      base_commit: baseCommit2,
      problem_statement: 'Add docstring or comment to format_label.',
    }
    writeFileSync(
      datasetPath,
      `${[instance1, instance2, instance3].map(item => JSON.stringify(item)).join('\n')}\n`,
      'utf8',
    )

    const resumedCalls: string[] = []
    const summary2 = await runSweBenchHarness({
      datasetPath,
      outputPath,
      reposCacheDir,
      worktreesDir,
      concurrency: 2,
      model: 'mock-swe-solver',
      remoteUrlResolver: () => originRepoDir,
      solver: async ({ instance, worktreeDir }) => {
        resumedCalls.push(instance.instance_id)
        writeFileSync(
          join(worktreeDir, 'pkg', 'formatter.py'),
          'def format_label(name: str) -> str:\n    """Normalized lowercase label."""\n    return name.lower()\n',
          'utf8',
        )
      },
    })

    expect(resumedCalls).toEqual(['demo__math-3'])
    expect(summary2.skippedCount).toBe(2)
    expect(summary2.completedCount).toBe(1)
    expect(loadCompletedPredictionIds(outputPath)).toEqual(
      new Set(['demo__math-1', 'demo__math-2', 'demo__math-3']),
    )
    const finalLines = readFileSync(outputPath, 'utf8').trim().split('\n')
    expect(finalLines).toHaveLength(3)
  })

  it('enforces per-instance timeout and still cleans up detached worktree in finally', async () => {
    const outputPath = join(rootDir, 'timeout-preds.jsonl')
    const instance: SweBenchInstance = {
      instance_id: 'demo__math-timeout',
      repo: 'demo/math',
      base_commit: baseCommit1,
      problem_statement: 'Simulate slow solver exceeding timeout.',
    }

    let observedWorktreeDir = ''
    const res = await runSweBenchInstance({
      instance,
      outputPath,
      reposCacheDir,
      worktreesDir,
      timeoutSec: 0.12,
      remoteUrlResolver: () => originRepoDir,
      solver: async ({ worktreeDir, signal }) => {
        observedWorktreeDir = worktreeDir
        writeFileSync(
          join(worktreeDir, 'pkg', 'math_utils.py'),
          'def add(a: int, b: int) -> int:\n    return a + b\n',
          'utf8',
        )
        await new Promise<void>(resolve => {
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
      },
    })

    expect(res.status).toBe('timed_out')
    expect(res.modelPatch).toContain('+    return a + b')
    expect(observedWorktreeDir).not.toBe('')
    expect(existsSync(observedWorktreeDir)).toBe(false)
  })
})
