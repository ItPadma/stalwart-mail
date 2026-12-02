import { WebStorageStateStore } from 'oidc-client-ts'
import { OIDC } from '../config'

export const oidcConfig = {
  authority: OIDC.authority,
  client_id: OIDC.clientId,
  redirect_uri: window.location.origin + '/',
  post_logout_redirect_uri: window.location.origin + '/',
  scope: 'openid profile email',
  userStore: new WebStorageStateStore({ store: window.sessionStorage }),
  // Remove ?code=... from the address bar after login
  onSigninCallback: () => window.history.replaceState({}, document.title, '/'),
}
