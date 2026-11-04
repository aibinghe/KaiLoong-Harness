import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { formatNumber } from '@fluxagent/i18n'
import { conversationNavigatorMarkerVisual } from './conversationNavigator'

export interface NavigatorMarkerEntry { nodeId: string; title: string }
export function createConversationNavigatorMarkers(host: HTMLElement, options: {
  bind(index: number, button: HTMLButtonElement | null): void
  jump(index: number): void
  preview(index?: number): void
  interacting(): boolean
}) {
  const root = createRoot(host)
  let disposed = false
  return {
    render(entries: readonly NavigatorMarkerEntry[], active: ReadonlySet<number> = new Set(), preview?: number) {
      if (disposed) return
      flushSync(() => root.render(<>{entries.map((entry, index) => {
        const visual = conversationNavigatorMarkerVisual(index, preview)
        return <button type="button" key={entry.nodeId} ref={button => options.bind(index, button)}
          className={`conversation-navigator-marker${active.has(index) ? ' active' : ''}${preview === index ? ' previewing' : ''}`}
          aria-current={active.has(index) ? 'true' : undefined} data-visual-tone={visual.tone} data-navigator-index={index}
          style={{ '--conversation-navigator-marker-opacity': visual.opacity, '--conversation-navigator-marker-scale': visual.scaleX } as React.CSSProperties}
          aria-label={`${formatNumber(index + 1)} · ${entry.title}`} aria-posinset={index + 1} aria-setsize={entries.length}
          onClick={event => { if (event.detail === 0) options.jump(index) }}
          onPointerEnter={() => options.preview(index)} onPointerLeave={() => { if (!options.interacting()) options.preview() }}
          onFocus={() => options.preview(index)} onBlur={() => { if (!options.interacting()) options.preview() }}>
          <span className="conversation-navigator-line" aria-hidden="true" />
        </button>
      })}</>))
    },
    dispose() { if (!disposed) { disposed = true; root.unmount() } },
  }
}
