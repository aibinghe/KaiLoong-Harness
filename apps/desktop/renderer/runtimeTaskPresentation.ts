import type { RuntimeTask, RuntimeTaskPresentationKind, RuntimeTaskStatus } from '@kailoongos/contracts'
import { t, type MessageKey } from '@fluxagent/i18n'

export interface RuntimeTaskViewModel {
  category: RuntimeTaskPresentationKind
  title: string
  detail: string
  previewUrl?: string
  active: boolean
}

const ACTIVE_STATUSES = new Set<RuntimeTaskStatus>(['starting', 'running', 'stopping'])

const STATUS_LABELS: Record<RuntimeTaskStatus, MessageKey> = {
  starting: 'panel.status.starting',
  running: 'panel.status.running',
  stopping: 'panel.status.stopping',
  completed: 'panel.status.completed',
  failed: 'panel.status.failed',
  stopped: 'panel.status.stopped',
  interrupted: 'panel.status.interrupted',
  orphaned: 'panel.status.orphaned',
}

export function runtimeTaskStatusLabel(status: RuntimeTaskStatus): string {
  return t(STATUS_LABELS[status])
}

export function normalizeRuntimePreviewUrl(value: string): string | undefined {
  try {
    const parsed = new URL(value.trim())
    const hostname = parsed.hostname.toLowerCase()
    if (!['http:', 'https:'].includes(parsed.protocol)) return undefined
    if (hostname === '0.0.0.0' || hostname === '[::]' || hostname === '::') parsed.hostname = 'localhost'
    else if (hostname !== 'localhost' && hostname !== '[::1]' && hostname !== '::1' && !hostname.startsWith('127.')) return undefined
    return parsed.href.replace(/\/$/, '')
  } catch {
    return undefined
  }
}

export function describeRuntimeTask(task: RuntimeTask): RuntimeTaskViewModel | null {
  const presentation = task.presentation
  if (!presentation?.title.trim()) return null
  return {
    category: presentation.kind,
    title: presentation.title.trim(),
    detail: presentation.detail?.trim() || runtimeTaskStatusLabel(task.status),
    previewUrl: presentation.previewUrl ? normalizeRuntimePreviewUrl(presentation.previewUrl) : undefined,
    active: ACTIVE_STATUSES.has(task.status),
  }
}
