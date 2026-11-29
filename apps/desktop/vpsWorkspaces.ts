import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { PermissionPipeline } from '@fluxos/tools/permissions'
import type { McpClient, McpLocalToolDefinition } from '@fluxos/extensions'
import type { WorkspaceDirectory, WorkspaceTextDocument } from './workspaceTextFiles'
import { vpsWorkspaceProgram } from './vpsWorkspaceProgram'

export interface VpsWorkspaceInput {
  name: string
  host: string
  user: string
  port: number
  path: string
}

export interface VpsWorkspace extends VpsWorkspaceInput {
  id: string
}

export interface VpsWorkspaceLocation {
  id: string
  name: string
  path?: string
  available: boolean
}

const MAX_TEXT_BYTES = 4 * 1024 * 1024
const MAX_RPC_OUTPUT = 6 * MAX_TEXT_BYTES + 64 * 1024
const VPS_ID = /^vps-[a-f0-9-]{36}$/

function normalizedInput(input: VpsWorkspaceInput): VpsWorkspaceInput {
  const field = (value: unknown) => typeof value === 'string' ? value.trim() : ''
  const name = field(input?.name)
  const host = field(input?.host)
  const user = field(input?.user)
  const path = field(input?.path)
  const port = input?.port
  if (!name || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) throw new Error('Enter a valid VPS name')
  if (!/^(?:[a-z\d][\w.-]*|[a-f\d:]+)$/i.test(host) || host.length > 253) throw new Error('Enter an SSH hostname, IP address, or SSH config alias')
  if (!/^[a-z\d_][\w.-]{0,63}$/i.test(user)) throw new Error('Enter a valid SSH user')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SSH port must be between 1 and 65535')
  if (!path.startsWith('/') || path.length > 4096 || /[\x00-\x1f\x7f]/.test(path)) throw new Error('Enter an absolute VPS workspace path')
  return { name, host: host.toLowerCase(), user, port, path }
}

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

function sshCommand(workspace: VpsWorkspaceInput, tty: boolean, remoteCommand: string) {
  const file = process.platform === 'win32'
    ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
    : '/usr/bin/ssh'
  return {
    file,
    args: [
      tty ? '-tt' : '-T', '-S', 'none', '-e', 'none',
      '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no',
      '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2',
      '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no',
      '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none', '-o', 'ExitOnForwardFailure=yes',
      '-p', String(workspace.port), '-l', workspace.user, '--', workspace.host, remoteCommand,
    ],
  }
}

type FileContent = Omit<WorkspaceTextDocument, 'id'>
type VpsCommandResult = { exitCode: number; output: string; truncated: boolean }
type WorkspaceRequest =
  | { action: 'probe' }
  | { action: 'list' | 'read'; path: string }
  | { action: 'write'; path: string; content: string; revision?: string }
  | { action: 'run'; command: string }

async function requestWorkspace<T>(workspace: VpsWorkspaceInput, input: WorkspaceRequest, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted()
  const { file, args } = sshCommand(workspace, false, `python3 -c ${quote(vpsWorkspaceProgram)}`)
  return new Promise<T>((resolveRequest, reject) => {
    const process = spawn(file, args, { windowsHide: true, stdio: 'pipe' })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let length = 0
    let stderrLength = 0
    let interruption: unknown
    function stop(error: unknown) {
      interruption ??= error
      process.stdin.destroy()
      process.kill('SIGKILL')
    }
    const abort = () => stop(signal?.reason ?? new Error('VPS operation cancelled'))
    const timer = setTimeout(() => stop(new Error('SSH operation timed out')), input.action === 'run' ? 55_000 : 20_000)
    signal?.addEventListener('abort', abort, { once: true })
    process.stdin.on('error', () => { /* The SSH exit supplies the connection error. */ })
    process.stdout.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (length > MAX_RPC_OUTPUT) stop(new Error('VPS response exceeds the size limit'))
      else stdout.push(chunk)
    })
    process.stderr.on('data', (chunk: Buffer) => {
      if (stderrLength >= 4096) return
      stderr.push(chunk.subarray(0, 4096 - stderrLength))
      stderrLength += chunk.length
    })
    process.once('error', error => { interruption ??= error })
    process.once('close', code => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (interruption) { reject(interruption); return }
      if (code !== 0) {
        reject(new Error(Buffer.concat(stderr).toString().trim() || `SSH exited with status ${code}`))
        return
      }
      try {
        const response = JSON.parse(Buffer.concat(stdout).toString()) as { error?: string; value?: T }
        if (response.error !== undefined) throw new Error(response.error)
        if (response.value === undefined) throw new Error('Invalid VPS response')
        resolveRequest(response.value)
      } catch (error) { reject(error) }
    })
    process.stdin.write(JSON.stringify({ ...input, root: workspace.path }) + '\n')
    // Command requests keep stdin open so the server can detect disconnects.
    if (input.action !== 'run') process.stdin.end()
  })
}

export class VpsWorkspaces {
  private readonly records = new Map<string, VpsWorkspace>()
  private readonly documents = new Map<string, { workspaceId: string; path: string }>()
  private readonly roots: string
  private readonly config: string

  constructor(root: string) {
    this.roots = join(root, 'roots')
    this.config = join(root, 'hosts.json')
    if (!existsSync(this.config)) return
    const data = JSON.parse(readFileSync(this.config, 'utf8')) as { version: number; hosts: VpsWorkspace[] }
    if (data.version !== 1 || !Array.isArray(data.hosts)) throw new Error('Invalid VPS workspace registry')
    for (const host of data.hosts) {
      if (!VPS_ID.test(host.id) || this.records.has(host.id)) throw new Error('Invalid VPS workspace ID')
      this.records.set(host.id, { ...normalizedInput(host), id: host.id })
    }
  }

  pathFor(id: string): string {
    if (!VPS_ID.test(id)) throw new Error('Invalid VPS workspace ID')
    return join(this.roots, id)
  }

  idFor(path: string): string | undefined {
    const absolute = resolve(path)
    const id = basename(absolute)
    return dirname(absolute) === this.roots && VPS_ID.test(id) ? id : undefined
  }

  contains(path: string): boolean {
    const candidate = resolve(path)
    const parent = dirname(this.roots)
    return candidate === parent || candidate.startsWith(parent + sep)
  }

  get(id: string): VpsWorkspace | undefined { return this.records.get(id) }

  list(): VpsWorkspace[] { return [...this.records.values()] }

  require(id: string): VpsWorkspace {
    const workspace = this.get(id)
    if (!workspace) throw new Error('This VPS workspace has been removed')
    return workspace
  }

  async add(value: VpsWorkspaceInput, signal?: AbortSignal, beforeSave?: () => void): Promise<VpsWorkspace> {
    const input = normalizedInput(value)
    const path = await requestWorkspace<string>(input, { action: 'probe' }, signal)
    signal?.throwIfAborted()
    beforeSave?.()
    const host = { ...normalizedInput({ ...input, path }), id: `vps-${randomUUID()}` }
    if (this.list().some(item => item.host === host.host && item.port === host.port && item.user === host.user && item.path === host.path)) {
      throw new Error('This VPS workspace is already saved')
    }
    mkdirSync(this.pathFor(host.id), { recursive: true, mode: 0o700 })
    try {
      this.persist([...this.list(), host])
    } catch (error) {
      rmSync(this.pathFor(host.id), { recursive: true, force: true })
      throw error
    }
    this.records.set(host.id, host)
    return host
  }

  async verify(id: string, signal?: AbortSignal): Promise<void> {
    const workspace = this.require(id)
    const path = await requestWorkspace<string>(workspace, { action: 'probe' }, signal)
    if (path !== workspace.path) throw new Error('VPS workspace path has changed')
    this.require(id)
  }

  remove(id: string): void {
    this.require(id)
    this.persist(this.list().filter(host => host.id !== id))
    this.records.delete(id)
    for (const [key, document] of this.documents) if (document.workspaceId === id) this.documents.delete(key)
  }

  private persist(hosts: VpsWorkspace[]): void {
    const temporary = this.config + '.' + randomUUID()
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, hosts }, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      renameSync(temporary, this.config)
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  listFiles(id: string, path: string, signal?: AbortSignal): Promise<WorkspaceDirectory> {
    return requestWorkspace(this.require(id), { action: 'list', path: checkedPath(path) }, signal)
  }

  readFile(id: string, path: string, signal?: AbortSignal): Promise<FileContent> {
    return requestWorkspace(this.require(id), { action: 'read', path: checkedPath(path) }, signal)
  }

  async openDocument(id: string, path: string): Promise<WorkspaceTextDocument> {
    const file = await this.readFile(id, path)
    this.require(id)
    const documentId = `vps-file-${randomUUID()}`
    this.documents.set(documentId, { workspaceId: id, path: file.path })
    return { ...file, id: documentId }
  }

  async saveDocument(id: string, documentId: string, content: string, revision: string): Promise<WorkspaceTextDocument> {
    const document = this.documents.get(documentId)
    if (document?.workspaceId !== id) throw new Error('Open the file again in its VPS workspace')
    const file = await this.writeFile(id, document.path, content, revision)
    return { ...file, id: documentId }
  }

  closeDocument(id: string): void { this.documents.delete(id) }

  writeFile(id: string, path: string, content: unknown, revision?: string, signal?: AbortSignal): Promise<FileContent> {
    if (typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content) > MAX_TEXT_BYTES) {
      throw new Error('Expected UTF-8 text up to 4 MB')
    }
    if (revision !== undefined && !/^[a-f\d]{64}$/.test(revision)) throw new Error('Invalid file revision')
    return requestWorkspace(this.require(id), { action: 'write', path: checkedPath(path), content, revision }, signal)
  }

  run(id: string, command: unknown, signal?: AbortSignal): Promise<VpsCommandResult> {
    if (typeof command !== 'string' || !command.trim() || command.includes('\0') || command.length > 32_768) {
      throw new Error('Enter a valid shell command')
    }
    return requestWorkspace(this.require(id), { action: 'run', command }, signal)
  }

  terminal(id: string) {
    const workspace = this.require(id)
    return {
      ...sshCommand(workspace, true, `cd ${quote(workspace.path)} && exec "$SHELL" -l`),
      label: workspace.name,
      cwd: workspace.path,
    }
  }

  registerTools(id: string, client: McpClient, canRunCommand: () => boolean) {
    const commandPermissions = new PermissionPipeline('full')
    client.registerLocalServer({
      name: 'vps',
      instructions: 'Use these tools for the selected SSH workspace. Paths are relative to its remote root or absolute within that root.',
      tools: vpsTools,
      handler: async (name, args, options) => {
        const signal = options?.signal
        let value: unknown
        let isError = false
        switch (name) {
          case 'list_directory': value = await this.listFiles(id, checkedPath(args.path), signal); break
          case 'read_file': value = await this.readFile(id, checkedPath(args.path), signal); break
          case 'write_file': {
            const { path, revision } = await this.writeFile(id, checkedPath(args.path), args.content, args.revision as string | undefined, signal)
            value = { path, revision }
            break
          }
          case 'run_command': {
            if (!canRunCommand()) throw new Error('VPS shell commands require Full Access. File tools remain available in workspace-write mode.')
            const permission = commandPermissions.check('run_command', args)
            if (permission.verdict === 'deny') throw new Error(permission.reason || 'Command denied by policy')
            const result = await this.run(id, args.command, signal)
            isError = result.exitCode !== 0
            value = result
            break
          }
          default: throw new Error('Unknown VPS tool')
        }
        return { kind: 'local_tool_result', content: JSON.stringify(value), isError }
      },
    })
  }
}

function checkedPath(path: unknown): string {
  if (typeof path !== 'string' || !path || path.length > 4096 || path.includes('\0')) throw new Error('Invalid VPS workspace path')
  return path
}

const text = { type: 'string' }
const vpsTools = [
  tool('list_directory', 'List entries in a directory on the selected VPS. Use "." for the workspace root.', { path: text }, ['path'], 'read'),
  tool('read_file', 'Read a UTF-8 file and its revision from the VPS workspace.', { path: text }, ['path'], 'read'),
  tool('write_file', 'Create a new UTF-8 file in the VPS workspace, or replace an existing file using the revision returned by read_file.', {
    path: text, content: text, revision: { ...text, pattern: '^[a-f0-9]{64}$' },
  }, ['path', 'content'], 'write'),
  tool('run_command', 'Run a shell command on the VPS from the workspace directory. Requires Full Access and has a 40-second limit.', {
    command: { ...text, maxLength: 32_768 },
  }, ['command'], 'execute'),
]

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[], access: 'read' | 'write' | 'execute'): McpLocalToolDefinition {
  return {
    name, description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    hostPolicy: {
      isReadOnly: access === 'read', isDestructive: access !== 'read', isConcurrencySafe: access === 'read',
      resources: [access === 'execute'
        ? { kind: 'process', scope: 'host', access }
        : { kind: 'filesystem', scope: 'workspace', access, argument: 'path' }],
    },
  }
}

export const VPS_ALLOWED_TOOLS = [
  ...vpsTools.map(definition => `vps__${definition.name}`),
  'read_tool_result', 'ask_user', 'notify_user', 'create_tasks', 'list_tasks', 'update_task',
  'add_task_dependency', 'remove_task_dependency',
]
