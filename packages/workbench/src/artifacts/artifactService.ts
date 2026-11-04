import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { AtomicJsonStore } from '@fluxos/platform/atomicJsonStore'

export type ArtifactKind = 'document' | 'pdf' | 'presentation' | 'spreadsheet' | 'image' | 'archive' | 'code' | 'data' | 'other'
export type ArtifactSource = 'agent' | 'browser' | 'browser-download' | 'import' | 'plugin'

export interface ArtifactRecord {
  id: string
  name: string
  path: string
  workspacePath: string
  kind: ArtifactKind
  mime: string
  size: number
  source: ArtifactSource
  createdAt: number
  updatedAt: number
  available: boolean
  conversationId?: string
  taskId?: string
  metadata?: Record<string, string | number | boolean>
}

export interface ArtifactSnapshot {
  schemaVersion: 1
  warnings: string[]
  artifacts: ArtifactRecord[]
}

interface ArtifactStoreFile {
  schemaVersion: 1
  artifacts: ArtifactRecord[]
}

function validStore(value: unknown): value is ArtifactStoreFile {
  if (!value || typeof value !== 'object') return false
  const store = value as ArtifactStoreFile
  return store.schemaVersion === 1 && Array.isArray(store.artifacts) && store.artifacts.every(artifact => {
    if (!artifact || typeof artifact !== 'object') return false
    return ['id', 'name', 'path', 'workspacePath', 'mime'].every(key => typeof artifact[key as keyof ArtifactRecord] === 'string')
      && isAbsolute(artifact.path) && isAbsolute(artifact.workspacePath)
      && ['document', 'pdf', 'presentation', 'spreadsheet', 'image', 'archive', 'code', 'data', 'other'].includes(artifact.kind)
      && ['agent', 'browser', 'browser-download', 'import', 'plugin'].includes(artifact.source)
      && [artifact.size, artifact.createdAt, artifact.updatedAt].every(number => typeof number === 'number' && Number.isFinite(number) && number >= 0)
      && typeof artifact.available === 'boolean'
      && [artifact.conversationId, artifact.taskId].every(id => id === undefined || typeof id === 'string')
      && (artifact.metadata === undefined || Boolean(artifact.metadata && typeof artifact.metadata === 'object' && !Array.isArray(artifact.metadata)
        && Object.values(artifact.metadata).every(item => typeof item === 'string' || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item)))))
  })
}

function isWithinDirectory(path: string, directory: string): boolean {
  try {
    const child = relative(realpathSync(directory), realpathSync(path))
    return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
  } catch { return false }
}

function kindForExtension(extension: string): ArtifactKind {
  if (['.doc', '.docx', '.md', '.txt', '.rtf', '.pages'].includes(extension)) return 'document'
  if (extension === '.pdf') return 'pdf'
  if (['.ppt', '.pptx', '.key'].includes(extension)) return 'presentation'
  if (['.xls', '.xlsx', '.csv', '.tsv', '.numbers'].includes(extension)) return 'spreadsheet'
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.heic'].includes(extension)) return 'image'
  if (['.zip', '.tar', '.gz', '.7z', '.rar'].includes(extension)) return 'archive'
  if (['.json', '.yaml', '.yml', '.xml', '.sql'].includes(extension)) return 'data'
  if (['.ts', '.tsx', '.js', '.jsx', '.py', '.rs', '.go', '.java', '.swift', '.html', '.css'].includes(extension)) return 'code'
  return 'other'
}

function mimeForExtension(extension: string): string {
  return ({
    '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.md': 'text/markdown', '.txt': 'text/plain', '.json': 'application/json', '.csv': 'text/csv', '.tsv': 'text/tab-separated-values',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.zip': 'application/zip',
  } as Record<string, string>)[extension] || 'application/octet-stream'
}

export class ArtifactService {
  private readonly store: AtomicJsonStore<ArtifactStoreFile>
  private data: ArtifactStoreFile
  private warnings: string[]
  private storeVersion = ''

  constructor(
    private readonly storePath: string,
    private readonly workspaceOverlay?: { workspacePath: string; rootPath: string },
  ) {
    this.store = new AtomicJsonStore(storePath, () => ({ schemaVersion: 1, artifacts: [] }), validStore)
    const loaded = this.store.load()
    this.data = loaded.value
    this.warnings = loaded.warnings
    this.storeVersion = this.fileVersion()
  }

  list(workspacePath?: string): ArtifactSnapshot {
    this.refresh()
    const normalizedWorkspace = workspacePath ? resolve(workspacePath) : undefined
    const artifacts = this.data.artifacts
      .filter(artifact => !normalizedWorkspace || artifact.workspacePath === normalizedWorkspace)
      .map(artifact => ({ ...artifact, metadata: artifact.metadata ? { ...artifact.metadata } : undefined, available: this.isAvailable(artifact) }))
      .sort((left, right) => right.updatedAt - left.updatedAt)
    return { schemaVersion: 1, warnings: [...this.warnings], artifacts }
  }

  register(input: {
    path: string
    workspacePath: string
    source: ArtifactSource
    name?: string
    mime?: string
    conversationId?: string
    taskId?: string
    metadata?: Record<string, string | number | boolean>
  }): ArtifactRecord {
    this.refresh()
    const path = resolve(input.path)
    const workspacePath = resolve(input.workspacePath)
    if (!isWithinDirectory(path, workspacePath) && input.source !== 'browser-download' && !this.isWorkspaceOverlayArtifact(path, workspacePath)) {
      throw new Error(`Artifact is outside the workspace: ${path}`)
    }
    const info = statSync(path)
    if (!info.isFile()) throw new Error(`Artifact is not a file: ${path}`)
    const extension = extname(path).toLowerCase()
    const now = Date.now()
    const existing = this.data.artifacts.find(artifact => artifact.path === path && artifact.workspacePath === workspacePath)
    const record: ArtifactRecord = {
      id: existing?.id || `artifact-${createHash('sha256').update(`${workspacePath}\0${path}`).digest('hex').slice(0, 18)}`,
      name: input.name?.trim().slice(0, 160) || basename(path),
      path,
      workspacePath,
      kind: kindForExtension(extension),
      mime: input.mime || mimeForExtension(extension),
      size: info.size,
      source: input.source,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      available: true,
      conversationId: input.conversationId || existing?.conversationId,
      taskId: input.taskId || existing?.taskId,
      metadata: input.metadata ? { ...input.metadata } : existing?.metadata,
    }
    const artifacts = existing
      ? this.data.artifacts.map(artifact => artifact === existing ? record : artifact)
      : [...this.data.artifacts, record]
    this.persist({ schemaVersion: 1, artifacts })
    return { ...record, metadata: record.metadata ? { ...record.metadata } : undefined }
  }

  remove(id: string): ArtifactSnapshot {
    this.refresh()
    const artifacts = this.data.artifacts.filter(artifact => artifact.id !== id)
    if (artifacts.length === this.data.artifacts.length) throw new Error(`Artifact not found: ${id}`)
    this.persist({ schemaVersion: 1, artifacts })
    return this.list()
  }

  get(id: string): ArtifactRecord | null {
    this.refresh()
    const artifact = this.data.artifacts.find(item => item.id === id)
    return artifact ? { ...artifact, metadata: artifact.metadata ? { ...artifact.metadata } : undefined, available: this.isAvailable(artifact) } : null
  }

  private isAvailable(artifact: ArtifactRecord): boolean {
    try {
      return statSync(artifact.path).isFile() && (artifact.source === 'browser-download'
        || isWithinDirectory(artifact.path, artifact.workspacePath)
        || this.isWorkspaceOverlayArtifact(artifact.path, artifact.workspacePath))
    } catch { return false }
  }

  private isWorkspaceOverlayArtifact(path: string, workspacePath: string): boolean {
    const overlay = this.workspaceOverlay
    if (!overlay || resolve(overlay.workspacePath) !== workspacePath) return false
    // Only this runtime's profile/workspace overlay is managed storage. Resolve
    // links so an attachment cannot grant access to a sibling profile or folder.
    return isWithinDirectory(path, overlay.rootPath)
  }

  private fileVersion(): string {
    try {
      const info = statSync(this.storePath)
      return `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
    } catch { return '' }
  }

  private refresh(): void {
    if (this.fileVersion() === this.storeVersion) return
    const loaded = this.store.load()
    this.data = loaded.value
    this.warnings = loaded.warnings
    this.storeVersion = this.fileVersion()
  }

  private persist(next: ArtifactStoreFile): void {
    this.store.save(next)
    this.data = next
    this.warnings = []
    this.storeVersion = this.fileVersion()
  }
}
