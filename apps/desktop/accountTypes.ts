export interface ProductAccount {
  id: string
  email: string
  displayName: string
  avatarDataUrl?: string
  providers: ('email' | 'github')[]
  createdAt: number
  updatedAt: number
}
export interface AccountCredits {
  enabled: boolean
  balanceMicros: number
  unitScale: number
  modelRates: { modelId: string; multiplierMicros: number; version: number; effectiveAt: number }[]
}
export interface AccountSnapshot {
  configured: boolean
  methods: { email: boolean; github: boolean }
  user: ProductAccount | null
  credits: AccountCredits | null
  error?: string
}
