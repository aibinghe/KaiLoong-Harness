import { useLayoutEffect } from 'react'
import './documentVisibility.css'

/** Hidden Chromium timelines can retain removed animated message trees until visible again. */
export function useDocumentVisibilityMotionPause(): void {
  useLayoutEffect(() => {
    const sync = () => document.documentElement.toggleAttribute('data-document-hidden', document.visibilityState === 'hidden')
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      document.documentElement.removeAttribute('data-document-hidden')
    }
  }, [])
}
