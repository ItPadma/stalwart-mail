// One place for settings. Later, limits will come from the super-admin Limits page.
import { Capacitor } from '@capacitor/core'

export const OWN_DOMAIN = 'company.test'
export const MEET_URL = `https://meet.${OWN_DOMAIN}`

// In a browser, API/JMAP calls use the same origin (''). Inside the Android APK (Capacitor),
// the UI is bundled at https://localhost so API calls target https://mail.<OWN_DOMAIN>.
export const API_BASE = Capacitor.isNativePlatform() ? `https://mail.${OWN_DOMAIN}` : ''

export const OIDC = {
  authority: 'https://auth.company.test/realms/company',
  clientId: 'mail-web',
}

export const LIMITS = {
  maxFiles: 10,
  maxFileMB: 35,
  externalWarnMB: 20, // warn when sending more than this to outside addresses
  listSize: 50, // emails per folder page
  maxBodyBytes: 1048576, // email text loaded when opening (attachments load only on click)
}

export const TEXT = {
  appName: 'Office Mail',
  spamHelp: 'If unsure, ask the IT team or an administrator for support.',
}

export const BRAND = {
  name: 'Padmatirta OTB',
  logo: '/logo.svg', // file in frontend/public/ (use '/logo.png' for a PNG logo)
}