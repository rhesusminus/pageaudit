import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkSite } from '../src/checks/site/index.js'
import { checkLinks } from '../src/checks/site/links.js'
import { checkSitemapDeclared, checkSitemapEntries } from '../src/checks/site/sitemap.js'
import { buildDiff, DIFF_VERSION } from '../src/diff.js'
import { lighthouseFailed } from '../src/lighthouse.js'
import { lighthouseIssues } from '../src/lighthouse-issues.js'
import { buildReport } from '../src/report.js'
import { auditPage } from '../src/runner.js'

const NOW = new Date('2026-10-15T10:00:00Z')
const BEFORE_TIME = new Date('2026-10-14T10:00:00Z')
const AFTER_TIME = new Date('2026-10-15T09:00:00Z')

// Audits raw HTML strings in-process using the real runner so ids, selectors and facts come from real checks.
async function auditHtmlPage(url, html, { status = 200, contentType = 'text/html; charset=utf-8' } = {}) {
  const fetchPage = async () => ({
    url,
    finalUrl: url,
    status,
    redirects: [],
    html: status === 200 && contentType.includes('html') ? html : null,
    truncated: false,
    contentType,
    headers: {},
    bodyBytes: Buffer.byteLength(html ?? ''),
    robotsHeader: null
  })
  return auditPage(url, { fetchPage })
}

const GOOD_HTML = `<!doctype html><html lang="en"><head>
  <title>Gentle Shampoo - Example Store</title>
  <meta name="description" content="A gentle daily shampoo for all hair types, made with plant-based ingredients.">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="canonical" href="https://a.test/page">
  <meta property="og:title" content="Gentle Shampoo">
  <meta property="og:description" content="A gentle daily shampoo.">
  <meta property="og:image" content="https://a.test/og.png">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="/favicon.ico">
</head><body><main><h1>Gentle Shampoo</h1><img src="/a.jpg" alt="Bottle" width="100" height="100"></main></body></html>`

const lhSummary = (scores, metrics = {}, extra = {}) => ({
  scores: { performance: 95, accessibility: 95, 'best-practices': 95, seo: 95, ...scores },
  metrics: { fcp: 900, lcp: 1500, tbt: 50, cls: 0, speedIndex: 1200, ...metrics },
  audits: [],
  warnings: [],
  ...extra
})

const withCoverage = (settings = {}, notRun = []) => ({
  tool: { name: 'pageaudit', version: '2.0.0' },
  settings: {
    limit: null,
    concurrency: 3,
    delay: 0,
    sitemaps: [],
    lighthouse: false,
    lighthousePages: 0,
    lighthouseRuns: null,
    lighthouseDevice: null,
    checkLinks: false,
    ...settings
  },
  urls: { found: 1, audited: 1 },
  notRun
})

test('diff: the same report twice leaves every issue unchanged', async () => {
  const html = GOOD_HTML.replace('<img src="/a.jpg" alt="Bottle" width="100" height="100">', '<img src="/a.jpg">')
  const page = await auditHtmlPage('https://a.test/page', html)
  const report = buildReport({ pages: [page], site: [], now: BEFORE_TIME })
  const diff = buildDiff(report, report, { beforePath: 'before.json', afterPath: 'after.json', now: NOW })

  assert.equal(diff.diffVersion, DIFF_VERSION)
  assert.equal(diff.generatedAt, NOW.toISOString())
  assert.equal(diff.before.path, 'before.json')
  assert.equal(diff.after.path, 'after.json')
  assert.deepEqual(diff.fixed, [])
  assert.deepEqual(diff.new, [])
  assert.deepEqual(diff.changed, [])
  assert.deepEqual(diff.moved, [])
  assert.deepEqual(diff.notRechecked, [])
  assert.deepEqual(diff.notCheckedBefore, [])
  assert.deepEqual(diff.pages, { added: [], removed: [] })
  assert.deepEqual(diff.counts.unchanged, { errors: 1, warnings: 1, infos: 0 })
  assert.deepEqual(diff.rules, {})
})

test('diff: removed issues are fixed and added issues are new, with rules filled in', async () => {
  const beforeHtml = GOOD_HTML.replace(
    '<img src="/a.jpg" alt="Bottle" width="100" height="100">',
    '<img src="/a.jpg" width="100" height="100">'
  )
  const afterHtml = GOOD_HTML.replace('<h1>Gentle Shampoo</h1>', '')
  const before = buildReport({ pages: [await auditHtmlPage('https://a.test/page', beforeHtml)], site: [] })
  const after = buildReport({ pages: [await auditHtmlPage('https://a.test/page', afterHtml)], site: [] })
  const diff = buildDiff(before, after, { now: NOW })

  assert.deepEqual(
    diff.fixed.map((i) => i.type),
    ['missing-alt']
  )
  assert.deepEqual(
    diff.new.map((i) => i.type),
    ['missing-h1']
  )
  assert.deepEqual(diff.counts.fixed, { errors: 1, warnings: 0, infos: 0 })
  assert.deepEqual(diff.counts.new, { errors: 0, warnings: 1, infos: 0 })
  assert.ok(diff.rules['missing-alt']?.fix)
  assert.ok(diff.rules['missing-h1']?.fix)
})

test('diff: an element inserted early shifts ids, matched by pass 2 as unchanged with beforeId/afterId', async () => {
  const beforeHtml = GOOD_HTML.replace(
    '<img src="/a.jpg" alt="Bottle" width="100" height="100">',
    '<img src="/bad.jpg" width="100" height="100">'
  )
  const afterHtml = GOOD_HTML.replace(
    '<img src="/a.jpg" alt="Bottle" width="100" height="100">',
    '<img src="/banner.jpg" alt="Fresh herbal shampoo bottle" width="100" height="100"><img src="/bad.jpg" width="100" height="100">'
  )
  const before = buildReport({ pages: [await auditHtmlPage('https://a.test/page', beforeHtml)], site: [] })
  const after = buildReport({ pages: [await auditHtmlPage('https://a.test/page', afterHtml)], site: [] })

  const beforeId = before.pages[0].issues[0].id
  const afterId = after.pages[0].issues[0].id
  assert.notEqual(beforeId, afterId)

  const diff = buildDiff(before, after, { now: NOW })
  assert.deepEqual(diff.fixed, [])
  assert.deepEqual(diff.new, [])
  assert.deepEqual(diff.changed, [])
  assert.deepEqual(diff.counts.unchanged, { errors: 1, warnings: 0, infos: 0 })
  assert.deepEqual(diff.moved, [{ beforeId, afterId }])
})

test('diff: a duplicate title that gains a page matches by site type + context as changed', async () => {
  const html = (url) => GOOD_HTML.replace('https://a.test/page', url)
  const p1 = await auditHtmlPage('https://a.test/1', html('https://a.test/1'))
  const p2 = await auditHtmlPage('https://a.test/2', html('https://a.test/2'))
  const p3 = await auditHtmlPage('https://a.test/3', html('https://a.test/3'))
  const before = buildReport({ pages: [p1, p2], site: checkSite([p1, p2]), now: BEFORE_TIME })
  const after = buildReport({ pages: [p1, p2, p3], site: checkSite([p1, p2, p3]), now: AFTER_TIME })

  const diff = buildDiff(before, after, { now: NOW })
  assert.deepEqual(diff.fixed, [])
  assert.deepEqual(diff.new, [])
  assert.deepEqual(diff.pages, { added: ['https://a.test/3'], removed: [] })
  const dupTitle = diff.changed.find((entry) => entry.after.type === 'duplicate-title')
  assert.ok(dupTitle)
  assert.equal(dupTitle.before.message, 'Same title on 2 pages')
  assert.equal(dupTitle.after.message, 'Same title on 3 pages')
  assert.equal(dupTitle.beforeId, dupTitle.before.id)
  assert.equal(dupTitle.afterId, dupTitle.after.id)
  assert.notEqual(dupTitle.beforeId, dupTitle.afterId)
  assert.ok(diff.moved.some((m) => m.beforeId === dupTitle.beforeId && m.afterId === dupTitle.afterId))
})

test('diff: severity or message changes on the same id go to changed', async () => {
  const long1 = 'A'.repeat(65)
  const long2 = 'A'.repeat(75)
  const pBefore = await auditHtmlPage('https://a.test/page', GOOD_HTML.replace('Gentle Shampoo - Example Store', long1))
  const pAfter = await auditHtmlPage('https://a.test/page', GOOD_HTML.replace('Gentle Shampoo - Example Store', long2))
  // Also simulate a severity escalation on a Lighthouse issue with the same id.
  pBefore.lighthouse = lhSummary({ performance: 70 })
  pBefore.issues.push(...lighthouseIssues(pBefore.url, pBefore.lighthouse, 'mobile'))
  pAfter.lighthouse = lhSummary({ performance: 40 })
  pAfter.issues.push(...lighthouseIssues(pAfter.url, pAfter.lighthouse, 'mobile'))

  const diff = buildDiff(buildReport({ pages: [pBefore], site: [] }), buildReport({ pages: [pAfter], site: [] }))
  assert.deepEqual(diff.fixed, [])
  assert.deepEqual(diff.new, [])
  assert.equal(diff.changed.length, 2)
  const titleChange = diff.changed.find((c) => c.after.type === 'long-title')
  assert.equal(titleChange.before.severity, 'warning')
  assert.equal(titleChange.after.severity, 'warning')
  assert.notEqual(titleChange.before.message, titleChange.after.message)
  assert.equal('beforeId' in titleChange, false)

  const perfChange = diff.changed.find((c) => c.after.type === 'score-low-performance')
  assert.equal(perfChange.before.severity, 'info')
  assert.equal(perfChange.after.severity, 'warning')
  assert.deepEqual(diff.counts.changed, { errors: 0, warnings: 2, infos: 0 })
})

test('diff: pages are paired by pageKey so trailing slash differences match', async () => {
  const html = GOOD_HTML.replace('<h1>Gentle Shampoo</h1>', '')
  const before = buildReport({ pages: [await auditHtmlPage('https://a.test/page', html)], site: [] })
  const after = buildReport({ pages: [await auditHtmlPage('https://a.test/page/', html)], site: [] })
  const diff = buildDiff(before, after)

  assert.deepEqual(diff.pages, { added: [], removed: [] })
  assert.deepEqual(diff.fixed, [])
  assert.deepEqual(diff.new, [])
  assert.equal(diff.counts.unchanged.warnings, 1)
  assert.equal(diff.moved.length, 1)
})

test('diff: missing page, facts null, no Lighthouse and no links are not re-checked', async () => {
  const badImg = GOOD_HTML.replace('<img src="/a.jpg" alt="Bottle" width="100" height="100">', '<img src="/a.jpg">')
  const pMissing = await auditHtmlPage('https://a.test/missing', badImg)
  const pDownBefore = await auditHtmlPage('https://a.test/down', badImg)
  const pLhBefore = await auditHtmlPage('https://a.test/lh', GOOD_HTML)
  pLhBefore.lighthouse = lhSummary({ performance: 40 }, { lcp: 5000 })
  pLhBefore.issues.push(...lighthouseIssues(pLhBefore.url, pLhBefore.lighthouse, 'mobile'))

  const outcomes = new Map([
    ['https://a.test/broken', { status: 404, finalUrl: 'https://a.test/broken', redirects: [] }]
  ])
  const pLinkBefore = { ...pLhBefore, links: ['https://a.test/broken'] }
  const listed = new Map([[pLinkBefore.url, [{ sitemap: 'https://a.test/sitemap.xml', url: pLinkBefore.url }]]])
  const before = buildReport({
    pages: [pMissing, pDownBefore, pLhBefore],
    site: checkLinks([pLinkBefore], outcomes, { orphans: true, listed }),
    coverage: withCoverage({ checkLinks: true, lighthouse: true })
  })

  const after = buildReport({
    pages: [
      await auditHtmlPage('https://a.test/down', '', { status: 500 }),
      await auditHtmlPage('https://a.test/lh', GOOD_HTML)
    ],
    site: [],
    coverage: withCoverage({ checkLinks: false })
  })

  const diff = buildDiff(before, after)
  assert.deepEqual(diff.fixed, [])
  const reasons = new Map(
    diff.notRechecked.map(({ issue, reason }) => [`${issue.url ?? 'site'}:${issue.type}`, reason])
  )
  assert.equal(reasons.get('https://a.test/missing:missing-alt'), 'page not audited')
  assert.equal(reasons.get('https://a.test/down:missing-alt'), 'page checks did not run')
  assert.equal(reasons.get('https://a.test/lh:lcp-slow'), 'Lighthouse did not run')
  assert.equal(reasons.get('https://a.test/lh:score-low-performance'), 'Lighthouse did not run')
  assert.equal(reasons.get('site:broken-link'), 'links not checked')
  assert.equal(reasons.get('site:orphan-page'), 'links not checked')
})

test('diff: orphan-page in coverage.notRun and site issues with dropped pages are not re-checked', async () => {
  const p1 = await auditHtmlPage('https://a.test/1', GOOD_HTML.replace('https://a.test/page', 'https://a.test/1'))
  const p2 = await auditHtmlPage('https://a.test/2', GOOD_HTML.replace('https://a.test/page', 'https://a.test/2'))
  const outcomes = new Map([
    ['https://a.test/broken', { status: 404, finalUrl: 'https://a.test/broken', redirects: [] }]
  ])
  const listed = new Map([[p1.url, [{ sitemap: 'https://a.test/sitemap.xml', url: p1.url }]]])
  const before = buildReport({
    pages: [p1, p2],
    site: [
      ...checkSite([p1, p2]),
      ...checkLinks([{ ...p1, links: ['https://a.test/broken'] }], outcomes, { orphans: true, listed })
    ],
    coverage: withCoverage({ checkLinks: true })
  })
  const after = buildReport({
    pages: [p1],
    site: [],
    coverage: withCoverage({ checkLinks: true }, [{ check: 'orphan-page', reason: 'only 1 of 10 URLs were audited' }])
  })

  const diff = buildDiff(before, after)
  assert.ok(diff.fixed.some((issue) => issue.type === 'broken-link'))
  const reasons = new Map(diff.notRechecked.map(({ issue, reason }) => [issue.type, reason]))
  assert.equal(reasons.get('orphan-page'), 'only 1 of 10 URLs were audited')
  assert.equal(reasons.get('duplicate-title'), 'page not audited')
})

test('diff: mobile and desktop Lighthouse issues are kept apart by device', async () => {
  const element = { selector: 'main > img', snippet: '<img class="hero" src="/a.jpg">' }
  const pBefore = await auditHtmlPage('https://a.test/page', GOOD_HTML)
  pBefore.lighthouse = lhSummary({ performance: 40, seo: 80 }, { lcp: 5000 }, { lcpElement: element })
  pBefore.issues.push(...lighthouseIssues(pBefore.url, pBefore.lighthouse, 'mobile'))

  const pAfter = await auditHtmlPage('https://a.test/page', GOOD_HTML)
  pAfter.lighthouseDesktop = lhSummary({ performance: 40, seo: 90 }, { lcp: 5000 }, { lcpElement: element })
  pAfter.issues.push(...lighthouseIssues(pAfter.url, pAfter.lighthouseDesktop, 'desktop'))

  const diff = buildDiff(buildReport({ pages: [pBefore], site: [] }), buildReport({ pages: [pAfter], site: [] }))
  assert.deepEqual(diff.fixed, [])
  assert.deepEqual(diff.counts.unchanged, { errors: 0, warnings: 0, infos: 0 })
  assert.deepEqual(
    diff.notRechecked.map((n) => [n.issue.type, n.reason]),
    [
      ['lcp-slow', 'Lighthouse did not run'],
      ['score-low-performance', 'Lighthouse did not run'],
      ['score-low-seo', 'Lighthouse did not run']
    ]
  )
  assert.deepEqual(diff.new, [])
  assert.deepEqual(
    diff.notCheckedBefore.map((n) => [n.issue.type, n.reason]),
    [
      ['lcp-slow', 'Lighthouse did not run'],
      ['score-low-performance', 'Lighthouse did not run']
    ]
  )
  assert.equal(diff.scores.average, null)
  assert.equal(diff.scores.desktopAverage, null)
  assert.deepEqual(diff.scores.pages, [])
})

test('diff: mobile and desktop Lighthouse scores and lighthouse-failed track each device separately', async () => {
  const pBefore = await auditHtmlPage('https://a.test/page', GOOD_HTML)
  pBefore.lighthouse = lhSummary({ performance: 40, seo: 80 })
  pBefore.lighthouseDesktop = lhSummary({ performance: 70, seo: 90 })
  const pAfter = await auditHtmlPage('https://a.test/page', GOOD_HTML)
  pAfter.lighthouse = lhSummary({ performance: 85, seo: 100 })
  pAfter.lighthouseDesktop = lhSummary({ performance: 40, seo: 90 })

  const bothDiff = buildDiff(buildReport({ pages: [pBefore], site: [] }), buildReport({ pages: [pAfter], site: [] }))
  assert.equal(bothDiff.scores.average.delta.performance, 45)
  assert.equal(bothDiff.scores.desktopAverage.delta.performance, -30)
  assert.equal(bothDiff.scores.pages[0].mobile.delta.seo, 20)
  assert.equal(bothDiff.scores.pages[0].desktop.delta.seo, 0)

  const failPage = await auditHtmlPage('https://a.test/page', GOOD_HTML)
  failPage.lighthouseDesktop = null
  failPage.issues.push(lighthouseFailed(failPage.url, 'crashed', 'desktop'))
  const okAfter = await auditHtmlPage('https://a.test/page', GOOD_HTML)
  okAfter.lighthouseDesktop = lhSummary({ performance: 100 })
  const fixedFail = buildDiff(buildReport({ pages: [failPage], site: [] }), buildReport({ pages: [okAfter], site: [] }))
  assert.deepEqual(
    fixedFail.fixed.map((i) => i.type),
    ['lighthouse-failed']
  )
  const skippedFail = buildDiff(
    buildReport({ pages: [failPage], site: [] }),
    buildReport({ pages: [await auditHtmlPage('https://a.test/page', GOOD_HTML)], site: [] })
  )
  assert.deepEqual(
    skippedFail.notRechecked.map((n) => [n.issue.type, n.reason]),
    [['lighthouse-failed', 'Lighthouse did not run']]
  )
})

test('diff: empty reports and reports with no pages in common', async () => {
  const empty = buildReport({ pages: [], site: [], now: BEFORE_TIME })
  const emptyDiff = buildDiff(empty, empty, { now: NOW })
  assert.deepEqual(emptyDiff.pages, { added: [], removed: [] })
  assert.deepEqual(emptyDiff.fixed, [])
  assert.deepEqual(emptyDiff.new, [])
  assert.deepEqual(emptyDiff.changed, [])
  assert.deepEqual(emptyDiff.notRechecked, [])
  assert.deepEqual(emptyDiff.notCheckedBefore, [])
  assert.deepEqual(emptyDiff.scores, { average: null, desktopAverage: null, pages: [] })

  const pA = await auditHtmlPage('https://a.test/one', GOOD_HTML.replace('<h1>Gentle Shampoo</h1>', ''))
  const pB = await auditHtmlPage('https://a.test/two', GOOD_HTML.replace('<h1>Gentle Shampoo</h1>', ''))
  const disjoint = buildDiff(buildReport({ pages: [pA], site: [] }), buildReport({ pages: [pB], site: [] }))
  assert.deepEqual(disjoint.pages, { added: ['https://a.test/two'], removed: ['https://a.test/one'] })
  assert.deepEqual(disjoint.fixed, [])
  assert.deepEqual(disjoint.new, [])
  assert.equal(disjoint.notRechecked.length, 1)
  assert.equal(disjoint.notRechecked[0].reason, 'page not audited')
  assert.equal(disjoint.notCheckedBefore.length, 1)
  assert.equal(disjoint.notCheckedBefore[0].reason, 'page not audited')
  assert.equal(disjoint.notCheckedBefore[0].issue.url, 'https://a.test/two')
})

test('diff: inserting a new failing element first reports the new element and matches shifted old ones', async () => {
  const beforeHtml = GOOD_HTML.replace(
    '<img src="/a.jpg" alt="Bottle" width="100" height="100">',
    '<img src="/old1.jpg" width="100" height="100"><img src="/old2.jpg" width="100" height="100">'
  )
  const afterHtml = GOOD_HTML.replace(
    '<img src="/a.jpg" alt="Bottle" width="100" height="100">',
    '<img src="/brandnew.jpg" width="100" height="100"><img src="/old1.jpg" width="100" height="100"><img src="/old2.jpg" width="100" height="100">'
  )
  const before = buildReport({ pages: [await auditHtmlPage('https://a.test/page', beforeHtml)], site: [] })
  const after = buildReport({ pages: [await auditHtmlPage('https://a.test/page', afterHtml)], site: [] })

  const diff = buildDiff(before, after)
  assert.deepEqual(diff.fixed, [])
  assert.deepEqual(diff.changed, [])
  assert.equal(diff.new.length, 1)
  assert.match(diff.new[0].html, /brandnew\.jpg/)
  assert.equal(diff.counts.unchanged.errors, 2)
  assert.deepEqual(diff.moved, [
    { beforeId: before.pages[0].issues[0].id, afterId: after.pages[0].issues[1].id },
    { beforeId: before.pages[0].issues[1].id, afterId: after.pages[0].issues[2].id }
  ])
})

test('diff: site issues are not re-checked when any of their pages has facts null in after', async () => {
  const pA = await auditHtmlPage('https://a.test/a', GOOD_HTML.replace('https://a.test/page', 'https://a.test/a'))
  const pB = await auditHtmlPage('https://a.test/b', GOOD_HTML.replace('https://a.test/page', 'https://a.test/b'))
  const outcomes = new Map([['https://a.test/dead', { status: 404, finalUrl: 'https://a.test/dead', redirects: [] }]])
  const before = buildReport({
    pages: [pA, pB],
    site: [...checkSite([pA, pB]), ...checkLinks([{ ...pB, links: ['https://a.test/dead'] }], outcomes)],
    coverage: withCoverage({ checkLinks: true })
  })
  const pBDown = await auditHtmlPage('https://a.test/b', '', { status: 500 })
  const after = buildReport({
    pages: [pA, pBDown],
    site: [],
    coverage: withCoverage({ checkLinks: true })
  })

  const diff = buildDiff(before, after)
  assert.deepEqual(diff.fixed, [])
  const reasons = new Map(diff.notRechecked.map(({ issue, reason }) => [issue.type, reason]))
  assert.equal(reasons.get('duplicate-title'), 'page checks did not run')
  assert.equal(reasons.get('broken-link'), 'page checks did not run')
})

test('diff: orphan-page count change matches on type and goes to changed instead of fixed + new', async () => {
  const p1 = await auditHtmlPage('https://a.test/one', GOOD_HTML.replace('https://a.test/page', 'https://a.test/one'))
  const p2 = await auditHtmlPage('https://a.test/two', GOOD_HTML.replace('https://a.test/page', 'https://a.test/two'))
  const listed = new Map([
    [p1.url, [{ sitemap: 'https://a.test/sitemap.xml', url: p1.url }]],
    [p2.url, [{ sitemap: 'https://a.test/sitemap.xml', url: p2.url }]]
  ])
  const outcomes = new Map([[p2.url, { status: 200, finalUrl: p2.url, redirects: [] }]])
  const before = buildReport({
    pages: [p1, p2],
    site: checkLinks([p1, p2], outcomes, { orphans: true, listed }),
    coverage: withCoverage({ checkLinks: true })
  })
  const after = buildReport({
    pages: [p1, p2],
    site: checkLinks([{ ...p1, links: [p2.url] }, p2], outcomes, { orphans: true, listed }),
    coverage: withCoverage({ checkLinks: true })
  })

  const diff = buildDiff(before, after)
  assert.deepEqual(diff.fixed, [])
  assert.deepEqual(diff.new, [])
  assert.equal(diff.changed.length, 1)
  assert.equal(diff.changed[0].before.context, '2 of 2 sitemap pages')
  assert.equal(diff.changed[0].after.context, '1 of 2 sitemap pages')
  assert.equal(diff.moved.length, 1)
})

test('diff: gone link issues are not re-checked when after hit the link check cap (unchecked > 0)', async () => {
  const p1 = await auditHtmlPage('https://a.test/1', GOOD_HTML.replace('https://a.test/page', 'https://a.test/1'))
  const outcomes = new Map([['https://a.test/dead', { status: 404, finalUrl: 'https://a.test/dead', redirects: [] }]])
  const before = buildReport({
    pages: [p1],
    site: checkLinks([{ ...p1, links: ['https://a.test/dead'] }], outcomes),
    coverage: { ...withCoverage({ checkLinks: true }), links: { checked: 1, unchecked: 0, complete: true } }
  })
  const after = buildReport({
    pages: [p1],
    site: [],
    coverage: { ...withCoverage({ checkLinks: true }), links: { checked: 500, unchecked: 12, complete: false } }
  })

  const diff = buildDiff(before, after)
  assert.deepEqual(diff.fixed, [])
  assert.deepEqual(
    diff.notRechecked.map(({ issue, reason }) => [issue.type, reason]),
    [['broken-link', 'not every link checked']]
  )
})

test('diff: an added page issue goes to notCheckedBefore with page not audited and counts.new stays 0', async () => {
  const bad = (url) =>
    GOOD_HTML.replace('https://a.test/page', url).replace(
      '<img src="/a.jpg" alt="Bottle" width="100" height="100">',
      '<img src="/a.jpg" width="100" height="100">'
    )
  const pageA = await auditHtmlPage('https://a.test/a', bad('https://a.test/a'))
  const pageB = await auditHtmlPage('https://a.test/b', bad('https://a.test/b'))
  const before = buildReport({ pages: [pageA], site: [] })
  const after = buildReport({ pages: [pageA, pageB], site: [] })

  const diff = buildDiff(before, after)
  assert.deepEqual(diff.new, [])
  assert.deepEqual(diff.counts.new, { errors: 0, warnings: 0, infos: 0 })
  assert.deepEqual(
    diff.notCheckedBefore.map(({ issue, reason }) => [issue.url, issue.type, reason]),
    [['https://a.test/b', 'missing-alt', 'page not audited']]
  )
  assert.deepEqual(diff.counts.notCheckedBefore, { errors: 1, warnings: 0, infos: 0 })
  assert.deepEqual(diff.rules, {})
})

test('diff: facts null, no Lighthouse and no links in before send after issues to notCheckedBefore', async () => {
  const badImg = GOOD_HTML.replace('<img src="/a.jpg" alt="Bottle" width="100" height="100">', '<img src="/a.jpg">')
  const before = buildReport({
    pages: [
      await auditHtmlPage('https://a.test/down', '', { status: 500 }),
      await auditHtmlPage('https://a.test/lh', GOOD_HTML)
    ],
    site: [],
    coverage: withCoverage({ checkLinks: false })
  })

  const pDownAfter = await auditHtmlPage('https://a.test/down', badImg)
  const pLhAfter = await auditHtmlPage('https://a.test/lh', GOOD_HTML)
  pLhAfter.lighthouse = lhSummary({ performance: 40 }, { lcp: 5000 })
  pLhAfter.issues.push(...lighthouseIssues(pLhAfter.url, pLhAfter.lighthouse, 'mobile'))
  const outcomes = new Map([
    ['https://a.test/broken', { status: 404, finalUrl: 'https://a.test/broken', redirects: [] }]
  ])
  const after = buildReport({
    pages: [pDownAfter, pLhAfter],
    site: checkLinks([{ ...pLhAfter, links: ['https://a.test/broken'] }], outcomes),
    coverage: withCoverage({ checkLinks: true, lighthouse: true })
  })

  const diff = buildDiff(before, after)
  assert.deepEqual(diff.new, [])
  assert.deepEqual(diff.counts.new, { errors: 0, warnings: 0, infos: 0 })
  const reasons = new Map(
    diff.notCheckedBefore.map(({ issue, reason }) => [`${issue.url ?? 'site'}:${issue.type}`, reason])
  )
  assert.equal(reasons.get('https://a.test/down:missing-alt'), 'page checks did not run')
  assert.equal(reasons.get('https://a.test/lh:lcp-slow'), 'Lighthouse did not run')
  assert.equal(reasons.get('https://a.test/lh:score-low-performance'), 'Lighthouse did not run')
  assert.equal(reasons.get('site:broken-link'), 'links not checked')
})

test('diff: sitemap issues are not compared when --sitemap changed between reports', async () => {
  const noindexHtml = GOOD_HTML.replace('<head>', '<head><meta name="robots" content="noindex">')
  const page = await auditHtmlPage('https://a.test/page', noindexHtml)
  const listed = new Map([[page.url, [{ sitemap: 'https://a.test/sitemap.xml', url: page.url }]]])
  const withSitemap = buildReport({
    pages: [page],
    site: checkSitemapEntries([page], listed),
    coverage: withCoverage({ sitemaps: ['https://a.test/sitemap.xml'] })
  })
  const withoutSitemap = buildReport({
    pages: [page],
    site: await checkSitemapDeclared([page], {
      load: async () => ({ status: 'ok', parser: { getSitemaps: () => [] } })
    }),
    coverage: withCoverage({ sitemaps: [] })
  })

  const dropped = buildDiff(withSitemap, withoutSitemap)
  assert.deepEqual(dropped.fixed, [])
  assert.deepEqual(dropped.new, [])
  assert.deepEqual(
    dropped.notRechecked.map(({ issue, reason }) => [issue.type, reason]),
    [['sitemap-url-noindex', 'sitemap setting changed']]
  )
  assert.deepEqual(
    dropped.notCheckedBefore.map(({ issue, reason }) => [issue.type, reason]),
    [['no-sitemap-declared', 'sitemap setting changed']]
  )

  const added = buildDiff(withoutSitemap, withSitemap)
  assert.deepEqual(added.fixed, [])
  assert.deepEqual(added.new, [])
  assert.deepEqual(
    added.notRechecked.map(({ issue, reason }) => [issue.type, reason]),
    [['no-sitemap-declared', 'sitemap setting changed']]
  )
  assert.deepEqual(
    added.notCheckedBefore.map(({ issue, reason }) => [issue.type, reason]),
    [['sitemap-url-noindex', 'sitemap setting changed']]
  )
})

test('diff: average scores cover only pages present in both reports', async () => {
  const home = await auditHtmlPage('https://a.test/', GOOD_HTML.replace('https://a.test/page', 'https://a.test/'))
  home.lighthouse = lhSummary({ performance: 90 })
  home.lighthouseDesktop = lhSummary({ performance: 95 })
  const blog = await auditHtmlPage(
    'https://a.test/blog',
    GOOD_HTML.replace('https://a.test/page', 'https://a.test/blog')
  )
  blog.lighthouse = lhSummary({ performance: 50 })
  blog.lighthouseDesktop = lhSummary({ performance: 55 })

  const diff = buildDiff(buildReport({ pages: [home, blog], site: [] }), buildReport({ pages: [home], site: [] }))
  assert.equal(diff.scores.average.before.performance, 90)
  assert.equal(diff.scores.average.after.performance, 90)
  assert.equal(diff.scores.average.delta.performance, 0)
  assert.equal(diff.scores.desktopAverage.delta.performance, 0)

  const reverse = buildDiff(buildReport({ pages: [home], site: [] }), buildReport({ pages: [home, blog], site: [] }))
  assert.equal(reverse.scores.average.delta.performance, 0)
  assert.equal(reverse.scores.desktopAverage.delta.performance, 0)

  // Shared page present in both reports, but Lighthouse ran on it only in before.
  const blogNoLh = { ...blog, lighthouse: undefined }
  const partial = buildDiff(
    buildReport({ pages: [home, blog], site: [] }),
    buildReport({ pages: [home, blogNoLh], site: [] })
  )
  assert.equal(partial.scores.average.before.performance, 90)
  assert.equal(partial.scores.average.after.performance, 90)
  assert.equal(partial.scores.average.delta.performance, 0)
  assert.equal(partial.scores.desktopAverage.before.performance, 75)
  assert.equal(partial.scores.desktopAverage.delta.performance, 0)
})

test('diff: new site issue with a shared page goes to new, while one on only added pages goes to notCheckedBefore', async () => {
  const html = (url, title) =>
    GOOD_HTML.replace('https://a.test/page', url).replace('Gentle Shampoo - Example Store', title)
  const pA = await auditHtmlPage('https://a.test/a', html('https://a.test/a', 'Home'))
  const pB = await auditHtmlPage('https://a.test/b', html('https://a.test/b', 'About'))
  const pC = await auditHtmlPage('https://a.test/c', html('https://a.test/c', 'New title'))
  const pD = await auditHtmlPage('https://a.test/d', html('https://a.test/d', 'New title'))
  const pEDown = await auditHtmlPage('https://a.test/e', '', { status: 500 })
  const pE = await auditHtmlPage('https://a.test/e', html('https://a.test/e', 'Recovered'))
  const outcomes = new Map([
    ['https://a.test/dead', { status: 404, finalUrl: 'https://a.test/dead', redirects: [] }],
    ['https://a.test/dead2', { status: 404, finalUrl: 'https://a.test/dead2', redirects: [] }]
  ])
  const before = buildReport({ pages: [pA, pB, pEDown], site: [], coverage: withCoverage({ checkLinks: true }) })
  const missingHsts = checkSite([pA, pB, pC]).find((issue) => issue.type === 'missing-hsts')
  const dupTitleAddedOnly = checkSite([pC, pD]).find((issue) => issue.type === 'duplicate-title')
  const after = buildReport({
    pages: [pA, pB, pC, pD, pE],
    site: [
      missingHsts,
      dupTitleAddedOnly,
      ...checkLinks(
        [
          { ...pA, links: ['https://a.test/dead'] },
          { ...pC, links: ['https://a.test/dead'] },
          { ...pE, links: ['https://a.test/dead2'] }
        ],
        outcomes
      )
    ],
    coverage: withCoverage({ checkLinks: true })
  })

  const diff = buildDiff(before, after)
  assert.deepEqual(diff.new.map((issue) => issue.type).toSorted(), ['broken-link', 'missing-hsts'])
  assert.deepEqual(
    diff.notCheckedBefore.map(({ issue, reason }) => [issue.type, reason]),
    [
      ['duplicate-title', 'page not audited'],
      ['broken-link', 'page checks did not run']
    ]
  )
})

test('diff: new link issues go to notCheckedBefore when before hit the link check cap (unchecked > 0)', async () => {
  const p1 = await auditHtmlPage('https://a.test/1', GOOD_HTML.replace('https://a.test/page', 'https://a.test/1'))
  const outcomes = new Map([['https://a.test/dead', { status: 404, finalUrl: 'https://a.test/dead', redirects: [] }]])
  const before = buildReport({
    pages: [p1],
    site: [],
    coverage: { ...withCoverage({ checkLinks: true }), links: { checked: 500, unchecked: 12, complete: false } }
  })
  const after = buildReport({
    pages: [p1],
    site: checkLinks([{ ...p1, links: ['https://a.test/dead'] }], outcomes),
    coverage: { ...withCoverage({ checkLinks: true }), links: { checked: 1, unchecked: 0, complete: true } }
  })

  const diff = buildDiff(before, after)
  assert.deepEqual(diff.new, [])
  assert.deepEqual(
    diff.notCheckedBefore.map(({ issue, reason }) => [issue.type, reason]),
    [['broken-link', 'not every link checked']]
  )
})
