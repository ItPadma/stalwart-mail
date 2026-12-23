import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import express, { Router } from 'express'
import { jwtVerify, SignJWT } from 'jose'
import { z } from 'zod'
import { audit } from '../audit.js'
import { requireRole, type Admin } from '../auth.js'
import { cfg, ROLES } from '../config.js'

// Jitsi Meet integration:
//   GET    /admin-api/public/meet-branding     -> watermark + meeting limits config (no login; read by Jitsi)
//   GET    /admin-api/public/meet-watermark    -> custom uploaded watermark image (PNG/JPEG/WebP)
//   GET    /admin-api/public/meet-watermark.js -> injected at </body> to render the live corner watermark
//   GET    /admin-api/public/meet-config.js    -> injected before app.bundle.min.js to apply live limits/toggles & block ended rooms
//   POST   /admin-api/meet/token               -> any signed-in staff: short-lived Jitsi Host JWT + name/email
//   GET    /admin-api/meet/rooms               -> list my created/joined rooms (?scope=all for Super Admin)
//   POST   /admin-api/meet/rooms               -> create a new meeting room
//   POST   /admin-api/meet/rooms/:room/join    -> record joining an existing room
//   POST   /admin-api/meet/rooms/:room/end     -> end a room (creator or Super Admin; blocks future joins)
//   DELETE /admin-api/meet/rooms/:room         -> delete room (creator/Super Admin) or hide from own list (participant)
//   PUT    /admin-api/meet/branding            -> Super Admin: update watermark + meeting limits/switches
//   PUT    /admin-api/meet/branding/image      -> Super Admin: upload custom watermark image (<= 512 KB)
//   DELETE /admin-api/meet/branding/image      -> Super Admin: revert to default app logo

export type WatermarkPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
export type MeetResolution = 360 | 480 | 720 | 1080
export type MeetLimits = {
  limitVideoStreams: boolean
  channelLastN: number // max simultaneous remote video streams per viewer (2..25)
  autoMuteAudio: boolean
  startAudioMuted: number // auto-mute mic starting at Nth participant (1..80)
  autoMuteVideo: boolean
  startVideoMuted: number // auto-disable cam starting at Nth participant (1..80)
  resolution: MeetResolution
  enableSimulcast: boolean
  enablePrejoin: boolean
  requireApproval: boolean
  requirePasscode: boolean
  retryDelaySec: number // auto-retry interval when connection drops (3..30s)
  reconnectTimeoutSec: number // grace period before disconnected participant is removed (15..300s)
}
export type MeetBranding = {
  enabled: boolean
  opacity: number
  position: WatermarkPosition
  sizePx: number
  hasCustomImage: boolean
  limits: MeetLimits
  updatedAt: string | null
}
type StoredBranding = MeetBranding & { imageMime?: string | null }

const dataDir = () => dirname(cfg.auditFile)
const brandingPath = () => join(dataDir(), 'meet-branding.json')
const imagePath = () => join(dataDir(), 'meet-watermark.bin')
const roomsPath = () => join(dataDir(), 'meet-rooms.json')

const ENDED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const PENDING_RETENTION_MS = 2 * 60 * 60 * 1000
let currentReconnectGraceMs = 60 * 1000
const ROOM_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

export type MeetRoomStatus = 'pending' | 'active' | 'ended'
type StoredParticipant = {
  id: string
  email: string
  name: string
  joinedAt: string
  lastSeenAt?: string
  isModerator?: boolean
}
type StoredGuest = {
  id: string
  name: string
  joinedAt: string
  lastSeenAt: string
}
type StoredMeetRoom = {
  room: string
  title: string
  passcode?: string
  creatorId: string
  creatorEmail: string
  creatorName: string
  status: MeetRoomStatus
  createdAt: string
  lastJoinedAt: string
  endedAt: string | null
  endedBy: string | null
  participants: StoredParticipant[]
  guests?: StoredGuest[]
  everJoinedIds?: string[]
  leaveRequestedAt?: Record<string, number>
  admittedGuests?: string[]
  liveCount?: number | null
  hiddenFor: string[]
}
export type PublicMeetRoom = {
  room: string
  title: string
  passcode: string | null
  creatorEmail: string
  creatorName: string
  status: MeetRoomStatus
  createdAt: string
  lastJoinedAt: string
  endedAt: string | null
  endedBy: string | null
  participantCount: number
  isCreator: boolean
  isLastModerator: boolean
  canEnd: boolean
  canLeave: boolean
  canDelete: boolean
}

const DEFAULT_LIMITS: MeetLimits = {
  limitVideoStreams: true,
  channelLastN: 9,
  autoMuteAudio: true,
  startAudioMuted: 10,
  autoMuteVideo: true,
  startVideoMuted: 10,
  resolution: 720,
  enableSimulcast: true,
  enablePrejoin: true,
  requireApproval: true,
  requirePasscode: true,
  retryDelaySec: 3,
  reconnectTimeoutSec: 60,
}

const DEFAULT_BRANDING: StoredBranding = {
  enabled: false,
  opacity: 0.35,
  position: 'top-left',
  sizePx: 64,
  hasCustomImage: false,
  imageMime: null,
  limits: { ...DEFAULT_LIMITS },
  updatedAt: null,
}

const LimitsSchema = z.object({
  limitVideoStreams: z.boolean(),
  channelLastN: z.number().int().min(2).max(25),
  autoMuteAudio: z.boolean(),
  startAudioMuted: z.number().int().min(1).max(80),
  autoMuteVideo: z.boolean(),
  startVideoMuted: z.number().int().min(1).max(80),
  resolution: z.union([z.literal(360), z.literal(480), z.literal(720), z.literal(1080)]),
  enableSimulcast: z.boolean(),
  enablePrejoin: z.boolean(),
  requireApproval: z.boolean().optional(),
  requirePasscode: z.boolean().optional(),
  retryDelaySec: z.number().int().min(3).max(30).optional(),
  reconnectTimeoutSec: z.number().int().min(15).max(300).optional(),
})

const BrandingBody = z.object({
  enabled: z.boolean(),
  opacity: z.number().min(0.1).max(1),
  position: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right']),
  sizePx: z.number().int().min(32).max(200),
  limits: LimitsSchema.optional(),
})

const ROOM_RE = /^[a-zA-Z0-9_-]{3,80}$/

const TokenBody = z.object({
  room: z.string().trim().regex(ROOM_RE, 'Invalid meeting room name'),
  title: z.string().trim().max(120).optional(),
})

const CreateRoomBody = z.object({
  title: z.string().trim().max(120).optional(),
  room: z.string().trim().regex(ROOM_RE, 'Invalid meeting room name').optional(),
})

function generateRoomSlug(): string {
  const bytes = randomBytes(10)
  let id = ''
  for (const b of bytes) id += ROOM_ALPHABET[b % ROOM_ALPHABET.length]
  return `mtg-${id}`
}

function generatePasscode(): string {
  return String(randomInt(100000, 1000000))
}

function safeEqualCode(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}

function normalizeRoom(slug: string): string {
  return slug.trim().toLowerCase()
}

function isSameUser(user: Admin, id: string, email: string): boolean {
  return (!!user.id && user.id === id) || (!!user.email && user.email.toLowerCase() === email.toLowerCase())
}

function isRoomCreator(user: Admin, r: StoredMeetRoom): boolean {
  return isSameUser(user, r.creatorId, r.creatorEmail)
}

function isRoomMember(user: Admin, r: StoredMeetRoom): boolean {
  return (
    isRoomCreator(user, r) ||
    r.participants.some((p) => isSameUser(user, p.id, p.email)) ||
    Boolean(user.id && r.everJoinedIds?.includes(user.id))
  )
}

function toPublicRoom(r: StoredMeetRoom, user: Admin): PublicMeetRoom {
  const isSuperAdmin = user.roles.includes(ROLES.superAdmin)
  const isCreator = isRoomCreator(user, r)
  const meParticipant = r.participants.find((p) => isSameUser(user, p.id, p.email))
  const hasJoined = Boolean(meParticipant) && !r.hiddenFor.includes(user.id)
  const isCurrentMod = Boolean(meParticipant?.isModerator)
  const modCount = r.participants.filter((p) => p.isModerator).length
  const totalActive = r.participants.length + (r.guests?.length ?? 0)
  return {
    room: r.room,
    title: r.title,
    passcode: r.passcode || null,
    creatorEmail: r.creatorEmail,
    creatorName: r.creatorName,
    status: r.status,
    createdAt: r.createdAt,
    lastJoinedAt: r.lastJoinedAt,
    endedAt: r.endedAt,
    endedBy: r.endedBy,
    participantCount: r.status === 'active' ? totalActive : 0,
    isCreator,
    isLastModerator: isCurrentMod && modCount <= 1,
    canEnd: r.status === 'active' && (isCreator || isSuperAdmin || isCurrentMod),
    canLeave: r.status === 'active' && hasJoined,
    canDelete: isCreator || isSuperAdmin,
  }
}

let roomsLock: Promise<void> = Promise.resolve()
function withRoomsLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = roomsLock.then(fn, fn)
  roomsLock = run.then(
    () => {},
    () => {},
  )
  return run
}

function reconcileRoom(r: StoredMeetRoom, nowMs: number): boolean {
  if (r.status !== 'active') return false
  let changed = false

  const nextParticipants = r.participants.filter((p) => {
    const ref = Date.parse(p.lastSeenAt || p.joinedAt)
    return !Number.isFinite(ref) || nowMs - ref <= currentReconnectGraceMs
  })
  if (nextParticipants.length !== r.participants.length) {
    r.participants = nextParticipants
    changed = true
  }

  const prevGuests = r.guests ?? []
  const nextGuests = prevGuests.filter((g) => {
    const ref = Date.parse(g.lastSeenAt || g.joinedAt)
    return !Number.isFinite(ref) || nowMs - ref <= currentReconnectGraceMs
  })
  if (nextGuests.length !== prevGuests.length) {
    r.guests = nextGuests
    changed = true
  }

  const totalActive = r.participants.length + (r.guests?.length ?? 0)
  if (r.liveCount !== totalActive) {
    r.liveCount = totalActive
    changed = true
  }

  if (totalActive === 0) {
    r.status = 'ended'
    r.endedAt = new Date(nowMs).toISOString()
    r.endedBy = r.endedBy || 'system'
    return true
  }

  if (r.participants.length > 0 && !r.participants.some((p) => p.isModerator)) {
    const sorted = [...r.participants].sort((a, b) => Date.parse(a.joinedAt) - Date.parse(b.joinedAt))
    sorted[0].isModerator = true
    changed = true
  }

  return changed
}

async function signStaffJitsiJwt(
  user: { id: string; name: string; email: string },
  slug: string,
  isModerator: boolean,
): Promise<string> {
  const secret = new TextEncoder().encode(cfg.jitsiJwtSecret)
  return new SignJWT({
    context: {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        affiliation: isModerator ? 'owner' : 'member',
        moderator: isModerator,
        lobby_bypass: true,
        staff: true,
      },
    },
    moderator: isModerator,
    room: slug,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(cfg.jitsiAppId)
    .setAudience('jitsi')
    .setSubject(`meet.${cfg.mailDomain}`)
    .setIssuedAt()
    .setExpirationTime('8h')
    .sign(secret)
}

async function readRooms(): Promise<StoredMeetRoom[]> {
  try {
    const parsed = JSON.parse(await readFile(roomsPath(), 'utf8'))
    if (!Array.isArray(parsed)) return []
    const now = Date.now()
    let changed = false
    const pruned = (parsed as StoredMeetRoom[]).filter((r) => {
      if (!r || typeof r.room !== 'string') return false
      if (r.status === 'active' && reconcileRoom(r, now)) changed = true
      if (r.status === 'ended') {
        const ref = Date.parse(r.endedAt || r.lastJoinedAt || r.createdAt)
        if (Number.isFinite(ref) && now - ref > ENDED_RETENTION_MS) return false
      }
      if (r.status === 'pending') {
        const ref = Date.parse(r.createdAt)
        if (Number.isFinite(ref) && now - ref > PENDING_RETENTION_MS) return false
      }
      return true
    })
    if (changed || pruned.length !== parsed.length) {
      await writeRooms(pruned).catch(() => {})
    }
    return pruned
  } catch {
    return []
  }
}

async function writeRooms(rooms: StoredMeetRoom[]) {
  const target = roomsPath()
  const tmp = `${target}.tmp`
  await writeFile(tmp, JSON.stringify(rooms, null, 2), 'utf8')
  await rename(tmp, target)
}

function recordParticipant(r: StoredMeetRoom, user: Admin, nowIso: string, isModerator?: boolean) {
  const name = user.name || user.email.split('@')[0]
  const existing = r.participants.find((p) => isSameUser(user, p.id, p.email))
  if (existing) {
    existing.name = name
    existing.lastSeenAt = nowIso
    if (typeof isModerator === 'boolean') existing.isModerator = isModerator
  } else {
    r.participants.push({
      id: user.id,
      email: user.email,
      name,
      joinedAt: nowIso,
      lastSeenAt: nowIso,
      isModerator: Boolean(isModerator),
    })
  }
  if (user.id) {
    const ever = new Set(r.everJoinedIds ?? [])
    ever.add(user.id)
    r.everJoinedIds = Array.from(ever)
    if (r.leaveRequestedAt && user.id in r.leaveRequestedAt) {
      delete r.leaveRequestedAt[user.id]
    }
  }
  r.lastJoinedAt = nowIso
  r.hiddenFor = r.hiddenFor.filter((id) => id !== user.id)
}

const sweepTimer = setInterval(() => {
  void withRoomsLock(async () => {
    await readRooms()
  }).catch(() => {})
}, 15_000)
sweepTimer.unref()

function mergeLimits(raw?: Partial<MeetLimits>): MeetLimits {
  if (!raw) return { ...DEFAULT_LIMITS }
  const res = raw.resolution === 360 || raw.resolution === 480 || raw.resolution === 720 || raw.resolution === 1080 ? raw.resolution : DEFAULT_LIMITS.resolution
  return {
    limitVideoStreams: typeof raw.limitVideoStreams === 'boolean' ? raw.limitVideoStreams : DEFAULT_LIMITS.limitVideoStreams,
    channelLastN: typeof raw.channelLastN === 'number' && raw.channelLastN >= 2 && raw.channelLastN <= 25 ? Math.round(raw.channelLastN) : DEFAULT_LIMITS.channelLastN,
    autoMuteAudio: typeof raw.autoMuteAudio === 'boolean' ? raw.autoMuteAudio : DEFAULT_LIMITS.autoMuteAudio,
    startAudioMuted: typeof raw.startAudioMuted === 'number' && raw.startAudioMuted >= 1 && raw.startAudioMuted <= 80 ? Math.round(raw.startAudioMuted) : DEFAULT_LIMITS.startAudioMuted,
    autoMuteVideo: typeof raw.autoMuteVideo === 'boolean' ? raw.autoMuteVideo : DEFAULT_LIMITS.autoMuteVideo,
    startVideoMuted: typeof raw.startVideoMuted === 'number' && raw.startVideoMuted >= 1 && raw.startVideoMuted <= 80 ? Math.round(raw.startVideoMuted) : DEFAULT_LIMITS.startVideoMuted,
    resolution: res,
    enableSimulcast: typeof raw.enableSimulcast === 'boolean' ? raw.enableSimulcast : DEFAULT_LIMITS.enableSimulcast,
    enablePrejoin: typeof raw.enablePrejoin === 'boolean' ? raw.enablePrejoin : DEFAULT_LIMITS.enablePrejoin,
    requireApproval: typeof raw.requireApproval === 'boolean' ? raw.requireApproval : DEFAULT_LIMITS.requireApproval,
    requirePasscode: typeof raw.requirePasscode === 'boolean' ? raw.requirePasscode : DEFAULT_LIMITS.requirePasscode,
    retryDelaySec: typeof raw.retryDelaySec === 'number' && raw.retryDelaySec >= 3 && raw.retryDelaySec <= 30 ? Math.round(raw.retryDelaySec) : DEFAULT_LIMITS.retryDelaySec,
    reconnectTimeoutSec:
      typeof raw.reconnectTimeoutSec === 'number' && raw.reconnectTimeoutSec >= 15 && raw.reconnectTimeoutSec <= 300
        ? Math.round(raw.reconnectTimeoutSec)
        : DEFAULT_LIMITS.reconnectTimeoutSec,
  }
}

async function readBranding(): Promise<StoredBranding> {
  try {
    const raw = JSON.parse(await readFile(brandingPath(), 'utf8')) as Partial<StoredBranding>
    const limits = mergeLimits(raw.limits)
    currentReconnectGraceMs = limits.reconnectTimeoutSec * 1000
    return {
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_BRANDING.enabled,
      opacity: typeof raw.opacity === 'number' && raw.opacity >= 0.1 && raw.opacity <= 1 ? raw.opacity : DEFAULT_BRANDING.opacity,
      position: raw.position && ['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(raw.position) ? raw.position : DEFAULT_BRANDING.position,
      sizePx: typeof raw.sizePx === 'number' && raw.sizePx >= 32 && raw.sizePx <= 200 ? Math.round(raw.sizePx) : DEFAULT_BRANDING.sizePx,
      hasCustomImage: !!raw.hasCustomImage,
      imageMime: typeof raw.imageMime === 'string' ? raw.imageMime : null,
      limits,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    }
  } catch {
    currentReconnectGraceMs = DEFAULT_LIMITS.reconnectTimeoutSec * 1000
    return { ...DEFAULT_BRANDING, limits: { ...DEFAULT_LIMITS } }
  }
}

async function writeBranding(doc: StoredBranding) {
  currentReconnectGraceMs = doc.limits.reconnectTimeoutSec * 1000
  const target = brandingPath()
  const tmp = `${target}.tmp`
  await writeFile(tmp, JSON.stringify(doc, null, 2), 'utf8')
  await rename(tmp, target)
}

void readBranding().catch(() => {})

function toPublic(doc: StoredBranding): MeetBranding {
  return {
    enabled: doc.enabled,
    opacity: doc.opacity,
    position: doc.position,
    sizePx: doc.sizePx,
    hasCustomImage: doc.hasCustomImage,
    limits: doc.limits,
    updatedAt: doc.updatedAt,
  }
}

// Verify real file magic bytes so non-image payloads cannot be uploaded
function detectImageMime(buf: Buffer): string | null {
  if (buf.length < 12) return null
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return null
}

export const publicMeet = Router()

publicMeet.get('/meet-branding', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.json(toPublic(await readBranding()))
})

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

async function readBrandName(): Promise<string> {
  try {
    const src = await readFile('/app/frontend-config.ts', 'utf8')
    const match = src.match(/export\s+const\s+BRAND\s*=\s*\{[\s\S]*?name:\s*['"]([^'"]+)['"]/)
    if (match?.[1]) return match[1]
  } catch {
    /* ignore */
  }
  return process.env.BRAND_NAME || 'Office Mail'
}

// Branded landing page for https://meet.<domain>/ (replaces Jitsi's default Earth/app-store welcome page)
publicMeet.get('/meet-home', async (_req, res) => {
  const webOrigin = cfg.webUrl.replace(/\/+$/, '')
  const brandName = escapeHtml(await readBrandName())
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${brandName}</title>
  <link rel="icon" type="image/svg+xml" href="/images/favicon.svg" />
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; min-height: 100%; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
    body {
      min-height: 100dvh;
      background: #1e40af;
      color: #111827;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
    }
    .brand {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 12px;
      margin-bottom: 24px;
      color: #ffffff;
      text-align: center;
    }
    .logo-box {
      width: 64px;
      height: 64px;
      border-radius: 16px;
      background: #ffffff;
      padding: 6px;
      box-shadow: 0 10px 25px rgba(0, 0, 0, 0.18);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .logo-box img { width: 100%; height: 100%; object-fit: contain; }
    .brand h1 { margin: 0; font-size: 22px; font-weight: 600; letter-spacing: -0.01em; }
    .card {
      width: 100%;
      max-width: 420px;
      background: #ffffff;
      border-radius: 18px;
      padding: 28px 24px;
      box-shadow: 0 20px 45px rgba(0, 0, 0, 0.22);
    }
    .card h2 {
      margin: 0;
      padding: 10px 0 14px;
      font-size: 22px;
      font-weight: 600;
      color: #111827;
      text-align: center;
    }
    .card .sub { margin: 0 0 20px; font-size: 13px; color: #6b7280; text-align: center; }
    label { display: block; font-size: 13px; font-weight: 500; color: #374151; margin-bottom: 6px; }
    input[type="text"] {
      width: 100%;
      padding: 11px 13px;
      border: 1px solid #d1d5db;
      border-radius: 10px;
      font-size: 14px;
      color: #111827;
      outline: none;
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    input[type="text"]:focus {
      border-color: #1e40af;
      box-shadow: 0 0 0 3px rgba(30, 64, 175, 0.15);
    }
    .err { margin: 8px 0 0; font-size: 12px; color: #dc2626; min-height: 16px; }
    .btn {
      width: 100%;
      margin-top: 12px;
      padding: 11px 16px;
      border: none;
      border-radius: 10px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      text-decoration: none;
      transition: background 0.15s, border-color 0.15s;
    }
    .btn-primary { background: #1e40af; color: #ffffff; }
    .btn-primary:hover { background: #1e3a8a; }
    .btn-secondary {
      background: #f9fafb;
      color: #1e40af;
      border: 1px solid #dbeafe;
      margin-top: 0;
    }
    .btn-secondary:hover { background: #eff6ff; border-color: #bfdbfe; }
    .divider {
      display: flex;
      align-items: center;
      gap: 12px;
      margin: 20px 0;
      font-size: 12px;
      color: #9ca3af;
    }
    .divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: #e5e7eb; }
    .footer {
      margin-top: 20px;
      font-size: 12px;
      color: #bfdbfe;
      text-align: center;
    }
    .footer a { color: #ffffff; text-decoration: underline; text-underline-offset: 2px; }
  </style>
</head>
<body>
  <div class="brand">
    <div class="logo-box">
      <img src="/images/watermark.svg?v=office" alt="" />
    </div>
    <h1>${brandName}</h1>
  </div>

  <main class="card">
    <h2>Join a meeting</h2>
    <p class="sub">Enter the room code or paste the meeting link shared by your host.</p>
    <form id="join-form" novalidate>
      <label for="room-input">Meeting code or link</label>
      <input id="room-input" type="text" placeholder="e.g. mtg-abc123xyz" autocomplete="off" autofocus />
      <p id="err" class="err" role="alert"></p>
      <button type="submit" class="btn btn-primary">Join meeting</button>
    </form>

    <div class="divider">or</div>

    <a href="${webOrigin}/meet" class="btn btn-secondary">Open Meet in Webmail</a>
  </main>

  <footer class="footer">
    By continuing, you agree to our <a href="${webOrigin}/terms?from=meet">Terms &amp; Conditions</a>.
  </footer>

  <script>
    (function () {
      var form = document.getElementById('join-form');
      var input = document.getElementById('room-input');
      var err = document.getElementById('err');
      function extractRoom(val) {
        var s = (val || '').trim();
        if (!s) return null;
        if (/^[a-zA-Z0-9_-]{3,80}$/.test(s)) return s.toLowerCase();
        try {
          var u = new URL(s);
          var p = u.pathname.replace(/^\\/+|\\/+$/g, '');
          if (/^[a-zA-Z0-9_-]{3,80}$/.test(p)) return p.toLowerCase();
        } catch (e) {}
        return null;
      }
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var room = extractRoom(input.value);
        if (!room) {
          err.textContent = 'Please enter a valid meeting code or link.';
          input.focus();
          return;
        }
        err.textContent = '';
        window.location.href = '/' + encodeURIComponent(room);
      });
    })();
  </script>
</body>
</html>`)
})

publicMeet.get('/meet-watermark', async (_req, res) => {
  const doc = await readBranding()
  if (!doc.hasCustomImage || !doc.imageMime) return res.status(404).end()
  try {
    const data = await readFile(imagePath())
    res.setHeader('Content-Type', doc.imageMime)
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
    res.send(data)
  } catch {
    res.status(404).end()
  }
})

// 3-second heartbeat from every live Jitsi participant (moderators, non-moderator staff, and guests).
// Keeps active participants within the 60s reconnect grace window, syncs live count, and handles leave/end/promote signals.
publicMeet.post('/meet-count', async (req, res) => {
  const body = z
    .object({
      room: z.string().trim().regex(ROOM_RE),
      jwt: z.string().min(10).optional(),
      guestId: z.string().trim().min(4).max(64).optional(),
      guestName: z.string().trim().max(120).optional(),
      isLocalModerator: z.boolean().optional(),
      count: z.number().int().min(0).max(500).optional(),
      remoteNames: z.array(z.string().trim().max(120)).max(100).optional(),
    })
    .safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Invalid request' })

  const slug = normalizeRoom(body.data.room)
  return withRoomsLock(async () => {
    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()
    const rooms = await readRooms()
    const room = rooms.find((r) => r.room === slug)
    if (!room) return res.json({ ok: true })
    if (room.status === 'ended') {
      return res.json({ ok: true, action: 'end' })
    }

    let staffUser: { id: string; email: string; name: string; jwtMod: boolean } | null = null
    if (body.data.jwt && cfg.jitsiJwtSecret) {
      try {
        const secret = new TextEncoder().encode(cfg.jitsiJwtSecret)
        const { payload } = await jwtVerify(body.data.jwt, secret, {
          issuer: cfg.jitsiAppId,
          audience: 'jitsi',
        })
        const tokenRoom = String(payload.room ?? '').toLowerCase()
        if (tokenRoom === slug || tokenRoom === '*') {
          const ctxUser = (
            payload.context as { user?: { id?: string; email?: string; name?: string; staff?: boolean } } | undefined
          )?.user
          if (ctxUser && (ctxUser.staff === true || Boolean(ctxUser.id))) {
            staffUser = {
              id: ctxUser.id || '',
              email: ctxUser.email || '',
              name: ctxUser.name || ctxUser.email?.split('@')[0] || 'Staff',
              jwtMod: payload.moderator === true,
            }
          }
        }
      } catch {
        return res.status(401).json({ error: 'Invalid or expired meeting token' })
      }
    }

    let changed = false

    if (staffUser) {
      if (staffUser.id && room.leaveRequestedAt && room.leaveRequestedAt[staffUser.id]) {
        delete room.leaveRequestedAt[staffUser.id]
        await writeRooms(rooms)
        return res.json({ ok: true, action: 'leave' })
      }

      const actor: Admin = {
        id: staffUser.id,
        email: staffUser.email || room.creatorEmail,
        name: staffUser.name || room.creatorName,
        roles: [],
      }

      if (room.status === 'pending') {
        if (!staffUser.jwtMod && !isRoomCreator(actor, room)) {
          return res.json({ ok: true })
        }
        room.status = 'active'
        changed = true
      }

      const existing = room.participants.find((p) => isSameUser(actor, p.id, p.email))
      const isMod = Boolean(existing?.isModerator || staffUser.jwtMod || body.data.isLocalModerator === true)
      recordParticipant(room, actor, nowIso, isMod)
      changed = true

      if (isMod && body.data.remoteNames?.length) {
        const admitted = new Set((room.admittedGuests ?? []).map((n) => n.toLowerCase()))
        let addedGuest = false
        for (const n of body.data.remoteNames) {
          const norm = n.trim().toLowerCase()
          if (norm && !admitted.has(norm)) {
            admitted.add(norm)
            addedGuest = true
          }
        }
        if (addedGuest) room.admittedGuests = Array.from(admitted).slice(0, 200)
      }

      if (reconcileRoom(room, nowMs)) changed = true

      const updatedMe = room.participants.find((p) => isSameUser(actor, p.id, p.email))
      if (changed) await writeRooms(rooms)

      if (updatedMe?.isModerator && !staffUser.jwtMod && cfg.jitsiJwtSecret) {
        const promotedJwt = await signStaffJitsiJwt(
          { id: updatedMe.id, name: updatedMe.name, email: updatedMe.email },
          slug,
          true,
        )
        return res.json({ ok: true, action: 'promote', jwt: promotedJwt })
      }
      return res.json({ ok: true, passcode: room.passcode || null })
    }

    if (room.status !== 'active') return res.json({ ok: true })
    const gId = body.data.guestId || (body.data.guestName ? `name:${body.data.guestName.toLowerCase()}` : '')
    if (!gId) return res.json({ ok: true })

    const guests = room.guests ?? []
    const existingGuest = guests.find((g) => g.id === gId)
    if (existingGuest) {
      existingGuest.lastSeenAt = nowIso
      if (body.data.guestName) existingGuest.name = body.data.guestName
    } else {
      guests.push({
        id: gId,
        name: body.data.guestName || 'Guest',
        joinedAt: nowIso,
        lastSeenAt: nowIso,
      })
    }
    room.guests = guests
    room.lastJoinedAt = nowIso
    reconcileRoom(room, nowMs)
    await writeRooms(rooms)
    return res.json({ ok: true, passcode: room.passcode || null })
  })
})

// Called by meet-config.js whenever any participant (moderator, staff, or guest) explicitly clicks "Leave meeting" in Jitsi.
// Applies the exact same post-leave rules immediately (no 60s wait): auto-ends if 0 left, promotes next staff if 0 mods left.
publicMeet.post('/meet-leave', async (req, res) => {
  const body = z
    .object({
      room: z.string().trim().regex(ROOM_RE),
      jwt: z.string().min(10).optional(),
      guestId: z.string().trim().min(4).max(64).optional(),
    })
    .safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Invalid request' })

  const slug = normalizeRoom(body.data.room)
  return withRoomsLock(async () => {
    const rooms = await readRooms()
    const room = rooms.find((r) => r.room === slug)
    if (!room || room.status === 'ended') return res.json({ ok: true, ended: true })

    let removedStaff = false
    if (body.data.jwt && cfg.jitsiJwtSecret) {
      try {
        const secret = new TextEncoder().encode(cfg.jitsiJwtSecret)
        const { payload } = await jwtVerify(body.data.jwt, secret, {
          issuer: cfg.jitsiAppId,
          audience: 'jitsi',
        })
        const tokenRoom = String(payload.room ?? '').toLowerCase()
        const ctxUser = (
          payload.context as { user?: { id?: string; email?: string; name?: string; staff?: boolean } } | undefined
        )?.user
        if ((tokenRoom === slug || tokenRoom === '*') && ctxUser && (ctxUser.staff === true || Boolean(ctxUser.id))) {
          const actor: Admin = {
            id: ctxUser.id || '',
            email: ctxUser.email || '',
            name: ctxUser.name || '',
            roles: [],
          }
          room.participants = room.participants.filter((p) => !isSameUser(actor, p.id, p.email))
          removedStaff = true
        }
      } catch {
        /* ignore invalid token on leave */
      }
    }

    if (!removedStaff && body.data.guestId) {
      room.guests = (room.guests ?? []).filter((g) => g.id !== body.data.guestId)
    }

    reconcileRoom(room, Date.now())
    await writeRooms(rooms)
    return res.json({ ok: true, ended: (room.status as MeetRoomStatus) === 'ended' })
  })
})

// Verifies the Zoom-style outer meeting passcode before a guest enters Jitsi / the Waiting Room.
publicMeet.post('/meet-verify-passcode', async (req, res) => {
  const body = z
    .object({
      room: z.string().trim().regex(ROOM_RE),
      passcode: z.string().trim().min(1).max(32),
    })
    .safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Enter the meeting passcode.' })

  const slug = normalizeRoom(body.data.room)
  const rooms = await readRooms()
  const room = rooms.find((r) => r.room === slug)
  if (!room || room.status === 'pending') return res.status(404).json({ error: 'Meeting room does not exist.' })
  if (room.status === 'ended') return res.status(410).json({ error: 'This meeting has ended.' })
  if (!room.passcode) return res.json({ ok: true })
  if (!safeEqualCode(body.data.passcode, room.passcode)) {
    return res.status(403).json({ error: 'Incorrect passcode. Please try again.' })
  }
  return res.json({ ok: true })
})

// Issues a short-lived non-moderator reconnect JWT for an external guest who has ALREADY been admitted by the host.
// Allows the guest to survive browser/network reloads without being sent back to the Waiting Room.
publicMeet.post('/meet-guest-token', async (req, res) => {
  const body = z.object({ room: z.string().trim().regex(ROOM_RE), name: z.string().trim().min(1).max(120) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Invalid request' })
  if (!cfg.jitsiJwtSecret) return res.status(503).json({ error: 'Meeting auth not configured' })

  const slug = normalizeRoom(body.data.room)
  const rooms = await readRooms()
  const room = rooms.find((r) => r.room === slug)
  if (!room || room.status !== 'active') return res.status(404).json({ error: 'Meeting not active' })

  const normName = body.data.name.toLowerCase()
  const admitted = (room.admittedGuests ?? []).some((n) => n.toLowerCase() === normName)
  if (!admitted) return res.status(403).json({ error: 'Guest not admitted yet' })

  const secret = new TextEncoder().encode(cfg.jitsiJwtSecret)
  const jwt = await new SignJWT({
    context: {
      user: {
        name: body.data.name,
        affiliation: 'member',
        moderator: false,
        lobby_bypass: true,
      },
    },
    moderator: false,
    room: slug,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(cfg.jitsiAppId)
    .setAudience('jitsi')
    .setSubject(`meet.${cfg.mailDomain}`)
    .setIssuedAt()
    .setExpirationTime('2h')
    .sign(secret)

  res.json({ jwt })
})

// Called by meet-config.js when the host clicks "End meeting for all" inside Jitsi.
// Verified cryptographically with the host's signed room-scoped moderator Jitsi JWT.
publicMeet.post('/meet-end', async (req, res) => {
  const body = z.object({ room: z.string().trim().regex(ROOM_RE), jwt: z.string().min(10) }).safeParse(req.body)
  if (!body.success) return res.status(400).json({ error: 'Invalid request' })
  if (!cfg.jitsiJwtSecret) return res.status(503).json({ error: 'Meeting auth not configured' })

  const slug = normalizeRoom(body.data.room)
  try {
    const secret = new TextEncoder().encode(cfg.jitsiJwtSecret)
    const { payload } = await jwtVerify(body.data.jwt, secret, {
      issuer: cfg.jitsiAppId,
      audience: 'jitsi',
    })
    const tokenRoom = String(payload.room ?? '').toLowerCase()
    if (payload.moderator !== true || (tokenRoom !== slug && tokenRoom !== '*')) {
      return res.status(403).json({ error: 'Moderator token required' })
    }
    const ctxUser = (payload.context as { user?: { id?: string; email?: string; name?: string } } | undefined)?.user
    const actorEmail = ctxUser?.email || 'host'
    await withRoomsLock(async () => {
      const rooms = await readRooms()
      const room = rooms.find((r) => r.room === slug)
      if (room && room.status !== 'ended') {
        room.status = 'ended'
        room.endedAt = new Date().toISOString()
        room.endedBy = actorEmail
        await writeRooms(rooms)
        await audit(
          { id: ctxUser?.id || '', email: actorEmail, name: ctxUser?.name || actorEmail, roles: [] },
          'meet.room.end',
          room.room,
          'ok',
          `Ended meeting "${room.title}" from Jitsi`,
        )
      }
    })
    return res.json({ ok: true })
  } catch {
    return res.status(401).json({ error: 'Invalid or expired meeting token' })
  }
})

// Synchronous config override injected right before Jitsi's app.bundle.min.js boots
publicMeet.get('/meet-config.js', async (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')

  // Check if the room in the same-origin Referer does not exist or has been ended
  let isPendingRoom = false
  let pendingBlockedHtml = ''
  let roomHasPasscode = false
  let roomTitleForGate = 'Meeting'
  const ref = req.get('referer')
  if (ref) {
    try {
      const refUrl = new URL(ref)
      const refRoom = normalizeRoom(refUrl.pathname.replace(/^\/+|\/+$/g, ''))
      if (refRoom && !refRoom.startsWith('static/')) {
        const rooms = await readRooms()
        const match = rooms.find((r) => r.room === refRoom)
        const buildBlockedHtml = (title: string, desc: string, href: string, btnLabel: string) =>
          `<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#111827;color:#f9fafb;font-family:system-ui,-apple-system,sans-serif;padding:24px;text-align:center;box-sizing:border-box"><div style="max-width:420px;background:#1f2937;border:1px solid #374151;border-radius:16px;padding:32px"><h1 style="margin:0 0 8px;font-size:20px;font-weight:600">${escapeHtml(title)}</h1><p style="margin:0 0 20px;font-size:14px;color:#9ca3af">${escapeHtml(desc)}</p><a href="${escapeHtml(href)}" style="display:inline-block;background:#1e40af;color:#fff;text-decoration:none;padding:10px 18px;border-radius:10px;font-size:14px;font-weight:500">${escapeHtml(btnLabel)}</a></div></body>`
        const renderBlocked = (title: string, desc: string, href: string, btnLabel: string) => {
          const html = buildBlockedHtml(title, desc, href, btnLabel)
          return `(function(){
  try { localStorage.removeItem(${JSON.stringify(`office_meet_jwt_${refRoom}`)}); localStorage.removeItem(${JSON.stringify(`office_meet_joined_${refRoom}`)}); localStorage.removeItem(${JSON.stringify(`office_meet_pass_ok_${refRoom}`)}); } catch(e) {}
  try { window.stop(); } catch(e) {}
  try { document.documentElement.innerHTML = ${JSON.stringify(html)}; } catch(e) {}
})();`
        }

        if (!match) {
          res.send(renderBlocked('Meeting room does not exist', 'Check the meeting code or ask the host for a valid link.', '/', 'Back to Meet'))
          return
        }
        if (match.status === 'ended') {
          res.send(renderBlocked('This meeting has ended', 'The host or an administrator has closed this meeting room.', '/', 'Back to Meet'))
          return
        }
        if (match.status === 'pending') {
          isPendingRoom = true
          pendingBlockedHtml = buildBlockedHtml('Meeting room does not exist', 'The host has not started this meeting yet.', '/', 'Back to Meet')
        } else if (match.status === 'active' && match.passcode) {
          roomHasPasscode = true
          roomTitleForGate = match.title || 'Meeting'
        }
      }
    } catch {
      /* ignore malformed referer */
    }
  }

  const { limits } = await readBranding()
  const brandName = await readBrandName()
  const needPasscodeGate = limits.requirePasscode && roomHasPasscode
  const passcodeGateHtml = needPasscodeGate
    ? `<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(brandName)}</title><link rel="icon" type="image/svg+xml" href="/images/favicon.svg"><style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0;min-height:100%;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}body{min-height:100dvh;background:#1e40af;color:#111827;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 16px}.brand{display:flex;flex-direction:column;align-items:center;gap:12px;margin-bottom:24px;color:#fff;text-align:center}.logo{width:64px;height:64px;border-radius:16px;background:#fff;padding:6px;box-shadow:0 10px 25px rgba(0,0,0,.18);display:flex;align-items:center;justify-content:center}.logo img{width:100%;height:100%;object-fit:contain}.brand h1{margin:0;font-size:22px;font-weight:600}.card{width:min(92vw,400px);background:#fff;border-radius:18px;padding:28px 24px;box-shadow:0 20px 45px rgba(0,0,0,.22)}.card h2{margin:0 0 6px;font-size:20px;font-weight:600;color:#111827;text-align:center}.sub{margin:0 0 20px;font-size:13px;color:#6b7280;text-align:center}label{display:block;font-size:13px;font-weight:500;color:#374151;margin-bottom:6px}input{width:100%;padding:12px 14px;border:1px solid #d1d5db;border-radius:10px;font-size:18px;letter-spacing:.2em;text-align:center;color:#111827;outline:none}input:focus{border-color:#1e40af;box-shadow:0 0 0 3px rgba(30,64,175,.15)}.err{margin:8px 0 0;font-size:12px;color:#dc2626;min-height:16px;text-align:center}.btn{width:100%;margin-top:12px;padding:12px 16px;border:none;border-radius:10px;background:#1e40af;color:#fff;font-size:14px;font-weight:600;cursor:pointer}.btn:hover{background:#1e3a8a}.btn:disabled{opacity:.6;cursor:wait}.back{display:block;margin-top:14px;text-align:center;font-size:13px;color:#6b7280;text-decoration:none}.back:hover{color:#111827}</style></head><body><div class="brand"><div class="logo"><img src="/images/watermark.svg?v=office" alt=""></div><h1>${escapeHtml(brandName)}</h1></div><main class="card"><h2>Enter meeting passcode</h2><p class="sub">${escapeHtml(roomTitleForGate)}</p><form id="om-pass-form" novalidate><label for="om-pass-in">Meeting passcode</label><input id="om-pass-in" type="text" inputmode="numeric" autocomplete="one-time-code" placeholder="6-digit passcode" maxlength="32" autofocus /><p id="om-pass-err" class="err" role="alert"></p><button id="om-pass-btn" type="submit" class="btn">Continue</button></form><a class="back" href="/">Back to Meet</a></body>`
    : ''
  const lines = [
    '(function(){',
    `  try { if (typeof interfaceConfig !== "undefined") interfaceConfig.APP_NAME = ${JSON.stringify(brandName)}; document.title = ${JSON.stringify(brandName)}; } catch (e) {}`,
    '  var wasJoined = false;',
    '  var room = "";',
    '  try {',
    '    room = location.pathname.replace(/^\\/+|\\/+$/g, "").toLowerCase();',
    '    if (room) {',
    '      var params = new URLSearchParams(location.search);',
    '      var rejoinParam = params.get("_rejoin") === "1";',
    '      if (rejoinParam) {',
    '        params.delete("_rejoin");',
    '        var qs = params.toString();',
    '        history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);',
    '      }',
    '      var joinedTs = Number(localStorage.getItem("office_meet_joined_" + room) || "0");',
    '      wasJoined = rejoinParam || (joinedTs > 0 && (Date.now() - joinedTs) < 12 * 3600 * 1000);',
    '      if (rejoinParam) localStorage.setItem("office_meet_joined_" + room, String(Date.now()));',
    '      if (!wasJoined && joinedTs > 0) localStorage.removeItem("office_meet_joined_" + room);',
    '      var markJoined = function(){ try { localStorage.setItem("office_meet_joined_" + room, String(Date.now())); } catch (e) {} };',
    '      var isAloneInCall = function(){',
    '        try {',
    '          if (window.APP && APP.store && typeof APP.store.getState === "function") {',
    '            var p = APP.store.getState()["features/base/participants"];',
    '            if (p && p.remote && typeof p.remote.size === "number") return p.remote.size === 0;',
    '          }',
    '          if (window.APP && APP.conference && typeof APP.conference.getNumberOfParticipants === "function") {',
    '            return APP.conference.getNumberOfParticipants() <= 1;',
    '          }',
    '        } catch (e) {}',
    '        return false;',
    '      };',
    '      var myGuestId = "";',
    '      try {',
    '        myGuestId = sessionStorage.getItem("office_meet_guest_id_" + room) || "";',
    '        if (!myGuestId) {',
    '          myGuestId = "g_" + Math.random().toString(36).slice(2) + Date.now().toString(36);',
    '          sessionStorage.setItem("office_meet_guest_id_" + room, myGuestId);',
    '        }',
    '      } catch (e) { myGuestId = "g_" + Math.random().toString(36).slice(2); }',
    '      var isLocalMod = function(){',
    '        try {',
    '          var st = window.APP && APP.store && typeof APP.store.getState === "function" ? APP.store.getState() : null;',
    '          var conf = (st && st["features/base/conference"] && st["features/base/conference"].conference) || (window.APP && APP.conference && APP.conference._room);',
    '          if (conf && typeof conf.isModerator === "function") return Boolean(conf.isModerator());',
    '        } catch (e) {}',
    '        return false;',
    '      };',
    '      var leaveRoomOnServer = function(){',
    '        try {',
    '          var tok = localStorage.getItem("office_meet_jwt_" + room);',
    '          localStorage.removeItem("office_meet_joined_" + room);',
    '          localStorage.removeItem("office_meet_jwt_" + room);',
    '          localStorage.removeItem("office_meet_pass_ok_" + room);',
    '          fetch("/office-meet/meet-leave", {',
    '            method: "POST",',
    '            headers: { "Content-Type": "application/json" },',
    '            body: JSON.stringify({ room: room, jwt: tok || undefined, guestId: myGuestId }),',
    '            keepalive: true',
    '          }).catch(function(){});',
    '        } catch (e) {}',
    '      };',
    '      var endRoomOnServer = function(){',
    '        try {',
    '          var tok = localStorage.getItem("office_meet_jwt_" + room);',
    '          localStorage.removeItem("office_meet_joined_" + room);',
    '          localStorage.removeItem("office_meet_jwt_" + room);',
    '          if (tok) {',
    '            fetch("/office-meet/meet-end", {',
    '              method: "POST",',
    '              headers: { "Content-Type": "application/json" },',
    '              body: JSON.stringify({ room: room, jwt: tok }),',
    '              keepalive: true',
    '            }).catch(function(){});',
    '          }',
    '        } catch (e) {}',
    '      };',
    '      var showConfirmModal = function(opts){',
    '        try {',
    '          var prev = document.getElementById("om-confirm-backdrop");',
    '          if (prev) prev.remove();',
    '          var bd = document.createElement("div");',
    '          bd.id = "om-confirm-backdrop";',
    '          bd.style.cssText = "position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;font-family:system-ui,-apple-system,\\"Segoe UI\\",Roboto,sans-serif;";',
    '          var card = document.createElement("div");',
    '          card.setAttribute("role", "dialog");',
    '          card.setAttribute("aria-modal", "true");',
    '          card.style.cssText = "width:min(92vw,380px);background:#1f2937;border:1px solid #374151;border-radius:16px;padding:24px;box-shadow:0 20px 50px rgba(0,0,0,.55);color:#f9fafb;text-align:center;box-sizing:border-box;";',
    '          var h = document.createElement("h2");',
    '          h.textContent = opts.title;',
    '          h.style.cssText = "margin:0 0 8px;font-size:18px;font-weight:600;color:#f9fafb;";',
    '          var p = document.createElement("p");',
    '          p.textContent = opts.message;',
    '          p.style.cssText = "margin:0 0 22px;font-size:14px;line-height:1.5;color:#9ca3af;";',
    '          var row = document.createElement("div");',
    '          row.style.cssText = "display:flex;gap:10px;justify-content:center;";',
    '          var cancelBtn = document.createElement("button");',
    '          cancelBtn.type = "button";',
    '          cancelBtn.textContent = "Cancel";',
    '          cancelBtn.style.cssText = "flex:1;min-height:42px;padding:10px 16px;border-radius:10px;border:1px solid #4b5563;background:#374151;color:#f9fafb;font-size:14px;font-weight:500;cursor:pointer;";',
    '          var okBtn = document.createElement("button");',
    '          okBtn.type = "button";',
    '          okBtn.textContent = opts.confirmText;',
    '          var bg = opts.danger ? "#dc2626" : "#2563eb";',
    '          okBtn.style.cssText = "flex:1;min-height:42px;padding:10px 16px;border-radius:10px;border:none;background:" + bg + ";color:#ffffff;font-size:14px;font-weight:600;cursor:pointer;";',
    '          var close = function(){',
    '            document.removeEventListener("keydown", onKey);',
    '            bd.remove();',
    '          };',
    '          var onKey = function(e){ if (e.key === "Escape") close(); };',
    '          document.addEventListener("keydown", onKey);',
    '          bd.addEventListener("click", function(e){ if (e.target === bd) close(); });',
    '          cancelBtn.addEventListener("click", close);',
    '          okBtn.addEventListener("click", function(){ close(); opts.onConfirm(); });',
    '          row.appendChild(cancelBtn);',
    '          row.appendChild(okBtn);',
    '          card.appendChild(h);',
    '          card.appendChild(p);',
    '          card.appendChild(row);',
    '          bd.appendChild(card);',
    '          document.body.appendChild(bd);',
    '          okBtn.focus();',
    '        } catch (e) { opts.onConfirm(); }',
    '      };',
    '      var doHangup = function(endAll){',
    '        try {',
    '          if (window.APP && APP.conference && typeof APP.conference.hangup === "function") {',
    '            APP.conference.hangup(Boolean(endAll));',
    '          } else {',
    '            location.href = "/static/close3.html";',
    '          }',
    '        } catch (e) { location.href = "/static/close3.html"; }',
    '      };',
    '      document.addEventListener("click", function(ev){',
    '        if (ev.target && ev.target.closest && ev.target.closest("#om-confirm-backdrop")) return;',
    '        var el = ev.target && ev.target.closest ? ev.target.closest("button, [role=\\"button\\"], [role=\\"menuitem\\"], [aria-label], [data-testid=\\"prejoin.joinMeeting\\"]") : null;',
    '        if (!el) return;',
    '        var label = (el.textContent || el.getAttribute("aria-label") || "").trim();',
    '        if (/end meeting for all/i.test(label)) {',
    '          ev.preventDefault();',
    '          ev.stopImmediatePropagation();',
    '          var alone = isAloneInCall();',
    '          showConfirmModal({',
    '            title: alone ? "End meeting?" : "End meeting for all?",',
    '            message: alone ? "The meeting will be closed." : "The meeting will be closed. All participants will be removed from the room.",',
    '            confirmText: "End meeting",',
    '            danger: true,',
    '            onConfirm: function(){ endRoomOnServer(); doHangup(true); }',
    '          });',
    '          return;',
    '        }',
    '        var isLeaveClick = /^leave meeting$/i.test(label) || (!isLocalMod() && document.getElementById("videoconference_page") && !document.querySelector(".premeeting-screen,#lobby-screen,.welcome") && (/leave(\\s+the)?\\s+(call|meeting)|^leave$|hang ?up/i.test(label) || !!el.closest(".hangup-button, [aria-label*=\\"Leave\\"], [aria-label*=\\"Hangup\\"]")));',
    '        if (isLeaveClick) {',
    '          ev.preventDefault();',
    '          ev.stopImmediatePropagation();',
    '          var aloneLeave = isAloneInCall();',
    '          showConfirmModal({',
    '            title: aloneLeave ? "End meeting?" : "Leave meeting?",',
    '            message: aloneLeave ? "The meeting will be closed." : "The meeting will continue for other participants.",',
    '            confirmText: aloneLeave ? "End meeting" : "Leave meeting",',
    '            danger: aloneLeave,',
    '            onConfirm: function(){ leaveRoomOnServer(); doHangup(false); }',
    '          });',
    '          return;',
    '        }',
    '        var t = el.closest("[data-testid=\\"prejoin.joinMeeting\\"], .premeeting-screen button");',
    '        if (t && /join/i.test(label)) {',
    '          markJoined();',
    '          try {',
    '            var tok = localStorage.getItem("office_meet_jwt_" + room);',
    '            if (tok) {',
    '              fetch("/office-meet/meet-count", {',
    '                method: "POST",',
    '                headers: { "Content-Type": "application/json" },',
    '                body: JSON.stringify({ room: room, jwt: tok, guestId: myGuestId }),',
    '                keepalive: true',
    '              }).catch(function(){});',
    '            }',
    '          } catch (e) {}',
    '        }',
    '      }, true);',
    '      document.addEventListener("DOMContentLoaded", function(){',
    '        var lastHeartbeatAt = 0;',
    '        var lobbyAttempted = false;',
    `        var wantLobby = ${limits.requireApproval ? 'true' : 'false'};`,
    '        var maybeEnableLobby = function(){',
    '          if (!wantLobby || lobbyAttempted) return;',
    '          try {',
    '            if (!localStorage.getItem("office_meet_jwt_" + room)) return;',
    '            var st = window.APP && APP.store && typeof APP.store.getState === "function" ? APP.store.getState() : null;',
    '            var conf = (st && st["features/base/conference"] && st["features/base/conference"].conference) || (window.APP && APP.conference && APP.conference._room);',
    '            if (!conf || typeof conf.enableLobby !== "function") return;',
    '            if (typeof conf.isJoined === "function" && !conf.isJoined()) return;',
    '            if (typeof conf.isModerator === "function" && !conf.isModerator()) return;',
    '            lobbyAttempted = true;',
    '            if (!(st && st["features/lobby"] && st["features/lobby"].lobbyEnabled)) {',
    '              conf.enableLobby();',
    '            }',
    '          } catch (e) {}',
    '        };',
    '        var guestTokenFetched = false;',
    '        var maybeFetchGuestToken = function(){',
    '          if (guestTokenFetched) return;',
    '          try {',
    '            if (localStorage.getItem("office_meet_jwt_" + room)) { guestTokenFetched = true; return; }',
    '            var st = window.APP && APP.store && typeof APP.store.getState === "function" ? APP.store.getState() : null;',
    '            var conf = (st && st["features/base/conference"] && st["features/base/conference"].conference) || (window.APP && APP.conference && APP.conference._room);',
    '            if (!conf || (typeof conf.isJoined === "function" && !conf.isJoined())) return;',
    '            var p = st && st["features/base/participants"];',
    '            var myName = (p && p.local && p.local.name) || (st && st["features/base/settings"] && st["features/base/settings"].displayName) || "";',
    '            if (!myName) return;',
    '            fetch("/office-meet/meet-guest-token", {',
    '              method: "POST",',
    '              headers: { "Content-Type": "application/json" },',
    '              body: JSON.stringify({ room: room, name: myName })',
    '            }).then(function(r){ return r.ok ? r.json() : null; }).then(function(d){',
    '              if (d && d.jwt) {',
    '                guestTokenFetched = true;',
    '                try { localStorage.setItem("office_meet_jwt_" + room, d.jwt); } catch (e) {}',
    '              }',
    '            }).catch(function(){});',
    '          } catch (e) {}',
    '        };',
    '        var reportCount = function(force){',
    '          try {',
    '            if (document.querySelector(".premeeting-screen,#lobby-screen,.welcome") || !document.getElementById("videoconference_page")) return;',
    '            maybeEnableLobby();',
    '            maybeFetchGuestToken();',
    '            var nowTs = Date.now();',
    '            if (!force && nowTs - lastHeartbeatAt < 2500) return;',
    '            lastHeartbeatAt = nowTs;',
    '            var tok = localStorage.getItem("office_meet_jwt_" + room) || undefined;',
    '            var remoteNames = [];',
    '            var myName = "";',
    '            if (window.APP && APP.store && typeof APP.store.getState === "function") {',
    '              var st = APP.store.getState();',
    '              var p = st && st["features/base/participants"];',
    '              myName = (p && p.local && p.local.name) || (st && st["features/base/settings"] && st["features/base/settings"].displayName) || "";',
    '              if (p && p.remote && typeof p.remote.forEach === "function") {',
    '                p.remote.forEach(function(rp){ if (rp && rp.name) remoteNames.push(rp.name); });',
    '              }',
    '            }',
    '            fetch("/office-meet/meet-count", {',
    '              method: "POST",',
    '              headers: { "Content-Type": "application/json" },',
    '              body: JSON.stringify({',
    '                room: room,',
    '                jwt: tok,',
    '                guestId: myGuestId,',
    '                guestName: myName || undefined,',
    '                isLocalModerator: isLocalMod(),',
    '                remoteNames: remoteNames',
    '              }),',
    '              keepalive: true',
    '            }).then(function(r){ return r.ok ? r.json() : null; }).then(function(d){',
    '              if (d && typeof d.passcode !== "undefined") {',
    '                window.__OM_ROOM_INFO = { room: room, passcode: d.passcode };',
    '              }',
    '              if (!d || !d.action) return;',
    '              try {',
    '                if (d.action === "promote" && d.jwt) {',
    '                  localStorage.setItem("office_meet_jwt_" + room, d.jwt);',
    '                  localStorage.setItem("office_meet_joined_" + room, String(Date.now()));',
    '                  location.href = location.pathname + "?jwt=" + encodeURIComponent(d.jwt) + "&_rejoin=1";',
    '                  return;',
    '                }',
    '                localStorage.removeItem("office_meet_joined_" + room);',
    '                localStorage.removeItem("office_meet_jwt_" + room);',
    '                if (window.APP && APP.conference && typeof APP.conference.hangup === "function") {',
    '                  APP.conference.hangup(false);',
    '                } else {',
    '                  location.href = d.action === "end" ? "/" : "/static/close3.html";',
    '                }',
    '              } catch (e) {}',
    '            }).catch(function(){});',
    '          } catch (e) {}',
    '        };',
    '        var hideEndIfAlone = function(){',
    '          try {',
    '            if (!isAloneInCall()) return;',
    '            document.querySelectorAll("button, [role=\\"button\\"], [role=\\"menuitem\\"]").forEach(function(el){',
    '              var txt = (el.textContent || el.getAttribute("aria-label") || "").trim();',
    '              if (/^end meeting for all$/i.test(txt)) el.style.display = "none";',
    '            });',
    '          } catch (e) {}',
    '        };',
    '        var check = function(){',
    '          if (!document.querySelector(".premeeting-screen,#lobby-screen,.welcome") && document.getElementById("videoconference_page")) {',
    '            markJoined();',
    '            reportCount(false);',
    '            hideEndIfAlone();',
    '          }',
    '        };',
    '        var stripJwtFromUrl = function(){',
    '          try {',
    '            var cur = new URLSearchParams(location.search);',
    '            if (!cur.has("jwt")) return true;',
    '            var st = window.APP && APP.store && typeof APP.store.getState === "function" ? APP.store.getState() : null;',
    '            var hasJwt = Boolean(st && st["features/base/jwt"] && st["features/base/jwt"].jwt);',
    '            if (hasJwt || document.querySelector(".premeeting-screen,#lobby-screen,#videoconference_page")) {',
    '              cur.delete("jwt");',
    '              var q = cur.toString();',
    '              history.replaceState(null, "", location.pathname + (q ? "?" + q : "") + location.hash);',
    '              return true;',
    '            }',
    '          } catch (e) {}',
    '          return false;',
    '        };',
    '        var stripTries = 0;',
    '        var stripTimer = setInterval(function(){',
    '          if (stripJwtFromUrl() || ++stripTries > 120) clearInterval(stripTimer);',
    '        }, 50);',
    '        check();',
    '        setInterval(function(){ reportCount(true); }, 3000);',
    '        if (document.body) new MutationObserver(check).observe(document.body, { childList: true, subtree: true });',
    '      });',
    '      var key = "office_meet_jwt_" + room;',
    '      var jwt = params.get("jwt");',
    '      var hasValidJwt = false;',
    '      if (jwt) {',
    '        localStorage.setItem(key, jwt);',
    '        hasValidJwt = true;',
    '      } else {',
    '        var saved = localStorage.getItem(key);',
    '        if (saved) {',
    '          var part = saved.split(".")[1] || "";',
    '          var pad = part.length % 4 ? "=".repeat(4 - (part.length % 4)) : "";',
    '          var payload = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/") + pad));',
    '          if (!payload.exp || payload.exp * 1000 > Date.now() + 10000) {',
    '            params.set("jwt", saved);',
    '            history.replaceState(null, "", location.pathname + "?" + params.toString() + location.hash);',
    '            hasValidJwt = true;',
    '          } else {',
    '            localStorage.removeItem(key);',
    '          }',
    '        }',
    '      }',
    ...(isPendingRoom
      ? [
          '      if (!hasValidJwt) {',
          '        try { window.stop(); } catch (e) {}',
          `        try { document.documentElement.innerHTML = ${JSON.stringify(pendingBlockedHtml)}; } catch (e) {}`,
          '        return;',
          '      }',
        ]
      : []),
    ...(needPasscodeGate
      ? [
          '      var passOkTs = Number(localStorage.getItem("office_meet_pass_ok_" + room) || "0");',
          '      var passOk = hasValidJwt || (passOkTs > 0 && (Date.now() - passOkTs) < 12 * 3600 * 1000);',
          '      if (!passOk) {',
          '        try { window.stop(); } catch (e) {}',
          `        try { document.documentElement.innerHTML = ${JSON.stringify(passcodeGateHtml)}; } catch (e) {}`,
          '        var pf = document.getElementById("om-pass-form");',
          '        var pi = document.getElementById("om-pass-in");',
          '        var pe = document.getElementById("om-pass-err");',
          '        var pb = document.getElementById("om-pass-btn");',
          '        if (pf && pi && pe && pb) {',
          '          pf.addEventListener("submit", function(ev){',
          '            ev.preventDefault();',
          '            var code = (pi.value || "").trim();',
          '            if (!code) { pe.textContent = "Please enter the meeting passcode."; pi.focus(); return; }',
          '            pe.textContent = ""; pb.disabled = true; pb.textContent = "Checking…";',
          '            fetch("/office-meet/meet-verify-passcode", {',
          '              method: "POST",',
          '              headers: { "Content-Type": "application/json" },',
          '              body: JSON.stringify({ room: room, passcode: code })',
          '            }).then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); }).then(function(res){',
          '              if (res.ok && res.d && res.d.ok) {',
          '                try { localStorage.setItem("office_meet_pass_ok_" + room, String(Date.now())); } catch (e) {}',
          '                location.reload();',
          '              } else {',
          '                pe.textContent = (res.d && res.d.error) || "Incorrect passcode. Please try again.";',
          '                pb.disabled = false; pb.textContent = "Continue";',
          '                pi.select(); pi.focus();',
          '              }',
          '            }).catch(function(){',
          '              pe.textContent = "Could not verify passcode. Please try again.";',
          '              pb.disabled = false; pb.textContent = "Continue";',
          '            });',
          '          });',
          '        }',
          '        return;',
          '      }',
        ]
      : []),
    '    }',
    '  } catch (e) {}',
    '  if (typeof config === "undefined") return;',
    '  config.disableThirdPartyRequests = true;',
    '  config.enableIceRestart = true;',
    '  config.securityUi = Object.assign({}, config.securityUi, { disableLobbyPassword: true });',
    '  config.mainToolbarButtons = [',
    '    ["microphone", "camera", "desktop", "chat", "raisehand", "participants-pane", "tileview", "fullscreen"],',
    '    ["microphone", "camera", "desktop", "chat", "raisehand", "participants-pane", "tileview", "fullscreen"],',
    '    ["microphone", "camera", "desktop", "chat", "raisehand", "participants-pane", "fullscreen"],',
    '    ["microphone", "camera", "chat", "raisehand", "participants-pane", "fullscreen"],',
    '    ["microphone", "camera", "chat", "fullscreen"]',
    '  ];',
    `  config.channelLastN = ${limits.limitVideoStreams ? limits.channelLastN : -1};`,
    limits.autoMuteAudio ? `  config.startAudioMuted = ${limits.startAudioMuted};` : '  delete config.startAudioMuted;',
    limits.autoMuteVideo ? `  config.startVideoMuted = ${limits.startVideoMuted};` : '  delete config.startVideoMuted;',
    `  config.resolution = ${limits.resolution};`,
    `  config.constraints = { video: { height: { ideal: ${limits.resolution}, max: ${limits.resolution}, min: 180 } } };`,
    `  config.disableSimulcast = ${!limits.enableSimulcast};`,
    `  var prejoinOn = wasJoined ? false : ${limits.enablePrejoin};`,
    '  config.prejoinConfig = Object.assign({}, config.prejoinConfig, { enabled: prejoinOn });',
    '  config.prejoinPageEnabled = prejoinOn;',
    `  if (${limits.requireApproval ? 'true' : 'false'}) { config.lobby = Object.assign({}, config.lobby, { autoKnock: true, enableChat: true }); }`,
    '})();',
  ]
  res.send(lines.join('\n'))
})

// Tiny client script injected into Jitsi Meet pages by Nginx to hide Jitsi's default watermark, render the Super Admin's live watermark (in-call only), and sync brand name on close page
publicMeet.get('/meet-watermark.js', async (_req, res) => {
  const [brandName, { limits }] = await Promise.all([readBrandName(), readBranding()])
  const retryMs = limits.retryDelaySec * 1000
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.send(`(function(){
  var brand=${JSON.stringify(brandName)};
  var retryMs=${retryMs};
  try{
    if(/close/i.test(location.pathname)){
      document.title=brand;
      var renderClose=function(){
        var esc=function(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');};
        var b=esc(brand);
        document.documentElement.innerHTML='<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+b+'</title><link rel="icon" type="image/svg+xml" href="/images/favicon.svg"><style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0;min-height:100%;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}body{min-height:100dvh;background:#1e40af;color:#111827;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 16px}.brand{display:flex;flex-direction:column;align-items:center;gap:12px;margin-bottom:24px;color:#fff;text-align:center}.logo{width:64px;height:64px;border-radius:16px;background:#fff;padding:6px;box-shadow:0 10px 25px rgba(0,0,0,.18);display:flex;align-items:center;justify-content:center}.logo img{width:100%;height:100%;object-fit:contain}.brand h1{margin:0;font-size:22px;font-weight:600}.card{width:min(92vw,400px);background:#fff;border-radius:18px;padding:32px 24px;box-shadow:0 20px 45px rgba(0,0,0,.22);text-align:center}.card h2{margin:0 0 8px;font-size:21px;font-weight:600;color:#111827}.card p{margin:0 0 22px;font-size:14px;color:#6b7280;line-height:1.5}.btn{display:inline-flex;align-items:center;justify-content:center;width:100%;padding:12px 16px;border-radius:10px;background:#1e40af;color:#fff;text-decoration:none;font-size:14px;font-weight:600}.btn:hover{background:#1e3a8a}</style></head><body><div class="brand"><div class="logo"><img src="/images/watermark.svg?v=office" alt=""></div><h1>'+b+'</h1></div><main class="card"><h2>You left the meeting</h2><p>Thank you for using '+b+'.</p><a class="btn" href="/">Back to Meet</a></main></body>';
      };
      renderClose();
      return;
    }
  }catch(e){}
  var st=document.createElement('style');
  st.textContent='.watermark,.leftwatermark,.rightwatermark,.poweredby,a[href*="jitsi.org"],div[style*="watermark.svg"],img[src*="watermark.svg"]:not([data-office-wm]),body:has(.premeeting-screen,#lobby-screen,.welcome) img[data-office-wm]{display:none!important;}#overlay:has(#reload_overlay_title){background:#111827!important;position:fixed!important;inset:0!important;width:100vw!important;height:100dvh!important;}#overlay:has(#reload_overlay_title) .inlay{position:fixed!important;top:50%!important;left:50%!important;transform:translate(-50%,-50%)!important;margin:0!important;width:min(90vw,360px)!important;max-width:360px!important;background:#1f2937!important;border:1px solid #374151!important;border-radius:16px!important;padding:32px 24px!important;box-shadow:0 20px 45px rgba(0,0,0,.45)!important;color:#f9fafb!important;text-align:center!important;box-sizing:border-box!important;}#overlay:has(#reload_overlay_title) .inlay > :not(.om-reconnect-spinner):not(#reload_overlay_title):not(#reload_overlay_text){display:none!important;}#reload_overlay_title{display:block!important;font-size:18px!important;font-weight:600!important;margin:0 0 8px!important;color:#f9fafb!important;}#reload_overlay_text{display:block!important;margin:0!important;color:#9ca3af!important;font-size:14px!important;}@keyframes omSpin{to{transform:rotate(360deg)}}.om-reconnect-spinner{width:34px;height:34px;margin:0 auto 14px;border:3px solid rgba(255,255,255,.18);border-top-color:#3b82f6;border-radius:50%;animation:omSpin .8s linear infinite;}#om-room-popover{position:fixed;z-index:9999;width:min(92vw,300px);background:#1f2937;border:1px solid #374151;border-radius:12px;padding:14px;box-shadow:0 16px 40px rgba(0,0,0,.55);color:#f9fafb;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-sizing:border-box;}#om-room-popover .om-pop-title{font-size:13px;font-weight:600;color:#9ca3af;margin:0 0 10px;}.om-copy-row{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:9px 11px;border-radius:8px;background:#111827;border:1px solid #374151;color:#f9fafb;cursor:pointer;text-align:left;transition:background .15s,border-color .15s;box-sizing:border-box;font-family:inherit;}.om-copy-row:hover{background:#273449;border-color:#4b5563;}.om-copy-row+.om-copy-row{margin-top:8px;}.om-copy-meta{min-width:0;flex:1;}.om-copy-lbl{display:block;font-size:11px;color:#9ca3af;line-height:1.2;margin-bottom:2px;}.om-copy-val{display:block;font-size:14px;font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#f9fafb;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}.om-copy-ic{flex-shrink:0;display:inline-flex;align-items:center;gap:4px;font-size:11px;color:#9ca3af;}.om-copy-row.om-copied .om-copy-ic{color:#34d399;}#om-sec-passcode{margin:16px 0;padding-top:16px;border-top:1px solid rgba(255,255,255,.15);}#om-sec-passcode .om-sec-hdr{font-size:14px;font-weight:600;color:#fff;margin:0 0 8px;}';
  document.head.appendChild(st);
  var COPY_SVG='<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  var CHECK_SVG='<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
  var copyText=function(val,row){
    try{
      if(navigator.clipboard&&navigator.clipboard.writeText){
        navigator.clipboard.writeText(val).catch(function(){});
      }else{
        var ta=document.createElement('textarea');ta.value=val;ta.style.position='fixed';ta.style.opacity='0';
        document.body.appendChild(ta);ta.select();document.execCommand('copy');document.body.removeChild(ta);
      }
      if(row){
        row.classList.add('om-copied');
        var ic=row.querySelector('.om-copy-ic');
        if(ic)ic.innerHTML=CHECK_SVG+'<span>Copied</span>';
        clearTimeout(row._omT);
        row._omT=setTimeout(function(){
          row.classList.remove('om-copied');
          if(ic)ic.innerHTML=COPY_SVG;
        },1500);
      }
    }catch(e){}
  };
  var makeCopyRow=function(lbl,val){
    var b=document.createElement('button');
    b.type='button';b.className='om-copy-row';
    b.title='Click to copy';
    b.innerHTML='<span class="om-copy-meta"><span class="om-copy-lbl"></span><span class="om-copy-val"></span></span><span class="om-copy-ic">'+COPY_SVG+'</span>';
    b.querySelector('.om-copy-lbl').textContent=lbl;
    b.querySelector('.om-copy-val').textContent=val;
    b.addEventListener('click',function(ev){ev.stopPropagation();copyText(val,b);});
    return b;
  };
  var closePopover=function(){
    var ex=document.getElementById('om-room-popover');
    if(ex)ex.remove();
  };
  var togglePopover=function(anchor){
    var ex=document.getElementById('om-room-popover');
    if(ex){ex.remove();return;}
    var info=window.__OM_ROOM_INFO||{room:room,passcode:null};
    var rid=info.room||room;
    if(!rid)return;
    var pop=document.createElement('div');
    pop.id='om-room-popover';
    var h=document.createElement('div');
    h.className='om-pop-title';
    h.textContent='Meeting Info';
    pop.appendChild(h);
    pop.appendChild(makeCopyRow('Room ID',rid));
    if(info.passcode){
      pop.appendChild(makeCopyRow('Passcode',info.passcode));
    }
    document.body.appendChild(pop);
    var rect=anchor.getBoundingClientRect();
    var pw=pop.offsetWidth||280;
    var left=Math.max(12,Math.min(window.innerWidth-pw-12,rect.left+(rect.width-pw)/2));
    var top=Math.min(window.innerHeight-180,rect.bottom+8);
    pop.style.left=left+'px';
    pop.style.top=top+'px';
  };
  document.addEventListener('click',function(ev){
    var pop=document.getElementById('om-room-popover');
    if(!pop)return;
    if(pop.contains(ev.target))return;
    if(ev.target&&ev.target.closest&&ev.target.closest('[data-om-subject]'))return;
    closePopover();
  });
  document.addEventListener('keydown',function(ev){if(ev.key==='Escape')closePopover();});
  var roomNorm=(location.pathname.replace(/^\\/+|\\/+$/g,'').toLowerCase()).replace(/[^a-z0-9]/g,'');
  var bindSubjectAndSecurity=function(){
    if(roomNorm&&document.getElementById('videoconference_page')&&!document.querySelector('.premeeting-screen,#lobby-screen,.welcome')){
      if(!document.querySelector('[data-om-subject]')){
        var candidates=document.querySelectorAll('[class*="subjectText"],[class*="subject-text"],[class*="subjectInfo"],[class*="subject-info"],.subject,span,div');
        for(var i=0;i<candidates.length;i++){
          var el=candidates[i];
          if(el.children.length>0)continue;
          var txt=(el.textContent||'').trim();
          if(!txt||txt.length>60)continue;
          if(txt.toLowerCase().replace(/[^a-z0-9]/g,'')===roomNorm){
            var r=el.getBoundingClientRect();
            if(r.width>0&&r.top>=0&&r.top<100){
              var target=el.parentElement&&el.parentElement.getBoundingClientRect().height<56?el.parentElement:el;
              target.setAttribute('data-om-subject','1');
              target.style.cursor='pointer';
              target.title='Click to view Room ID & Passcode';
              target.addEventListener('click',function(ev){ev.stopPropagation();togglePopover(target);});
              break;
            }
          }
        }
      }
    }
    var info=window.__OM_ROOM_INFO;
    if(info&&info.passcode){
      var headings=document.querySelectorAll('h1,h2,h3,div,span');
      for(var j=0;j<headings.length;j++){
        var hd=headings[j];
        if(hd.children.length>0)continue;
        if((hd.textContent||'').trim()==='Security Options'){
          var dlg=hd.closest('[role="dialog"],[class*="dialog"],[class*="modal"]')||(hd.parentElement&&hd.parentElement.parentElement);
          if(dlg&&!dlg.querySelector('#om-sec-passcode')){
            var box=document.createElement('div');
            box.id='om-sec-passcode';
            var sh=document.createElement('div');
            sh.className='om-sec-hdr';
            sh.textContent='Meeting Passcode';
            box.appendChild(sh);
            box.appendChild(makeCopyRow('Passcode',info.passcode));
            var hr=dlg.querySelector('hr');
            if(hr&&hr.parentNode){
              hr.parentNode.insertBefore(box,hr);
            }else{
              var bodyEl=dlg.querySelector('[class*="content"],[class*="body"]')||dlg;
              bodyEl.appendChild(box);
            }
          }
          break;
        }
      }
    }
  };
  var retryTimer=null;
  var patchUi=function(){
    var title=document.getElementById('reload_overlay_title');
    if(title){
      if(!retryTimer){
        retryTimer=setTimeout(function(){location.reload();},retryMs);
      }
      var inlay=title.closest('.inlay')||title.parentElement;
      if(inlay&&!inlay.querySelector('.om-reconnect-spinner')){
        var sp=document.createElement('div');sp.className='om-reconnect-spinner';
        inlay.insertBefore(sp,inlay.firstChild);
      }
      if(title.textContent!=='Reconnecting to meeting\\u2026'){
        title.textContent='Reconnecting to meeting\\u2026';
      }
      var txt=document.getElementById('reload_overlay_text');
      if(txt&&txt.textContent!=='Please wait while we restore your connection.'){
        txt.textContent='Please wait while we restore your connection.';
      }
    }else if(retryTimer){
      clearTimeout(retryTimer);
      retryTimer=null;
    }
    document.querySelectorAll('button,a,span,div,[role="button"]').forEach(function(el){
      if(el.children.length>0)return;
      var t=(el.textContent||'').trim();
      if(t==='Admit')el.textContent='Accept';
      else if(t==='Admit all')el.textContent='Accept all';
    });
    bindSubjectAndSecurity();
  };
  patchUi();
  new MutationObserver(patchUi).observe(document.documentElement,{childList:true,subtree:true,characterData:true});
  var room=location.pathname.replace(/^\\/+|\\/+$/g,'').toLowerCase();
  var wmImg=null;
  function sync(){
    var pre=document.querySelector('.premeeting-screen,#lobby-screen,.welcome');
    var conf=document.getElementById('videoconference_page');
    var inCall=Boolean(!pre&&conf);
    if(wmImg)wmImg.style.display=inCall?'block':'none';
    if(room){
      try{
        if(inCall)localStorage.setItem('office_meet_joined_'+room,String(Date.now()));
      }catch(e){}
    }
  }
  sync();
  new MutationObserver(sync).observe(document.body,{childList:true,subtree:true});
  fetch('/office-meet/meet-branding',{cache:'no-store'}).then(function(r){return r.ok?r.json():null}).then(function(b){
    if(!b||!b.enabled)return;
    var img=document.createElement('img');
    img.alt='';
    img.setAttribute('data-office-wm','1');
    img.src=b.hasCustomImage?'/office-meet/meet-watermark?v='+encodeURIComponent(b.updatedAt||''):'/images/watermark.svg?v=office';
    var s=img.style;
    s.position='fixed';s.pointerEvents='none';s.userSelect='none';s.zIndex='250';s.display='none';
    s.opacity=String(b.opacity||0.35);s.width=(b.sizePx||64)+'px';s.height='auto';s.objectFit='contain';
    var p=b.position||'top-left';
    if(p.indexOf('top')===0)s.top='16px';else s.bottom='88px';
    if(p.indexOf('left')!==-1)s.left='16px';else s.right='16px';
    document.body.appendChild(img);
    wmImg=img;
    sync();
  }).catch(function(){});
})();`)
})

export const adminMeet = Router()

// Any signed-in staff member: list my created/joined meeting rooms (?scope=all for Super Admin)
adminMeet.get('/rooms', async (req, res) => {
  const user = res.locals.admin as Admin
  const scope = req.query.scope === 'all' ? 'all' : 'mine'
  if (scope === 'all' && !user.roles.includes(ROLES.superAdmin)) {
    return res.status(403).json({ error: 'Super Admin access is required to view all company meetings.' })
  }
  const rooms = await readRooms()
  const active = rooms.filter((r) => r.status === 'active')
  const filtered =
    scope === 'all'
      ? active
      : active.filter((r) => isRoomMember(user, r) && !r.hiddenFor.includes(user.id))
  filtered.sort((a, b) => Date.parse(b.lastJoinedAt) - Date.parse(a.lastJoinedAt))
  res.json({ rooms: filtered.map((r) => toPublicRoom(r, user)) })
})

// Any signed-in staff member: reserve a new meeting room (stays pending until host clicks "Join meeting" in Jitsi)
adminMeet.post('/rooms', async (req, res) => {
  const user = res.locals.admin as Admin
  const parsed = CreateRoomBody.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid meeting details' })

  return withRoomsLock(async () => {
    const rooms = await readRooms()
    const slug = parsed.data.room ? normalizeRoom(parsed.data.room) : generateRoomSlug()
    if (rooms.some((r) => r.room === slug)) {
      return res.status(409).json({ error: 'A meeting with that room code already exists.' })
    }

    const nowIso = new Date().toISOString()
    const displayName = user.name || user.email.split('@')[0]
    const room: StoredMeetRoom = {
      room: slug,
      title: parsed.data.title || 'Quick meeting',
      passcode: generatePasscode(),
      creatorId: user.id,
      creatorEmail: user.email,
      creatorName: displayName,
      status: 'pending',
      createdAt: nowIso,
      lastJoinedAt: nowIso,
      endedAt: null,
      endedBy: null,
      participants: [],
      guests: [],
      everJoinedIds: [],
      liveCount: 0,
      hiddenFor: [],
    }
    rooms.unshift(room)
    await writeRooms(rooms)
    return res.status(201).json({ room: toPublicRoom(room, user) })
  })
})

// Any signed-in staff member: record joining an existing active room by code/link
adminMeet.post('/rooms/:room/join', async (req, res) => {
  const user = res.locals.admin as Admin
  const rawSlug = String(req.params.room || '')
  if (!ROOM_RE.test(rawSlug)) return res.status(400).json({ error: 'Invalid meeting room code' })
  const slug = normalizeRoom(rawSlug)

  return withRoomsLock(async () => {
    const rooms = await readRooms()
    const nowIso = new Date().toISOString()
    const room = rooms.find((r) => r.room === slug)
    if (!room || room.status === 'pending') {
      return res.status(404).json({ error: 'Meeting room does not exist.' })
    }
    if (room.status === 'ended') {
      return res.status(410).json({ error: 'This meeting has ended.' })
    }
    const isSuperAdmin = user.roles.includes(ROLES.superAdmin)
    const isMod = isRoomCreator(user, room) || isSuperAdmin || Boolean(room.participants.find((p) => isSameUser(user, p.id, p.email))?.isModerator)
    recordParticipant(room, user, nowIso, isMod)
    reconcileRoom(room, Date.now())
    await writeRooms(rooms)
    return res.json({ room: toPublicRoom(room, user) })
  })
})

// Creator, active moderator, or Super Admin: end a meeting room (blocks future joins & host tokens)
adminMeet.post('/rooms/:room/end', async (req, res) => {
  const user = res.locals.admin as Admin
  const slug = normalizeRoom(String(req.params.room || ''))
  return withRoomsLock(async () => {
    const rooms = await readRooms()
    const room = rooms.find((r) => r.room === slug)
    if (!room) return res.status(404).json({ error: 'Meeting not found' })

    const isSuperAdmin = user.roles.includes(ROLES.superAdmin)
    const isCurrentMod = Boolean(room.participants.find((p) => isSameUser(user, p.id, p.email))?.isModerator)
    if (!isRoomCreator(user, room) && !isSuperAdmin && !isCurrentMod) {
      return res.status(403).json({ error: 'Only a meeting moderator or a Super Admin can end this meeting.' })
    }

    if (room.status !== 'ended') {
      room.status = 'ended'
      room.endedAt = new Date().toISOString()
      room.endedBy = user.email
      await writeRooms(rooms)
      await audit(user, 'meet.room.end', room.room, 'ok', `Ended meeting "${room.title}"`)
    }
    return res.json({ room: toPublicRoom(room, user) })
  })
})

// Any user who joined the room (host, Super Admin, or staff): leave the room immediately.
// Matches the >60s rules: auto-ends if 0 people remain, promotes next staff if 0 mods remain, keeps guests in call otherwise.
adminMeet.post('/rooms/:room/leave', async (req, res) => {
  const user = res.locals.admin as Admin
  const slug = normalizeRoom(String(req.params.room || ''))
  return withRoomsLock(async () => {
    const rooms = await readRooms()
    const room = rooms.find((r) => r.room === slug)
    if (!room) return res.status(404).json({ error: 'Meeting not found' })

    room.participants = room.participants.filter((p) => !isSameUser(user, p.id, p.email))
    if (!room.hiddenFor.includes(user.id)) room.hiddenFor.push(user.id)
    if (user.id) {
      room.leaveRequestedAt = room.leaveRequestedAt ?? {}
      room.leaveRequestedAt[user.id] = Date.now()
    }

    const wasEnded = room.status === 'ended'
    reconcileRoom(room, Date.now())
    const ended = !wasEnded && room.status === 'ended'
    if (ended) {
      room.endedBy = user.email
      await audit(user, 'meet.room.end', room.room, 'ok', `Ended meeting "${room.title}" (last participant left)`)
    }
    await writeRooms(rooms)
    return res.json({ ok: true, ended })
  })
})

// Creator or Super Admin: permanently delete room from list; Participant: hide from own list
adminMeet.delete('/rooms/:room', async (req, res) => {
  const user = res.locals.admin as Admin
  const slug = normalizeRoom(String(req.params.room || ''))
  return withRoomsLock(async () => {
    const rooms = await readRooms()
    const idx = rooms.findIndex((r) => r.room === slug)
    if (idx === -1) return res.status(404).json({ error: 'Meeting not found' })

    const room = rooms[idx]
    const isSuperAdmin = user.roles.includes(ROLES.superAdmin)
    if (isRoomCreator(user, room) || isSuperAdmin) {
      rooms.splice(idx, 1)
      await writeRooms(rooms)
      await audit(user, 'meet.room.delete', room.room, 'ok', `Removed meeting "${room.title}"`)
      return res.json({ ok: true, mode: 'deleted' })
    }
    if (isRoomMember(user, room)) {
      if (!room.hiddenFor.includes(user.id)) {
        room.hiddenFor.push(user.id)
        await writeRooms(rooms)
      }
      return res.json({ ok: true, mode: 'hidden' })
    }
    return res.status(403).json({ error: 'You do not have permission to remove this meeting.' })
  })
})

// Any signed-in staff member: get an 8-hour Jitsi JWT (Creator / Super Admin / promoted co-host -> moderator; other staff -> member with Waiting Room bypass)
adminMeet.post('/token', async (req, res) => {
  const user = res.locals.admin as Admin
  const parsed = TokenBody.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room' })

  const slug = normalizeRoom(parsed.data.room)
  return withRoomsLock(async () => {
    const rooms = await readRooms()
    const nowIso = new Date().toISOString()
    let room = rooms.find((r) => r.room === slug)
    if (room?.status === 'ended') {
      return res.status(410).json({ error: 'This meeting has ended.' })
    }

    const isSuperAdmin = user.roles.includes(ROLES.superAdmin)
    let isModerator = false

    if (room && room.status === 'active') {
      const existing = room.participants.find((p) => isSameUser(user, p.id, p.email))
      isModerator = isRoomCreator(user, room) || isSuperAdmin || Boolean(existing?.isModerator)
      recordParticipant(room, user, nowIso, isModerator)
      reconcileRoom(room, Date.now())
      await writeRooms(rooms)
    } else if (room && room.status === 'pending') {
      isModerator = isRoomCreator(user, room) || isSuperAdmin
    } else if (!room) {
      const displayName = user.name || user.email.split('@')[0]
      isModerator = true
      room = {
        room: slug,
        title: parsed.data.title || 'Meeting',
        passcode: generatePasscode(),
        creatorId: user.id,
        creatorEmail: user.email,
        creatorName: displayName,
        status: 'pending',
        createdAt: nowIso,
        lastJoinedAt: nowIso,
        endedAt: null,
        endedBy: null,
        participants: [],
        guests: [],
        everJoinedIds: [],
        liveCount: 0,
        hiddenFor: [],
      }
      rooms.unshift(room)
      await writeRooms(rooms)
    }

    const displayName = user.name || user.email.split('@')[0]
    if (!cfg.jitsiJwtSecret) {
      return res.json({ jwt: null, name: displayName, email: user.email })
    }

    const jwt = await signStaffJitsiJwt({ id: user.id, name: displayName, email: user.email }, slug, isModerator)
    return res.json({ jwt, name: displayName, email: user.email })
  })
})

// Super Admin: update watermark & meeting limits/switches
adminMeet.put('/branding', requireRole(ROLES.superAdmin), async (req, res) => {
  const admin = res.locals.admin as Admin
  const parsed = BrandingBody.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Meet settings' })
  const prev = await readBranding()
  const next: StoredBranding = {
    ...prev,
    enabled: parsed.data.enabled,
    opacity: parsed.data.opacity,
    position: parsed.data.position,
    sizePx: parsed.data.sizePx,
    limits: parsed.data.limits ? mergeLimits(parsed.data.limits) : prev.limits,
    updatedAt: new Date().toISOString(),
  }
  await writeBranding(next)
  const l = next.limits
  await audit(
    admin,
    'meet.branding.update',
    'Meet settings',
    'ok',
    `Watermark ${next.enabled ? 'on' : 'off'}; approval ${l.requireApproval ? 'on' : 'off'}; passcode ${l.requirePasscode ? 'on' : 'off'}; max cams ${l.limitVideoStreams ? l.channelLastN : 'unlimited'}; auto-mute mic ${l.autoMuteAudio ? `@${l.startAudioMuted}` : 'off'}; auto-mute cam ${l.autoMuteVideo ? `@${l.startVideoMuted}` : 'off'}; ${l.resolution}p; retry ${l.retryDelaySec}s; timeout ${l.reconnectTimeoutSec}s`,
  )
  res.json(toPublic(next))
})

// Super Admin: upload custom watermark image (PNG, JPEG, or WebP, max 512 KB)
adminMeet.put('/branding/image', requireRole(ROLES.superAdmin), express.raw({ type: '*/*', limit: '512kb' }), async (req, res) => {
  const admin = res.locals.admin as Admin
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  const mime = detectImageMime(buf)
  if (!mime) return res.status(400).json({ error: 'Upload a PNG, JPEG, or WebP image (max 512 KB).' })
  const tmp = `${imagePath()}.tmp`
  await writeFile(tmp, buf)
  await rename(tmp, imagePath())
  const prev = await readBranding()
  const next: StoredBranding = { ...prev, hasCustomImage: true, imageMime: mime, updatedAt: new Date().toISOString() }
  await writeBranding(next)
  await audit(admin, 'meet.branding.image', 'Meet settings', 'ok', `Uploaded custom watermark (${mime}, ${Math.round(buf.length / 1024)} KB)`)
  res.json(toPublic(next))
})

// Super Admin: delete custom watermark image (reverts to default app logo)
adminMeet.delete('/branding/image', requireRole(ROLES.superAdmin), async (_req, res) => {
  const admin = res.locals.admin as Admin
  await rm(imagePath(), { force: true }).catch(() => {})
  const prev = await readBranding()
  const next: StoredBranding = { ...prev, hasCustomImage: false, imageMime: null, updatedAt: new Date().toISOString() }
  await writeBranding(next)
  await audit(admin, 'meet.branding.image', 'Meet settings', 'ok', 'Reverted watermark to default app logo')
  res.json(toPublic(next))
})
