import pg from 'pg'
import { cfg } from '../config.js'

// Archive index in Postgres (database "mail_archive"): one row per archived email.
// Search reads only this table; the email itself is a .eml.gz file in an archive location.
let pool: pg.Pool | null = null
let ready: Promise<void> | null = null

export function db() {
  if (!cfg.archiveDatabaseUrl) throw new Error('ARCHIVE_DATABASE_URL is missing in docker-compose / .env (see the archive checklist)')
  if (!pool) {
    pool = new pg.Pool({ connectionString: cfg.archiveDatabaseUrl, max: 5 })
    pool.on('error', (e) => console.error('archive db:', e.message))
  }
  return pool
}

export async function q<T extends pg.QueryResultRow = any>(text: string, values: unknown[] = []) {
  await init()
  return db().query<T>(text, values)
}

function init() {
  ready ??= db()
    .query(
      `CREATE TABLE IF NOT EXISTS archive_email (
         id            BIGSERIAL PRIMARY KEY,
         account_id    TEXT NOT NULL,            -- Stalwart account id (stays the same when a leaver's mailbox is renamed)
         account_name  TEXT NOT NULL,            -- e.g. budi, sales, left-andi (at archive time)
         jmap_id       TEXT NOT NULL,
         folder        TEXT NOT NULL,            -- e.g. Inbox, Projects/2024
         sha256        TEXT NOT NULL,            -- fingerprint of the email = its file name
         size_bytes    BIGINT NOT NULL,
         received_at   TIMESTAMPTZ NOT NULL,
         archived_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
         from_addr     TEXT NOT NULL DEFAULT '',
         to_addr       TEXT NOT NULL DEFAULT '',
         subject       TEXT NOT NULL DEFAULT '',
         has_attachment BOOLEAN NOT NULL DEFAULT false,
         location      TEXT NOT NULL,            -- where it was first written
         restored_at   TIMESTAMPTZ,
         restored_by   TEXT,
         UNIQUE (account_id, jmap_id)
       );
       CREATE INDEX IF NOT EXISTS archive_email_received ON archive_email (received_at);
       CREATE INDEX IF NOT EXISTS archive_email_account ON archive_email (account_name, received_at);
       CREATE INDEX IF NOT EXISTS archive_email_file ON archive_email (account_id, sha256);`,
    )
    .then(() => undefined)
    .catch((e) => {
      ready = null // try again next time
      throw e
    })
  return ready
}

export type ArchiveRow = {
  id: string
  account_id: string
  account_name: string
  folder: string
  sha256: string
  size_bytes: string
  received_at: Date
  archived_at: Date
  from_addr: string
  to_addr: string
  subject: string
  has_attachment: boolean
  location: string
  restored_at: Date | null
  restored_by: string | null
}

// Search filter shared by the list, "download all results" and export
export type Filter = { q?: string; account?: string; from?: string; to?: string; ids?: number[] }
export function where(f: Filter) {
  const parts: string[] = []
  const values: unknown[] = []
  const add = (sql: string, v: unknown) => {
    values.push(v)
    parts.push(sql.replace('?', `$${values.length}`))
  }
  if (f.ids?.length) add('id = ANY(?::bigint[])', f.ids)
  if (f.q?.trim()) {
    values.push(`%${f.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
    const n = values.length
    parts.push(`(from_addr ILIKE $${n} OR to_addr ILIKE $${n} OR subject ILIKE $${n})`)
  }
  if (f.account) add('account_name = ?', f.account)
  if (f.from) add('received_at >= ?', f.from)
  if (f.to) add('received_at <= ?', f.to)
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', values }
}
