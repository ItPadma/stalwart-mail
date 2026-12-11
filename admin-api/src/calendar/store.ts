import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { cfg } from '../config.js'
import { kc } from '../keycloak.js'

// Calendar settings kept by admin-api (in the same /data folder as lists.json and the audit log):
//   holidays.json        national holidays + cuti bersama per year (Admin › Holidays)
//   team-calendars.json  shared accounts whose team calendar is switched off
//   time-zones.json      each person's time zone (Keycloak user id -> IANA zone), WIB when not set
const DIR = dirname(cfg.listsFile)
const file = (name: string) => join(DIR, name)

export async function readData<T>(name: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file(name), 'utf8')) as T
  } catch {
    return fallback
  }
}
export async function writeData(name: string, data: unknown) {
  await mkdir(DIR, { recursive: true })
  const tmp = file(`${name}.tmp`)
  await writeFile(tmp, JSON.stringify(data, null, 2))
  await rename(tmp, file(name))
}

// ---------------------------------------------------------------- time zones
export const DEFAULT_ZONE = 'Asia/Jakarta'
export function isZone(z: unknown): z is string {
  if (typeof z !== 'string' || !z || z.length > 64) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: z })
    return true
  } catch {
    return false
  }
}
export const readZones = () => readData<Record<string, string>>('time-zones.json', {})
export async function zoneOf(userId: string) {
  const z = (await readZones())[userId]
  return isZone(z) ? z : DEFAULT_ZONE
}
export async function setZone(userId: string, zone: string) {
  const all = await readZones()
  if (zone === DEFAULT_ZONE) delete all[userId]
  else all[userId] = zone
  await writeData('time-zones.json', all)
}

// ---------------------------------------------------------------- holidays
export type HolidayItem = {
  id: string
  date: string // YYYY-MM-DD
  name: string
  kind: 'national' | 'cuti'
  follow: boolean // cuti bersama: does the company follow it (shown) or not (hidden)
  everyone: boolean // cuti bersama: shown to everyone, or only to these teams / people
  teams: string[] // shared account names, e.g. "sales"
  people: string[] // emails
  moves?: boolean // the date changes every year (Idul Fitri, Imlek…): "Copy from last year" asks to check it
}
export type HolidayFile = { years: Record<string, HolidayItem[]> }
export const readHolidays = () => readData<HolidayFile>('holidays.json', { years: {} })

// ---------------------------------------------------------------- team calendars
export const readTeamsOff = async () => (await readData<{ off: string[] }>('team-calendars.json', { off: [] })).off

// ---------------------------------------------------------------- whose groups (teams) is someone in
const groupCache = new Map<string, { at: number; names: string[] }>()
export async function teamsOf(userId: string): Promise<string[]> {
  const hit = groupCache.get(userId)
  if (hit && Date.now() - hit.at < 300_000) return hit.names
  const client = await kc()
  const names = (await client.users.listGroups({ id: userId })).map((g) => String(g.name ?? '').toLowerCase()).filter(Boolean)
  groupCache.set(userId, { at: Date.now(), names })
  return names
}
