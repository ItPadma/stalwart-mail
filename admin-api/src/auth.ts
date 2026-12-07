import type { NextFunction, Request, Response } from 'express'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { cfg } from './config.js'

// Keycloak's public keys, fetched once and cached by jose
const jwks = createRemoteJWKSet(new URL(`${cfg.keycloakUrl}/realms/${cfg.realm}/protocol/openid-connect/certs`))

export type Admin = { id: string; email: string; name: string; roles: string[] }

// Every request must carry a valid Keycloak login token meant for this API
export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ error: 'Not signed in' })
  try {
    const { payload } = await jwtVerify(header.slice(7), jwks, { issuer: cfg.issuer, audience: cfg.audience })
    const realmAccess = payload.realm_access as { roles?: string[] } | undefined
    const admin: Admin = {
      id: String(payload.sub ?? ''),
      email: String(payload.email ?? payload.preferred_username ?? 'unknown'),
      name: String(payload.name ?? ''),
      roles: realmAccess?.roles ?? [],
    }
    res.locals.admin = admin
    next()
  } catch {
    res.status(401).json({ error: 'Your sign-in is invalid or expired. Please sign in again.' })
  }
}

// Allow only some roles
export function requireRole(...allowed: string[]) {
  return (_req: Request, res: Response, next: NextFunction) => {
    const admin = res.locals.admin as Admin
    if (!admin.roles.some((r) => allowed.includes(r))) return res.status(403).json({ error: 'Your role does not allow this.' })
    next()
  }
}
