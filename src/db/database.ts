// The audits table: queue, claim, save, get and delete.
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync
type AuditStatus = 'running' | 'completed' | 'failed' | 'queued'

type AuditRow = {
  id: string
  url: string
  created_at: string
  result: string | null
  content: string | null
  status: AuditStatus
  error: string | null
  attempts: number
}

// How long a statement waits for another connection, such as a database browser, to release the database before it
// throws SQLITE_BUSY. The wait blocks the server, so it stays short.
const BUSY_TIMEOUT_MS = 1000

// ':memory:' gives a private database that disappears when it is closed.
export const openDatabase = (filename: string) => new DatabaseSync(filename, { timeout: BUSY_TIMEOUT_MS })

export function queueAudit(db: Db, url: string) {
  const id = randomUUID()

  db.prepare(`INSERT INTO audits (id, url, status) VALUES (?, ?, 'queued')`).run(id, url)

  return id
}

// How many times an audit is started before an interruption fails it rather than queueing it again.
const MAX_ATTEMPTS = 3

// One worker per database, so any 'running' row at startup was interrupted. `error` is what an audit that has used up
// its attempts stores.
export function recoverInterruptedAudits(db: Db, error: string) {
  db.prepare(
    `UPDATE audits
     SET status = CASE WHEN attempts >= ?1 THEN 'failed' ELSE 'queued' END,
         error  = CASE WHEN attempts >= ?1 THEN ?2 ELSE error END
     WHERE status = 'running'`
  ).run(MAX_ATTEMPTS, error)
}

// SQLite's CURRENT_TIMESTAMP, which created_at holds, is "YYYY-MM-DD HH:MM:SS" in UTC. As an ISO 8601 date-time.
export const isoTime = (sqliteTime: string) => `${sqliteTime.replace(' ', 'T')}Z`

export function getAudit(db: Db, id: string) {
  const row = db.prepare('SELECT * FROM audits WHERE id = ?').get(id) as AuditRow | undefined

  if (!row) {
    return undefined
  }

  return {
    ...row,
    result: row.result === null ? null : JSON.parse(row.result)
  }
}

// Removes the audit for good. An audit deleted while it runs is not stopped, and saving its outcome then changes nothing.
export function deleteAudit(db: Db, id: string) {
  return db.prepare('DELETE FROM audits WHERE id = ?').run(id).changes === 1
}

// Older versions only hid a deleted audit, by setting deleted_at. Those audits are removed for good, once, with the
// column.
export function removeHiddenAudits(db: Db) {
  const column = db.prepare(`SELECT 1 FROM pragma_table_info('audits') WHERE name = 'deleted_at'`).get()
  if (!column) return

  db.exec('DELETE FROM audits WHERE deleted_at IS NOT NULL')
  db.exec('ALTER TABLE audits DROP COLUMN deleted_at')
}

// Older versions did not store the page's Markdown alongside the report.
export function addContentColumn(db: Db) {
  const column = db.prepare(`SELECT 1 FROM pragma_table_info('audits') WHERE name = 'content'`).get()
  if (column) return

  db.exec('ALTER TABLE audits ADD COLUMN content TEXT')
}

// Audits run in the order they were queued. created_at only counts whole seconds, so the order is the rowid, which
// SQLite gives each new row as one more than the largest in the table. Exported so a test can check its query plan.
export const CLAIM_NEXT_AUDIT = `UPDATE audits
     SET status = 'running', attempts = attempts + 1, error = NULL
     WHERE id = (
       SELECT id
       FROM audits
       WHERE status = 'queued'
       ORDER BY rowid
       LIMIT 1
     )
     RETURNING *`

export function claimNextAudit(db: Db) {
  const nextAudit = db.prepare(CLAIM_NEXT_AUDIT).get() as AuditRow | undefined

  return nextAudit ? { id: nextAudit.id, url: nextAudit.url } : undefined
}

export function failAudit(db: Db, id: string, error: string) {
  db.prepare(
    `UPDATE audits
     SET status = 'failed', error = ?
     WHERE id = ?
       AND status = 'running'`
  ).run(error, id)
}

// `report` is what GET /audits/:id returns, see auditReport() in api/audit-report.ts. `content` is the page's main
// text as Markdown for the web brief, or null when the page had no HTML or could not be converted.
export function completeAudit(db: Db, id: string, report: object, content: string | null) {
  db.prepare(
    `UPDATE audits
     SET status = 'completed', result = ?, content = ?
     WHERE id = ?
       AND status = 'running'`
  ).run(JSON.stringify(report), content, id)
}
