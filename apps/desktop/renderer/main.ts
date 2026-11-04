import './styles.css'
import { createElement, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { mountWorkbench } from './workbench'
import { initializeTheme } from './theme'
import { initializeWorkbenchMode } from './workbenchMode'
import { initializeUiPreferences } from './desktopUiPreferences'
import { useDocumentVisibilityMotionPause } from './documentVisibility'

const app = document.querySelector<HTMLDivElement>('#app')!
initializeTheme()
initializeWorkbenchMode()

/** React owns the native-host attachment lifetime as well as its child UI roots. */
function DesktopWorkbenchSession() {
  useDocumentVisibilityMotionPause()
  useLayoutEffect(() => {
    const disposePreferences = initializeUiPreferences()
    const disposeWorkbench = mountWorkbench(app)
    return () => { disposeWorkbench(); disposePreferences() }
  }, [])
  return null
}
// The session controls native services and the pre-existing application mount;
// the timeline, Markdown, sidebar and navigation own their visible React trees.
const session = createRoot(document.createElement('div'))
flushSync(() => session.render(createElement(DesktopWorkbenchSession)))
let disposed = false
const dispose = () => { if (!disposed) { disposed = true; session.unmount() } }
window.addEventListener('pagehide', dispose, { once: true })
if (import.meta.hot) import.meta.hot.dispose(() => {
  window.removeEventListener('pagehide', dispose)
  dispose()
})
