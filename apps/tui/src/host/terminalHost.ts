import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { AgentEventType } from '@fluxos/agent-runtime/agentEngine'
import type { TaskTreeNode } from '@fluxos/agent-runtime/taskManager'
import type { AgentAttachment, AgentMode, AgentTurn, ApprovalPolicy, CapabilityProfile, NativeReasoningConfig, TaskStatus } from '@fluxos/contracts/agentTypes'
import type { GitIntegrationState } from '@fluxos/contracts/gitTypes'
import type { RuntimeTask } from '@fluxos/contracts/runtimeTaskTypes'
import type { ModelPreset } from '@fluxos/contracts/modelConfigTypes'
import {
  createApiConfigProfile, getActiveApiConfigProfile, getApiConfigProfiles, loadConfig, saveApiConfigProfile, saveConfig, switchActiveApiConfig,
  type FluxAgentConfig, type FluxAgentProvider,
} from '@fluxos/models/config'
import { discoverModelPresets, type ModelDiscoveryResult } from '@fluxos/models/modelDiscovery'
import { loadMcpSettings, type UntrustedMcpServer } from '@fluxos/extensions/mcp/settings'
import { FLUXAGENT_RULE_FILES, loadAllMemoryGroups } from '@fluxos/tools/memory/loaders'
import { WorkspaceSearch } from '@fluxos/tools/workspaceSearch'
import { normalizeNativeReasoningConfig } from '@fluxos/models/modelRegistry'
import { ConversationRepositoryV2 } from '@fluxos/conversations/conversations/conversationRepositoryV2'
import type { ConversationMeta } from '@fluxos/conversations/conversations/types'
import { configureActiveProfilePaths, defaultActiveProfilePaths } from '@fluxos/platform/profilePaths'
import {
  InstallationProfileRegistry,
  ProfileArchiveImporter,
  ProfileLifecycleCoordinator,
  WorkspaceBindingService,
  type ProfileContext,
  type WorkspaceBindingRecord,
} from '@fluxos/profiles'
import { ConversationSession, type RunSettlement } from './conversationSession'
import { formatShellContext, splitShellContext, type ShellResult } from './shellContext'
import { loadTerminalSettings, runStatusLine, saveTerminalSettings, type TerminalSettings } from './terminalSettings'
import { InstanceLeases } from './instanceLease'

export type HostEvent =
  | { type: 'agent'; event: AgentEventType }
  | { type: 'conversation'; reason: 'new' | 'switched' | 'rewound'; conversationId: string; title?: string; turns: AgentTurn[] }
  | { type: 'run'; status: 'started' | 'settled'; settlement?: RunSettlement }
  | { type: 'input'; status: 'queued' | 'steering'; text: string }
  | { type: 'persistence'; error: string | null }
  | { type: 'config' }
  | { type: 'compaction'; status: 'started' | 'completed' | 'unchanged' | 'interrupted' | 'failed'; before?: number; after?: number; window?: number; error?: string }

export type SubmitResult = 'started' | 'steering' | 'queued'

export interface TaskItem {
  id: string
  title: string
  status: TaskStatus
  depth: number
}

export interface ModelChoices {
  models: ModelPreset[]
  connections: Array<{ id: string; name: string; model: string; active: boolean }>
  error?: string
}

interface PendingPrompt {
  text: string
  attachments: AgentAttachment[]
  skill?: { id: string; name: string }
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

export interface TerminalHostOptions {
  workspacePath: string
  dataRoot?: string
  connectMcp?: boolean
  /** Writes the clipboard image as PNG to `target`; resolves false when the clipboard holds no image. */
  readClipboardImage?: (target: string) => Promise<boolean>
}

export interface SubmitOptions {
  /** Skill emphasized for this turn (by id). */
  skill?: string
  images?: readonly AgentAttachment[]
}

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
  approvalPolicy: ApprovalPolicy
  capabilityProfile: CapabilityProfile
  /** Current advertised model controls; absent when the model declares none. */
  reasoning?: NativeReasoningConfig
  busy: boolean
  contextTokens: number
  contextWindow: number
  git: GitIntegrationState
}

/** Community terminal data lives beside, not inside, the desktop profile registry. */
function terminalDataRoot(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.FLUXAGENT_TUI_DATA_DIR || join(defaultActiveProfilePaths().configRoot, 'terminal'))
}

export function isModelConfigured(config: FluxAgentConfig): boolean {
  return Boolean(config.apiKey && config.baseUrl && config.model)
}

export class TerminalHost {
  private readonly listeners = new Set<(event: HostEvent) => void>()
  private session!: ConversationSession
  private readonly queue: PendingPrompt[] = []
  private disposed = false
  private sessionChange: Promise<void> | null = null
  private compacting: Promise<void> | null = null
  /** A session-scoped policy (Shift+Tab) that outlives conversation switches but is never saved. */
  private approvalOverride?: ApprovalPolicy
  private fileIndex?: { at: number; files: Promise<string[]> }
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
        await loadConfig(), options.connectMcp ?? true, options.readClipboardImage ?? readSystemClipboardImage,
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

  subscribe(listener: (event: HostEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  status(): HostStatus {
    const engine = this.session.engine
    const runtime = this.session.runtime
    const activeModel = runtime.stateProvider.getActiveModel()
    const activeConfig = runtime.stateProvider.getActiveConfig()
    const reasoning = activeConfig ? normalizeNativeReasoningConfig(
      activeConfig.defaultModel, activeConfig.reasoning, activeConfig.provider, activeConfig.modelCapabilities,
    ) : undefined
    const usage = engine.getContextUsage()
    return {
      model: activeModel?.id ?? this.configuration.model,
      provider: activeModel?.provider ?? this.configuration.provider,
      mode: engine.getMode(),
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
    const context = formatShellContext(this.shellResults)
    this.shellResults = []
    const text = context ? `${context}\n\n${typed}` : typed
    const pending: PendingPrompt = {
      text,
      attachments: [...this.attachmentsFor(typed), ...(options.images ?? [])],
      ...(skill ? { skill: { id: skill.id, name: skill.name } } : {}),
    }
    if (this.compacting || this.session.isBusy()) {
      if (!this.compacting && this.queue.length === 0 && !pending.attachments.length && !pending.skill && this.session.steer(text)) {
        this.emit({ type: 'input', status: 'steering', text })
        return 'steering'
      }
      this.queue.push(pending)
      this.emit({ type: 'input', status: 'queued', text })
      return 'queued'
    }
    this.start(pending)
    return 'started'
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
    this.queue.length = 0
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
      if (next) this.start(next)
    })
    this.compacting = running
  }

  async modelChoices(): Promise<ModelChoices> {
    const discovery = await discoverModelPresets(this.configuration)
    const active = this.configuration.activeApiConfigId
    return {
      models: discovery.models.filter(model => model.model?.trim()),
      connections: getApiConfigProfiles(this.configuration).map(profile => ({ id: profile.id, name: profile.name, model: profile.model, active: profile.id === active })),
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
    this.commitConfiguration(saveApiConfigProfile(this.configuration, profile))
  }

  switchConnection(id: string): void {
    this.assertIdle()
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
      this.fileIndex = { at: now, files: this.indexFiles() }
    }
    return this.fileIndex.files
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
  updateSettings(patch: { vim?: boolean; statusLine?: TerminalSettings['statusLine'] | null }): void {
    const next: TerminalSettings = { ...this.preferences }
    if (patch.vim !== undefined) next.vim = patch.vim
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

  /** Returns to just before a user message; returns the text the user typed in it. */
  rewindTo(turnId: string): string {
    this.assertIdle()
    if (this.shell) throw new Error('A shell command is still running')
    const removed = this.session.rewind(turnId)
    this.queue.length = 0
    this.shellResults = []
    this.emit({ type: 'conversation', reason: 'rewound', conversationId: this.session.id, turns: this.session.turns() })
    return splitShellContext(removed.content).text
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
    return groups.map(group => ({ label: group.label, source: group.source, items: group.items.length }))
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
    return this.session.runtime.mcpClient.getAllConnections()
      .filter(connection => !connection.system)
      .map(connection => ({ name: connection.name, status: connection.status, tools: connection.tools.length, ...(connection.error ? { error: connection.error } : {}) }))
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

  async listConversations(): Promise<ConversationMeta[]> {
    const items = await this.session.conversations.listAsync()
    return items
      .filter(item => item.turnCount > 0 && !this.leases.isHeldElsewhere(item.id))
      .sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async newConversation(): Promise<void> {
    await this.replaceSession(undefined, 'new')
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
    const next = settlement.outcome === 'interrupted' ? undefined : this.queue.shift()
    if (settlement.outcome === 'interrupted') this.queue.length = 0
    if (next) this.start(next)
  }

  private replaceSession(conversationId: string | undefined, reason: 'new' | 'switched'): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('The terminal session is closed'))
    if (this.sessionChange) return Promise.reject(new Error('A conversation is already opening'))
    if (this.session.isBusy()) return Promise.reject(new Error('A task is still running'))
    const previous = this.session
    const pending = (async () => {
      const next = await this.openSession(conversationId, previous.engine.getMode())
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
      this.emit({ type: 'conversation', reason, conversationId: next.id, title: meta?.title, turns: next.turns() })
      try { await previous.dispose() }
      catch (error) { this.emit({ type: 'persistence', error: error instanceof Error ? error.message : String(error) }) }
      finally { this.leases.release(previous.id) }
    })().finally(() => { if (this.sessionChange === pending) this.sessionChange = null })
    this.sessionChange = pending
    return pending
  }

  private async openSession(conversationId?: string, mode?: AgentMode): Promise<ConversationSession> {
    if (conversationId) this.leases.acquire(conversationId)
    try {
      let opened: ConversationSession | undefined
      const { session } = await ConversationSession.open({
        workspacePath: this.workspacePath,
        config: this.configuration,
        storage: this.profile.storage,
        binding: this.binding,
        overlayRoot: this.overlayRoot,
        conversationId,
        mode,
        connectMcp: this.connectMcp,
        trustedProjectMcpDigest: this.trustedProjectMcpDigest(),
        onAgentEvent: event => { if (opened && this.session === opened && !this.disposed) this.emit({ type: 'agent', event }) },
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
