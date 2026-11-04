import type { ProductAccount } from '../accountTypes'
import { t } from '@fluxagent/i18n'

type Identity = Pick<ProductAccount, 'displayName' | 'avatarDataUrl'>

export function profileColor(_profile: Identity): string { return 'var(--accent)' }

export function profileAvatarMarkup(profile: Identity): string {
  if (profile.avatarDataUrl && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/u.test(profile.avatarDataUrl)) {
    return `<img src="${profile.avatarDataUrl}" alt="" draggable="false">`
  }
  const initial = Array.from(profile.displayName.trim())[0]?.toLocaleUpperCase() || t('userProfile.avatar.initial')
  return initial.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}
