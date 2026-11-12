export interface ProductAccount {
  id: string
  email: string
  displayName: string
  avatarDataUrl?: string
  providers: ('email' | 'github')[]
  createdAt: number
  updatedAt: number
}
/** Plan credits spent in the trailing five hours against the plan's limit. */
interface AccountPlanWindow {
  usedMicros: number
  limitMicros: number
  resetAt: number | null
  windowMs: number
}
export interface AccountPlan {
  id: string
  name: string
  cycle?: 'month' | 'year'
  paidUntil: number | null
  window: AccountPlanWindow | null
}
/** Published multiplier of one managed model; 0 means the model is free. */
export interface AccountModelRate {
  modelId: string
  multiplierMicros: number
  offpeakPercent: number
  version: number
  effectiveAt: number
}
/** Server-owned credits (micro units, 1 credit = 1,000,000). `enabled` means calls are charged. */
export interface AccountCredits {
  enabled: boolean
  balanceMicros: number
  availableMicros: number
  heldMicros: number
  expiringMicros: number
  nextExpiryAt: number | null
  unitScale: 1_000_000
  plan: AccountPlan
  modelRates: AccountModelRate[]
}
export interface AccountSnapshot {
  configured: boolean
  methods: { email: boolean; github: boolean }
  user: ProductAccount | null
  credits: AccountCredits | null
  error?: string
}
