import './visualization.css'
import { t } from '@fluxagent/i18n'

export type VisualizationFormat = 'html' | 'svg'
const MAX_SOURCE_LENGTH = 300_000

// A dedicated offline document has its own CSP and a sandboxed opaque origin. Never grant same-origin,
// popups, downloads, forms, or a desktop bridge to generated content.
export function visualizationDocument(source: string, format: VisualizationFormat): string {
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{color-scheme:light}body{margin:0;padding:20px;box-sizing:border-box;font:14px/1.5 system-ui;color:#242421;background:#fff}svg{max-width:100%;height:auto}button,input,select{font:inherit}:focus-visible{outline:2px solid #4263eb;outline-offset:3px}@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}</style><script>addEventListener("error",()=>{const p=document.createElement("p");p.textContent=${JSON.stringify(t('visualization.runFailed'))};p.setAttribute("role","alert");p.style.cssText="padding:12px;color:#a33;background:#fff1f1";(document.body||document.documentElement).append(p)});</script></head><body>${format === 'svg' ? `<main aria-label="${t('visualization.chart')}">${source}</main>` : source}</body></html>`
}

export function createVisualization(source: string, format: VisualizationFormat): HTMLElement {
  const shell = document.createElement('section')
  shell.className = 'visualization'
  shell.setAttribute('aria-label', t('visualization.aria'))
  // Keep the iframe in the same DOM subtree. A native modal enters the top
  // layer without reparenting/reloading it, escaping transcript masks, clipping,
  // and transformed task-fold containers while preserving interactive state.
  const panel = document.createElement('dialog')
  panel.className = 'visualization-panel'
  panel.setAttribute('open', '')
  panel.setAttribute('role', 'region')
  panel.setAttribute('aria-label', t('visualization.preview'))
  const toolbar = document.createElement('div')
  toolbar.className = 'visualization-toolbar'
  const title = document.createElement('strong')
  title.textContent = format === 'svg' ? t('visualization.chart') : t('visualization.interactive')
  const controls = document.createElement('div')
  controls.className = 'visualization-controls'
  const preview = document.createElement('div')
  preview.className = `visualization-preview visualization-preview-${format}`
  const code = document.createElement('pre')
  code.className = 'visualization-source'
  code.textContent = source
  code.hidden = true
  code.tabIndex = 0
  const status = document.createElement('p')
  status.className = 'visualization-status'
  status.setAttribute('role', 'status')
  status.textContent = t('visualization.offlineStatus')
  const oversized = source.length > MAX_SOURCE_LENGTH
  let frame: HTMLIFrameElement | undefined
  function mount() {
    if (frame || oversized) return
    frame = document.createElement('iframe')
    frame.title = `${format === 'svg' ? t('visualization.chart') : t('visualization.interactive')} ${t('visualization.preview')}`
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.referrerPolicy = 'no-referrer'
    frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'")
    frame.src = 'fluxagent-visualization://preview/?document=' + encodeURIComponent(visualizationDocument(source, format))
    frame.addEventListener('error', () => { status.textContent = t('visualization.previewFailed') })
    preview.replaceChildren(frame)
  }
  function button(label: string, action: () => void): HTMLButtonElement {
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'ui-button visualization-button'
    item.textContent = label
    item.addEventListener('click', action)
    controls.append(item)
    return item
  }
  const toggle = button(t('visualization.source'), () => {
    code.hidden = !code.hidden
    preview.hidden = !code.hidden
    toggle.textContent = code.hidden ? t('visualization.source') : t('visualization.previewLabel')
    toggle.setAttribute('aria-pressed', String(!code.hidden))
  })
  toggle.setAttribute('aria-pressed', 'false')
  button(t('visualization.reset'), () => { frame?.remove(); frame = undefined; mount() })
  let expanded = false
  function restoreInline() {
    if (!expanded) return
    expanded = false
    panel.classList.remove('visualization-expanded')
    panel.setAttribute('role', 'region')
    panel.removeAttribute('aria-modal')
    if (panel.isConnected && !panel.open) panel.show()
    shell.style.removeProperty('height')
    expand.textContent = t('visualization.expand')
    expand.setAttribute('aria-expanded', 'false')
    if (expand.isConnected) expand.focus({ preventScroll: true })
  }
  function closeExpanded() {
    panel.close()
    restoreInline()
  }
  const expand = button(t('visualization.expand'), () => {
    if (expanded) {
      closeExpanded()
      return
    }
    shell.style.height = `${shell.getBoundingClientRect().height}px`
    panel.close()
    expanded = true
    panel.classList.add('visualization-expanded')
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-modal', 'true')
    panel.showModal()
    expand.textContent = t('visualization.collapse')
    expand.setAttribute('aria-expanded', 'true')
    expand.focus({ preventScroll: true })
  })
  expand.setAttribute('aria-expanded', 'false')
  panel.addEventListener('cancel', event => {
    // Escape also works when keyboard focus is inside the sandboxed iframe.
    event.preventDefault()
    closeExpanded()
  })
  panel.addEventListener('close', () => {
    // A queued close from switching non-modal -> modal must not close the new view.
    if (!panel.open) restoreInline()
  })
  button(t('visualization.export'), () => {
    const blob = new Blob([format === 'svg' ? source : visualizationDocument(source, format)], { type: format === 'svg' ? 'image/svg+xml' : 'text/html' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `fluxagent-visualization.${format === 'svg' ? 'svg' : 'html'}`
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  })
  toolbar.append(title, controls)
  panel.append(toolbar, preview, code, status)
  shell.append(panel)
  if (oversized) {
    preview.textContent = t('visualization.tooLarge')
  } else mount()
  return shell
}
