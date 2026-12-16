import { Capacitor } from '@capacitor/core'
import { WebStorageStateStore } from 'oidc-client-ts'
import { OIDC } from '../config'

export const oidcConfig = {
  authority: OIDC.authority,
  client_id: OIDC.clientId,
  redirect_uri: window.location.origin + '/',
  post_logout_redirect_uri: window.location.origin + '/',
  scope: 'openid profile email',
  // Keep APK users signed in across app restarts; keep per-tab sessionStorage on web
  userStore: new WebStorageStateStore({
    store: Capacitor.isNativePlatform() ? window.localStorage : window.sessionStorage,
  }),
  // After login: go back to the page the person asked for (e.g. a meeting link from an email), else '/'.
  // A full page load there, not a router change: the router has already settled on '/' by now and its
  // catch-all would send the person to the inbox. They are signed in already (the login is kept in this tab).
  // Only a path on this site, never another address.
  onSigninCallback: (user?: { state?: unknown }) => {
    let saved: string | null = null
    try {
      saved = sessionStorage.getItem('login.return-to')
      sessionStorage.removeItem('login.return-to')
    } catch {
      /* private mode */
    }
    const to = (user?.state as { returnTo?: string } | undefined)?.returnTo ?? saved
    const safe = typeof to === 'string' && to.startsWith('/') && !to.startsWith('//') ? to : '/'
    if (safe !== '/') return window.location.replace(safe)
    window.history.replaceState({}, document.title, '/') // just remove ?code=... from the address bar
  },
}
