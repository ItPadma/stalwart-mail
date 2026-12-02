// Calls to our own admin backend (admin-api). The backend checks roles and talks to Keycloak/Stalwart.
export type StaffMember = {
  id: string
  username: string
  email: string
  firstName: string
  lastName: string
  enabled: boolean
  createdAt: number | null
  mailbox: { id: string; quotaBytes: number | null; usedBytes: number } | null
}

export type NewStaff = { firstName: string; lastName: string; username?: string; quotaGB: number }
export type CreatedStaff = { username: string; email: string; temporaryPassword: string }

async function request<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  let r: Response
  try {
    r = await fetch(`/admin-api${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init?.headers },
    })
  } catch {
    throw new Error("Can't reach the admin service. Check your connection and try again.")
  }
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(body.error ?? `Admin service: ${r.status} ${r.statusText}`)
  return body as T
}

export const adminApi = {
  listStaff: (token: string, search = '') => request<StaffMember[]>(token, `/staff${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  createStaff: (token: string, input: NewStaff) => request<CreatedStaff>(token, '/staff', { method: 'POST', body: JSON.stringify(input) }),
}
