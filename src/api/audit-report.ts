// auditReport() and readAudit(): a completed audit's result as the JSON report.
import { type Db, getAudit, isoTime } from '../db/database.ts'
import { buildReport } from '../report.js'
import type { auditOnePage } from './audit-page.js'

export type AuditResult = Awaited<ReturnType<typeof auditOnePage>>
type Report = ReturnType<typeof buildReport>

// What a completed audit stores and GET /audits/:id returns: the JSON report of its one page, as the CLI writes it
// (schema/report.schema.json), never the runner's page with its internal fields.
export const auditReport = ({ page, site, origins }: AuditResult) => buildReport({ pages: [page], site, origins })

// Older versions stored the runner's page itself. It holds everything the report is built from, so it becomes one
// when it is read. It was stored before the site checks ran, so the report has no site issues or origins, and the
// time it was made was not kept, so the report says the time the audit was queued.
function storedReport(result: object, createdAt: string): Report {
  // A result with a schemaVersion is a report that completeAudit() stored, possibly of another schema version.
  if ('schemaVersion' in result) return result as Report
  return buildReport({ pages: [result], site: [], now: new Date(isoTime(createdAt)) })
}

// The audit as the API and the web pages show it, its result as a report.
export function readAudit(db: Db, id: string) {
  const audit = getAudit(db, id)
  return audit && { ...audit, result: audit.result === null ? null : storedReport(audit.result, audit.created_at) }
}
