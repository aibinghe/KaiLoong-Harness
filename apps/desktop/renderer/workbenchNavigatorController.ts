import type { RenderLifetime } from '@fluxagent/renderer'
import type { WorkbenchSnapshot } from '@fluxagent/workbench'
import {
  activeConversationNavigatorIndices,
  conversationNavigatorDirectory,
  conversationNavigatorMinimumItems,
} from './conversationNavigator'
import { createConversationNavigatorMarkers } from './conversationNavigatorView'
import type { TaskFlowProjectionState } from './taskFlowProjection'
import type { TranscriptViewport } from './transcriptViewport'

export interface NavigatorFlowBridge {
  revealNode(nodeId: string): HTMLElement | null
  getNodeOffset(nodeId: string): number | undefined
  getNodeOffsets(nodeIds: string[]): Map<string, number>
}

export interface WorkbenchNavigatorControllerOptions {
  lifetime: RenderLifetime
  mainScroll: HTMLDivElement
  transcript: HTMLElement
  conversationNavigator: HTMLElement
  conversationNavigatorMarkers: HTMLElement
  conversationNavigatorPopover: HTMLElement
  conversationNavigatorPopoverTitle: HTMLElement
  conversationNavigatorPopoverSummary: HTMLElement
  transcriptViewport: TranscriptViewport
  getCurrentSnapshot(): WorkbenchSnapshot | null
  getTaskFlowProjection(): TaskFlowProjectionState | null
  getFlowRenderer(): NavigatorFlowBridge
  refreshExecutionVisualEvidence(snapshot: WorkbenchSnapshot): void
}

export function createWorkbenchNavigatorController(options: WorkbenchNavigatorControllerOptions) {
  const {
    lifetime,
    mainScroll,
    transcript,
    conversationNavigator,
    conversationNavigatorMarkers,
    conversationNavigatorPopover,
    conversationNavigatorPopoverTitle,
    conversationNavigatorPopoverSummary,
    transcriptViewport,
    getCurrentSnapshot,
    getTaskFlowProjection,
    getFlowRenderer,
    refreshExecutionVisualEvidence,
  } = options

  let conversationNavigatorSyncFrame: number | null = null
  let conversationNavigatorActiveIndex = -1
  let conversationNavigatorScrub: { pointerId: number; index: number; moved: boolean } | null = null
  let conversationNavigatorStructureSignature = ''
  let conversationNavigatorPreviewIndex: number | undefined
  let conversationNavigatorActiveIndices = new Set<number>()
  let conversationNavigatorEntries: Array<{
    marker?: HTMLButtonElement
    nodeId: string
    turnId?: string
    answerNodeId?: string
    offsetTop: number
    title: string
    summary: string
  }> = []

  const navigatorMarkers = createConversationNavigatorMarkers(conversationNavigatorMarkers, {
    bind(index, marker) { const entry = conversationNavigatorEntries[index]; if (entry) entry.marker = marker || undefined },
    jump(index) { const entry = conversationNavigatorEntries[index]; if (entry) jumpToConversationNavigatorTarget(entry) },
    preview: previewConversationNavigatorEntry,
    interacting: () => Boolean(conversationNavigatorScrub),
  })

  function renderNavigatorMarkers() {
    navigatorMarkers.render(conversationNavigatorEntries, conversationNavigatorActiveIndices, conversationNavigatorPreviewIndex)
  }

  function syncConversationNavigatorActiveState() {
    if (!conversationNavigator.classList.contains('visible')) return
    const taskExecutionFlowRenderer = getFlowRenderer()
    const offsets = taskExecutionFlowRenderer.getNodeOffsets(conversationNavigatorEntries.map(entry => entry.nodeId))
    for (const entry of conversationNavigatorEntries) entry.offsetTop = offsets.get(entry.nodeId) ?? entry.offsetTop
    const activeIndices = activeConversationNavigatorIndices(
      conversationNavigatorEntries.map(entry => entry.offsetTop),
      transcript.scrollTop,
      transcript.clientHeight,
    )
    const activeSet = new Set(activeIndices)
    if (activeIndices.length !== conversationNavigatorActiveIndices.size || activeIndices.some(index => !conversationNavigatorActiveIndices.has(index))) {
      conversationNavigatorActiveIndices = activeSet
      renderNavigatorMarkers()
    }
    const activeIndex = activeIndices[0] ?? -1
    if (activeIndex !== conversationNavigatorActiveIndex) {
      conversationNavigatorActiveIndex = activeIndex
      const activeMarker = conversationNavigatorEntries[activeIndex]?.marker
      if (activeMarker) {
        const markerTop = activeMarker.offsetTop
        const markerBottom = markerTop + activeMarker.offsetHeight
        const viewportTop = conversationNavigatorMarkers.scrollTop
        const viewportBottom = viewportTop + conversationNavigatorMarkers.clientHeight
        if (markerTop < viewportTop + 4) conversationNavigatorMarkers.scrollTop = Math.max(0, markerTop - 4)
        else if (markerBottom > viewportBottom - 4) {
          conversationNavigatorMarkers.scrollTop = markerBottom - conversationNavigatorMarkers.clientHeight + 4
        }
      }
    }
  }

  function previewConversationNavigatorEntry(previewIndex?: number) {
    conversationNavigatorMarkers.classList.toggle('interacting', previewIndex !== undefined)
    if (conversationNavigatorPreviewIndex !== previewIndex) {
      conversationNavigatorPreviewIndex = previewIndex
      renderNavigatorMarkers()
    }
    const entry = previewIndex === undefined ? undefined : conversationNavigatorEntries[previewIndex]
    if (!entry) {
      conversationNavigatorPopover.classList.remove('visible')
      conversationNavigatorPopover.setAttribute('aria-hidden', 'true')
      return
    }
    conversationNavigatorPopoverTitle.textContent = entry.title
    conversationNavigatorPopoverSummary.textContent = entry.summary
    conversationNavigatorPopover.classList.add('visible')
    conversationNavigatorPopover.setAttribute('aria-hidden', 'false')
    const navigatorBounds = conversationNavigator.getBoundingClientRect()
    const markerBounds = entry.marker?.getBoundingClientRect()
    if (!markerBounds) return
    const popoverHalfHeight = conversationNavigatorPopover.offsetHeight / 2
    const markerCenter = markerBounds.top - navigatorBounds.top + (markerBounds.height / 2)
    const popoverTop = Math.min(
      Math.max(popoverHalfHeight + 5, markerCenter),
      Math.max(popoverHalfHeight + 5, conversationNavigator.clientHeight - popoverHalfHeight - 5),
    )
    conversationNavigatorPopover.style.setProperty('--conversation-navigator-popover-top', `${popoverTop}px`)
  }

  function jumpToConversationNavigatorTarget(entry: typeof conversationNavigatorEntries[number]) {
    const taskExecutionFlowRenderer = getFlowRenderer()
    const target = taskExecutionFlowRenderer.revealNode(entry.nodeId)
    if (!target) return
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    transcriptViewport.navigate(target)
    target.classList.remove('conversation-navigator-target')
    lifetime.frame(() => target.classList.add('conversation-navigator-target'))
    lifetime.timeout(() => target.classList.remove('conversation-navigator-target'), reduceMotion ? 80 : 1_400)
  }

  function syncConversationNavigator() {
    conversationNavigatorSyncFrame = null
    const currentSnapshot = getCurrentSnapshot()
    if (currentSnapshot) refreshExecutionVisualEvidence(currentSnapshot)
    const taskFlowProjection = getTaskFlowProjection()
    const directory = taskFlowProjection ? conversationNavigatorDirectory(taskFlowProjection) : []
    const conversationActive = mainScroll.classList.contains('conversation-mode')
    const mainBounds = mainScroll.getBoundingClientRect()
    const transcriptBounds = transcript.getBoundingClientRect()
    const hasLeftGutter = transcriptBounds.left - mainBounds.left >= 48
    const visible = conversationActive && directory.length >= conversationNavigatorMinimumItems && hasLeftGutter
    conversationNavigator.classList.toggle('visible', visible)
    conversationNavigator.setAttribute('aria-hidden', String(!visible))
    if (!visible) {
      conversationNavigatorActiveIndex = -1
      conversationNavigatorStructureSignature = ''
      conversationNavigatorEntries = []
      renderNavigatorMarkers()
      previewConversationNavigatorEntry()
      return
    }

    conversationNavigator.style.setProperty('--conversation-navigator-top', `${Math.max(0, transcriptBounds.top - mainBounds.top)}px`)
    conversationNavigator.style.setProperty('--conversation-navigator-height', `${Math.max(0, transcriptBounds.height)}px`)

    const taskExecutionFlowRenderer = getFlowRenderer()
    const signature = directory.map(entry => entry.nodeId).join('\0')
    if (signature !== conversationNavigatorStructureSignature) {
      conversationNavigatorStructureSignature = signature
      conversationNavigatorEntries = directory.map(entry => ({ ...entry, offsetTop: taskExecutionFlowRenderer.getNodeOffset(entry.nodeId) ?? 0 }))
      renderNavigatorMarkers()
    } else {
      for (const [index, copy] of directory.entries()) {
        const entry = conversationNavigatorEntries[index]
        entry.title = copy.title; entry.summary = copy.summary; entry.answerNodeId = copy.answerNodeId
      }
    }
    syncConversationNavigatorActiveState()
  }

  conversationNavigatorMarkers.addEventListener('scroll', () => previewConversationNavigatorEntry(), { passive: true })

  function conversationNavigatorIndexAt(clientY: number): number | undefined {
    const bounds = conversationNavigatorMarkers.getBoundingClientRect()
    if (bounds.height <= 0) return undefined
    const pointY = Math.max(bounds.top, Math.min(clientY, bounds.bottom - 1))
    const element = document.elementFromPoint(bounds.left + (bounds.width / 2), pointY)
    const marker = element?.closest<HTMLButtonElement>('.conversation-navigator-marker')
    if (!marker || !conversationNavigatorMarkers.contains(marker)) return undefined
    const index = Number(marker.dataset.navigatorIndex)
    return Number.isInteger(index) ? index : undefined
  }

  function finishConversationNavigatorScrub(pointerId: number, clientY?: number, commit = false) {
    const scrub = conversationNavigatorScrub
    if (!scrub || scrub.pointerId !== pointerId) return
    conversationNavigatorScrub = null
    conversationNavigatorMarkers.classList.remove('scrubbing')
    if (conversationNavigatorMarkers.hasPointerCapture?.(pointerId)) {
      conversationNavigatorMarkers.releasePointerCapture(pointerId)
    }
    const index = clientY === undefined ? undefined : conversationNavigatorIndexAt(clientY)
    // Pointer capture retargets click to the markers container, so a plain tap has to jump here.
    if (commit && !scrub.moved && index !== undefined) {
      const entry = conversationNavigatorEntries[index]
      if (entry) jumpToConversationNavigatorTarget(entry)
    }
    previewConversationNavigatorEntry(index)
  }

  conversationNavigatorMarkers.addEventListener('pointerdown', event => {
    if (event.button !== 0) return
    const marker = event.target instanceof Element
      ? event.target.closest<HTMLButtonElement>('.conversation-navigator-marker')
      : null
    if (!marker) return
    const index = Number(marker.dataset.navigatorIndex)
    if (!Number.isInteger(index)) return
    conversationNavigatorScrub = { pointerId: event.pointerId, index, moved: false }
    conversationNavigatorMarkers.classList.add('scrubbing')
    conversationNavigatorMarkers.setPointerCapture?.(event.pointerId)
    previewConversationNavigatorEntry(index)
  })

  conversationNavigatorMarkers.addEventListener('pointermove', event => {
    const scrub = conversationNavigatorScrub
    if (!scrub || scrub.pointerId !== event.pointerId) return
    if ((event.buttons & 1) === 0) {
      finishConversationNavigatorScrub(event.pointerId, event.clientY)
      return
    }
    const index = conversationNavigatorIndexAt(event.clientY)
    if (index === undefined || index === scrub.index) return
    scrub.index = index
    scrub.moved = true
    previewConversationNavigatorEntry(index)
    const entry = conversationNavigatorEntries[index]
    if (entry) jumpToConversationNavigatorTarget(entry)
  })

  conversationNavigatorMarkers.addEventListener('pointerup', event => {
    finishConversationNavigatorScrub(event.pointerId, event.clientY, true)
  })
  conversationNavigatorMarkers.addEventListener('pointercancel', event => {
    finishConversationNavigatorScrub(event.pointerId)
  })
  conversationNavigatorMarkers.addEventListener('lostpointercapture', event => {
    finishConversationNavigatorScrub(event.pointerId)
  })

  function jumpToAdjacentConversationNavigatorEntry(direction: 'previous' | 'next'): boolean {
    if (!conversationNavigator.classList.contains('visible') || conversationNavigatorEntries.length === 0) return false
    const transcriptTop = transcript.scrollTop
    let targetIndex = -1
    if (direction === 'next') {
      targetIndex = conversationNavigatorEntries.findIndex(entry => (
        entry.offsetTop > transcriptTop + 24
      ))
    } else {
      for (let index = conversationNavigatorEntries.length - 1; index >= 0; index -= 1) {
        const itemTop = conversationNavigatorEntries[index].offsetTop
        if (Math.abs(itemTop - transcriptTop) <= 24) {
          targetIndex = index - 1
          break
        }
        if (itemTop < transcriptTop) {
          targetIndex = index
          break
        }
      }
      if (targetIndex < 0 && conversationNavigatorEntries[0].offsetTop > transcriptTop) {
        targetIndex = 0
      }
    }
    const entry = conversationNavigatorEntries[targetIndex]
    if (!entry) return false
    jumpToConversationNavigatorTarget(entry)
    return true
  }

  function scheduleConversationNavigatorSync() {
    if (conversationNavigatorSyncFrame !== null) return
    conversationNavigatorSyncFrame = lifetime.frame(syncConversationNavigator)
  }

  const conversationNavigatorResizeObserver = new ResizeObserver(scheduleConversationNavigatorSync)
  conversationNavigatorResizeObserver.observe(mainScroll)
  conversationNavigatorResizeObserver.observe(transcript)

  return {
    scheduleSync: scheduleConversationNavigatorSync,
    jumpToAdjacent: jumpToAdjacentConversationNavigatorEntry,
    dispose() {
      if (conversationNavigatorSyncFrame !== null) lifetime.cancelFrame(conversationNavigatorSyncFrame)
      conversationNavigatorResizeObserver.disconnect()
      navigatorMarkers.dispose()
    },
  }
}

export type WorkbenchNavigatorController = ReturnType<typeof createWorkbenchNavigatorController>
