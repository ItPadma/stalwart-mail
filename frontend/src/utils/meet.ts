import { Capacitor } from '@capacitor/core'
import { adminApi } from '../api/admin'
import { MEET_URL } from '../config'

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

// Generates an unguessable Jitsi room URL, e.g. https://meet.company.test/mtg-k8p3x9m2qa
export function newMeetingUrl(): string {
  const bytes = new Uint8Array(10)
  crypto.getRandomValues(bytes)
  let id = ''
  for (const b of bytes) id += ALPHABET[b % ALPHABET.length]
  return `${MEET_URL}/mtg-${id}`
}

// Finds our Jitsi meeting URL (if any) inside an event's location text
export function extractMeetingUrl(text: string): string | null {
  if (!text) return null
  const escaped = MEET_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = text.match(new RegExp(`${escaped}/[^\\s]+`, 'i'))
  return match ? match[0] : null
}

// Builds the full Jitsi URL for a room slug
export function meetingUrlForRoom(room: string): string {
  return `${MEET_URL}/${room.trim().toLowerCase()}`
}

// Extracts a valid room slug from either a full Jitsi URL or a bare room code (e.g. "mtg-abc123")
export function parseRoomInput(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  if (/^[a-zA-Z0-9_-]{3,80}$/.test(trimmed)) return trimmed.toLowerCase()
  const fromUrl = roomFromUrl(trimmed)
  return fromUrl ? fromUrl.toLowerCase() : null
}

// Extracts the room slug from a Jitsi URL (e.g. "mtg-abc123")
export function roomFromUrl(url: string): string | null {
  try {
    const u = new URL(url)
    const room = u.pathname.replace(/^\/+|\/+$/g, '')
    return /^[a-zA-Z0-9_-]{3,80}$/.test(room) ? room : null
  } catch {
    return null
  }
}

// Opens a Jitsi room in a new tab (or system browser on Android/iOS Capacitor) with an automatic JWT for signed-in staff.
// On web, opens the tab synchronously first so mobile & desktop popup blockers never block it.
export async function openMeetingWithAuth(url: string, accessToken?: string, title?: string, skipPrejoin = false) {
  const isNative = Capacitor.isNativePlatform()
  const openExternal = (href: string, win?: Window | null) => {
    if (isNative) {
      window.open(href, '_system')
    } else if (win) {
      win.location.href = href
    } else {
      window.open(href, '_blank', 'noopener,noreferrer')
    }
  }

  const room = roomFromUrl(url)
  if (!accessToken || !room) {
    openExternal(url)
    return
  }
  const win = isNative ? null : window.open('', '_blank')
  try {
    const { jwt, name, email } = await adminApi.meetToken(accessToken, room, title)
    const target = new URL(url)
    if (jwt) target.searchParams.set('jwt', jwt)
    if (skipPrejoin) target.searchParams.set('_rejoin', '1')
    const hashParts: string[] = []
    if (name) hashParts.push(`userInfo.displayName=${encodeURIComponent(JSON.stringify(name))}`)
    if (email) hashParts.push(`userInfo.email=${encodeURIComponent(JSON.stringify(email))}`)
    if (hashParts.length) target.hash = hashParts.join('&')
    openExternal(target.toString(), win)
  } catch (err) {
    if (err instanceof Error && /ended/i.test(err.message)) {
      win?.close()
      throw err
    }
    openExternal(url, win)
  }
}
