import { createUserProfile } from '../../apps/desktop/renderer/userProfile'
import '../../apps/desktop/renderer/ui/tokens.css'
import '../../apps/desktop/renderer/ui/base.css'
import type { AccountSnapshot } from '../../apps/desktop/accountTypes'

const signedOut: AccountSnapshot = { configured: true, methods: { email: true, github: true }, user: null, credits: null }
const signedIn: AccountSnapshot = { ...signedOut, user: { id: 'qa-user', email: 'qa@example.invalid', displayName: 'Before save', providers: ['email'], createdAt: 1, updatedAt: 1 } }
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const settle = async () => { for (let index = 0; index < 12; index++) await Promise.resolve() }
let poll = () => {}
window.setInterval = ((callback: () => void) => { poll = callback; return 1 }) as typeof window.setInterval
window.clearInterval = () => { poll = () => {} }
const host = document.createElement('main')
host.id = 'profile-concurrency-qa'
host.innerHTML = '<div class="desktop-shell"></div>'
document.body.append(host)
let controller: ReturnType<typeof createUserProfile> | undefined

function setup(local = signedIn, localRequest?: Promise<AccountSnapshot>) {
  controller?.dispose()
  const refresh = deferred<AccountSnapshot>()
  const loginResult = deferred<{ pending: boolean; snapshot?: AccountSnapshot }>()
  const identities: Array<string | null> = []
  const bridge = {
    getLocalAccount: () => localRequest ?? Promise.resolve(local),
    getAccount: () => refresh.promise,
    setWindowTheme: () => Promise.resolve(),
    getUserActivity: () => Promise.resolve({ days: {}, recordedSince: Date.now() }),
    updateAccount: () => Promise.resolve({ ...signedIn, user: { ...signedIn.user!, displayName: 'After save' } }),
    signOutAccount: () => Promise.resolve(signedOut),
    startBrowserLogin: () => Promise.resolve(),
    pollBrowserLogin: () => loginResult.promise,
    cancelBrowserLogin: () => Promise.resolve(),
    cancelGithubLogin: () => Promise.resolve(),
  } as unknown as FluxAgentDesktopBridge
  controller = createUserProfile(host, bridge, {
    showToast: () => {}, onOpen: () => {}, onClose: () => {},
    onIdentityChanged: snapshot => identities.push(snapshot.user?.displayName ?? null),
  })
  return { controller, refresh, loginResult, identities }
}

Object.assign(window, { profileConcurrencyQa: {
  async staleNameRefresh() {
    const test = setup()
    await test.controller.initialize()
    await test.controller.open()
    const form = host.querySelector<HTMLFormElement>('.user-profile-name-form')!
    host.querySelector<HTMLInputElement>('#user-profile-name')!.value = 'After save'
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()
    test.refresh.resolve(signedIn)
    await settle()
    return { name: host.querySelector('.user-profile-identity h2')?.textContent, identities: test.identities }
  },
  async staleSignoutRefresh() {
    const test = setup()
    await test.controller.initialize()
    await test.controller.open()
    host.querySelector<HTMLButtonElement>('[data-signout]')!.click()
    await settle()
    test.refresh.resolve(signedIn)
    await settle()
    return { welcome: Boolean(host.querySelector('.account-welcome')), open: test.controller.isOpen(), identity: test.identities.at(-1) }
  },
  async cancelledLoginResult() {
    const test = setup(signedOut)
    await test.controller.initialize()
    test.refresh.resolve(signedOut)
    await settle()
    host.querySelector<HTMLButtonElement>('[data-welcome-login]')!.click()
    await settle()
    poll()
    host.querySelector<HTMLButtonElement>('[data-browser-cancel]')!.click()
    host.querySelector<HTMLButtonElement>('[data-welcome-login]')!.click()
    await settle()
    test.loginResult.resolve({ pending: false, snapshot: signedIn })
    await settle()
    const stale = { open: test.controller.isOpen(), identity: test.identities.at(-1), pending: host.querySelector<HTMLElement>('.account-browser-status')?.hidden === false }
    poll()
    await settle()
    return { ...stale, currentAttempt: { open: test.controller.isOpen(), identity: test.identities.at(-1) } }
  },
  async disposeDuringInitialize() {
    const local = deferred<AccountSnapshot>()
    const test = setup(signedOut, local.promise)
    const opening = test.controller.initialize()
    test.controller.dispose()
    local.resolve(signedOut)
    await opening
    await settle()
    return { identities: test.identities.length, open: test.controller.isOpen(), gated: host.classList.contains('account-required') }
  },
  async screenshot() {
    const test = setup()
    await test.controller.initialize()
    await test.controller.open()
    test.refresh.resolve(signedIn)
    await settle()
    const dialog = host.querySelector<HTMLElement>('.user-profile-dialog')!
    const rect = dialog.getBoundingClientRect()
    return { width: rect.width, height: rect.height, viewportWidth: innerWidth, viewportHeight: innerHeight }
  },
} })
