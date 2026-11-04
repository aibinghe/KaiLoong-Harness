import { RenderLifetime } from '@fluxagent/renderer'
import { brandIcon } from '@fluxagent/renderer/brandIcons'
import { t } from '@fluxagent/i18n'
import './imageLightbox.css'
const MIN_ZOOM = 0.25
const MAX_ZOOM = 3
const ZOOM_STEP = 0.25

export interface ImageLightboxItem {
  id: string
  title: string
  detail?: string
  source: { kind: 'artifact'; artifactId: string } | { kind: 'attachment'; path: string }
}

export interface ImageLightboxOptions {
  loadPreview(item: ImageLightboxItem): Promise<{ mode: string; dataUrl?: string }>
  exportImage(item: ImageLightboxItem): Promise<string | null>
  notify(message: string): void
}

export interface ImageLightbox {
  open(items: ImageLightboxItem[], initialIndex?: number): void
  close(): void
  isOpen(): boolean
  dispose(): void
}

export function clampImageZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100))
}

export function adjacentImageIndex(index: number, direction: -1 | 1, length: number): number {
  if (length <= 0) return 0
  return (index + direction + length) % length
}

function lightboxIcon(name: 'back' | 'forward' | 'download' | 'close' | 'minus' | 'plus'): string {
  return brandIcon(name)
}

export function createImageLightbox(options: ImageLightboxOptions): ImageLightbox {
  const lifetime = new RenderLifetime()
  const root = document.createElement('section')
  root.className = 'image-lightbox'
  root.hidden = true
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-modal', 'true')
  root.setAttribute('aria-label', t('lightbox.label'))
  root.innerHTML = `
    <header class="image-lightbox-toolbar">
      <div class="image-lightbox-copy"><strong></strong></div>
      <div class="image-lightbox-actions">
        <button type="button" data-action="download" aria-label="${t('lightbox.downloadCurrent')}" title="${t('lightbox.download')}">${lightboxIcon('download')}</button>
        <button type="button" data-action="close" aria-label="${t('lightbox.close')}" title="${t('common.close')}">${lightboxIcon('close')}</button>
      </div>
    </header>
    <button class="image-lightbox-nav previous" type="button" data-action="previous" aria-label="${t('lightbox.previous')}">${lightboxIcon('back')}</button>
    <div class="image-lightbox-stage"><div class="image-lightbox-canvas"><div class="image-lightbox-loading"></div></div></div>
    <button class="image-lightbox-nav next" type="button" data-action="next" aria-label="${t('lightbox.next')}">${lightboxIcon('forward')}</button>
    <footer class="image-lightbox-zoom">
      <button type="button" data-action="zoom-out" aria-label="${t('lightbox.zoomOut')}">${lightboxIcon('minus')}</button>
      <button class="image-lightbox-zoom-value" type="button" data-action="reset" title="${t('lightbox.resetZoom')}">100%</button>
      <button type="button" data-action="zoom-in" aria-label="${t('lightbox.zoomIn')}">${lightboxIcon('plus')}</button>
      <span class="image-lightbox-position"></span>
    </footer>
  `
  document.body.append(root)

  const canvas = root.querySelector<HTMLElement>('.image-lightbox-canvas')!
  const title = root.querySelector<HTMLElement>('.image-lightbox-copy strong')!
  const zoomValue = root.querySelector<HTMLButtonElement>('.image-lightbox-zoom-value')!
  const position = root.querySelector<HTMLElement>('.image-lightbox-position')!
  const previous = root.querySelector<HTMLButtonElement>('[data-action="previous"]')!
  const next = root.querySelector<HTMLButtonElement>('[data-action="next"]')!
  const closeButton = root.querySelector<HTMLButtonElement>('[data-action="close"]')!
  const downloadButton = root.querySelector<HTMLButtonElement>('[data-action="download"]')!
  let items: ImageLightboxItem[] = []
  let index = 0
  let zoom = 1
  let renderToken = 0
  let closing = false
  let closeTimer: number | undefined
  let returnFocus: HTMLElement | null = null
  const backgroundInert = new Map<HTMLElement, boolean>()

  const renderZoom = () => {
    const image = canvas.querySelector<HTMLImageElement>('img')
    if (image) image.style.transform = `scale(${zoom})`
    zoomValue.textContent = `${Math.round(zoom * 100)}%`
  }

  const setZoom = (value: number) => {
    zoom = clampImageZoom(value)
    renderZoom()
  }

  const render = async () => {
    const item = items[index]
    if (!item) return
    const token = ++renderToken
    zoom = 1
    title.textContent = item.title
    title.title = item.detail ? `${item.title} · ${item.detail}` : item.title
    position.textContent = `${index + 1} / ${items.length}`
    previous.hidden = items.length < 2
    next.hidden = items.length < 2
    canvas.setAttribute('aria-busy', 'true')
    canvas.innerHTML = `<div class="image-lightbox-loading" role="status" aria-label="${t('common.loading')}"></div>`
    renderZoom()
    try {
      const preview = await options.loadPreview(item)
      if (token !== renderToken) return
      if (preview.mode !== 'image' || !preview.dataUrl) throw new Error('Image preview is unavailable')
      const image = document.createElement('img')
      image.src = preview.dataUrl
      image.alt = item.title
      image.decoding = 'async'
      if (typeof image.decode === 'function') await image.decode()
      if (token !== renderToken) return
      canvas.replaceChildren(image)
      renderZoom()
    } catch {
      if (token === renderToken) {
        canvas.innerHTML = `<div class="image-lightbox-error" role="status"><p>${t('lightbox.unavailable')}</p><button type="button" class="ui-button" data-action="retry">${t('common.retry')}</button></div>`
      }
    } finally {
      if (token === renderToken) canvas.setAttribute('aria-busy', 'false')
    }
  }

  const move = (direction: -1 | 1) => {
    if (items.length < 2) return
    index = adjacentImageIndex(index, direction, items.length)
    void render()
  }

  const finishClose = () => {
    root.hidden = true
    closing = false
    closeTimer = undefined
    canvas.replaceChildren()
    items = []
    for (const [element, wasInert] of backgroundInert) element.inert = wasInert
    backgroundInert.clear()
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
    returnFocus = null
  }

  const close = () => {
    if (root.hidden || closing) return
    closing = true
    renderToken += 1
    root.classList.remove('visible')
    canvas.setAttribute('aria-busy', 'false')
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    closeTimer = lifetime.timeout(finishClose, reduceMotion ? 0 : 180)
  }

  root.addEventListener('click', event => {
    const action = (event.target as Element).closest<HTMLButtonElement>('[data-action]')?.dataset.action
    if (action === 'close') close()
    if (action === 'previous') move(-1)
    if (action === 'next') move(1)
    if (action === 'zoom-out') setZoom(zoom - ZOOM_STEP)
    if (action === 'zoom-in') setZoom(zoom + ZOOM_STEP)
    if (action === 'reset') setZoom(1)
    if (action === 'retry') void render()
    if (action === 'download' && !downloadButton.disabled) {
      const item = items[index]
      if (item) {
        downloadButton.disabled = true
        void options.exportImage(item).then(path => {
          if (path) options.notify(t('lightbox.exported'))
        }).catch(() => options.notify(t('lightbox.exportFailed')))
          .finally(() => { downloadButton.disabled = false })
      }
    }
    if (event.target === root || (event.target as Element).classList.contains('image-lightbox-stage')) close()
  })
  root.querySelector<HTMLElement>('.image-lightbox-stage')!.addEventListener('wheel', event => {
    if (!event.metaKey && !event.ctrlKey) return
    event.preventDefault()
    setZoom(zoom + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP))
  }, { passive: false })
  lifetime.listen(window, 'keydown', event => {
    if (root.hidden) return
    if (event.key === 'Tab') {
      const buttons = [...root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].filter(button => button.getClientRects().length)
      const first = buttons[0]
      const last = buttons.at(-1)
      if (!first || !last) return
      if (event.shiftKey && document.activeElement === first) { last.focus(); event.preventDefault() }
      else if (!event.shiftKey && document.activeElement === last) { first.focus(); event.preventDefault() }
      event.stopImmediatePropagation()
      return
    }
    if (event.key === 'Escape') close()
    else if (event.key === 'ArrowLeft') move(-1)
    else if (event.key === 'ArrowRight') move(1)
    else if (event.key === '+' || event.key === '=') setZoom(zoom + ZOOM_STEP)
    else if (event.key === '-') setZoom(zoom - ZOOM_STEP)
    else if (event.key === '0') setZoom(1)
    else return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)

  return {
    open(nextItems, initialIndex = 0) {
      if (!nextItems.length) return
      if (closeTimer !== undefined) lifetime.clearTimeout(closeTimer)
      closeTimer = undefined
      closing = false
      if (root.hidden) {
        returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
        for (const sibling of document.body.children) {
          if (sibling instanceof HTMLElement && sibling !== root) {
            backgroundInert.set(sibling, sibling.inert)
            sibling.inert = true
          }
        }
      }
      items = [...nextItems]
      index = Math.min(items.length - 1, Math.max(0, initialIndex))
      root.hidden = false
      lifetime.frame(() => {
        if (closing || root.hidden) return
        root.classList.add('visible')
        closeButton.focus({ preventScroll: true })
      })
      void render()
    },
    close,
    isOpen: () => !root.hidden && !closing,
    dispose: () => { lifetime.dispose(); renderToken++; finishClose(); root.remove() },
  }
}
