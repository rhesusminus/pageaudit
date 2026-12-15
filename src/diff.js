// buildDiff(): compares two JSON reports and returns what was fixed, new, changed and not compared.
import { LINK_ISSUE_TYPES, SINGLETON_LINK_ISSUE_TYPES } from './checks/site/links.js'
import { pageKey } from './input/resolve.js'
import { LIGHTHOUSE_ISSUE_TYPES, lighthouseIssueDevice } from './lighthouse-issues.js'
import { averageScores } from './overview.js'
import { reportRules } from './report.js'
import { countSeverities } from './severity.js'
import { SOURCES } from './sources.js'

// Goes up by one when a field of the diff is removed, renamed or changes its meaning. The shape is described in
// schema/diff.schema.json.
export const DIFF_VERSION = 2

// Short reasons an issue from one report could not be checked in the other. Orphan pages use their coverage.notRun reason.
export const NOT_RECHECKED_REASONS = {
  pageNotAudited: 'page not audited',
  pageChecksDidNotRun: 'page checks did not run',
  lighthouseDidNotRun: 'Lighthouse did not run',
  linksNotChecked: 'links not checked',
  notEveryLinkChecked: 'not every link checked',
  sitemapSettingChanged: 'sitemap setting changed'
}

// Total issues across all severities in a { errors, warnings, infos } bucket.
export const totalIssues = ({ errors, warnings, infos }) => errors + warnings + infos

// True when at least one Lighthouse category score moved between before and after.
export const hasScoreMove = (comparison) =>
  Boolean(comparison && Object.values(comparison.delta).some((d) => typeof d === 'number' && d !== 0))

// Groups not-rechecked entries by reason, preserving order of first appearance.
export function groupNotRechecked(notRechecked) {
  const byReason = new Map()
  for (const { reason, issue } of notRechecked) {
    if (!byReason.has(reason)) byReason.set(reason, [])
    byReason.get(reason).push(issue)
  }
  return [...byReason.entries()]
}

// Fallback key for page issues whose id shifted (e.g. an element added earlier in the page). Includes the Lighthouse
// device so mobile and desktop issues on the same element are kept apart.
function pageFallbackKey(issue) {
  const device = LIGHTHOUSE_ISSUE_TYPES.has(issue.type) ? lighthouseIssueDevice(issue) : ''
  return `${pageKey(issue.url)}\u0000${issue.type}\u0000${device}\u0000${issue.html ?? issue.context}`
}

// Fallback key for site issues whose id shifted. Singleton types (at most one per report, like orphan-page) key on
// type alone so count or page list changes match instead of showing as fixed + new.
const siteFallbackKey = (issue) =>
  SINGLETON_LINK_ISSUE_TYPES.has(issue.type) ? issue.type : `${issue.type}\u0000${issue.context}`

// Indexes items by key in report order, with a cursor so matching stays linear.
function indexBy(items, keyOf, skip) {
  const buckets = new Map()
  for (let i = 0; i < items.length; i++) {
    if (skip?.has(i)) continue
    const key = keyOf(items[i])
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { indices: [], next: 0 }
      buckets.set(key, bucket)
    }
    bucket.indices.push(i)
  }
  return buckets
}

// Consumes the next unmatched index for `key`, or returns -1 when none remain.
function takeNext(buckets, key) {
  const bucket = buckets.get(key)
  if (!bucket || bucket.next >= bucket.indices.length) return -1
  return bucket.indices[bucket.next++]
}

// One linear matching pass over unmatched before/after issues keyed by `keyOf`.
function matchPass(beforeIssues, afterIssues, keyOf, state) {
  const afterByKey = indexBy(afterIssues, keyOf, state.matchedAfter)
  for (let i = 0; i < beforeIssues.length; i++) {
    if (state.matchedBefore.has(i)) continue
    const j = takeNext(afterByKey, keyOf(beforeIssues[i]))
    if (j === -1) continue
    state.matchedBefore.add(i)
    state.matchedAfter.add(j)
    const before = beforeIssues[i]
    const after = afterIssues[j]
    state.pairs.push({ before, after, moved: before.id !== after.id })
  }
}

// Matches `beforeIssues` against `afterIssues` in three linear passes: (a) id and fallback key both equal,
// (b) fallback key only (handles shifted selectors when a new failing element is inserted earlier), and (c) id only
// (handles the same element whose text changed, such as long-title).
function matchIssues(beforeIssues, afterIssues, fallbackKey) {
  const state = { matchedBefore: new Set(), matchedAfter: new Set(), pairs: [] }
  matchPass(beforeIssues, afterIssues, (issue) => `${issue.id}\u0000${fallbackKey(issue)}`, state)
  matchPass(beforeIssues, afterIssues, fallbackKey, state)
  matchPass(beforeIssues, afterIssues, (issue) => issue.id, state)
  return {
    pairs: state.pairs,
    leftBefore: beforeIssues.filter((_, i) => !state.matchedBefore.has(i)),
    leftAfter: afterIssues.filter((_, i) => !state.matchedAfter.has(i))
  }
}

// Why an unmatched page issue from one report was not checked in the other, or null when it was.
function pageNotRecheckedReason(issue, otherByKey) {
  const otherPage = otherByKey.get(pageKey(issue.url))
  if (!otherPage) return NOT_RECHECKED_REASONS.pageNotAudited
  if (LIGHTHOUSE_ISSUE_TYPES.has(issue.type)) {
    const key = lighthouseIssueDevice(issue) === 'desktop' ? 'lighthouseDesktop' : 'lighthouse'
    return otherPage[key] ? null : NOT_RECHECKED_REASONS.lighthouseDidNotRun
  }
  if (otherPage.facts === null) return NOT_RECHECKED_REASONS.pageChecksDidNotRun
  return null
}

const hasSitemaps = (coverage) => (coverage?.settings?.sitemaps?.length ?? 0) > 0

// Site-issue page check: for `before` (could it be fixed?), every audited page must have been checked in `after`;
// for `after` (is it new?), at least one audited page must have been checked in `before`.
function sitePagesReason(auditedUrls, otherByKey, requireAll) {
  if (!auditedUrls.length) return null
  if (requireAll) {
    if (auditedUrls.some((url) => !otherByKey.has(pageKey(url)))) return NOT_RECHECKED_REASONS.pageNotAudited
    if (auditedUrls.some((url) => otherByKey.get(pageKey(url))?.facts === null)) {
      return NOT_RECHECKED_REASONS.pageChecksDidNotRun
    }
    return null
  }
  const pages = auditedUrls.map((url) => otherByKey.get(pageKey(url)))
  if (pages.some((page) => page && page.facts !== null)) return null
  return pages.every((page) => !page) ? NOT_RECHECKED_REASONS.pageNotAudited : NOT_RECHECKED_REASONS.pageChecksDidNotRun
}

// Why an unmatched site issue from one report was not checked in the other, or null when it was.
function siteNotRecheckedReason(issue, own, other, requireAllPages) {
  if (issue.source === SOURCES.sitemaps && hasSitemaps(own.coverage) !== hasSitemaps(other.coverage)) {
    return NOT_RECHECKED_REASONS.sitemapSettingChanged
  }
  if (LINK_ISSUE_TYPES.has(issue.type)) {
    if (!other.coverage?.settings?.checkLinks) return NOT_RECHECKED_REASONS.linksNotChecked
    if (issue.type === 'orphan-page') {
      const entry = other.coverage.notRun?.find((item) => item.check === 'orphan-page')
      if (entry) return entry.reason
    }
    if ((other.coverage.links?.unchecked ?? 0) > 0) return NOT_RECHECKED_REASONS.notEveryLinkChecked
  }
  const auditedUrls = issue.urls.filter((url) => own.byKey.has(pageKey(url)))
  return sitePagesReason(auditedUrls, other.byKey, requireAllPages)
}

// True when a matched pair changed severity or wording (or context/pages for a singleton site issue like orphan-page).
const isChanged = (before, after) =>
  before.severity !== after.severity ||
  before.message !== after.message ||
  (SINGLETON_LINK_ISSUE_TYPES.has(after.type) && (before.context !== after.context || before.id !== after.id))

// Splits matched pairs into unchanged and changed and records any ids that moved.
function classifyPairs(pairs) {
  const changed = []
  const unchanged = []
  const moved = []
  for (const { before, after, moved: idMoved } of pairs) {
    if (idMoved) moved.push({ beforeId: before.id, afterId: after.id })
    if (isChanged(before, after)) {
      changed.push(idMoved ? { before, after, beforeId: before.id, afterId: after.id } : { before, after })
    } else {
      unchanged.push(after)
    }
  }
  return { changed, unchanged, moved }
}

// Splits unmatched issues into compared (no reason) and not-compared (with reason) using `reasonFor`.
function classifyLeftOver(issues, reasonFor) {
  const compared = []
  const skipped = []
  for (const issue of issues) {
    const reason = reasonFor(issue)
    if (reason) skipped.push({ issue, reason })
    else compared.push(issue)
  }
  return { compared, skipped }
}

// Splits one report's unmatched page and site issues into real changes vs checks the other report did not run.
function splitUnmatched(pageIssues, siteIssues, own, other, requireAllSitePages) {
  const page = classifyLeftOver(pageIssues, (issue) => pageNotRecheckedReason(issue, other.byKey))
  const site = classifyLeftOver(siteIssues, (issue) => siteNotRecheckedReason(issue, own, other, requireAllSitePages))
  return {
    compared: [...page.compared, ...site.compared],
    skipped: [...page.skipped, ...site.skipped]
  }
}

function classifyUnmatched(pageMatch, siteMatch, beforeSide, afterSide) {
  const before = splitUnmatched(pageMatch.leftBefore, siteMatch.leftBefore, beforeSide, afterSide, true)
  const after = splitUnmatched(pageMatch.leftAfter, siteMatch.leftAfter, afterSide, beforeSide, false)
  return {
    fixed: before.compared,
    added: after.compared,
    notRechecked: before.skipped,
    notCheckedBefore: after.skipped
  }
}

// Before, after and delta per Lighthouse category for two score maps.
function compareScores(beforeScores, afterScores) {
  const ids = [...new Set([...Object.keys(beforeScores), ...Object.keys(afterScores)])]
  const delta = Object.fromEntries(
    ids.map((id) => {
      const b = beforeScores[id]
      const a = afterScores[id]
      return [id, typeof b === 'number' && typeof a === 'number' ? a - b : null]
    })
  )
  return { before: beforeScores, after: afterScores, delta }
}

function averageComparison(beforePages, afterPages, key) {
  const b = averageScores(beforePages, key)
  const a = averageScores(afterPages, key)
  return b && a ? compareScores(b.scores, a.scores) : null
}

function pairedAverage(pairs, key) {
  const withKey = pairs.filter(([beforePage, afterPage]) => beforePage[key] && afterPage[key])
  return averageComparison(
    withKey.map(([beforePage]) => beforePage),
    withKey.map(([, afterPage]) => afterPage),
    key
  )
}

// Site averages (over shared pages where both reports ran that device) and paired per-page score comparisons.
function diffScores(before, afterByKey) {
  const pairs = []
  const pages = []
  for (const beforePage of before.pages) {
    const afterPage = afterByKey.get(pageKey(beforePage.url))
    if (!afterPage) continue
    pairs.push([beforePage, afterPage])
    const mobile =
      beforePage.lighthouse && afterPage.lighthouse
        ? compareScores(beforePage.lighthouse.scores, afterPage.lighthouse.scores)
        : null
    const desktop =
      beforePage.lighthouseDesktop && afterPage.lighthouseDesktop
        ? compareScores(beforePage.lighthouseDesktop.scores, afterPage.lighthouseDesktop.scores)
        : null
    if (mobile || desktop) {
      pages.push({
        url: afterPage.url,
        ...(mobile ? { mobile } : {}),
        ...(desktop ? { desktop } : {})
      })
    }
  }
  return {
    average: pairedAverage(pairs, 'lighthouse'),
    desktopAverage: pairedAverage(pairs, 'lighthouseDesktop'),
    pages
  }
}

const reportRef = (report, path) => ({
  path: path ?? null,
  generatedAt: report.generatedAt,
  summary: report.summary
})

const diffCounts = ({ fixed, added, changed, unchanged, notRechecked, notCheckedBefore }) => ({
  fixed: countSeverities(fixed),
  new: countSeverities(added),
  changed: countSeverities(changed.map((entry) => entry.after)),
  unchanged: countSeverities(unchanged),
  notRechecked: countSeverities(notRechecked.map((entry) => entry.issue)),
  notCheckedBefore: countSeverities(notCheckedBefore.map((entry) => entry.issue))
})

// Compares two JSON reports and returns the diff structure matching schema/diff.schema.json.
export function buildDiff(before, after, { beforePath = null, afterPath = null, now = new Date() } = {}) {
  const beforeByKey = new Map(before.pages.map((page) => [pageKey(page.url), page]))
  const afterByKey = new Map(after.pages.map((page) => [pageKey(page.url), page]))

  const pageMatch = matchIssues(
    before.pages.flatMap((page) => page.issues),
    after.pages.flatMap((page) => page.issues),
    pageFallbackKey
  )
  const siteMatch = matchIssues(before.site, after.site, siteFallbackKey)

  const { changed, unchanged, moved } = classifyPairs([...pageMatch.pairs, ...siteMatch.pairs])
  const { fixed, added, notRechecked, notCheckedBefore } = classifyUnmatched(
    pageMatch,
    siteMatch,
    { byKey: beforeByKey, coverage: before.coverage },
    { byKey: afterByKey, coverage: after.coverage }
  )

  return {
    diffVersion: DIFF_VERSION,
    generatedAt: now.toISOString(),
    before: reportRef(before, beforePath),
    after: reportRef(after, afterPath),
    counts: diffCounts({ fixed, added, changed, unchanged, notRechecked, notCheckedBefore }),
    pages: {
      added: after.pages.filter((page) => !beforeByKey.has(pageKey(page.url))).map((page) => page.url),
      removed: before.pages.filter((page) => !afterByKey.has(pageKey(page.url))).map((page) => page.url)
    },
    fixed,
    new: added,
    changed,
    moved,
    notRechecked,
    notCheckedBefore,
    scores: diffScores(before, afterByKey),
    rules: reportRules([...fixed, ...added, ...changed.map((entry) => entry.after)])
  }
}
