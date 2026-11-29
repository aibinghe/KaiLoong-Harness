import './transcriptViewport.css'
import {
  resolveTranscriptTurnHold,
  transcriptKeyboardScrollIntent,
  TRANSCRIPT_BOTTOM_TOLERANCE,
  type TranscriptScrollIntent,
  type TranscriptViewportMode,
} from './transcriptFollow'

export interface TranscriptViewportAnchor {
  turnId?: string
  executionKey?: string
  blockIndex?: number
  element: HTMLElement | null
  offset: number
  scrollTop: number
}

/** 消息流唯一的位置写入者。消息事实、浏览器测量、用户滚动意图各自独立。 */
export class TranscriptViewport {
  private mode: TranscriptViewportMode = 'follow-tail'
  private anchor: TranscriptViewportAnchor | null = null
  private turnHold: { turnId: string; element: HTMLElement | null; offset: number; initialAfter: number | null } | null = null
  private readonly reserve: HTMLDivElement
  private readonly resize: ResizeObserver
  private readonly mutation: MutationObserver
  private readonly observed = new Set<Element>()
  private readonly listeners = new AbortController()
  private disposed = false
  private committing = false
  private lastScrollTop = 0
  private intent: TranscriptScrollIntent | null = null
  private intentUntil = 0
  private focusIntentUntil = 0
  private pointerId: number | null = null
  private touchY: number | null = null
  private followAfterCollapse: { element: HTMLElement } | null = null

  constructor(private readonly host: HTMLElement, private readonly onLayout: () => void) {
    this.reserve = document.createElement('div')
    this.reserve.className = 'transcript-viewport-reserve'
    this.reserve.setAttribute('aria-hidden', 'true')
    this.resize = new ResizeObserver(() => this.commit())
    this.resize.observe(host)
    this.mutation = new MutationObserver(records => {
      // 自己维护的尾部节点不反过来触发布局；其尺寸也不进入 ResizeObserver。
      if (records.every(record => record.target === this.reserve
        || record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].every(node => node === this.reserve))) return
      this.commit()
    })
    this.mutation.observe(host, { childList: true, subtree: true, characterData: true })
    const signal = this.listeners.signal
    window.addEventListener('focusin', event => {
      // focus() 也会派发可信 focusin；只有紧接真实点击/Tab 的首次聚焦属于用户阅读。
      const userFocus = Date.now() < this.focusIntentUntil
      this.focusIntentUntil = 0
      if (userFocus && event.target instanceof Node && host.contains(event.target)) this.noteUserIntent('unknown')
    }, { capture: true, signal })
    host.addEventListener('wheel', event => {
      if (event.deltaY && !this.nestedScrollConsumes(event.target, event.deltaY)) this.noteUserIntent(event.deltaY < 0 ? 'up' : 'down')
    }, { passive: true, capture: true, signal })
    host.addEventListener('pointerdown', event => {
      if (event.isTrusted) this.focusIntentUntil = Date.now() + 200
      if (event.target === host) { this.pointerId = event.pointerId; this.noteUserIntent('unknown') }
    }, { capture: true, signal })
    window.addEventListener('pointerup', event => { if (event.pointerId === this.pointerId) this.pointerId = null }, { signal })
    window.addEventListener('pointercancel', () => { this.pointerId = null }, { signal })
    host.addEventListener('touchstart', event => { this.touchY = event.touches[0]?.clientY ?? null }, { passive: true, signal })
    host.addEventListener('touchmove', event => {
      const next = event.touches[0]?.clientY
      if (next !== undefined && this.touchY !== null) {
        const delta = this.touchY - next
        if (delta && !this.nestedScrollConsumes(event.target, delta)) this.noteUserIntent(delta < 0 ? 'up' : 'down')
      }
      this.touchY = next ?? null
    }, { passive: true, signal })
    host.addEventListener('touchend', () => { this.touchY = null }, { passive: true, signal })
    host.addEventListener('touchcancel', () => { this.touchY = null }, { passive: true, signal })
    window.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return
      if (event.key === 'Tab') {
        if (event.isTrusted) this.focusIntentUntil = Date.now() + 200
        return
      }
      const target = event.target
      if (!(target instanceof HTMLElement) || !(host.contains(target) || target === document.body)) return
      if (event.key === ' ' && target.closest('button, [role="button"]')) return
      const intent = transcriptKeyboardScrollIntent({ key: event.key, shiftKey: event.shiftKey,
        editable: target.isContentEditable || Boolean(target.closest('input, textarea, select')) })
      if (intent && !this.nestedScrollConsumes(target, intent === 'up' ? -1 : 1)) this.noteUserIntent(intent)
    }, { capture: true, signal })
    host.addEventListener('scroll', () => this.handleScroll(), { passive: true, signal })
    host.addEventListener('scrollend', () => {
      if (this.pointerId !== null || this.touchY !== null) return
      const userScroll = this.intent !== null && Date.now() < this.intentUntil
      this.intent = null
      this.intentUntil = 0
      // 自己的滚动恢复同样会派发 scrollend，不能因此把导航锚点换成首个可见段落。
      if (this.mode === 'reading' && userScroll) this.anchor = this.capture()
      this.commit()
    }, { passive: true, signal })
  }

  get following(): boolean { return this.mode !== 'reading' }
  isReserve(element: Element): boolean { return element === this.reserve }

  reset(): void {
    this.mode = 'follow-tail'
    this.anchor = null
    this.turnHold = null
    this.intent = null
    this.intentUntil = 0
    this.focusIntentUntil = 0
    this.pointerId = null
    this.touchY = null
    this.followAfterCollapse = null
    this.setReserve(0)
  }

  append(element: HTMLElement): void {
    if (this.reserve.parentElement === this.host) this.host.insertBefore(element, this.reserve)
    else this.host.append(element)
  }

  captureTurn(turnId: string): TranscriptViewportAnchor | null {
    const element = this.findTurn(turnId)
    if (!element) return null
    const bounds = element.getBoundingClientRect()
    const viewport = this.host.getBoundingClientRect()
    if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) return null
    return this.capture(element)
  }

  holdTurn(turnId: string, anchor: TranscriptViewportAnchor | null): void {
    if (!anchor) { this.followTail(); return }
    this.mode = 'hold-turn'
    this.anchor = null
    this.followAfterCollapse = null
    this.clearUserIntent()
    this.turnHold = { turnId, element: this.findTurn(turnId), offset: anchor.offset, initialAfter: null }
    this.commit()
  }

  adoptTurn(previousId: string, nextId: string): void {
    if (this.turnHold?.turnId === previousId) this.turnHold.turnId = nextId
    if (this.anchor?.turnId === previousId) this.anchor.turnId = nextId
  }

  cancelTurnHold(turnId: string): void {
    if (this.turnHold?.turnId === turnId) this.followTail()
  }

  followTail(): void {
    this.mode = 'follow-tail'
    this.turnHold = null
    this.anchor = null
    this.followAfterCollapse = null
    this.clearUserIntent()
    this.commit()
  }

  hold(element?: HTMLElement): void {
    this.mode = 'reading'
    this.turnHold = null
    this.anchor = this.capture(element)
    this.followAfterCollapse = null
  }

  restore(anchor: TranscriptViewportAnchor | null, followAfterCollapse: HTMLElement | null = null): void {
    this.mode = 'reading'
    this.turnHold = null
    this.anchor = anchor
    this.followAfterCollapse = followAfterCollapse ? { element: followAfterCollapse } : null
    this.clearUserIntent()
    this.commit()
    const collapse = this.followAfterCollapse
    if (collapse) void Promise.allSettled(collapse.element.getAnimations().map(animation => animation.finished)).then(() => {
      if (this.followAfterCollapse !== collapse || this.disposed) return
      this.commit()
      this.followAfterCollapse = null
    })
  }

  preserveElement(element: HTMLElement, apply: () => void): void {
    const naturalEnd = Math.max(0, this.host.scrollHeight - this.reserve.getBoundingClientRect().height - this.host.clientHeight)
    const atTail = this.mode !== 'hold-turn' && naturalEnd - this.host.scrollTop <= TRANSCRIPT_BOTTOM_TOLERANCE
    const anchor = this.capture(element)
    this.hold(element)
    apply()
    // 展开内容时保留触发器供用户阅读；在尾部收起内容则继续跟随，
    // 不能把点击产生的 focusin 当作永久离开尾部的滚动意图。
    const collapsed = element.getAttribute('aria-expanded') === 'false'
    if (atTail && collapsed) this.followTail()
    else this.restore(anchor, collapsed ? this.host.ownerDocument.getElementById(element.getAttribute('aria-controls') || '') : null)
  }

  navigate(element: HTMLElement, inset = 12): void {
    this.clearUserIntent()
    this.hold(element)
    this.anchor = { ...this.capture(element), offset: inset }
    this.commit()
  }

  scrollBy(delta: number): void {
    this.noteUserIntent(delta < 0 ? 'up' : 'down')
    this.writeScroll(this.host.scrollTop + delta)
    const atBottom = this.host.scrollHeight - this.host.clientHeight - this.host.scrollTop <= TRANSCRIPT_BOTTOM_TOLERANCE
    if (delta > 0 && atBottom) {
      this.mode = 'follow-tail'
      this.turnHold = null
      this.anchor = null
    } else this.hold()
    this.clearUserIntent()
    this.commit()
  }

  capture(element?: HTMLElement): TranscriptViewportAnchor {
    const viewport = this.host.getBoundingClientRect()
    if (!element) {
      const rows = this.host.querySelectorAll<HTMLElement>(':scope > .execution-item, :scope > .conversation-failure, :scope > .request-card')
      for (const row of rows) {
        const bounds = row.getBoundingClientRect()
        if (bounds.bottom <= viewport.top + 1 || bounds.top >= viewport.bottom) continue
        const blocks = row.querySelectorAll<HTMLElement>('.message-content > *')
        element = [...blocks].find(block => block.getBoundingClientRect().bottom > viewport.top + 1) || row
        break
      }
    }
    const turn = element?.closest<HTMLElement>('[data-turn-id]') || element?.querySelector<HTMLElement>('[data-turn-id]')
    const execution = element?.closest<HTMLElement>('[data-execution-key]')
    const content = element?.parentElement?.classList.contains('message-content') ? element.parentElement : null
    return {
      turnId: turn?.dataset.turnId,
      executionKey: execution?.dataset.executionKey,
      blockIndex: content && element ? [...content.children].indexOf(element) : undefined,
      element: element || null,
      offset: element ? element.getBoundingClientRect().top - viewport.top : 0,
      scrollTop: this.host.scrollTop,
    }
  }

  commit(): void {
    if (this.disposed || this.committing || !this.host.isConnected) return
    this.committing = true
    try {
      if (this.host.lastElementChild !== this.reserve) this.host.append(this.reserve)
      this.syncObserved()
      const viewportHeight = this.host.clientHeight
      if (!viewportHeight) return
      if (this.mode === 'follow-tail') {
        this.setReserve(0)
        this.writeScroll(Math.max(0, this.host.scrollHeight - viewportHeight))
        this.host.dataset.viewportMode = this.mode
        this.onLayout()
        return
      }
      const viewport = this.host.getBoundingClientRect()
      const paddingBottom = parseFloat(getComputedStyle(this.host).paddingBottom) || 0
      // 此处不含自身reserve，避免“用占位高度计算占位”形成反馈环。
      const contentBottom = this.reserve.getBoundingClientRect().top - viewport.top + this.host.scrollTop + paddingBottom
      let top = this.host.scrollTop
      let reserve = 0
      let clampedReadingAnchor = false
      const pendingUserScroll = this.mode === 'reading' && this.intent !== null
        && (Date.now() < this.intentUntil || this.pointerId !== null || this.touchY !== null)
      if (this.mode === 'hold-turn' && this.turnHold) {
        const target = this.findTurn(this.turnHold.turnId) || (this.turnHold.element?.isConnected ? this.turnHold.element : null)
        if (target) {
          this.turnHold.element = target
          const bounds = target.getBoundingClientRect()
          const after = contentBottom - (bounds.bottom - viewport.top + this.host.scrollTop)
          const allowFollow = this.turnHold.initialAfter !== null && after > this.turnHold.initialAfter + 0.5
            && this.hasResponseAfter(target)
          this.turnHold.initialAfter ??= after
          const plan = resolveTranscriptTurnHold({ anchorTop: bounds.top - viewport.top + this.host.scrollTop,
            contentBottom, viewportHeight, offset: this.turnHold.offset, allowFollow })
          top = plan.scrollTop
          reserve = plan.reserve
          this.mode = plan.mode
          if (plan.mode === 'follow-tail') this.turnHold = null
        } else reserve = parseFloat(this.reserve.style.height) || 0
      } else if (this.mode === 'reading') {
        if (pendingUserScroll) {
          // 原生wheel/touch尚未派发scroll时不重放旧位置，让用户先完成滚动。
          reserve = parseFloat(this.reserve.style.height) || 0
        } else {
          let element = this.resolveAnchor()
          if (element && this.anchor && element.getBoundingClientRect().height + this.anchor.offset <= 0) element = null
          if (!element) { this.anchor = this.capture(); element = this.resolveAnchor() }
          top = element && this.anchor
            ? element.getBoundingClientRect().top - viewport.top + this.host.scrollTop - this.anchor.offset
            : Math.min(this.host.scrollTop, Math.max(0, contentBottom - viewportHeight))
          const naturalEnd = Math.max(0, contentBottom - viewportHeight)
          // 普通阅读只在真实内容范围内保持锚点；只有编辑重发可以补尾部空间。
          // 收起过程后回到自然尾部才恢复跟随，导航或字体重排不会抢走阅读权。
          if (this.followAfterCollapse && top >= naturalEnd - TRANSCRIPT_BOTTOM_TOLERANCE) {
            this.mode = 'follow-tail'
            this.anchor = null
            this.followAfterCollapse = null
            top = naturalEnd
          }
          const clamped = Math.max(0, Math.min(top, naturalEnd))
          clampedReadingAnchor = Math.abs(top - clamped) > 0.5
          top = clamped
          // 授权仅属于这次收起；动画结束后不能影响后续字体或窗口重排。
          if (this.followAfterCollapse && !this.followAfterCollapse.element.getAnimations().some(animation => animation.playState === 'running')) this.followAfterCollapse = null
        }
      }
      this.setReserve(reserve)
      if (!pendingUserScroll) this.writeScroll(top)
      if (clampedReadingAnchor && this.mode === 'reading') this.anchor = this.capture(this.resolveAnchor() || undefined)
      this.host.dataset.viewportMode = this.mode
      this.onLayout()
    } finally { this.committing = false }
  }

  dispose(): void {
    this.disposed = true
    this.listeners.abort()
    this.resize.disconnect()
    this.mutation.disconnect()
    this.observed.clear()
    this.reserve.remove()
  }

  private findTurn(id: string): HTMLElement | null {
    return this.host.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(id)}"]`)
  }

  private hasResponseAfter(target: HTMLElement): boolean {
    let row = target
    while (row.parentElement && row.parentElement !== this.host) row = row.parentElement
    for (let next = row.nextElementSibling; next && next !== this.reserve; next = next.nextElementSibling) {
      if (next.matches('.execution-thought, .execution-stage, .execution-action, .execution-process')) return true
      if (next.querySelector('.message-row.assistant .message-content')?.textContent?.trim()) return true
    }
    return false
  }

  private resolveAnchor(): HTMLElement | null {
    const anchor = this.anchor
    if (!anchor) return null
    if (anchor.element?.isConnected && this.host.contains(anchor.element)) return anchor.element
    const row = anchor.turnId ? this.findTurn(anchor.turnId)
      : anchor.executionKey ? this.host.querySelector<HTMLElement>(`[data-execution-key="${CSS.escape(anchor.executionKey)}"]`) : null
    return anchor.blockIndex === undefined ? row : (row?.querySelector<HTMLElement>('.message-content')?.children[anchor.blockIndex] as HTMLElement | undefined) || null
  }

  private noteUserIntent(intent: TranscriptScrollIntent): void {
    // 已在最底部时，End/下滚不会产生scroll事件，但仍是明确的恢复跟随动作。
    if (intent === 'down' && this.host.scrollHeight - this.host.clientHeight - this.host.scrollTop <= TRANSCRIPT_BOTTOM_TOLERANCE) {
      this.followTail()
      return
    }
    this.intent = intent
    this.intentUntil = Date.now() + 200
    if (intent !== 'down') this.hold()
  }

  private clearUserIntent(): void {
    this.intent = null
    this.intentUntil = 0
    this.focusIntentUntil = 0
    this.pointerId = null
    this.touchY = null
  }

  private handleScroll(): void {
    const top = this.host.scrollTop
    if (Math.abs(top - this.lastScrollTop) <= 0.5) { this.onLayout(); return }
    // 自己的同步写入已回读入账，后到的scroll事件不能改变模式。
    this.lastScrollTop = top
    const activeIntent = this.pointerId !== null || this.touchY !== null || this.intent !== null && Date.now() < this.intentUntil
    if (activeIntent) {
      const atBottom = this.host.scrollHeight - this.host.clientHeight - top <= TRANSCRIPT_BOTTOM_TOLERANCE
      if (this.intent !== 'up' && atBottom) {
        this.mode = 'follow-tail'
        this.turnHold = null
        this.anchor = null
      } else this.hold()
      // 保留同一手势的方向；触摸惯性继续滚动时不能恢复到前一次段落锚点。
      this.intentUntil = Date.now() + 200
    }
    // 浏览器也可能因聚焦控件或临时布局调整滚动；没有用户手势时恢复当前锚点。
    this.commit()
  }

  private writeScroll(top: number): void {
    if (Math.abs(this.host.scrollTop - top) > 0.5) this.host.scrollTop = top
    this.lastScrollTop = this.host.scrollTop
  }

  private setReserve(height: number): void {
    const next = Math.round(Math.max(0, height) * 64) / 64
    if (Math.abs((parseFloat(this.reserve.style.height) || 0) - next) > 0.01) this.reserve.style.height = `${next}px`
  }

  private syncObserved(): void {
    for (const child of this.observed) if (child.parentElement !== this.host) { this.resize.unobserve(child); this.observed.delete(child) }
    for (const child of this.host.children) if (child !== this.reserve && !this.observed.has(child)) { this.observed.add(child); this.resize.observe(child) }
  }

  private nestedScrollConsumes(target: EventTarget | null, delta: number): boolean {
    let element = target instanceof HTMLElement ? target : target instanceof Element ? target.parentElement : null
    while (element && element !== this.host) {
      if (/(auto|scroll)/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1
        && (delta < 0 ? element.scrollTop > 0 : element.scrollTop + element.clientHeight < element.scrollHeight - 1)) return true
      element = element.parentElement
    }
    return false
  }
}
