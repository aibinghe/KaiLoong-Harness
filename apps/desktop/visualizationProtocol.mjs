const visualizationScheme = 'fluxagent-visualization'
const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

export function registerVisualizationScheme(protocol) {
  protocol.registerSchemesAsPrivileged([{ scheme: visualizationScheme, privileges: { standard: true, secure: true } }])
}

export function installVisualizationProtocol(protocol) {
  protocol.handle(visualizationScheme, request => {
    const url = new URL(request.url)
    const document = url.searchParams.get('document')
    if (url.hostname !== 'preview' || url.pathname !== '/' || !document || document.length > 400_000) return new Response('Invalid visualization', { status: 400 })
    return new Response(document, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': policy, 'Cache-Control': 'no-store' } })
  })
}

export function guardVisualizationNavigation(event) {
  // Only the host may load a new visualization. Generated scripts cannot replace
  // their document (even with a custom-scheme URL carrying a different policy).
  if (!event.isMainFrame && event.initiator?.url?.startsWith(`${visualizationScheme}:`)) event.preventDefault()
}
