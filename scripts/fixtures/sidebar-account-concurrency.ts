import '../transcript-stability-fixture'
import type { AccountSnapshot } from '../../apps/desktop/accountTypes'

const fixture = (window as unknown as { transcriptQa: { status(value: string): void; dispose(): void } }).transcriptQa
const bridge = window.fluxAgentDesktop!
const signedIn: AccountSnapshot = { configured: true, methods: { email: true, github: false }, credits: null, user: { id: 'sidebar-qa', email: 'qa@example.invalid', displayName: 'Sidebar QA', providers: ['email'], createdAt: 1, updatedAt: 1 } }
let account = signedIn
let nextRefresh: (() => Promise<AccountSnapshot>) | undefined
bridge.getLocalAccount = async () => account
bridge.getAccount = async () => {
  const pending = nextRefresh
  nextRefresh = undefined
  return pending ? pending() : account
}
bridge.signOutAccount = async () => { account = { ...signedIn, user: null }; return account }
const settle = async () => { for (let index = 0; index < 20; index++) await Promise.resolve() }
const frames = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
const name = () => document.querySelector('#sidebar-profile-name')?.textContent
async function pendingRefresh() {
  await settle()
  let complete!: (snapshot: AccountSnapshot) => void
  let started!: () => void
  const requested = new Promise<void>(done => { started = done })
  nextRefresh = () => { started(); return new Promise(done => { complete = done }) }
  fixture.status('running')
  await frames()
  fixture.status('completed')
  await requested
  return { complete }
}
Object.assign(window, { sidebarAccountQa: {
  async currentRefresh() {
    const pending = await pendingRefresh()
    pending.complete({ ...signedIn, user: { ...signedIn.user!, displayName: 'Current account refresh' } })
    await settle()
    return name()
  },
  async staleSignout() {
    const pending = await pendingRefresh()
    document.querySelector<HTMLButtonElement>('#profile-center-button')!.click()
    await settle()
    document.querySelector<HTMLButtonElement>('[data-menu-action="signout"]')!.click()
    document.querySelector<HTMLButtonElement>('[data-menu-action="confirm-signout"]')!.click()
    await settle()
    const afterSignout = name()
    pending.complete(signedIn)
    await settle()
    return { afterSignout, afterStaleRefresh: name() }
  },
  async staleDispose() {
    const pending = await pendingRefresh()
    fixture.dispose()
    const afterDispose = name()
    pending.complete({ ...signedIn, user: { ...signedIn.user!, displayName: 'Disposed stale identity' } })
    await settle()
    return { afterDispose, afterStaleRefresh: name() }
  },
} })
