import type { AgentAttachment, WorkbenchArtifactPreview } from '@fluxagent/workbench'
import { t } from '@fluxagent/i18n'
import { createImageLightbox, type ImageLightboxItem } from './imageLightbox'
import type { visualEvidenceItems } from './visualEvidence'

function cachedValue<K, V>(cache: Map<K, V>, key: K): V | undefined {
  const value = cache.get(key)
  if (value === undefined) return undefined
  cache.delete(key)
  cache.set(key, value)
  return value
}

function cacheValue<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): V {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > limit) {
    const oldest = cache.keys().next().value as K | undefined
    if (oldest === undefined) break
    cache.delete(oldest)
  }
  return value
}

export interface WorkbenchAttachmentsOptions {
  bridge: FluxAgentDesktopBridge | undefined
  transcript: HTMLElement
  showToast(message: string): void
}

export function createWorkbenchAttachments(options: WorkbenchAttachmentsOptions) {
  const { bridge, transcript, showToast } = options
  const artifactPreviewCache = new Map<string, WorkbenchArtifactPreview>()
  const artifactThumbnailCache = new Map<string, Promise<WorkbenchArtifactPreview>>()
  const attachmentPreviewCache = new Map<string, Promise<{ mode: 'image'; dataUrl: string }>>()
  const attachmentThumbnailCache = new Map<string, Promise<{ mode: 'image'; dataUrl: string }>>()
  const pendingAttachmentThumbnails = new WeakMap<HTMLElement, { image: HTMLImageElement; path: string }>()

  const attachmentThumbnailObserver = typeof IntersectionObserver === 'undefined'
    ? null
    : new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const host = entry.target as HTMLElement
          const pending = pendingAttachmentThumbnails.get(host)
          attachmentThumbnailObserver?.unobserve(host)
          pendingAttachmentThumbnails.delete(host)
          if (pending) void loadAttachmentThumbnailNow(host, pending.image, pending.path)
        }
      }, { root: transcript, rootMargin: '240px 0px' })

  async function loadArtifactPreview(artifactId: string, purpose: 'thumbnail' | 'full' = 'full'): Promise<WorkbenchArtifactPreview> {
    if (purpose === 'thumbnail') {
      const cached = cachedValue(artifactThumbnailCache, artifactId)
      if (cached) return cached
      if (!bridge) throw new Error(t('workbench.bridge.unavailable'))
      const request = bridge.previewArtifact(artifactId, 'thumbnail')
      cacheValue(artifactThumbnailCache, artifactId, request, 48)
      request.catch(() => artifactThumbnailCache.delete(artifactId))
      return request
    }
    const cached = cachedValue(artifactPreviewCache, artifactId)
    if (cached) return cached
    if (!bridge) throw new Error(t('workbench.bridge.unavailable'))
    return cacheValue(artifactPreviewCache, artifactId, await bridge.previewArtifact(artifactId, 'full'), 3)
  }

  function loadAttachmentPreview(path: string, purpose: 'thumbnail' | 'full' = 'full'): Promise<{ mode: 'image'; dataUrl: string }> {
    const cache = purpose === 'thumbnail' ? attachmentThumbnailCache : attachmentPreviewCache
    const cached = cachedValue(cache, path)
    if (cached) return cached
    if (!bridge) return Promise.reject(new Error(t('workbench.bridge.unavailable')))
    const preview = bridge.previewImageAttachment(path, purpose)
    cacheValue(cache, path, preview, purpose === 'thumbnail' ? 48 : 3)
    preview.catch(() => cache.delete(path))
    return preview
  }

  function attachmentLightboxItems(attachments: AgentAttachment[]): ImageLightboxItem[] {
    return attachments.filter(attachment => attachment.type === 'image').map(attachment => ({
      id: attachment.id,
      title: attachment.filename,
      detail: t('workbench.attachment.userImage'),
      source: { kind: 'attachment', path: attachment.path },
    }))
  }

  function evidenceLightboxItems(items: ReturnType<typeof visualEvidenceItems>): ImageLightboxItem[] {
    return items.map(item => ({
      id: item.artifactId,
      title: item.title,
      detail: item.detail || t(item.source === 'browser' ? 'workbench.attachment.browserScreenshot' : 'workbench.attachment.computerAction'),
      source: { kind: 'artifact', artifactId: item.artifactId },
    }))
  }

  async function loadAttachmentThumbnailNow(host: HTMLElement, image: HTMLImageElement, path: string): Promise<void> {
    try {
      const preview = await loadAttachmentPreview(path, 'thumbnail')
      if (!host.isConnected || host.dataset.attachmentPath !== path) return
      image.src = preview.dataUrl
      if (typeof image.decode === 'function') await image.decode()
      if (!host.isConnected || host.dataset.attachmentPath !== path) return
      host.classList.remove('loading', 'failed')
    } catch {
      if (host.dataset.attachmentPath === path) host.classList.add('failed')
    }
  }

  function hydrateAttachmentThumbnail(host: HTMLElement, image: HTMLImageElement, path: string, eager = false) {
    host.classList.add('loading')
    host.dataset.attachmentPath = path
    if (eager || !attachmentThumbnailObserver) {
      void loadAttachmentThumbnailNow(host, image, path)
      return
    }
    pendingAttachmentThumbnails.set(host, { image, path })
    attachmentThumbnailObserver.observe(host)
  }

  const imageLightbox = createImageLightbox({
    loadPreview: item => item.source.kind === 'artifact'
      ? loadArtifactPreview(item.source.artifactId)
      : loadAttachmentPreview(item.source.path),
    exportImage: item => item.source.kind === 'artifact'
      ? bridge?.exportArtifact(item.source.artifactId) || Promise.resolve(null)
      : bridge?.exportImageAttachment(item.source.path) || Promise.resolve(null),
    notify: showToast,
  })

  function createToolImagePreview(attachment: AgentAttachment): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'tool-image-preview'
    button.title = t('workbench.attachment.viewImage', { filename: attachment.filename })
    button.setAttribute('aria-label', button.title)
    const image = document.createElement('img')
    image.alt = attachment.filename
    image.decoding = 'async'
    button.append(image)
    hydrateAttachmentThumbnail(button, image, attachment.path)
    button.onclick = () => imageLightbox.open([{
      id: attachment.id, title: attachment.filename,
      source: { kind: 'attachment', path: attachment.path },
    }])
    return button
  }

  function unobserveElementThumbnails(element: HTMLElement) {
    for (const thumbnail of [element, ...element.querySelectorAll<HTMLElement>('[data-attachment-path]')]) {
      if (!thumbnail.dataset.attachmentPath) continue
      attachmentThumbnailObserver?.unobserve(thumbnail)
      pendingAttachmentThumbnails.delete(thumbnail)
    }
  }

  function evictArtifact(artifactId: string) {
    artifactPreviewCache.delete(artifactId)
    artifactThumbnailCache.delete(artifactId)
  }

  return {
    loadArtifactPreview,
    loadAttachmentPreview,
    attachmentLightboxItems,
    evidenceLightboxItems,
    hydrateAttachmentThumbnail,
    createToolImagePreview,
    unobserveElementThumbnails,
    evictArtifact,
    getCachedArtifactPreview: (artifactId: string) => artifactPreviewCache.get(artifactId),
    openLightbox: (items: ImageLightboxItem[], initialIndex?: number) => imageLightbox.open(items, initialIndex),
    dispose() {
      attachmentThumbnailObserver?.disconnect()
      imageLightbox.dispose()
    },
  }
}

export type WorkbenchAttachmentsController = ReturnType<typeof createWorkbenchAttachments>
