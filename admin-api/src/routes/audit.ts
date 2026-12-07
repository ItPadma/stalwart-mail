import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { Router } from 'express'
import { requireRole } from '../auth.js'
import { cfg, ROLES } from '../config.js'

// Admin › Audit log: read-only view of /data/audit.log (one JSON line per action).
// Super admins and auditors only (entries can contain folder paths and addresses of everyone).
export const auditLog = Router()

type Entry = { time: string; actor: string; action: string; target: string; result: 'ok' | 'failed'; detail?: string }

// Areas for the filter, by the first part of the action name
const AREA: Record<string, string> = {
  staff: 'staff',
  shared: 'shared',
  list: 'shared',
  quarantine: 'security',
  scan: 'security',
  backup: 'backups',
  monitor: 'monitoring',
  archive: 'archive',
  account: 'staff',
  password: 'staff',
}

async function readAll(): Promise<Entry[]> {
  const out: Entry[] = []
  try {
    const rl = createInterface({ input: createReadStream(cfg.auditFile, 'utf8'), crlfDelay: Infinity })
    for await (const line of rl) {
      if (!line.trim()) continue
      try {
        out.push(JSON.parse(line))
      } catch {
        /* broken line: skip */
      }
    }
  } catch {
    /* no log yet */
  }
  return out
}

// GET /audit?area=backups&result=failed&q=sari&from=…&to=…&page=2&limit=50   (all=1 → every match, for the CSV download)
auditLog.get('/', requireRole(ROLES.superAdmin, ROLES.auditor), async (req, res) => {
  const area = String(req.query.area ?? 'all')
  const result = String(req.query.result ?? 'all')
  const q = String(req.query.q ?? '').trim().toLowerCase()
  const from = req.query.from ? String(req.query.from) : ''
  // from/to arrive as exact times from the browser (its own day start/end), or as plain dates
  const rawTo = req.query.to ? String(req.query.to) : ''
  const to = rawTo && !rawTo.includes('T') ? `${rawTo}T23:59:59.999Z` : rawTo
  const before = req.query.before ? String(req.query.before) : ''
  const everything = req.query.all === '1'
  const limit = everything ? 100_000 : Math.min(500, Math.max(1, Number(req.query.limit ?? 50)))
  const pageNo = Math.max(1, Number(req.query.page ?? 1) || 1)

  const all = (await readAll()).reverse() // newest first
  const matches = all.filter(
    (e) =>
      (area === 'all' || (AREA[e.action.split('.')[0]] ?? 'other') === area) &&
      (result === 'all' || e.result === result) &&
      (!from || e.time >= from) &&
      (!to || e.time <= to) &&
      (!q || `${e.actor} ${e.action} ${e.target} ${e.detail ?? ''}`.toLowerCase().includes(q)),
  )
  const start = before ? matches.findIndex((e) => e.time < before) : (pageNo - 1) * limit
  const page = start < 0 ? [] : matches.slice(start, start + limit)
  res.json({ entries: page, total: matches.length, start: Math.max(0, start), pageSize: limit, more: start >= 0 && start + limit < matches.length })
})
