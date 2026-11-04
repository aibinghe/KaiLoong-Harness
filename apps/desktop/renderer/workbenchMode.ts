
export type WorkbenchMode = 'standard'
export type WorkbenchBaseTheme = 'light' | 'dark'

const WORKBENCH_MODE_STORAGE_KEY = 'fluxagent.appearance.workbench-mode'

const BASE_THEME_COLORS: Record<WorkbenchBaseTheme, string> = {
  light: '#f5f5f3',
  dark: '#171717',
}

export function normalizeWorkbenchMode(value: unknown): WorkbenchMode {
  return 'standard'
}

export function resolveWorkbenchTheme(mode: WorkbenchMode, baseTheme: WorkbenchBaseTheme): WorkbenchBaseTheme {
  return baseTheme
}

export function resolveWorkbenchThemeColor(mode: WorkbenchMode, baseTheme: WorkbenchBaseTheme): string {
  return BASE_THEME_COLORS[baseTheme]
}

function currentBaseTheme(): WorkbenchBaseTheme {
  return document.documentElement.dataset.baseTheme === 'dark' ? 'dark' : 'light'
}

export function currentWorkbenchMode(): WorkbenchMode {
  const datasetMode = document.documentElement.dataset.workbenchMode
  if (datasetMode) return normalizeWorkbenchMode(datasetMode)
  try {
    return normalizeWorkbenchMode(window.localStorage.getItem(WORKBENCH_MODE_STORAGE_KEY))
  } catch {
    return 'standard'
  }
}

function applyWorkbenchMode(mode: WorkbenchMode): void {
  const root = document.documentElement
  const baseTheme = currentBaseTheme()
  const resolvedTheme = resolveWorkbenchTheme(mode, baseTheme)
  root.dataset.workbenchMode = mode
  root.dataset.theme = resolvedTheme
  root.style.colorScheme = resolvedTheme
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute(
    'content',
    resolveWorkbenchThemeColor(mode, baseTheme),
  )
  window.dispatchEvent(new CustomEvent('fluxagent:workbench-mode-change', { detail: { mode } }))
}

export function initializeWorkbenchMode(): () => void {
  applyWorkbenchMode(currentWorkbenchMode())
  const handleStorage = (event: StorageEvent) => {
    if (event.key === WORKBENCH_MODE_STORAGE_KEY) applyWorkbenchMode(normalizeWorkbenchMode(event.newValue))
  }
  window.addEventListener('storage', handleStorage)
  return () => window.removeEventListener('storage', handleStorage)
}
