import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { AgentEventType } from '@fluxos/agent-runtime/agentEngine'
import type { TaskTreeNode } from '@fluxos/agent-runtime/taskManager'
import type { AgentAttachment, AgentMode, AgentTurn, ApprovalPolicy, CapabilityProfile, NativeReasoningConfig, ReasoningEffort, TaskStatus } from '@fluxos/contracts/agentTypes'
import type { GitIntegrationState } from '@fluxos/contracts/gitTypes'
import type { RuntimeTask } from '@fluxos/contracts/runtimeTaskTypes'
import type { ModelPreset } from '@fluxos/contracts/modelConfigTypes'
import {
  createApiConfigProfile, getActiveApiConfigProfile, getApiConfigProfiles, loadConfig, saveApiConfigProfile, saveConfig, switchActiveApiConfig,
  type FluxAgentConfig, type FluxAgentProvider,
} from '@fluxos/models/config'
import { discoverModelPresets, type ModelDiscoveryResult } from '@fluxos/models/modelDiscovery'
import { loadMcpSettings, type UntrustedMcpServer } from '@fluxos/extensions/mcp/settings'
import { CapabilityBoundary } from '@fluxos/tools/capabilityBoundary'
import { FLUXAGENT_RULE_FILES, loadAllMemoryGroups } from '@fluxos/tools/memory/loaders'
import { WorkspaceSearch } from '@fluxos/tools/workspaceSearch'
import { normalizeNativeReasoningConfig } from '@fluxos/models/modelRegistry'
import { ConversationRepositoryV2 } from '@fluxos/conversations/conversations/conversationRepositoryV2'
import type { ConversationMeta } from '@fluxos/conversations/conversations/types'
import { writeFileAtomicSync } from '@fluxos/platform/fileIO'
import { configureActiveProfilePaths, defaultActiveProfilePaths } from '@fluxos/platform/profilePaths'
import {
  InstallationProfileRegistry,
  ProfileArchiveImporter,
  ProfileLifecycleCoordinator,
  WorkspaceBindingService,
  type ProfileContext,
  type WorkspaceBindingRecord,
} from '@fluxos/profiles'
import { getGeekArsenalSummary, type GeekArsenalSummary, type SessionFlavor } from '@fluxos/geek'
import { ConversationSession, type RunSettlement } from './conversationSession'
import { formatShellContext, splitShellContext, type ShellResult } from './shellContext'
import { loadTerminalSettings, runStatusLine, saveTerminalSettings, type TerminalSettings } from './terminalSettings'
import { InstanceLeases } from './instanceLease'
import { parseWorkspaceGitDiff, type WorkspaceDiffSnapshot } from '../ui/diffViewer'
import { cleanPreviewSnippet, isErrorPreviewNoise } from '../ui/format'

export type HostEvent =
  | { type: 'agent'; event: AgentEventType }
  | { type: 'conversation'; reason: 'new' | 'switched' | 'rewound'; conversationId: string; flavor?: SessionFlavor; title?: string; turns: AgentTurn[] }
  | { type: 'geek:boot'; status: 'injecting' | 'awaiting' | 'acknowledged' | 'degraded' | 'failed'; conversationId: string; reply?: string; error?: string; durationMs?: number; turns?: AgentTurn[]; title?: string }
  | { type: 'run'; status: 'started' | 'settled'; settlement?: RunSettlement }
  | { type: 'input'; status: 'steering'; text: string }
  | { type: 'queue'; count: number; latest?: string }
  | { type: 'persistence'; error: string | null }
  | { type: 'config' }
  | { type: 'compaction'; status: 'started' | 'completed' | 'unchanged' | 'interrupted' | 'failed'; before?: number; after?: number; window?: number; error?: string }

export type SubmitResult = 'started' | 'steering' | 'queued'

export type RewindMode = 'both' | 'conversation' | 'code'

export interface TurnDiffStats {
  filesChanged: string[]
  insertions: number
  deletions: number
  restorableFiles: number
  unrestorableFiles: number
}

export interface RewindExecutionResult {
  mode: RewindMode
  prompt?: string
  restoredFiles: string[]
  skippedFiles: string[]
}

const REWIND_MUTATING_TOOLS = new Set([
  'write_file',
  'replace_file',
  'edit_file',
  'multi_edit',
  'apply_patch',
  'delete_file',
])

type FileRestoreAction =
  | { kind: 'write_before'; content: string }
  | { kind: 'delete_created' }
  | { kind: 'unrestorable' }

interface RangeRestorePlan {
  stats: TurnDiffStats
  actions: Map<string, { displayPath: string; action: FileRestoreAction }>
}

function normalizeRewindTargetPath(workspacePath: string, rawPath: string): { key: string; display: string } {
  const trimmed = rawPath.trim()
  if (!trimmed) return { key: '', display: '' }
  const root = workspacePath ? resolve(workspacePath) : ''
  const resolved = root ? (isAbsolute(trimmed) ? resolve(trimmed) : resolve(root, trimmed)) : trimmed
  const rel = root ? relative(root, resolved) : trimmed
  const display = (!rel || rel.startsWith('..') || isAbsolute(rel) ? trimmed : rel).replaceAll('\\', '/')
  return { key: resolved, display }
}

function collectRangeRestorePlan(
  turns: readonly AgentTurn[],
  workspacePath: string,
  fromIdx: number,
  toIdx = turns.length,
): RangeRestorePlan {
  const actions = new Map<string, { displayPath: string; action: FileRestoreAction }>()
  const handledCallIds = new Set<string>()
  const pendingCalls: Array<{ id: string; name: string; path: string }> = []
  let insertions = 0
  let deletions = 0

  const start = Math.max(0, fromIdx)
  const end = Math.min(turns.length, toIdx)
  for (let i = start; i < end; i++) {
    const turn = turns[i]!
    for (const call of turn.toolCalls ?? []) {
      if (!REWIND_MUTATING_TOOLS.has(call.name)) continue
      const pathArg = typeof call.arguments?.path === 'string' ? call.arguments.path : ''
      pendingCalls.push({ id: call.id, name: call.name, path: pathArg })
    }
    for (const res of turn.toolResults ?? []) {
      if (res.toolCallId) handledCallIds.add(res.toolCallId)
      if (res.changeSummary && !res.isError) {
        const { key, display } = normalizeRewindTargetPath(workspacePath, res.changeSummary.path)
        insertions += res.changeSummary.addedLines ?? 0
        deletions += res.changeSummary.removedLines ?? 0
        if (key && !actions.has(key)) {
          if (res.changeSummary.createdNewFile) {
            actions.set(key, { displayPath: display, action: { kind: 'delete_created' } })
          } else if (res.changeSummary.diffStatus === 'complete' && typeof res.changeSummary.before === 'string') {
            actions.set(key, { displayPath: display, action: { kind: 'write_before', content: res.changeSummary.before } })
          } else {
            actions.set(key, { displayPath: display, action: { kind: 'unrestorable' } })
          }
        }
      } else if (res.data?.kind === 'patch') {
        for (const effect of res.data.committed) {
          const { key, display } = normalizeRewindTargetPath(workspacePath, effect.displayPath || effect.path)
          if (key && !actions.has(key)) {
            if (effect.action === 'write' && !effect.beforeVersion) {
              actions.set(key, { displayPath: display, action: { kind: 'delete_created' } })
            } else {
              actions.set(key, { displayPath: display, action: { kind: 'unrestorable' } })
            }
          }
        }
      }
    }
  }

  for (const call of pendingCalls) {
    if (handledCallIds.has(call.id) || !call.path) continue
    const { key, display } = normalizeRewindTargetPath(workspacePath, call.path)
    if (key && !actions.has(key)) {
      actions.set(key, { displayPath: display, action: { kind: 'unrestorable' } })
    }
  }

  let restorableFiles = 0
  let unrestorableFiles = 0
  const filesChanged: string[] = []
  for (const entry of actions.values()) {
    filesChanged.push(entry.displayPath)
    if (entry.action.kind === 'unrestorable') unrestorableFiles++
    else restorableFiles++
  }

  return {
    stats: {
      filesChanged,
      insertions,
      deletions,
      restorableFiles,
      unrestorableFiles,
    },
    actions,
  }
}

export function summarizeTurnRangeDiff(
  turns: readonly AgentTurn[],
  workspacePath: string,
  fromIdx: number,
  toIdx = turns.length,
): TurnDiffStats {
  return collectRangeRestorePlan(turns, workspacePath, fromIdx, toIdx).stats
}

export interface TaskItem {
  id: string
  title: string
  status: TaskStatus
  depth: number
}

export interface ModelConnectionChoice {
  id: string
  name: string
  model: string
  active: boolean
  provider?: FluxAgentProvider
  baseUrl?: string
  contextWindow?: number
  maxTokens?: number
  maxOutputTokens?: number
  capabilities?: FluxAgentConfig['modelCapabilities']
  reasoning?: NativeReasoningConfig
}

export interface ModelChoices {
  models: ModelPreset[]
  connections: ModelConnectionChoice[]
  error?: string
}

export interface ConversationSummary extends ConversationMeta {
  sizeBytes?: number
  contextTokens?: number
  contextEstimated?: boolean
  contextWindow?: number
  toolCount?: number
  topicHint?: string
  lastPreview?: string
  gitBranch?: string
}

interface PendingPrompt {
  text: string
  attachments: AgentAttachment[]
  skill?: { id: string; name: string }
  draft: QueuedDraft
}

const IMAGE_MIMES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
const FILE_INDEX_TTL_MS = 10_000
const FILE_INDEX_LIMIT = 10_000
const SHELL_OUTPUT_LIMIT = 64 * 1024
const SHELL_TIMEOUT_MS = 10 * 60_000
const TASK_OUTPUT_TAIL = 4_000

function loadSettings(path: string): TerminalSettings {
  try {
    return loadTerminalSettings(path)
  } catch (error) {
    throw new Error(`Cannot read terminal settings ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

/** macOS osascript, then Wayland and X11 clipboard tools. */
function readSystemClipboardImage(target: string): Promise<boolean> {
  const run = (command: string, args: string[], toFile: boolean) => new Promise<boolean>(resolve => {
    const child = execFile(command, args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 5_000 }, (error, stdout) => {
      if (error) { resolve(false); return }
      if (!toFile) {
        if (!stdout.length) { resolve(false); return }
        try { writeFileSync(target, stdout) } catch { resolve(false); return }
      }
      resolve(existsSync(target) && statSync(target).size > 0)
    })
    child.stdin?.end()
  })
  if (process.platform === 'darwin') {
    const script = [
      'set png to (the clipboard as «class PNGf»)',
      `set target to open for access POSIX file ${JSON.stringify(target)} with write permission`,
      'write png to target',
      'close access target',
    ]
    return run('osascript', script.flatMap(line => ['-e', line]), true)
  }
  return run('wl-paste', ['--type', 'image/png'], false).then(found => found || run('xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o'], false))
}

/** `@path` and `@"path with spaces"` mentions, each preceded by the start or whitespace. */
export function fileMentions(prompt: string): string[] {
  return [...prompt.matchAll(/(?:^|\s)@(?:"([^"\n]+)"|(\S+))/g)].map(match => match[1] ?? match[2]!)
}

function writeSystemClipboardText(text: string): Promise<boolean> {
  const tryCommand = (cmd: string, args: string[]) => new Promise<boolean>(resolve => {
    try {
      const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] })
      let settled = false
      const done = (ok: boolean) => { if (!settled) { settled = true; clearTimeout(timer); resolve(ok) } }
      const timer = setTimeout(() => { try { child.kill() } catch {} done(false) }, 2_500)
      child.once('error', () => done(false))
      child.once('close', code => done(code === 0))
      child.stdin?.end(text, 'utf8')
    } catch {
      resolve(false)
    }
  })
  if (process.platform === 'darwin') return tryCommand('pbcopy', [])
  if (process.platform === 'win32') return tryCommand('clip', [])
  return tryCommand('wl-copy', []).then(ok =>
    ok || tryCommand('xclip', ['-selection', 'clipboard']).then(xok => xok || tryCommand('xsel', ['--clipboard', '--input'])),
  )
}

export interface TerminalHostOptions {
  workspacePath: string
  dataRoot?: string
  connectMcp?: boolean
  /** Writes the clipboard image as PNG to `target`; resolves false when the clipboard holds no image. */
  readClipboardImage?: (target: string) => Promise<boolean>
  /** Copies UTF-8 text to the system clipboard; resolves false when unavailable. */
  writeClipboardText?: (text: string) => Promise<boolean>
}

export interface SubmitOptions {
  /** Skill emphasized for this turn (by id). */
  skill?: string
  images?: readonly AgentAttachment[]
  imageLabels?: readonly string[]
  shellResults?: readonly ShellResult[]
}

export interface QueuedDraft { text: string; options: SubmitOptions }

export interface SkillCommand {
  id: string
  name: string
  command: string
  description: string
}

export interface MemoryFile {
  label: string
  source: string
  items: number
  sizeBytes?: number
}

export interface ProjectMcpTrust {
  untrusted: UntrustedMcpServer[]
  digest: string | null
  errors: string[]
}

export interface McpServerStatus {
  name: string
  status: 'connecting' | 'connected' | 'error' | 'closed'
  tools: number
  transport?: string
  endpoint?: string
  error?: string
}

export interface ModelConnectionInput {
  provider: FluxAgentProvider
  baseUrl: string
  apiKey: string
  model?: string
}

export interface HostStatus {
  model: string
  provider: string
  mode: AgentMode
  flavor?: SessionFlavor
  approvalPolicy: ApprovalPolicy
  capabilityProfile: CapabilityProfile
  /** Current advertised model controls; absent when the model declares none. */
  reasoning?: NativeReasoningConfig
  busy: boolean
  contextTokens: number
  contextWindow: number
  git: GitIntegrationState
}

/**
 * Terminal data root. Defaults to the desktop profile registry root so the CLI and the
 * desktop app read and write one shared profile/config set; FLUXAGENT_TUI_DATA_DIR still
 * allows an isolated root (for tests or a deliberately separate terminal profile).
 */
function terminalDataRoot(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.FLUXAGENT_TUI_DATA_DIR || defaultActiveProfilePaths().configRoot)
}

export function isModelConfigured(config: FluxAgentConfig): boolean {
  return Boolean(config.apiKey && config.baseUrl && config.model)
}

export class TerminalHost {
  private readonly listeners = new Set<(event: HostEvent) => void>()
  /** Title of the open conversation, kept so post-boot frames render with the settled layout. */
  private sessionTitle = ''
  /** Sessions currently running the RED CHAT boot handshake. */
  private readonly geekBootPending = new Set<string>()
  private session!: ConversationSession
  private readonly queue: PendingPrompt[] = []
  private disposed = false
  private sessionChange: Promise<void> | null = null
  private compacting: Promise<void> | null = null
  /** A session-scoped policy (Shift+Tab) that outlives conversation switches but is never saved. */
  private approvalOverride?: ApprovalPolicy
  private reasoningOverride?: NativeReasoningConfig
  private fileIndex?: { at: number; files: Promise<string[]> }
  private readonly fileSizeCache = new Map<string, number>()
  private shellResults: ShellResult[] = []
  private shell: { child: ReturnType<typeof spawn> } | null = null

  private constructor(
    readonly workspacePath: string,
    private readonly profile: ProfileContext,
    private readonly binding: WorkspaceBindingRecord,
    private readonly bindings: WorkspaceBindingService,
    private readonly overlayRoot: string,
    private readonly leases: InstanceLeases,
    private configuration: FluxAgentConfig,
    private readonly connectMcp: boolean,
    private readonly readClipboardImage: (target: string) => Promise<boolean>,
    private readonly writeClipboardText: (text: string) => Promise<boolean>,
    private readonly settingsPath: string,
    private preferences: TerminalSettings,
  ) {}

  static async open(options: TerminalHostOptions): Promise<TerminalHost> {
    const workspacePath = resolve(options.workspacePath)
    const dataRoot = resolve(options.dataRoot ?? terminalDataRoot())
    const leases = new InstanceLeases(dataRoot)
    const { sole } = leases.register()
    try {
      const registry = new InstallationProfileRegistry(dataRoot, { deviceRoot: join(dataRoot, 'device') })
      registry.initialize()
      if (sole) {
        await new ProfileArchiveImporter({ registry }).recoverTransactions()
        new ProfileLifecycleCoordinator({ registry }).recoverTransactions()
      }
      const context = registry.activeContext()
      if (sole) new ConversationRepositoryV2(context.storage.conversationsV2Root).recoverInterruptedConversations()
      registry.setState(context.profile.id, 'ready')
      const profile = registry.activeContext()
      configureActiveProfilePaths({
        configRoot: profile.storage.configRoot,
        conversationsRoot: profile.storage.conversationsRoot,
        userSkillsRoot: profile.storage.userSkillsRoot,
        globalMcpSettingsPath: profile.storage.settingsPath,
      })
      const bindings = new WorkspaceBindingService(profile.storage)
      const binding = bindings.ensureBound(workspacePath)
      const host = new TerminalHost(
        workspacePath, profile, binding, bindings, bindings.overlayRoot(binding.id), leases,
        await loadConfig(), options.connectMcp ?? true,
        options.readClipboardImage ?? readSystemClipboardImage,
        options.writeClipboardText ?? writeSystemClipboardText,
        join(dataRoot, 'terminal-settings.json'), loadSettings(join(dataRoot, 'terminal-settings.json')),
      )
      host.session = await host.openSession()
      return host
    } catch (error) {
      leases.releaseAll()
      throw error
    }
  }

  get config(): FluxAgentConfig {
    return this.configuration
  }

  get conversationId(): string {
    return this.session.id
  }

  get sessionFlavor(): SessionFlavor {
    return this.session.flavor
  }

  geekArsenal(): GeekArsenalSummary {
    return getGeekArsenalSummary()
  }

  subscribe(listener: (event: HostEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  status(): HostStatus {
    const engine = this.session.engine
    const runtime = this.session.runtime
    const activeModel = runtime.stateProvider.getActiveModel()
    const activeConfig = runtime.stateProvider.getActiveConfig()
    const reasoning = (activeConfig ? normalizeNativeReasoningConfig(
      activeConfig.defaultModel, activeConfig.reasoning, activeConfig.provider, activeConfig.modelCapabilities,
    ) : undefined) ?? this.reasoningOverride
    const usage = engine.getContextUsage()
    return {
      model: activeModel?.id ?? this.configuration.model,
      provider: activeModel?.provider ?? this.configuration.provider,
      mode: engine.getMode(),
      flavor: this.session.flavor,
      approvalPolicy: engine.getApprovalPolicy(),
      capabilityProfile: runtime.toolExecutor.getCapabilityProfile(),
      ...(reasoning ? { reasoning } : {}),
      busy: this.session.isBusy(),
      contextTokens: usage.input ?? usage.total ?? 0,
      contextWindow: activeModel?.contextWindow ?? this.configuration.contextWindow,
      git: engine.getGitState(),
    }
  }

  turns(): AgentTurn[] {
    return this.session.turns()
  }

  submit(prompt: string, options: SubmitOptions = {}): SubmitResult {
    this.assertOpen()
    if (this.shell) throw new Error('A shell command is still running')
    const typed = prompt.trim()
    if (!typed) throw new Error('Prompt cannot be empty')
    if (!isModelConfigured(this.configuration)) throw new Error('No model is configured')
    const skill = options.skill ? this.session.runtime.skillRuntime.getById(options.skill) : undefined
    if (options.skill && !skill) throw new Error(`Skill not found: ${options.skill}`)
    const shellResults = [...(options.shellResults ?? []), ...this.shellResults]
    const context = formatShellContext(shellResults)
    this.shellResults = []
    const text = context ? `${context}\n\n${typed}` : typed
    const pending: PendingPrompt = {
      text,
      attachments: [...this.attachmentsFor(typed), ...(options.images ?? [])],
      ...(skill ? { skill: { id: skill.id, name: skill.name } } : {}),
      draft: { text: typed, options: { ...options, shellResults } },
    }
    const booting = this.geekBootPending.has(this.session.id)
    if (this.compacting || booting || this.session.isBusy()) {
      if (!this.compacting && !booting && this.queue.length === 0 && !pending.attachments.length && !pending.skill && this.session.steer(text)) {
        this.emit({ type: 'input', status: 'steering', text })
        return 'steering'
      }
      this.queue.push(pending)
      this.reportQueue()
      return 'queued'
    }
    this.start(pending)
    return 'started'
  }

  takeQueuedDraft(): QueuedDraft | undefined {
    const pending = this.queue.pop()
    if (pending) this.reportQueue()
    return pending?.draft
  }

  private reportQueue(): void {
    this.emit({ type: 'queue', count: this.queue.length, latest: this.queue.at(-1)?.draft.text })
  }

  /** Existing workspace files named by `@` mentions travel with the user turn. */
  private attachmentsFor(prompt: string): AgentAttachment[] {
    const attachments = new Map<string, AgentAttachment>()
    for (const mention of fileMentions(prompt)) {
      const path = resolve(this.workspacePath, mention)
      const inside = relative(this.workspacePath, path)
      if (!inside || inside.startsWith('..') || isAbsolute(inside) || attachments.has(path)) continue
      let size: number
      try {
        const stat = statSync(path)
        if (!stat.isFile()) continue
        size = stat.size
      } catch {
        continue
      }
      const image = IMAGE_MIMES[extname(path).toLowerCase()]
      const id = `mention-${createHash('sha256').update(path).digest('hex').slice(0, 16)}`
      attachments.set(path, { id, type: image ? 'image' : 'file', path, mime: image ?? 'text/plain', filename: basename(path), size })
    }
    return [...attachments.values()]
  }

  respond(requestId: string, response: string): boolean {
    return this.session.engine.submitAskUserResponse(response, requestId)
  }

  /** Denies a permission request and passes the user's reason to the running task. */
  deny(requestId: string, reason?: string): boolean {
    const resolved = this.respond(requestId, 'deny')
    if (resolved && reason?.trim()) this.session.steer(reason.trim())
    return resolved
  }

  stop(): void {
    if (this.queue.length) { this.queue.length = 0; this.reportQueue() }
    this.session.stop()
  }

  setMode(mode: AgentMode): void {
    this.assertOpen()
    this.session.engine.setMode(mode)
  }

  /** Applies to the open and later conversations; `persist` also makes it the saved default. */
  setApprovalPolicy(policy: ApprovalPolicy, persist = false): void {
    this.assertOpen()
    if (persist) {
      this.configuration = saveConfig({ ...this.configuration, approvalPolicy: policy })
      this.approvalOverride = undefined
    } else this.approvalOverride = policy
    this.session.engine.setApprovalPolicy(policy)
    this.emit({ type: 'config' })
  }

  /** Shift+Tab: confirm each → agent approval → plan → confirm each. Full auto is never entered by cycling. */
  cyclePermissionMode(): void {
    const engine = this.session.engine
    if (engine.getMode() === 'plan') {
      this.setMode('vibe')
      this.setApprovalPolicy('ask')
    } else if (engine.getApprovalPolicy() === 'ask') this.setApprovalPolicy('agent')
    else {
      this.setMode('plan')
      this.emit({ type: 'config' })
    }
  }

  usage(): { input: number; output: number } {
    return this.session.engine.getTokenUsage()
  }

  compactedSegmentsCount(): number {
    return this.session.engine.getContextSegments().length
  }

  copyText(text: string): Promise<boolean> {
    return this.writeClipboardText(text)
  }

  /** Adjusts native reasoning effort on the active connection and persists the choice. */
  setReasoningEffort(effort: ReasoningEffort | 'off'): NativeReasoningConfig {
    this.assertIdle()
    const nextReasoning: NativeReasoningConfig = effort === 'off' || effort === 'none'
      ? { enabled: false, effort: 'none' }
      : { enabled: true, effort }
    this.reasoningOverride = nextReasoning
    const active = getActiveApiConfigProfile(this.configuration)
    if (active) {
      const updated = createApiConfigProfile({ ...active, reasoning: nextReasoning })
      this.commitConfiguration(saveApiConfigProfile({ ...this.configuration, reasoning: nextReasoning }, updated))
    } else {
      this.commitConfiguration({ ...this.configuration, reasoning: nextReasoning })
    }
    return nextReasoning
  }

  /** Collects working-tree Git diff snapshot inside `workspacePath` for `/diff`. */
  async workspaceDiff(): Promise<WorkspaceDiffSnapshot> {
    const runGit = (args: string[]) => new Promise<{ ok: boolean; stdout: string }>(resolve => {
      execFile('git', args, { cwd: this.workspacePath, encoding: 'utf8', maxBuffer: 512 * 1024, timeout: 3_000 }, (err, stdout) => {
        resolve({ ok: !err, stdout: stdout ?? '' })
      })
    })
    const statusRes = await runGit(['status', '--porcelain=v1', '-uall'])
    if (!statusRes.ok) return { gitAvailable: false, files: [], totalAdded: 0, totalRemoved: 0 }
    const branchRes = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'])
    const diffHead = await runGit(['diff', 'HEAD', '--no-color', '--unified=2'])
    const diffText = diffHead.ok ? diffHead.stdout : (await runGit(['diff', '--no-color', '--unified=2'])).stdout
    const branch = branchRes.ok ? branchRes.stdout.trim() : undefined
    return parseWorkspaceGitDiff(statusRes.stdout, diffText, this.workspacePath, branch)
  }

  /** Summarizes older turns now. Input submitted meanwhile waits and is sent afterwards. */
  compact(): void {
    this.assertOpen()
    if (this.compacting || this.session.isBusy()) throw new Error('A task is still running')
    const session = this.session
    const before = this.status().contextTokens
    const window = this.status().contextWindow
    const segments = session.engine.getContextSegments().length
    this.emit({ type: 'compaction', status: 'started', before, window })
    const running = session.engine.compactContext().then(() => {
      if (this.disposed || session !== this.session) return
      session.conversations.persist(true)
      const state = session.engine.getContextCompactionState()
      const status = state?.phase === 'interrupted' ? 'interrupted'
        : session.engine.getContextSegments().length === segments ? 'unchanged' : 'completed'
      this.emit({ type: 'compaction', status, before, after: this.status().contextTokens, window })
    }, error => {
      if (this.disposed || session !== this.session) return
      this.emit({ type: 'compaction', status: 'failed', before, window, error: error instanceof Error ? error.message : String(error) })
    }).finally(() => {
      if (this.compacting === running) this.compacting = null
      if (this.disposed || session !== this.session) return
      const next = this.queue.shift()
      if (next) { this.reportQueue(); this.start(next) }
    })
    this.compacting = running
  }

  async modelChoices(): Promise<ModelChoices> {
    const discovery = await discoverModelPresets(this.configuration)
    const active = this.configuration.activeApiConfigId
    return {
      models: discovery.models.filter(model => model.model?.trim()),
      connections: getApiConfigProfiles(this.configuration).map(profile => ({
        id: profile.id,
        name: profile.name,
        model: profile.model,
        active: profile.id === active,
        provider: profile.provider,
        baseUrl: profile.baseUrl,
        contextWindow: profile.contextWindow,
        maxTokens: profile.maxTokens,
        maxOutputTokens: profile.maxOutputTokens,
        capabilities: profile.modelCapabilities,
        reasoning: profile.reasoning,
      })),
      ...(discovery.error ? { error: discovery.error } : {}),
    }
  }

  /** Switches the active connection's model; preset metadata replaces the previous model's limits. */
  selectModel(model: string, preset?: ModelPreset): void {
    this.assertIdle()
    const active = getActiveApiConfigProfile(this.configuration)
    if (!active) throw new Error('No model connection is configured')
    const profile = createApiConfigProfile({
      ...active,
      model,
      ...(preset ? {
        contextWindow: preset.contextWindow,
        maxTokens: preset.maxTokens,
        maxOutputTokens: preset.maxOutputTokens,
        modelCapabilities: {
          ...preset.capabilities,
          // Discovery describes the model; the connection keeps its chosen wire protocol.
          ...(active.modelCapabilities?.supportedEndpoints?.length ? { supportedEndpoints: [...active.modelCapabilities.supportedEndpoints] } : {}),
        },
        modelMetadataSources: preset.metadataSources,
        reasoning: preset.reasoning,
      } : {}),
    })
    this.reasoningOverride = undefined
    this.commitConfiguration(saveApiConfigProfile(this.configuration, profile))
  }

  switchConnection(id: string): void {
    this.assertIdle()
    this.reasoningOverride = undefined
    this.commitConfiguration(switchActiveApiConfig(this.configuration, id))
  }

  /** The current work run's tasks, depth-first in display order. */
  tasks(): TaskItem[] {
    const engine = this.session.engine
    const manager = engine.getTaskManager()
    const runId = engine.getWorkExecutionSnapshot().currentRunId
    const scoped = runId ? new Set(manager.getTasksForWorkRun(runId).map(task => task.id)) : null
    const items: TaskItem[] = []
    const walk = (nodes: readonly TaskTreeNode[], depth: number) => {
      for (const node of [...nodes].sort((left, right) => left.order - right.order)) {
        const included = !scoped || scoped.has(node.id)
        if (included) items.push({ id: node.id, title: node.title, status: node.status, depth })
        walk(node.children, included ? depth + 1 : depth)
      }
    }
    walk(manager.getFullTree(), 0)
    return items
  }

  /** Workspace-relative files that ripgrep would search, refreshed at most every few seconds. */
  listFiles(): Promise<string[]> {
    const now = Date.now()
    if (!this.fileIndex || now - this.fileIndex.at > FILE_INDEX_TTL_MS) {
      this.fileSizeCache.clear()
      this.fileIndex = { at: now, files: this.indexFiles() }
    }
    return this.fileIndex.files
  }

  /** Returns byte size of a workspace-relative file (cached alongside `fileIndex`), or undefined. */
  fileSize(relativePath: string): number | undefined {
    const cached = this.fileSizeCache.get(relativePath)
    if (cached !== undefined) return cached >= 0 ? cached : undefined
    try {
      const target = resolve(this.workspacePath, relativePath)
      const inside = relative(this.workspacePath, target)
      if (!inside || inside.startsWith('..') || isAbsolute(inside)) {
        this.fileSizeCache.set(relativePath, -1)
        return undefined
      }
      const stat = statSync(target)
      const size = stat.isFile() ? stat.size : -1
      this.fileSizeCache.set(relativePath, size)
      return size >= 0 ? size : undefined
    } catch {
      this.fileSizeCache.set(relativePath, -1)
      return undefined
    }
  }

  private async indexFiles(): Promise<string[]> {
    const search = new WorkspaceSearch()
    const files: string[] = []
    let cursor: string | undefined
    do {
      const page = await search.files('**/*', this.workspacePath, cursor ? { cursor, limit: 500 } : { limit: 500 })
      if (!page.success || !page.data) break
      for (const path of page.data.matches) files.push(relative(this.workspacePath, path))
      cursor = page.data.nextCursor
    } while (cursor && files.length < FILE_INDEX_LIMIT)
    return files
  }

  get settings(): Readonly<TerminalSettings> {
    return this.preferences
  }

  /** `statusLine: null` removes the command. */
  updateSettings(patch: { vim?: boolean; reducedMotion?: boolean; statusLine?: TerminalSettings['statusLine'] | null }): void {
    const next: TerminalSettings = { ...this.preferences }
    if (patch.vim !== undefined) next.vim = patch.vim
    if (patch.reducedMotion !== undefined) next.reducedMotion = patch.reducedMotion
    if (patch.statusLine === null) delete next.statusLine
    else if (patch.statusLine) next.statusLine = patch.statusLine
    saveTerminalSettings(this.settingsPath, next)
    this.preferences = next
    this.emit({ type: 'config' })
  }

  /** The configured status-line command's first output line, or '' when none is set or it fails. */
  statusLine(input: unknown): Promise<string> {
    const command = this.preferences.statusLine?.command
    return command ? runStatusLine(command, this.workspacePath, input) : Promise.resolve('')
  }

  /** Inspects file diff stats between `fromTurnId` and `toTurnId` (or end of conversation when omitted). */
  inspectRewindDiff(fromTurnId: string, toTurnId?: string): TurnDiffStats {
    const allTurns = this.session.turns()
    const startIdx = allTurns.findIndex(turn => turn.id === fromTurnId)
    if (startIdx < 0) {
      return { filesChanged: [], insertions: 0, deletions: 0, restorableFiles: 0, unrestorableFiles: 0 }
    }
    const endIdx = toTurnId ? allTurns.findIndex((turn, idx) => idx > startIdx && turn.id === toTurnId) : allTurns.length
    return summarizeTurnRangeDiff(allTurns, this.workspacePath, startIdx, endIdx >= 0 ? endIdx : allTurns.length)
  }

  /** Restores code snapshots and/or conversation history to the point right before `turnId`. */
  rewindWithOptions(turnId: string, mode: RewindMode = 'conversation'): RewindExecutionResult {
    this.assertIdle()
    if (this.shell) throw new Error('A shell command is still running')
    const allTurns = this.session.turns()
    const targetIdx = allTurns.findIndex(turn => turn.id === turnId && turn.role === 'user' && !turn.metadata?.internal)
    if (targetIdx < 0) throw new Error(`Rewind target turn not found: ${turnId}`)

    const restoredFiles: string[] = []
    const skippedFiles: string[] = []
    if (mode === 'both' || mode === 'code') {
      const plan = collectRangeRestorePlan(allTurns, this.workspacePath, targetIdx, allTurns.length)
      const boundary = new CapabilityBoundary(this.workspacePath, 'workspace-write')
      for (const [targetPath, entry] of plan.actions) {
        if (entry.action.kind === 'unrestorable') {
          skippedFiles.push(entry.displayPath)
          continue
        }
        try {
          const safePath = boundary.resolvePath(targetPath, 'write')
          if (entry.action.kind === 'delete_created') {
            if (existsSync(safePath)) unlinkSync(safePath)
            restoredFiles.push(entry.displayPath)
          } else {
            mkdirSync(dirname(safePath), { recursive: true })
            writeFileAtomicSync(safePath, entry.action.content)
            restoredFiles.push(entry.displayPath)
          }
        } catch {
          skippedFiles.push(entry.displayPath)
        }
      }
    }

    let prompt: string | undefined
    if (mode === 'both' || mode === 'conversation') {
      const removed = this.session.rewind(turnId)
      this.queue.length = 0
      this.shellResults = []
      prompt = splitShellContext(removed.content).text
      this.emit({ type: 'conversation', reason: 'rewound', conversationId: this.session.id, flavor: this.session.flavor, turns: this.session.turns() })
    }

    return {
      mode,
      ...(prompt !== undefined ? { prompt } : {}),
      restoredFiles,
      skippedFiles,
    }
  }

  /** Returns to just before a user message; returns the text the user typed in it. */
  rewindTo(turnId: string): string {
    return this.rewindWithOptions(turnId, 'conversation').prompt ?? ''
  }

  /** Skills that declare a slash command, in load order. */
  skills(): SkillCommand[] {
    return this.session.runtime.skillRuntime.getAll()
      .filter(skill => skill.command?.trim())
      .map(skill => ({ id: skill.id, name: skill.name, command: skill.command!.replace(/^\//, ''), description: skill.description ?? '' }))
  }

  /** Runs a user `!` command in the workspace; its output reaches the model with the next message. */
  runShell(command: string): Promise<ShellResult> {
    this.assertOpen()
    if (this.shell) throw new Error('A shell command is still running')
    const child = spawn(process.env.SHELL || '/bin/sh', ['-c', command], { cwd: this.workspacePath, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    this.shell = { child }
    let output = ''
    let truncated = false
    const collect = (chunk: Buffer) => {
      if (output.length >= SHELL_OUTPUT_LIMIT) { truncated = true; return }
      output += chunk.toString('utf8')
      if (output.length > SHELL_OUTPUT_LIMIT) { output = output.slice(0, SHELL_OUTPUT_LIMIT); truncated = true }
    }
    child.stdout!.on('data', collect)
    child.stderr!.on('data', collect)
    const timeout = setTimeout(() => this.stopShell(), SHELL_TIMEOUT_MS)
    return new Promise<ShellResult>(resolve => {
      const finish = (exitCode: number | null, error?: Error) => {
        clearTimeout(timeout)
        if (this.shell?.child === child) this.shell = null
        const text = (error ? `${output}${error.message}\n` : output) + (truncated ? '\n[output truncated]\n' : '')
        const result = { command, exitCode, output: text }
        if (!this.disposed) this.shellResults.push(result)
        resolve(result)
      }
      child.once('error', error => finish(null, error))
      child.once('close', code => finish(code))
    })
  }

  stopShell(): void {
    const child = this.shell?.child
    if (!child?.pid) return
    try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGTERM') } catch { child.kill('SIGTERM') }
  }

  get shellRunning(): boolean {
    return this.shell !== null
  }

  /** Instruction and memory sources the kernel actually loads for this workspace. */
  memoryFiles(): MemoryFile[] {
    const { groups } = loadAllMemoryGroups(this.workspacePath, { privateMemoryRoot: join(this.overlayRoot, 'memory'), globalMemoryRoot: this.profile.storage.globalMemoryRoot })
    return groups.map(group => {
      let sizeBytes: number | undefined
      try {
        const candidate = isAbsolute(group.source) ? group.source : resolve(this.workspacePath, group.source)
        const stat = statSync(candidate)
        if (stat.isFile()) sizeBytes = stat.size
      } catch {}
      return { label: group.label, source: group.source, items: group.items.length, ...(sizeBytes !== undefined ? { sizeBytes } : {}) }
    })
  }

  /** Appends one line to the workspace FLUXAGENT.md; the next turn loads it. */
  remember(note: string): string {
    const text = note.replace(/\s+/g, ' ').trim()
    if (!text) throw new Error('Nothing to remember')
    const existing = FLUXAGENT_RULE_FILES.map(name => join(this.workspacePath, name)).find(path => existsSync(path))
    const path = existing ?? join(this.workspacePath, 'FLUXAGENT.md')
    const current = existsSync(path) ? readFileSync(path, 'utf8') : ''
    appendFileSync(path, `${current && !current.endsWith('\n') ? '\n' : ''}- ${text}\n`)
    return relative(this.workspacePath, path)
  }

  /** Agent terminals (background commands); foreground commands and kernel probes are `shell` tasks. */
  backgroundTasks(): RuntimeTask[] {
    return this.session.runtime.runtimeTaskManager.listTasks({ kind: 'terminal' })
      .sort((left, right) => right.startedAt - left.startedAt)
  }

  /** The most recent output of a background task. */
  taskOutput(id: string): string {
    const output = this.session.runtime.runtimeTaskManager.readTaskOutput(id, 0, 1024 * 1024).content
    return output.length > TASK_OUTPUT_TAIL ? `…${output.slice(-TASK_OUTPUT_TAIL)}` : output
  }

  stopTask(id: string): Promise<RuntimeTask> {
    return this.session.runtime.runtimeTaskManager.stopTask(id, 'Stopped from the terminal')
  }

  mcpServers(): McpServerStatus[] {
    const settings = loadMcpSettings(this.workspacePath, this.trustedProjectMcpDigest())
    return this.session.runtime.mcpClient.getAllConnections()
      .filter(connection => !connection.system)
      .map(connection => {
        const cfg = settings.mcpServers[connection.name]
        const transport = cfg?.url ? 'http' : cfg?.command ? 'stdio' : undefined
        const endpoint = cfg?.url
          ? cfg.url
          : cfg?.command
            ? [cfg.command, ...(cfg.args ?? [])].filter(Boolean).join(' ')
            : undefined
        return {
          name: connection.name,
          status: connection.status,
          tools: connection.tools.length,
          ...(transport ? { transport } : {}),
          ...(endpoint ? { endpoint } : {}),
          ...(connection.error ? { error: connection.error } : {}),
        }
      })
  }

  /** Repository-defined MCP servers that are not running because their content is not trusted. */
  projectMcp(): ProjectMcpTrust {
    const loaded = loadMcpSettings(this.workspacePath, this.trustedProjectMcpDigest())
    return { untrusted: loaded.untrustedProjectServers, digest: loaded.untrustedProjectServers.length ? loaded.projectDigest : null, errors: loaded.errors }
  }

  /** Trusts the reviewed content (identified by digest or its prefix) and connects the servers. */
  trustProjectMcp(digest: string): string[] {
    this.assertOpen()
    const current = this.projectMcp()
    if (!current.digest) throw new Error('This project has no untrusted MCP servers')
    if (digest.length < 8 || !current.digest.startsWith(digest.toLowerCase())) throw new Error('The project MCP settings changed after you reviewed them; run /mcp again')
    this.bindings.trustProjectSettings(this.binding.id, current.digest)
    const loaded = loadMcpSettings(this.workspacePath, current.digest)
    if (this.connectMcp) {
      const client = this.session.runtime.mcpClient
      for (const server of current.untrusted) {
        const config = loaded.mcpServers[server.name]
        if (config?.enabled && !client.getConnection(server.name)) void client.connect(server.name, config).catch(() => {})
      }
    }
    return current.untrusted.map(server => server.name)
  }

  private trustedProjectMcpDigest(): string | null {
    return this.bindings.get(this.binding.id)?.projectSettingsTrust?.digest ?? null
  }

  get mcpSettingsPath(): string {
    return this.profile.storage.settingsPath
  }

  /** Saves the clipboard image beside the workspace overlay; null when the clipboard has no image. */
  async pasteImage(): Promise<AgentAttachment | null> {
    const directory = join(this.overlayRoot, 'pasted-images')
    mkdirSync(directory, { recursive: true })
    const target = join(directory, `paste-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.png`)
    if (!await this.readClipboardImage(target)) {
      try { unlinkSync(target) } catch {}
      return null
    }
    return this.imageAttachment(target)
  }

  /** An existing image file (for example a path dropped into the terminal) as an attachment. */
  imageAttachment(path: string): AgentAttachment | null {
    const mime = IMAGE_MIMES[extname(path).toLowerCase()]
    if (!mime) return null
    try {
      const stat = statSync(path)
      if (!stat.isFile() || stat.size === 0) return null
      return { id: `image-${createHash('sha256').update(path).digest('hex').slice(0, 16)}`, type: 'image', path, mime, filename: basename(path), size: stat.size }
    } catch {
      return null
    }
  }

  /** On-disk byte size of a conversation's persisted journal/snapshot. */
  conversationDiskBytes(conversationId: string): number {
    const safeSize = (filePath: string): number => {
      try {
        const stat = statSync(filePath)
        return stat.isFile() ? stat.size : 0
      } catch {
        return 0
      }
    }
    const v2Events = safeSize(join(this.profile.storage.conversationsV2Root, 'events', `${conversationId}.jsonl`))
    if (v2Events > 0) return v2Events
    const v2Snap = safeSize(join(this.profile.storage.conversationsV2Root, 'snapshots', `${conversationId}.json`))
    if (v2Snap > 0) return v2Snap
    const v1Journal = safeSize(join(this.profile.storage.conversationsRoot, `${conversationId}.jsonl`))
    const v1Json = safeSize(join(this.profile.storage.conversationsRoot, `${conversationId}.json`))
    return v1Journal || v1Json
  }

  /** On-disk (or live UTF-8 fallback) byte size of the currently open conversation. */
  sessionSizeBytes(): number {
    const disk = this.conversationDiskBytes(this.session.id)
    if (disk > 0) return disk
    const turns = this.turns()
    return turns.length ? Buffer.byteLength(JSON.stringify(turns), 'utf8') : 0
  }

  async listConversations(): Promise<ConversationSummary[]> {
    // Recovery candidates may still be active in the journal. A live owner is excluded.
    const items = await this.session.conversations.listAsync(true)
    const sorted = items
      .filter(item => item.turnCount > 0 && !this.leases.isHeldElsewhere(item.id))
      .sort((left, right) => right.updatedAt - left.updatedAt)

    const profiles = getApiConfigProfiles(this.configuration)
    const resolveWindow = (model: string, provider: string, usedTokens?: number): number | undefined => {
      const matched = profiles.find(p => p.model === model && p.provider === provider)
        ?? profiles.find(p => p.model === model)
      const win = matched?.contextWindow ?? (model === this.configuration.model ? this.configuration.contextWindow : undefined)
      if (!win || win <= 0) return undefined
      if (usedTokens && usedTokens > win) return undefined
      return win
    }

    const isTrivialGreeting = (text: string): boolean =>
      /^(?:hi|hello|hey|yo|你好|您好|在吗|嗨|哈喽|测试|test)[!！。.,?？~\s]*$/i.test(text.trim())

    let repository: ConversationRepositoryV2 | undefined
    const getRepo = () => (repository ??= new ConversationRepositoryV2(this.profile.storage.conversationsV2Root))

    return sorted.map((meta, index) => {
      const diskBytes = this.conversationDiskBytes(meta.id)

      if (meta.id === this.session.id) {
        const status = this.status()
        const turns = this.turns()
        const toolCount = turns.reduce((sum, turn) => sum + (turn.toolCalls?.length ?? 0), 0)
        const userMessages = turns
          .filter(turn => turn.role === 'user' && !turn.metadata?.internal)
          .map(turn => splitShellContext(turn.content).text.trim())
          .filter(Boolean)
        const topicHint = meta.titleSource !== 'custom' && isTrivialGreeting(meta.title)
          ? cleanPreviewSnippet(userMessages.find(msg => !isTrivialGreeting(msg)) ?? '', 64) || undefined
          : undefined
        const lastTurn = [...turns]
          .reverse()
          .find(turn => (turn.role === 'assistant' || turn.role === 'user') && turn.content.trim() && !isErrorPreviewNoise(turn.content))
        const lastPreview = lastTurn ? cleanPreviewSnippet(splitShellContext(lastTurn.content).text) || undefined : undefined
        const charEst = turns.reduce((sum, turn) => sum + turn.content.length + (turn.toolResults?.reduce((s, r) => s + r.output.length, 0) ?? 0), 0)
        const liveTokens = status.contextTokens > 0 ? status.contextTokens : (charEst >= 2_400 ? Math.round(charEst / 3.8) : undefined)
        const contextWindow = resolveWindow(meta.model, meta.provider, liveTokens)
        const sizeBytes = diskBytes > 0 ? diskBytes : (turns.length ? Buffer.byteLength(JSON.stringify(turns), 'utf8') : undefined)
        const gitBranch = status.git.enabled ? status.git.snapshot?.branch : undefined
        return {
          ...meta,
          ...(sizeBytes ? { sizeBytes } : {}),
          ...(liveTokens ? { contextTokens: liveTokens, contextEstimated: status.contextTokens <= 0 } : {}),
          ...(contextWindow ? { contextWindow } : {}),
          ...(toolCount > 0 ? { toolCount } : {}),
          ...(topicHint ? { topicHint } : {}),
          ...(lastPreview ? { lastPreview } : {}),
          ...(gitBranch ? { gitBranch } : {}),
        }
      }

      // Inspect canonical V2 projection for the top 60 conversations (instant via snapshot + tiny delta)
      if (index < 60 && existsSync(join(this.profile.storage.conversationsV2Root, 'events', `${meta.id}.jsonl`))) {
        try {
          const detail = getRepo().selectProjection(meta.id, projection => {
            let toolCount = 0
            let lastAssistant = ''
            let lastUser = ''
            const userTexts: string[] = []
            let totalChars = 0
            for (const item of projection.items) {
              if (item.status === 'redacted') continue
              if (item.kind === 'tool_call') {
                toolCount++
                totalChars += JSON.stringify(item.payload.arguments ?? {}).length
              } else if (item.kind === 'tool_result') {
                totalChars += item.payload.output?.length ?? 0
              } else if (item.kind === 'assistant_message') {
                const txt = item.payload.text ?? ''
                totalChars += txt.length
                if (txt.trim() && !isErrorPreviewNoise(txt)) {
                  const cleaned = cleanPreviewSnippet(txt)
                  if (cleaned) lastAssistant = cleaned
                }
              } else if (item.kind === 'user_message') {
                const txt = splitShellContext(item.payload.text ?? '').text.trim()
                totalChars += txt.length
                if (txt) {
                  userTexts.push(txt)
                  lastUser = txt
                }
              }
            }
            let exactTokens: number | undefined
            const requests = projection.modelRequests ?? []
            for (let i = requests.length - 1; i >= 0; i--) {
              const req = requests[i]
              if (req?.purpose !== 'turn') continue
              const val = req.usage?.input ?? req.usage?.total
              if (val && val > 0) { exactTokens = val; break }
            }
            if (!exactTokens) {
              for (let i = projection.turns.length - 1; i >= 0; i--) {
                const tok = projection.turns[i]?.metadata?.tokens
                if (typeof tok === 'number' && tok > 0) { exactTokens = tok; break }
              }
            }
            let gitBranch: string | undefined
            for (let i = projection.turns.length - 1; i >= 0; i--) {
              const rt = projection.turns[i]?.metadata?.runtimeContext as { git?: { branch?: string } } | undefined
              if (rt?.git?.branch) { gitBranch = rt.git.branch; break }
            }
            const topicHint = meta.titleSource !== 'custom' && isTrivialGreeting(meta.title)
              ? cleanPreviewSnippet(userTexts.find(msg => !isTrivialGreeting(msg)) ?? '', 64) || undefined
              : undefined
            const lastPreview = lastAssistant || (lastUser ? cleanPreviewSnippet(lastUser) : '') || undefined
            const estTokens = !exactTokens && totalChars >= 2_400 ? Math.round(totalChars / 3.8) : undefined
            return {
              toolCount,
              contextTokens: exactTokens ?? estTokens,
              contextEstimated: !exactTokens && Boolean(estTokens),
              topicHint,
              lastPreview,
              gitBranch,
            }
          })
          const contextWindow = resolveWindow(meta.model, meta.provider, detail.contextTokens)
          return {
            ...meta,
            ...(diskBytes > 0 ? { sizeBytes: diskBytes } : {}),
            ...(detail.contextTokens ? { contextTokens: detail.contextTokens, contextEstimated: detail.contextEstimated } : {}),
            ...(contextWindow ? { contextWindow } : {}),
            ...(detail.toolCount > 0 ? { toolCount: detail.toolCount } : {}),
            ...(detail.topicHint ? { topicHint: detail.topicHint } : {}),
            ...(detail.lastPreview ? { lastPreview: detail.lastPreview } : {}),
            ...(detail.gitBranch ? { gitBranch: detail.gitBranch } : {}),
          }
        } catch {}
      }

      const contextWindow = resolveWindow(meta.model, meta.provider)
      return {
        ...meta,
        ...(diskBytes > 0 ? { sizeBytes: diskBytes } : {}),
        ...(contextWindow ? { contextWindow } : {}),
      }
    })
  }

  async newConversation(flavor: SessionFlavor = 'standard'): Promise<void> {
    await this.replaceSession(undefined, 'new', flavor)
  }

  async switchConversation(id: string): Promise<void> {
    if (id === this.session.id) return
    await this.replaceSession(id, 'switched')
  }

  async continueLatest(): Promise<boolean> {
    const [latest] = await this.listConversations()
    if (!latest) return false
    await this.switchConversation(latest.id)
    return true
  }

  renameConversation(id: string, title: string): Promise<boolean> {
    return this.session.conversations.renameAsync(id, title, 'custom')
  }

  async deleteConversation(id: string): Promise<boolean> {
    if (id === this.session.id) return false
    this.leases.acquire(id)
    try {
      return await this.session.conversations.deleteAsync(id)
    } finally {
      this.leases.release(id)
    }
  }

  async discoverModels(input: ModelConnectionInput): Promise<ModelDiscoveryResult> {
    const draft = saveApiConfigProfile(this.configuration, createApiConfigProfile({ ...input, model: input.model ?? '' }))
    return discoverModelPresets(draft, { force: true })
  }

  saveModelConnection(input: ModelConnectionInput & { model: string }, preset?: { contextWindow?: number; maxTokens?: number; maxOutputTokens?: number; capabilities?: FluxAgentConfig['modelCapabilities'] }): void {
    const profile = createApiConfigProfile({
      ...input,
      contextWindow: preset?.contextWindow,
      maxTokens: preset?.maxTokens,
      maxOutputTokens: preset?.maxOutputTokens,
      modelCapabilities: preset?.capabilities,
    })
    const firstConnection = !this.configuration.apiConfigs?.length
    const next = saveApiConfigProfile(this.configuration, profile)
    // A terminal agent needs shell commands. The first setup enables them behind
    // per-call approval; later saves keep whatever policy the user has chosen.
    this.configuration = saveConfig(firstConnection
      ? { ...next, approvalPolicy: 'ask', capabilityProfile: 'danger-full-access' }
      : next)
    if (!this.session.isBusy()) this.applyConfiguration(this.session)
    this.emit({ type: 'config' })
  }

  private commitConfiguration(config: FluxAgentConfig): void {
    this.configuration = saveConfig(config)
    this.applyConfiguration(this.session)
    this.emit({ type: 'config' })
  }

  private applyConfiguration(session: ConversationSession): void {
    session.applyConfiguration(this.configuration)
    if (this.approvalOverride) session.engine.setApprovalPolicy(this.approvalOverride)
  }

  private assertOpen(): void {
    if (this.disposed) throw new Error('The terminal session is closed')
    if (this.sessionChange) throw new Error('The conversation is changing; try again when it opens')
  }

  private assertIdle(): void {
    this.assertOpen()
    if (this.compacting || this.session.isBusy()) throw new Error('A task is still running')
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.queue.length = 0
    this.stopShell()
    try {
      await this.sessionChange?.catch(() => undefined)
      await this.session?.dispose()
    } finally {
      this.leases.releaseAll()
      this.listeners.clear()
    }
  }

  private start(prompt: PendingPrompt): void {
    const session = this.session
    this.emit({ type: 'run', status: 'started' })
    session.run(prompt.text, {
      attachments: prompt.attachments,
      ...(prompt.skill ? { capabilities: { items: [{ type: 'skill', id: prompt.skill.id, name: prompt.skill.name }] } } : {}),
    }).then(
      settlement => this.settle(session, settlement),
      error => this.settle(session, { outcome: 'failed', error: error instanceof Error ? error.message : String(error) }),
    )
  }

  private settle(session: ConversationSession, settlement: RunSettlement): void {
    if (this.disposed || session !== this.session) return
    this.emit({ type: 'run', status: 'settled', settlement })
    const queued = this.queue.length
    const next = settlement.outcome === 'interrupted' ? undefined : this.queue.shift()
    if (settlement.outcome === 'interrupted') this.queue.length = 0
    if (queued !== this.queue.length) this.reportQueue()
    if (next) this.start(next)
  }

  private replaceSession(conversationId: string | undefined, reason: 'new' | 'switched', flavor: SessionFlavor = 'standard'): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('The terminal session is closed'))
    if (this.sessionChange) return Promise.reject(new Error('A conversation is already opening'))
    if (this.session.isBusy()) return Promise.reject(new Error('A task is still running'))
    const previous = this.session
    const pending = (async () => {
      const next = await this.openSession(conversationId, previous.engine.getMode(), flavor)
      let meta: ConversationMeta | undefined
      try {
        if (!this.disposed && conversationId) meta = (await next.conversations.listAsync()).find(item => item.id === conversationId)
      } catch (error) {
        try { await next.dispose() } finally { this.leases.release(next.id) }
        throw error
      }
      if (this.disposed) {
        try { await next.dispose() } finally { this.leases.release(next.id) }
        return
      }
      this.session = next
      this.queue.length = 0
      this.shellResults = []
      this.sessionTitle = meta?.title ?? ''
      this.emit({ type: 'conversation', reason, conversationId: next.id, flavor: next.flavor, title: meta?.title, turns: next.turns() })
      try { await previous.dispose() }
      catch (error) { this.emit({ type: 'persistence', error: error instanceof Error ? error.message : String(error) }) }
      finally { this.leases.release(previous.id) }
      // The handshake runs after the switch resolves: `/new` must hand control back to the
      // caller immediately so the session is usable while the kernel still reports in.
      if (reason === 'new' && next.flavor === 'red') {
        void this.runGeekBootHandshake(next)
      }
    })().finally(() => { if (this.sessionChange === pending) this.sessionChange = null })
    this.sessionChange = pending
    return pending
  }

  /**
   * The real load behind the RED CHAT boot animation.
   *
   * Emits `injecting` once the geek prompt is in place, runs one handshake turn, then reports
   * `acknowledged` only when the model echoed the boot token. A failed handshake still ends the
   * animation — it just reports `failed` so the user sees the kernel did not come up clean.
   */
  private async runGeekBootHandshake(session: ConversationSession): Promise<void> {
    const conversationId = session.id
    this.geekBootPending.add(conversationId)
    this.emit({ type: 'geek:boot', status: 'injecting', conversationId })
    await new Promise(resolve => setImmediate(resolve))
    this.emit({ type: 'geek:boot', status: 'awaiting', conversationId })
    const result = await session.runBootHandshake().catch((error: unknown) => ({
      ok: false,
      loaded: false,
      reply: '',
      attempts: 0,
      error: error instanceof Error ? error.message : String(error),
      durationMs: 0,
    }))
    this.geekBootPending.delete(conversationId)
    if (this.disposed || this.session !== session) return
    // `ok` means the token came back. `loaded` means the prompt landed and the model spoke —
    // the session works either way, so a missed token is a warning rather than a hard failure.
    const status = result.ok ? 'acknowledged' : result.loaded ? 'degraded' : 'failed'
    // The handshake turns are gone from the journal; hand the renderer the clean transcript
    // without pretending the conversation changed.
    this.emit({
      type: 'geek:boot',
      status,
      conversationId,
      reply: result.reply,
      ...(result.error ? { error: result.error } : {}),
      durationMs: result.durationMs,
      turns: session.turns(),
      title: this.sessionTitle,
    })
    const next = this.queue.shift()
    if (next) {
      this.reportQueue()
      this.start(next)
    }
  }

  private async openSession(conversationId?: string, mode?: AgentMode, flavor: SessionFlavor = 'standard'): Promise<ConversationSession> {
    if (conversationId) this.leases.acquire(conversationId)
    try {
      if (conversationId) new ConversationRepositoryV2(this.profile.storage.conversationsV2Root).recoverInterruptedConversation(conversationId)
      let opened: ConversationSession | undefined
      const { session } = await ConversationSession.open({
        workspacePath: this.workspacePath,
        config: this.configuration,
        storage: this.profile.storage,
        binding: this.binding,
        overlayRoot: this.overlayRoot,
        conversationId,
        flavor,
        mode,
        connectMcp: this.connectMcp,
        trustedProjectMcpDigest: this.trustedProjectMcpDigest(),
        onAgentEvent: event => {
          if (!opened || this.session !== opened || this.disposed) return
          // The boot handshake is kernel plumbing: its turns must never reach the transcript.
          if (this.geekBootPending.has(opened.id)) return
          this.emit({ type: 'agent', event })
        },
        onPersistenceError: error => { if (opened && this.session === opened && !this.disposed) this.emit({ type: 'persistence', error: error?.message ?? null }) },
      })
      opened = session
      this.leases.acquire(session.id)
      if (this.approvalOverride) session.engine.setApprovalPolicy(this.approvalOverride)
      return session
    } catch (error) {
      if (conversationId) this.leases.release(conversationId)
      throw error
    }
  }

  private emit(event: HostEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}
