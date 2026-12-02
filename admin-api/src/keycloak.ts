import KcAdminClient from '@keycloak/keycloak-admin-client'
import { cfg } from './config.js'

// Keycloak admin client using our own service account (client "mail-admin-api").
// Its token lives ~5 minutes; we sign in again every 50 seconds to be safe.
let client: KcAdminClient | null = null
let signedInAt = 0

export async function kc(): Promise<KcAdminClient> {
  if (!client) client = new KcAdminClient({ baseUrl: cfg.keycloakUrl, realmName: cfg.realm })
  if (Date.now() - signedInAt > 50_000) {
    await client.auth({ grantType: 'client_credentials', clientId: cfg.kcClientId, clientSecret: cfg.kcClientSecret })
    signedInAt = Date.now()
  }
  return client
}
