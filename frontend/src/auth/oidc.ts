import { WebStorageStateStore } from 'oidc-client-ts'
import { OIDC } from '../config'

export const oidcConfig = {
  authority: OIDC.authority,
  client_id: OIDC.clientId,
  redirect_uri: window.location.origin + '/',
  post_logout_redirect_uri: window.location.origin + '/',
  scope: 'openid profile email',
  userStore: new WebStorageStateStore({ store: window.sessionStorage }),
  // After login: remove ?code=... from the address bar and go back to the page the person asked for
  // (only a path on this site, never another address)
  onSigninCallback: (user?: { state?: unknown }) => {
    const to = (user?.state as { returnTo?: string } | undefined)?.returnTo
    const safe = typeof to === 'string' && to.startsWith('/') && !to.startsWith('//') ? to : '/'
    window.history.replaceState({}, document.title, safe)
    window.dispatchEvent(new PopStateEvent('popstate')) // let the router see the new address
  },
}
