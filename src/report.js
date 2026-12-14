// buildReport(): the JSON report (with SCHEMA_VERSION).
import { adviceFor } from './advice.js'
import { issueId, uniqueIds } from './issue-id.js'
import { countSeverities } from './severity.js'
import { charCount, limit, MAX_URL } from './text.js'

const MAX_FACT_TEXT = 300
const MAX_H1S = 10
const MAX_HREFLANG = 100

// The facts as written to the report. Titles, descriptions, headings and hreflang lists can be any
// length on a real site, so they are capped here, after the site checks compared them in full.
const reportFacts = (facts) =>
  facts && {
    ...facts,
    title: facts.title && limit(facts.title, MAX_FACT_TEXT),
    description: facts.description && limit(facts.description, MAX_FACT_TEXT),
    h1s: facts.h1s.slice(0, MAX_H1S).map((h1) => limit(h1, MAX_FACT_TEXT)),
    hreflang: facts.hreflang.slice(0, MAX_HREFLANG).map(({ lang, href }) => ({ lang, href: limit(href, MAX_URL) }))
  }

// The length of a title or description in the report. `cut` says it was capped above, so the page's own text was
// longer than `count`.
export function factLength(text) {
  const count = charCount(text)
  return { count, cut: count === MAX_FACT_TEXT && text.endsWith('...') }
}

// True when the report lists as many main headings as it keeps, so the page may have more than it shows.
export const h1sAtCap = (h1s) => h1s.length >= MAX_H1S

// What each issue type found in the report means, so the JSON is self-explanatory:
// { title, why, fix } per type, once instead of on every issue.
export function reportRules(issues) {
  const rules = {}
  for (const { type } of issues) {
    const advice = adviceFor(type)
    if (advice && !(type in rules)) rules[type] = advice
  }
  return rules
}

// Site issues get an id from the pages they list, so they can be referred to like page issues.
function withSiteIds(site) {
  const ids = uniqueIds(site.map((issue) => issueId(issue.urls.toSorted().join(' '), issue.type, issue.context)))
  return site.map((issue, i) => ({ id: ids[i], ...issue }))
}

// What each failing Lighthouse audit means, once: the description and link are the same on every page, so they
// move out of the pages into one map. Returns the pages' Lighthouse blocks without them and the map.
function hoistAuditNotes(pages) {
  const notes = new Map()
  const lean = (lighthouse) =>
    lighthouse && {
      ...lighthouse,
      audits: lighthouse.audits.map(({ description, learnMore, ...audit }) => {
        if (description || learnMore) {
          const known = notes.get(audit.id) ?? {}
          notes.set(audit.id, {
            description: known.description ?? description,
            learnMore: known.learnMore ?? learnMore
          })
        }
        return audit
      })
    }
  const blocks = pages.map((page) => lean(page.lighthouse))
  const desktopBlocks = pages.map((page) => lean(page.lighthouseDesktop))
  return { blocks, desktopBlocks, notes: Object.fromEntries(notes) }
}

// Goes up by one when a field of the JSON report is removed, renamed or changes its meaning. The shape is
// described in schema/report.schema.json.
export const SCHEMA_VERSION = 1

// The JSON report, which doubles as the data handed to Claude. `facts` is null for
// pages that returned no HTML. `contentFiles` holds the --content file of each page by URL, relative to the report,
// and `screenshotFiles` / `desktopScreenshotFiles` its mobile and desktop Lighthouse screenshots ({ viewport, fullPage }).
// `origins` says how the robots.txt of each audited origin treats AI crawlers. The server's report of one page has no
// `coverage`, and no `origins` when it was stored before the server ran the site checks.
/**
 * @param {{ pages: object[], site: object[], origins?: object[], skipped?: object[], coverage?: object,
 *   contentFiles?: Map<string, string>,
 *   screenshotFiles?: Map<string, { viewport: string | null, fullPage: string | null }>,
 *   desktopScreenshotFiles?: Map<string, { viewport: string | null, fullPage: string | null }>,
 *   now?: Date }} input
 */
export function buildReport({
  pages,
  site,
  origins,
  skipped = [],
  coverage,
  contentFiles = new Map(),
  screenshotFiles = new Map(),
  desktopScreenshotFiles = new Map(),
  now = new Date()
}) {
  const issues = [...pages.flatMap((page) => page.issues), ...site]
  const totals = countSeverities(issues)
  const { blocks, desktopBlocks, notes } = hoistAuditNotes(pages)
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: now.toISOString(),
    pages: pages.map(({ url, finalUrl, status, redirects, issues, facts, lighthouse, lighthouseDesktop }, i) => ({
      url,
      finalUrl,
      status,
      redirects,
      issues,
      facts: reportFacts(facts),
      // Only present for a page whose main content was written with --content.
      ...(contentFiles.has(url) ? { content: contentFiles.get(url) } : {}),
      // Only present for a page that got Lighthouse screenshots in the --content folder.
      ...(screenshotFiles.has(url) ? { screenshots: screenshotFiles.get(url) } : {}),
      ...(desktopScreenshotFiles.has(url) ? { desktopScreenshots: desktopScreenshotFiles.get(url) } : {}),
      // Only present when Lighthouse ran for the page (--lighthouse, --lighthouse-page or a urls file marker).
      ...(lighthouse === undefined ? {} : { lighthouse: blocks[i] }),
      ...(lighthouseDesktop === undefined ? {} : { lighthouseDesktop: desktopBlocks[i] })
    })),
    site: withSiteIds(site),
    // Always present in a report from the CLI, empty when no page loaded.
    ...(origins ? { origins } : {}),
    skipped,
    // What was looked at and what was left out. Always present in a report from the CLI.
    ...(coverage ? { coverage } : {}),
    rules: reportRules(issues),
    ...(Object.keys(notes).length > 0 ? { lighthouseAudits: notes } : {}),
    summary: { pages: pages.length, ...totals }
  }
}
