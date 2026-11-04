import { defineConfig } from 'vite'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveDesktopDevServer } from '../../scripts/desktop-dev-server.mjs'

const desktopDirectory = dirname(fileURLToPath(import.meta.url))
const desktopServer = resolveDesktopDevServer(process.env)

// The packaged renderer talks only to the main process over IPC. Hot reload needs its own socket in dev.
const devHotReloadSocket = {
  name: 'fluxagent-dev-hot-reload-csp',
  transformIndexHtml: {
    order: 'post',
    handler(html, context) {
      if (!context.server) return html
      return html.replace("connect-src 'self';", `connect-src 'self' ws://${desktopServer.host}:${desktopServer.port};`)
    },
  },
}
export default defineConfig({
  plugins: [devHotReloadSocket],
  root: resolve(desktopDirectory, 'renderer'),
  base: './',
  server: {
    host: desktopServer.host,
    port: desktopServer.port,
    strictPort: true,
  },
  build: {
    outDir: resolve(desktopDirectory, '../../dist-desktop/renderer'),
    emptyOutDir: true,
  },
})
