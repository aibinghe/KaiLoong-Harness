#!/usr/bin/env tsx
import { execFile, spawn } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface SweBenchInstance {
  instance_id: string
  repo: string
  base_commit: string
  problem_statement: string
  hints_text?: string
  version?: string
  environment_setup_commit?: string
  FAIL_TO_PASS?: string | string[]
  PASS_TO_PASS?: string | string[]
  [key: string]: unknown
}

export interface SweBenchDatasetFilter {
  instanceId?: string | readonly string[]
  limit?: number
}

export interface SweBenchPredictionRecord {
  instance_id: string
  model_name_or_path: string
  model_patch: string
}

export interface PrepareInstanceWorktreeOptions {
  instance: Pick<SweBenchInstance, 'instance_id' | 'repo' | 'base_commit'>
  reposCacheDir: string
  worktreesDir: string
  remoteUrlResolver?: (repo: string) => string
  signal?: AbortSignal
}

export interface PreparedInstanceWorktree {
  instanceId: string
  repo: string
  baseCommit: string
  mirrorDir: string
  worktreeDir: string
  clonedMirror: boolean
  cleanup: () => Promise<void>
}

export interface SweBenchSolverContext {
  instance: SweBenchInstance
  worktreeDir: string
  prompt: string
  model?: string
  maxTurns?: number
  timeoutMs: number
  signal: AbortSignal
}

export interface SweBenchSolverOutcome {
  modelNameOrPath?: string
  exitCode?: number
  timedOut?: boolean
  error?: string
}

export type SweBenchSolver = (
  context: SweBenchSolverContext,
) => Promise<SweBenchSolverOutcome | void>

export interface RunSweBenchInstanceOptions {
  instance: SweBenchInstance
  outputPath: string
  reposCacheDir: string
  worktreesDir: string
  model?: string
  modelNameOrPath?: string
  maxTurns?: number
  timeoutSec?: number
  skipExisting?: boolean
  completedIds?: Set<string>
  remoteUrlResolver?: (repo: string) => string
  solver?: SweBenchSolver
  signal?: AbortSignal
}

export interface SweBenchInstanceRunResult {
  instanceId: string
  status: 'completed' | 'skipped' | 'timed_out' | 'failed'
  modelNameOrPath: string
  modelPatch: string
  durationMs: number
  worktreeRemoved: boolean
  error?: string
}

export interface RunSweBenchHarnessOptions {
  datasetPath: string
  outputPath: string
  reposCacheDir: string
  worktreesDir: string
  limit?: number
  instanceId?: string | readonly string[]
  concurrency?: number
  maxTurns?: number
  model?: string
  timeoutSec?: number
  remoteUrlResolver?: (repo: string) => string
  solver?: SweBenchSolver
  signal?: AbortSignal
  onProgress?: (result: SweBenchInstanceRunResult, completedCount: number, totalCount: number) => void
}

export interface SweBenchHarnessSummary {
  datasetPath: string
  outputPath: string
  totalInstances: number
  completedCount: number
  skippedCount: number
  timedOutCount: number
  failedCount: number
  nonEmptyPatchCount: number
  durationMs: number
  results: SweBenchInstanceRunResult[]
}

export interface SweBenchCliOptions {
  datasetPath: string
  outputPath: string
  reposCacheDir: string
  worktreesDir: string
  limit?: number
  instanceIds?: string[]
  concurrency: number
  maxTurns: number
  model?: string
  timeoutSec: number
  help?: boolean
}

const DEFAULT_REPOS_CACHE_DIR = '.swebench-cache/repos'
const DEFAULT_WORKTREES_DIR = '.swebench-cache/worktrees'
const DEFAULT_CONCURRENCY = 1
const DEFAULT_MAX_TURNS = 40
const DEFAULT_TIMEOUT_SEC = 900
const GIT_MAX_BUFFER_BYTES = 64 * 1024 * 1024

// Per-mirror-repo and per-output-file async mutexes for concurrency safety
const repoLocks = new Map<string, Promise<void>>()
const outputLocks = new Map<string, Promise<void>>()

async function withKeyLock<T>(locks: Map<string, Promise<void>>, key: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(resolve => {
    release = resolve
  })
  const chained = previous.then(() => current, () => current)
  locks.set(key, chained)

  await previous.catch(() => undefined)
  try {
    return await fn()
  } finally {
    release()
    if (locks.get(key) === chained) {
      locks.delete(key)
    }
  }
}

function sanitizeSlug(raw: string): string {
  return raw.trim().replace(/[^A-Za-z0-9._-]+/g, '__')
}

export function resolveRepoMirrorDir(reposCacheDir: string, repo: string): string {
  const slug = sanitizeSlug(repo)
  if (!slug || slug === '.' || slug === '..') {
    throw new Error(`Invalid SWE-bench repo identifier: "${repo}"`)
  }
  return join(resolve(reposCacheDir), `${slug}.git`)
}

function validateSweBenchRecord(raw: unknown, label: string): SweBenchInstance {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid SWE-bench record at ${label}: expected JSON object`)
  }
  const obj = raw as Record<string, unknown>
  const instanceId = typeof obj.instance_id === 'string' ? obj.instance_id.trim() : ''
  const repo = typeof obj.repo === 'string' ? obj.repo.trim() : ''
  const baseCommit = typeof obj.base_commit === 'string' ? obj.base_commit.trim() : ''
  const problemStatement = typeof obj.problem_statement === 'string' ? obj.problem_statement : ''

  if (!instanceId) {
    throw new Error(`Invalid SWE-bench record at ${label}: missing required string "instance_id"`)
  }
  if (!repo || repo.includes('..') || /\s/.test(repo)) {
    throw new Error(`Invalid SWE-bench record at ${label}: missing or unsafe "repo" (${String(obj.repo)})`)
  }
  if (!baseCommit || baseCommit.startsWith('-') || /\s/.test(baseCommit)) {
    throw new Error(`Invalid SWE-bench record at ${label}: missing or unsafe "base_commit" (${String(obj.base_commit)})`)
  }
  if (!problemStatement.trim()) {
    throw new Error(`Invalid SWE-bench record at ${label}: missing required string "problem_statement"`)
  }

  const hintsText = typeof obj.hints_text === 'string' ? obj.hints_text : ''

  return {
    ...obj,
    instance_id: instanceId,
    repo,
    base_commit: baseCommit,
    problem_statement: problemStatement,
    hints_text: hintsText,
  }
}

/**
 * Loads and validates a SWE-bench Verified / Lite / Full dataset from `.jsonl` or `.json`.
 */
export function loadSweBenchDataset(
  datasetPath: string,
  filter: SweBenchDatasetFilter = {},
): SweBenchInstance[] {
  const absPath = resolve(datasetPath)
  if (!existsSync(absPath)) {
    throw new Error(`SWE-bench dataset file not found: ${absPath}`)
  }

  const content = readFileSync(absPath, 'utf8').replace(/^\uFEFF/, '')
  const trimmed = content.trim()
  if (!trimmed) {
    return []
  }

  let rawItems: Array<{ value: unknown; label: string }> = []
  const isJsonArrayOrDoc = absPath.toLowerCase().endsWith('.json') || trimmed.startsWith('[')

  if (isJsonArrayOrDoc) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (error) {
      // Fallback to JSONL if file starts with `{` on multiple lines
      if (!absPath.toLowerCase().endsWith('.json')) {
        parsed = undefined
      } else {
        throw new Error(
          `Failed to parse JSON dataset ${absPath}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
    }

    if (parsed !== undefined) {
      if (Array.isArray(parsed)) {
        rawItems = parsed.map((value, idx) => ({ value, label: `index ${idx}` }))
      } else if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>
        if (Array.isArray(record.instances)) {
          rawItems = record.instances.map((value, idx) => ({ value, label: `instances[${idx}]` }))
        } else if (Array.isArray(record.data)) {
          rawItems = record.data.map((value, idx) => ({ value, label: `data[${idx}]` }))
        } else if (Array.isArray(record.rows)) {
          rawItems = record.rows.map((value, idx) => ({
            value: value && typeof value === 'object' && 'row' in (value as Record<string, unknown>)
              ? (value as { row: unknown }).row
              : value,
            label: `rows[${idx}]`,
          }))
        } else {
          rawItems = [{ value: parsed, label: 'root' }]
        }
      } else {
        throw new Error(`Invalid JSON root in SWE-bench dataset ${absPath}`)
      }
    }
  }

  if (rawItems.length === 0) {
    const lines = content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!.trim()
      if (!line) continue
      try {
        rawItems.push({ value: JSON.parse(line), label: `line ${i + 1}` })
      } catch (error) {
        throw new Error(
          `Invalid JSONL at ${absPath}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
    }
  }

  let instances = rawItems.map(item => validateSweBenchRecord(item.value, item.label))

  if (filter.instanceId !== undefined) {
    const rawFilter = Array.isArray(filter.instanceId) ? filter.instanceId : [filter.instanceId]
    const targetIds = new Set(
      rawFilter
        .flatMap(entry => String(entry).split(','))
        .map(entry => entry.trim())
        .filter(Boolean),
    )
    if (targetIds.size > 0) {
      instances = instances.filter(inst => targetIds.has(inst.instance_id))
    }
  }

  if (filter.limit !== undefined) {
    if (!Number.isInteger(filter.limit) || filter.limit < 1) {
      throw new Error(`Invalid dataset limit: ${String(filter.limit)} (must be a positive integer)`)
    }
    instances = instances.slice(0, filter.limit)
  }

  return instances
}

async function runGit(
  args: string[],
  options: { cwd?: string; signal?: AbortSignal } = {},
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync('git', args, {
    cwd: options.cwd,
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    signal: options.signal,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  })
  return { stdout, stderr }
}

/**
 * Ensures a bare/mirror Git cache exists for `instance.repo` and checks out a clean
 * detached worktree at `instance.base_commit`.
 */
export async function prepareInstanceWorktree(
  options: PrepareInstanceWorktreeOptions,
): Promise<PreparedInstanceWorktree> {
  const { instance, signal } = options
  const reposCacheRoot = resolve(options.reposCacheDir)
  const worktreesRoot = resolve(options.worktreesDir)
  mkdirSync(reposCacheRoot, { recursive: true })
  mkdirSync(worktreesRoot, { recursive: true })

  const mirrorDir = resolveRepoMirrorDir(reposCacheRoot, instance.repo)
  const instanceSlug = sanitizeSlug(instance.instance_id)
  const worktreeDir = join(worktreesRoot, instanceSlug)
  const resolveRemoteUrl = options.remoteUrlResolver ?? ((repo: string) => `https://github.com/${repo}.git`)

  let clonedMirror = false

  await withKeyLock(repoLocks, mirrorDir, async () => {
    const isCachedBareRepo = existsSync(join(mirrorDir, 'HEAD'))
    if (!isCachedBareRepo) {
      const stagingDir = `${mirrorDir}.cloning-${process.pid}-${Date.now()}`
      rmSync(stagingDir, { recursive: true, force: true })
      try {
        await runGit(['clone', '--mirror', resolveRemoteUrl(instance.repo), stagingDir], { signal })
        if (existsSync(mirrorDir)) {
          rmSync(stagingDir, { recursive: true, force: true })
        } else {
          renameSync(stagingDir, mirrorDir)
          clonedMirror = true
        }
      } catch (error) {
        rmSync(stagingDir, { recursive: true, force: true })
        throw error
      }
    }

    // Verify commit exists in cached mirror; refresh once if missing
    try {
      await runGit(['-C', mirrorDir, 'cat-file', '-e', `${instance.base_commit}^{commit}`], { signal })
    } catch {
      await runGit(['-C', mirrorDir, 'remote', 'update', '--prune'], { signal })
      await runGit(['-C', mirrorDir, 'cat-file', '-e', `${instance.base_commit}^{commit}`], { signal })
    }

    // Remove any stale worktree directory left behind by a previously crashed process
    if (existsSync(worktreeDir)) {
      await runGit(['-C', mirrorDir, 'worktree', 'remove', '--force', worktreeDir]).catch(() => undefined)
      rmSync(worktreeDir, { recursive: true, force: true })
    }
    await runGit(['-C', mirrorDir, 'worktree', 'prune']).catch(() => undefined)

    await runGit(
      ['-C', mirrorDir, 'worktree', 'add', '--detach', '--force', worktreeDir, instance.base_commit],
      { signal },
    )
  })

  let cleanedUp = false
  const cleanup = async (): Promise<void> => {
    if (cleanedUp) return
    cleanedUp = true
    await withKeyLock(repoLocks, mirrorDir, async () => {
      await runGit(['-C', mirrorDir, 'worktree', 'remove', '--force', worktreeDir]).catch(() => undefined)
      if (existsSync(worktreeDir)) {
        rmSync(worktreeDir, { recursive: true, force: true })
      }
      await runGit(['-C', mirrorDir, 'worktree', 'prune']).catch(() => undefined)
    })
  }

  return {
    instanceId: instance.instance_id,
    repo: instance.repo,
    baseCommit: instance.base_commit,
    mirrorDir,
    worktreeDir,
    clonedMirror,
    cleanup,
  }
}

/**
 * Constructs a zero-fluff, engineering-disciplined SWE-bench problem-solving prompt.
 */
export function buildSweBenchPrompt(
  instance: Pick<SweBenchInstance, 'instance_id' | 'repo' | 'base_commit' | 'problem_statement' | 'hints_text'>,
  options: { includeHints?: boolean } = {},
): string {
  const sections: string[] = [
    `You are resolving software engineering issue "${instance.instance_id}" in repository "${instance.repo}" (checked out at commit ${instance.base_commit}).`,
    '',
    '<problem_statement>',
    instance.problem_statement.trim(),
    '</problem_statement>',
  ]

  const hints = instance.hints_text?.trim()
  if (options.includeHints !== false && hints) {
    sections.push('', '<hints>', hints, '</hints>')
  }

  sections.push(
    '',
    '<engineering_workflow>',
    '1. Locate Root Cause: Search and inspect the relevant modules, call sites, and existing unit tests in this workspace to pinpoint the exact root cause and edge cases before editing.',
    '2. Minimal Surgical Patch: Implement the smallest accurate fix at the root cause following existing codebase conventions. Do not refactor unrelated code or alter public signatures unnecessarily.',
    '3. Run Targeted Tests: Execute the relevant test suite or reproduction cases to verify the fix passes and check adjacent tests for regressions.',
    '4. Leave Clean Working Tree: Delete any temporary reproduction scripts, scratch files, or debug print statements before finishing. Do NOT run `git commit`, `git push`, or rewrite Git history; leave all intended source edits in the working tree so `git diff` produces a clean unified patch.',
    '</engineering_workflow>',
  )

  return sections.join('\n')
}

/**
 * Removes temporary untracked runtime/test artifacts and extracts an exact
 * unified diff (`git diff <baseCommit>`) suitable for `swebench.harness.run_evaluation`.
 */
export async function extractCleanModelPatch(
  instanceDir: string,
  baseCommit: string,
): Promise<string> {
  const worktreePath = resolve(instanceDir)
  const commitRef = baseCommit.trim()
  if (!commitRef || commitRef.startsWith('-')) {
    throw new Error(`Invalid baseCommit for diff extraction: "${baseCommit}"`)
  }

  // Ensure agent runtime metadata or accidental staging of .fluxagent / cache files never leaks into diff
  rmSync(join(worktreePath, '.fluxagent'), { recursive: true, force: true })
  await runGit(['reset', '-q', '--', '.fluxagent'], { cwd: worktreePath }).catch(() => undefined)

  // Clean untracked temporary artifacts (leaves tracked modifications and explicitly staged files intact)
  await runGit(['clean', '-fd'], { cwd: worktreePath }).catch(() => undefined)

  const { stdout } = await runGit(
    [
      '-c',
      'core.quotepath=false',
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--full-index',
      commitRef,
      '--',
      '.',
      ':(exclude).fluxagent',
    ],
    { cwd: worktreePath },
  )

  if (!stdout.trim()) {
    return ''
  }
  return stdout.endsWith('\n') ? stdout : `${stdout}\n`
}

/**
 * Reads already-persisted `instance_id` entries from an existing `predictions.jsonl` file
 * to enable zero-rework checkpoint resume.
 */
export function loadCompletedPredictionIds(outputPath: string): Set<string> {
  const completed = new Set<string>()
  const absOutput = resolve(outputPath)
  if (!existsSync(absOutput)) return completed

  const content = readFileSync(absOutput, 'utf8')
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    try {
      const parsed = JSON.parse(line) as Partial<SweBenchPredictionRecord>
      if (typeof parsed.instance_id === 'string' && parsed.instance_id.trim()) {
        completed.add(parsed.instance_id.trim())
      }
    } catch {
      // Ignore incomplete trailing line from an abruptly terminated prior run
    }
  }
  return completed
}

function terminateChildTree(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, signal)
      return
    } catch {
      // Fall back to direct child signal
    }
  }
  try {
    process.kill(pid, signal)
  } catch {
    // Process already exited
  }
}

/**
 * Default solver driving `fluxagent -p` (`FluxAgent-TUI/src/cli.ts`) in headless full-approval mode
 * with strict wall-clock timeout and process-group cleanup.
 */
export function createCliSweBenchSolver(options?: {
  cliEntryPath?: string
  extraEnv?: NodeJS.ProcessEnv
}): SweBenchSolver {
  const defaultCliEntry = resolve(fileURLToPath(new URL('../../FluxAgent-TUI/src/cli.ts', import.meta.url)))
  const cliEntryPath = options?.cliEntryPath ? resolve(options.cliEntryPath) : defaultCliEntry

  return async (ctx: SweBenchSolverContext): Promise<SweBenchSolverOutcome> => {
    const cliArgs = [
      '--import',
      'tsx',
      cliEntryPath,
      '-p',
      ctx.prompt,
      '--approval',
      'full',
      '--output-format',
      'json',
    ]
    if (ctx.maxTurns !== undefined) {
      cliArgs.push('--max-turns', String(ctx.maxTurns))
    }
    if (ctx.model) {
      cliArgs.push('--model', ctx.model)
    }

    return new Promise<SweBenchSolverOutcome>(resolveOutcome => {
      let stdout = ''
      let stderr = ''
      let timedOut = false
      let settled = false
      let killEscalationTimer: ReturnType<typeof setTimeout> | undefined

      const child = spawn(process.execPath, cliArgs, {
        cwd: ctx.worktreeDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        env: {
          ...process.env,
          ...options?.extraEnv,
        },
      })

      const stopChild = () => {
        terminateChildTree(child.pid, 'SIGTERM')
        killEscalationTimer = setTimeout(() => {
          terminateChildTree(child.pid, 'SIGKILL')
        }, 3_000)
        killEscalationTimer.unref?.()
      }

      const timeoutTimer = setTimeout(() => {
        timedOut = true
        stopChild()
      }, ctx.timeoutMs)
      timeoutTimer.unref?.()

      const onAbort = () => {
        stopChild()
      }
      if (ctx.signal.aborted) {
        onAbort()
      } else {
        ctx.signal.addEventListener('abort', onAbort, { once: true })
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdout.length < 2 * 1024 * 1024) stdout += chunk.toString('utf8')
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < 512 * 1024) stderr += chunk.toString('utf8')
      })

      const finish = (exitCode: number | null, spawnError?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timeoutTimer)
        if (killEscalationTimer) clearTimeout(killEscalationTimer)
        ctx.signal.removeEventListener('abort', onAbort)

        let reportedModel: string | undefined
        const lastLine = stdout.trim().split(/\r?\n/).at(-1)
        if (lastLine) {
          try {
            const parsed = JSON.parse(lastLine) as { model?: unknown; error?: unknown }
            if (typeof parsed.model === 'string' && parsed.model.trim()) {
              reportedModel = parsed.model.trim()
            }
          } catch {
            // Non-JSON stdout tail
          }
        }

        resolveOutcome({
          modelNameOrPath: reportedModel ?? ctx.model,
          exitCode: exitCode ?? 1,
          timedOut,
          error: spawnError?.message || (exitCode !== 0 && stderr.trim() ? stderr.trim().slice(0, 500) : undefined),
        })
      }

      child.once('error', err => finish(1, err))
      child.once('close', code => finish(code))
    })
  }
}

async function appendPredictionJsonl(
  outputPath: string,
  record: SweBenchPredictionRecord,
): Promise<void> {
  const absOutput = resolve(outputPath)
  await withKeyLock(outputLocks, absOutput, async () => {
    mkdirSync(dirname(absOutput), { recursive: true })
    appendFileSync(absOutput, `${JSON.stringify(record)}\n`, 'utf8')
  })
}

/**
 * Solves a single SWE-bench instance end-to-end:
 * resume check -> git mirror + detached worktree -> bounded agent run -> unified diff extraction ->
 * atomic JSONL append -> deterministic worktree removal.
 */
export async function runSweBenchInstance(
  options: RunSweBenchInstanceOptions,
): Promise<SweBenchInstanceRunResult> {
  const startedAt = Date.now()
  const absOutputPath = resolve(options.outputPath)
  const skipExisting = options.skipExisting ?? true
  const defaultModelLabel = options.modelNameOrPath || options.model || 'fluxagent'

  const existingIds = options.completedIds ?? (skipExisting ? loadCompletedPredictionIds(absOutputPath) : undefined)
  if (skipExisting && existingIds?.has(options.instance.instance_id)) {
    return {
      instanceId: options.instance.instance_id,
      status: 'skipped',
      modelNameOrPath: defaultModelLabel,
      modelPatch: '',
      durationMs: Math.max(0, Date.now() - startedAt),
      worktreeRemoved: true,
    }
  }

  const timeoutSec = options.timeoutSec ?? DEFAULT_TIMEOUT_SEC
  const timeoutMs = Math.max(100, Math.floor(timeoutSec * 1_000))
  const solver = options.solver ?? createCliSweBenchSolver()

  let prepared: PreparedInstanceWorktree | undefined
  let worktreeRemoved = false

  try {
    prepared = await prepareInstanceWorktree({
      instance: options.instance,
      reposCacheDir: options.reposCacheDir,
      worktreesDir: options.worktreesDir,
      remoteUrlResolver: options.remoteUrlResolver,
      signal: options.signal,
    })

    const prompt = buildSweBenchPrompt(options.instance)
    const timeoutController = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      timeoutController.abort(new Error(`Instance ${options.instance.instance_id} timed out after ${timeoutSec}s`))
    }, timeoutMs)
    timer.unref?.()

    const onParentAbort = () => timeoutController.abort(options.signal?.reason)
    if (options.signal) {
      if (options.signal.aborted) onParentAbort()
      else options.signal.addEventListener('abort', onParentAbort, { once: true })
    }

    let solverOutcome: SweBenchSolverOutcome | void
    let solverError: string | undefined
    try {
      solverOutcome = await Promise.race([
        solver({
          instance: options.instance,
          worktreeDir: prepared.worktreeDir,
          prompt,
          model: options.model,
          maxTurns: options.maxTurns,
          timeoutMs,
          signal: timeoutController.signal,
        }),
        new Promise<SweBenchSolverOutcome>(resolveTimeout => {
          timeoutController.signal.addEventListener(
            'abort',
            () => {
              resolveTimeout({
                timedOut: timedOut,
                error: timedOut
                  ? `Timed out after ${timeoutSec}s`
                  : 'Aborted by caller signal',
              })
            },
            { once: true },
          )
        }),
      ])
    } catch (error) {
      solverError = error instanceof Error ? error.message : String(error)
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onParentAbort)
    }

    if (options.signal?.aborted) {
      throw new Error(`Aborted while running ${options.instance.instance_id}`)
    }

    const modelPatch = await extractCleanModelPatch(prepared.worktreeDir, options.instance.base_commit)
    const effectiveModelName =
      options.modelNameOrPath
      || (solverOutcome && solverOutcome.modelNameOrPath
        ? `fluxagent/${solverOutcome.modelNameOrPath}`
        : options.model
          ? `fluxagent/${options.model}`
          : 'fluxagent')

    const didTimeout = Boolean(timedOut || solverOutcome?.timedOut)
    const combinedError = solverError ?? solverOutcome?.error

    if (solverError && !modelPatch) {
      return {
        instanceId: options.instance.instance_id,
        status: 'failed',
        modelNameOrPath: effectiveModelName,
        modelPatch: '',
        durationMs: Math.max(0, Date.now() - startedAt),
        worktreeRemoved: true,
        error: combinedError,
      }
    }

    const prediction: SweBenchPredictionRecord = {
      instance_id: options.instance.instance_id,
      model_name_or_path: effectiveModelName,
      model_patch: modelPatch,
    }
    await appendPredictionJsonl(absOutputPath, prediction)
    existingIds?.add(options.instance.instance_id)

    return {
      instanceId: options.instance.instance_id,
      status: didTimeout ? 'timed_out' : 'completed',
      modelNameOrPath: effectiveModelName,
      modelPatch,
      durationMs: Math.max(0, Date.now() - startedAt),
      worktreeRemoved: true,
      ...(combinedError ? { error: combinedError } : {}),
    }
  } finally {
    if (prepared) {
      await prepared.cleanup()
      worktreeRemoved = !existsSync(prepared.worktreeDir)
    }
    void worktreeRemoved
  }
}

/**
 * Executes a full SWE-bench evaluation batch with bounded worker concurrency and resume support.
 */
export async function runSweBenchHarness(
  options: RunSweBenchHarnessOptions,
): Promise<SweBenchHarnessSummary> {
  const startedAt = Date.now()
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY))
  const instances = loadSweBenchDataset(options.datasetPath, {
    instanceId: options.instanceId,
    limit: options.limit,
  })
  const completedIds = loadCompletedPredictionIds(options.outputPath)
  const results: SweBenchInstanceRunResult[] = new Array(instances.length)
  let cursor = 0
  let finishedCount = 0

  const worker = async (): Promise<void> => {
    if (options.signal?.aborted) return
    const index = cursor
    cursor += 1
    if (index >= instances.length) return

    const instance = instances[index]!
    const res = await runSweBenchInstance({
      instance,
      outputPath: options.outputPath,
      reposCacheDir: options.reposCacheDir,
      worktreesDir: options.worktreesDir,
      model: options.model,
      maxTurns: options.maxTurns ?? DEFAULT_MAX_TURNS,
      timeoutSec: options.timeoutSec ?? DEFAULT_TIMEOUT_SEC,
      skipExisting: true,
      completedIds,
      remoteUrlResolver: options.remoteUrlResolver,
      solver: options.solver,
      signal: options.signal,
    })
    results[index] = res
    finishedCount += 1
    options.onProgress?.(res, finishedCount, instances.length)
    await worker()
  }

  const workerCount = Math.min(concurrency, Math.max(1, instances.length))
  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  const settledResults = results.filter((item): item is SweBenchInstanceRunResult => Boolean(item))
  return {
    datasetPath: resolve(options.datasetPath),
    outputPath: resolve(options.outputPath),
    totalInstances: instances.length,
    completedCount: settledResults.filter(r => r.status === 'completed').length,
    skippedCount: settledResults.filter(r => r.status === 'skipped').length,
    timedOutCount: settledResults.filter(r => r.status === 'timed_out').length,
    failedCount: settledResults.filter(r => r.status === 'failed').length,
    nonEmptyPatchCount: settledResults.filter(r => r.modelPatch.trim().length > 0).length,
    durationMs: Math.max(0, Date.now() - startedAt),
    results: settledResults,
  }
}

function parsePositiveNumberFlag(flagName: string, raw: string | undefined, integerOnly: boolean): number {
  if (!raw || !raw.trim()) {
    throw new Error(`Missing value for ${flagName}`)
  }
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0 || (integerOnly && !Number.isInteger(parsed))) {
    throw new Error(`Invalid value for ${flagName}: "${raw}" (expected positive ${integerOnly ? 'integer' : 'number'})`)
  }
  return parsed
}

export function parseSweBenchCliArgs(argv: readonly string[]): SweBenchCliOptions {
  let datasetPath = ''
  let outputPath = 'predictions.jsonl'
  let reposCacheDir = DEFAULT_REPOS_CACHE_DIR
  let worktreesDir = DEFAULT_WORKTREES_DIR
  let limit: number | undefined
  const instanceIds: string[] = []
  let concurrency = DEFAULT_CONCURRENCY
  let maxTurns = DEFAULT_MAX_TURNS
  let model: string | undefined
  let timeoutSec = DEFAULT_TIMEOUT_SEC
  let help = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    const eqIndex = arg.startsWith('--') ? arg.indexOf('=') : -1
    const flag = eqIndex >= 0 ? arg.slice(0, eqIndex) : arg
    const nextVal = () => {
      if (eqIndex >= 0) return arg.slice(eqIndex + 1)
      const candidate = argv[i + 1]
      if (candidate === undefined || candidate.startsWith('-')) return undefined
      i += 1
      return candidate
    }

    switch (flag) {
      case '-h':
      case '--help':
        help = true
        break
      case '--dataset':
        datasetPath = nextVal()?.trim() ?? ''
        if (!datasetPath) throw new Error('Missing value for --dataset')
        break
      case '--output':
        outputPath = nextVal()?.trim() ?? ''
        if (!outputPath) throw new Error('Missing value for --output')
        break
      case '--repos-cache':
        reposCacheDir = nextVal()?.trim() ?? ''
        if (!reposCacheDir) throw new Error('Missing value for --repos-cache')
        break
      case '--worktrees-dir':
        worktreesDir = nextVal()?.trim() ?? ''
        if (!worktreesDir) throw new Error('Missing value for --worktrees-dir')
        break
      case '--limit':
        limit = parsePositiveNumberFlag('--limit', nextVal(), true)
        break
      case '--instance-id': {
        const idVal = nextVal()?.trim() ?? ''
        if (!idVal) throw new Error('Missing value for --instance-id')
        for (const item of idVal.split(',')) {
          if (item.trim()) instanceIds.push(item.trim())
        }
        break
      }
      case '--concurrency':
        concurrency = parsePositiveNumberFlag('--concurrency', nextVal(), true)
        break
      case '--max-turns':
        maxTurns = parsePositiveNumberFlag('--max-turns', nextVal(), true)
        break
      case '--model':
        model = nextVal()?.trim() ?? ''
        if (!model) throw new Error('Missing value for --model')
        break
      case '--timeout-sec':
        timeoutSec = parsePositiveNumberFlag('--timeout-sec', nextVal(), false)
        break
      default:
        throw new Error(`Unknown CLI option: ${arg}`)
    }
  }

  if (!help && !datasetPath) {
    throw new Error('Required flag --dataset <path.jsonl> is missing.')
  }

  return {
    datasetPath,
    outputPath,
    reposCacheDir,
    worktreesDir,
    ...(limit !== undefined ? { limit } : {}),
    ...(instanceIds.length > 0 ? { instanceIds } : {}),
    concurrency,
    maxTurns,
    ...(model ? { model } : {}),
    timeoutSec,
    ...(help ? { help: true } : {}),
  }
}

export function formatSweBenchUsage(): string {
  return [
    'Usage: tsx scripts/swebench-harness.ts --dataset <path.jsonl> [options]',
    '',
    'Options:',
    '  --dataset <path.jsonl>       Path to SWE-bench Verified/Lite JSONL or JSON dataset (required)',
    '  --output <predictions.jsonl> Output predictions JSONL path (default: predictions.jsonl)',
    '  --repos-cache <dir>          Local Git bare/mirror cache directory (default: .swebench-cache/repos)',
    '  --worktrees-dir <dir>        Temporary detached worktree directory (default: .swebench-cache/worktrees)',
    '  --limit <n>                  Maximum number of instances to evaluate',
    '  --instance-id <id>           Evaluate specific instance ID(s) (comma-separated or repeatable)',
    '  --concurrency <k>            Number of parallel instance workers (default: 1)',
    '  --max-turns <n>              Maximum agent turns per instance (default: 40)',
    '  --model <id>                 Model identifier override passed to FluxAgent',
    '  --timeout-sec <sec>          Per-instance wall-clock timeout in seconds (default: 900)',
    '  -h, --help                   Display this help message',
  ].join('\n')
}

async function main(): Promise<void> {
  const cli = parseSweBenchCliArgs(process.argv.slice(2))
  if (cli.help) {
    console.log(formatSweBenchUsage())
    return
  }

  const abortController = new AbortController()
  const onSigInt = () => abortController.abort(new Error('Interrupted by SIGINT'))
  process.once('SIGINT', onSigInt)

  try {
    const summary = await runSweBenchHarness({
      datasetPath: cli.datasetPath,
      outputPath: cli.outputPath,
      reposCacheDir: cli.reposCacheDir,
      worktreesDir: cli.worktreesDir,
      limit: cli.limit,
      instanceId: cli.instanceIds,
      concurrency: cli.concurrency,
      maxTurns: cli.maxTurns,
      model: cli.model,
      timeoutSec: cli.timeoutSec,
      signal: abortController.signal,
      onProgress: (res, done, total) => {
        const patchStatus = res.modelPatch.trim() ? `${res.modelPatch.split('\n').length} diff lines` : 'empty patch'
        console.log(
          `[${done}/${total}] ${res.instanceId} -> ${res.status} (${patchStatus}, ${(res.durationMs / 1000).toFixed(1)}s)`,
        )
      },
    })

    console.log(
      [
        '',
        'SWE-bench Harness Summary:',
        `  Total:       ${summary.totalInstances}`,
        `  Completed:   ${summary.completedCount} (${summary.nonEmptyPatchCount} non-empty patches)`,
        `  Skipped:     ${summary.skippedCount}`,
        `  Timed out:   ${summary.timedOutCount}`,
        `  Failed:      ${summary.failedCount}`,
        `  Predictions: ${summary.outputPath}`,
      ].join('\n'),
    )
    if (summary.failedCount > 0) {
      process.exitCode = 1
    }
  } finally {
    process.removeListener('SIGINT', onSigInt)
  }
}

const isMainModule =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMainModule) {
  main().catch(error => {
    console.error(`SWE-bench harness error: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
