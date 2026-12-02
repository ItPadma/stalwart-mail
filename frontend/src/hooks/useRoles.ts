import { useAuth } from 'react-oidc-context'

export const ADMIN_ROLES = ['mail-super-admin', 'mail-admin', 'mail-helpdesk'] as const

// Roles from the login token. Only used to show or hide menus;
// the admin backend checks the roles again on every request.
export function useRoles(): string[] {
  const auth = useAuth()
  const token = auth.user?.access_token
  if (!token) return []
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    return payload.realm_access?.roles ?? []
  } catch {
    return []
  }
}

export function useIsAdmin() {
  const roles = useRoles()
  return roles.some((r) => (ADMIN_ROLES as readonly string[]).includes(r))
}
