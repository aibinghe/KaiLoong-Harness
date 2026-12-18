import { statSync } from 'node:fs'
import { AtomicJsonStore } from '@kailoongos/platform/atomicJsonStore'

export class StatVersionedStore<T> {
  private readonly store: AtomicJsonStore<T>
  private current: T
  private currentWarnings: string[]
  private storeVersion = ''

  constructor(
    private readonly storePath: string,
    createDefault: () => T,
    validate: (value: unknown) => value is T,
  ) {
    this.store = new AtomicJsonStore<T>(storePath, createDefault, validate)
    const loaded = this.store.load()
    this.current = loaded.value
    this.currentWarnings = loaded.warnings
    this.storeVersion = this.fileVersion()
  }

  get data(): T {
    return this.current
  }

  get warnings(): readonly string[] {
    return this.currentWarnings
  }

  refresh(): void {
    if (this.fileVersion() === this.storeVersion) return
    const loaded = this.store.load()
    this.current = loaded.value
    this.currentWarnings = loaded.warnings
    this.storeVersion = this.fileVersion()
  }

  persist(next: T): void {
    this.store.save(next)
    this.current = next
    this.currentWarnings = []
    this.storeVersion = this.fileVersion()
  }

  private fileVersion(): string {
    try {
      const info = statSync(this.storePath)
      return `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
    } catch {
      return ''
    }
  }
}
