import { WebStorageStateStore } from 'oidc-client-ts'

export const oidcConfig = {
  authority: 'https://auth.company.test/realms/company',
  client_id: 'mail-web',
  redirect_uri: window.location.origin + '/',
  post_logout_redirect_uri: window.location.origin + '/',
  scope: 'openid profile email',
  userStore: new WebStorageStateStore({ store: window.sessionStorage }),
  onSigninCallback: () => window.history.replaceState({}, document.title, window.location.pathname),
}