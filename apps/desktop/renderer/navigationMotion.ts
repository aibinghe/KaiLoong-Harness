const navigationAnimation = 'fluxagent-view-change'

/** Reveal only the newly selected content. The navigation and input controls stay in place. */
export function revealNavigatedView(view: HTMLElement | null) {
  if (!view?.isConnected || document.hidden || view.closest('[hidden], [inert]')) return
  for (const animation of view.getAnimations()) {
    if (animation.id === navigationAnimation) animation.cancel()
  }
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  view.animate([{ opacity: 0.86 }, { opacity: 1 }], {
    id: navigationAnimation, duration: 120, easing: 'ease-out',
  })
}
