import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { run } from '../src/cli.js'
import { buildDiff, DIFF_VERSION } from '../src/diff.js'
import { buildDigest, DIGEST_VERSION } from '../src/digest.js'
import { runLighthouse } from '../src/lighthouse.js'
import { buildReport, SCHEMA_VERSION } from '../src/report.js'
import { runAudit } from '../src/runner.js'
import { makeApp, waitForAudit } from './helpers/app.ts'
import { FIXTURE_HOST, mockFixtureFetch } from './helpers/fixture-fetch.js'

const schema = JSON.parse(await readFile(new URL('../schema/report.schema.json', import.meta.url), 'utf8'))
// allowUnionTypes: fields such as `actual` are a number or a string and `facts` an object or null.
const ajv = new Ajv2020({ strict: true, allowUnionTypes: true, allErrors: true })
addFormats(ajv)
const validate = ajv.compile(schema)
const errorsOf = (validator) => (validator.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`)
const check = (report) => {
  validate(report)
  return errorsOf(validate)
}
// The digest schema refers to the report schema for the parts they share.
const digestSchema = JSON.parse(await readFile(new URL('../schema/digest.schema.json', import.meta.url), 'utf8'))
const validateDigest = ajv.compile(digestSchema)
const checkDigest = (digest) => {
  validateDigest(digest)
  return errorsOf(validateDigest)
}
// The diff schema also refers to the report schema for issues, rules and summary.
const diffSchema = JSON.parse(await readFile(new URL('../schema/diff.schema.json', import.meta.url), 'utf8'))
const validateDiff = ajv.compile(diffSchema)
const checkDiff = (diff) => {
  validateDiff(diff)
  return errorsOf(validateDiff)
}

const url = (name) => `${FIXTURE_HOST}/${name}`

// Lighthouse through the real runLighthouse with a fake Chrome and a result with every optional field, so the
// summary is built by the code and not by hand. `behave(n)` says what the nth run does: a score, or 'fail'.
const FAILING = Array.from({ length: 12 }, (_, i) => `audit-${i}`)

const audit = (id, extra = {}) => ({ id, title: id, score: 0, scoreDisplayMode: 'binary', ...extra })

// An audit with a saving of every kind and an affected item with every field.
const UNUSED_CSS = audit('unused-css', {
  scoreDisplayMode: 'metricSavings',
  description: 'Remove unused rules. [Learn more](https://web.dev/x).',
  metricSavings: { LCP: 300, CLS: 0.02, INP: 0.2 },
  details: {
    overallSavingsMs: 100,
    overallSavingsBytes: 2048,
    items: [
      {
        url: 'a.css',
        sourceLocation: { url: 'a.css', line: 2 },
        node: { selector: 'div > b', snippet: '<b>', nodeLabel: 'Bold', explanation: 'Why' },
        label: 'c',
        wastedMs: 80,
        wastedBytes: 1000,
        totalBytes: 5000
      }
    ]
  }
})

const METRIC_AUDITS = {
  'first-contentful-paint': audit('first-contentful-paint', { score: 1, numericValue: 1000 }),
  'largest-contentful-paint': audit('largest-contentful-paint', { score: 1, numericValue: 5000 }),
  'total-blocking-time': audit('total-blocking-time', { score: 1, numericValue: 300 }),
  'cumulative-layout-shift': audit('cumulative-layout-shift', { score: 1, numericValue: 0.5 }),
  'speed-index': audit('speed-index', { score: 1 }),
  'lcp-breakdown-insight': audit('lcp-breakdown-insight', {
    scoreDisplayMode: 'informative',
    details: { type: 'list', items: [{ type: 'node', selector: 'main > img', snippet: '<img>' }] }
  })
}

function lhr(performance, formFactor = 'mobile') {
  return {
    lighthouseVersion: '13.5.0',
    configSettings: { formFactor },
    categories: {
      performance: { score: performance, auditRefs: [{ id: 'unused-css' }, ...FAILING.map((id) => ({ id }))] },
      accessibility: { score: null, auditRefs: [] },
      'best-practices': { score: 1, auditRefs: [] },
      seo: { score: 0.9, auditRefs: [] }
    },
    audits: {
      ...METRIC_AUDITS,
      'final-screenshot': audit('final-screenshot', {
        score: null,
        scoreDisplayMode: 'informative',
        details: { data: `data:image/jpeg;base64,${Buffer.from('vp').toString('base64')}` }
      }),
      'unused-css': UNUSED_CSS,
      ...Object.fromEntries(FAILING.map((id, i) => [id, audit(id, { score: i / 20 })]))
    },
    fullPageScreenshot: { screenshot: { data: `data:image/webp;base64,${Buffer.from('full').toString('base64')}` } },
    runWarnings: ['slow CPU']
  }
}

// A runner for run(): Lighthouse itself is real, Chrome and the Lighthouse call are fakes.
function lighthouseRunner(behave) {
  let n = 0
  const lighthouse = async (_url, _flags, config) => {
    const outcome = behave(n++)
    if (outcome === 'fail') throw new Error('Chrome crashed')
    return { lhr: lhr(outcome, config?.settings?.formFactor ?? 'mobile') }
  }
  const launch = async () => ({ port: 1, kill: async () => {} })
  return (urls, options) => runLighthouse(urls, { ...options, launch, lighthouse })
}

// Pages that between them produce every kind of issue, an unreachable page and a page without HTML.
const NAMES = [
  'good.html',
  'bad-missing.html',
  'bad-overlong.html',
  'bad-images.html',
  'bad-markup.html',
  'bad-canonical.html',
  'bad-empty.html',
  'duplicate.html',
  'noindex.html',
  'noindex-header.html',
  'blocked.html',
  'ai-blocked.html',
  'snippets.html',
  'article.html',
  'rich.html',
  'product.html',
  'product-variants.html',
  'product-conflict.html',
  'hreflang.html',
  'hreflang-fi.html',
  'bad-hreflang.html',
  'weak-headers.html',
  'links.html',
  'redirect-twice',
  'not-html',
  'missing-page',
  'timeout'
]

// Every kind of page and issue the fixtures produce, plus both Lighthouse levels.
async function fullReport(t, extra = [], behave = (n) => 0.4 + (n % 2) / 10) {
  mockFixtureFetch(t)
  const out = []
  t.mock.method(console, 'log', (...a) => out.push(a.join(' ')))
  t.mock.method(console, 'error', () => {})
  const lighthouse = lighthouseRunner(behave)
  const args = [
    ...NAMES.map(url),
    '--sitemap',
    url('sitemap.xml'),
    '--sitemap',
    url('sitemap-quality.xml'),
    '--urls-file',
    new URL('./fixtures/urls.txt', import.meta.url).pathname,
    '--lighthouse',
    '--lighthouse-page',
    url('good.html'),
    '--lighthouse-runs',
    '2',
    '--check-links',
    '--json',
    '--delay',
    '0',
    ...extra
  ]
  await run(args, { lighthouse })
  return JSON.parse(out[0])
}

// A folder for --content that is removed after the test.
async function contentDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pageaudit-schema-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('schema: a report with every kind of page, issue and Lighthouse level matches it', async (t) => {
  const report = await fullReport(t, ['--content', await contentDir(t)])
  assert.deepEqual(check(report), [])
  assert.equal(report.schemaVersion, SCHEMA_VERSION)
  assert.equal(schema.properties.schemaVersion.const, SCHEMA_VERSION)
  // The report must actually contain what the schema describes, or this test proves little.
  assert.ok(report.pages.some((p) => p.lighthouse?.audits[0]?.items))
  assert.ok(report.pages.some((p) => p.lighthouse && !p.lighthouse.audits[0]?.items))
  assert.ok(report.pages.some((p) => p.facts === null))
  assert.ok(report.pages.some((p) => p.content))
  assert.ok(report.pages.some((p) => p.screenshots?.viewport && p.screenshots?.fullPage))
  assert.ok(report.site.length > 0 && report.skipped.length > 0)
  const siteTypes = new Set(report.site.map((issue) => issue.type))
  // No orphan-page: the /timeout page's links are unknown, so it is rightly not looked for. Its shape is the same.
  for (const type of ['broken-link', 'link-target-unreachable', 'link-to-redirect', 'link-to-non-canonical']) {
    assert.ok(siteTypes.has(type), type)
  }
  assert.ok(report.pages.flatMap((p) => p.issues).some((i) => i.selector && i.html && i.parentHtml))
  assert.ok(report.pages.flatMap((p) => p.issues).some((i) => i.actual !== undefined && i.expected))
  assert.ok(report.lighthouseAudits)
})

test('schema: the digest of a report with every kind of page, issue and Lighthouse level matches it', async (t) => {
  const report = await fullReport(t, ['--content', await contentDir(t)])
  const contentFiles = new Map(report.pages.filter((p) => p.content).map((p) => [p.url, p.content]))
  const screenshotFiles = new Map(report.pages.filter((p) => p.screenshots).map((p) => [p.url, p.screenshots]))
  const digest = buildDigest(report, { reportPath: 'report.json', contentFiles, screenshotFiles })
  assert.deepEqual(checkDigest(digest), [])
  assert.equal(digestSchema.properties.digestVersion.const, DIGEST_VERSION)
  // The digest must actually contain what the schema describes, or this test proves little.
  assert.ok(digest.coverage && digest.scores && digest.lighthouseAudits.length > 0)
  assert.ok(digest.findings.flatMap((f) => f.variants).some((v) => v.selector && v.html))
  assert.ok(digest.findings.flatMap((f) => f.variants).some((v) => v.actual !== undefined && v.expected))
  assert.ok(digest.pages.some((p) => p.status === null) && digest.pages.some((p) => p.finalUrl && p.scores))
  assert.ok(digest.pages.some((p) => p.content))
  assert.ok(digest.pages.some((p) => p.screenshots?.viewport && p.screenshots?.fullPage))
  assert.ok(digest.skipped.length > 0)
})

test('schema: a --lighthouse-device both report and its digest match both schemas', async (t) => {
  const report = await fullReport(t, ['--lighthouse-device', 'both', '--content', await contentDir(t)])
  assert.deepEqual(check(report), [])
  assert.equal(report.coverage.settings.lighthouseDevice, 'both')
  assert.ok(report.pages.some((p) => p.lighthouse?.formFactor === 'mobile'))
  assert.ok(report.pages.some((p) => p.lighthouseDesktop?.formFactor === 'desktop'))
  assert.ok(report.pages.some((p) => p.desktopScreenshots?.viewport && p.desktopScreenshots?.fullPage))
  const contentFiles = new Map(report.pages.filter((p) => p.content).map((p) => [p.url, p.content]))
  const screenshotFiles = new Map(report.pages.filter((p) => p.screenshots).map((p) => [p.url, p.screenshots]))
  const desktopScreenshotFiles = new Map(
    report.pages.filter((p) => p.desktopScreenshots).map((p) => [p.url, p.desktopScreenshots])
  )
  const digest = buildDigest(report, {
    reportPath: 'report.json',
    contentFiles,
    screenshotFiles,
    desktopScreenshotFiles
  })
  assert.deepEqual(checkDigest(digest), [])
  assert.ok(digest.scores && digest.desktopScores)
  assert.ok(digest.lighthouseAudits.length > 0 && digest.desktopLighthouseAudits.length > 0)
  assert.ok(digest.pages.some((p) => p.desktop?.scores))
  assert.ok(digest.pages.some((p) => p.desktopScreenshots?.viewport && p.desktopScreenshots?.fullPage))
})

test('schema: a digest that cut its lists matches it', () => {
  // Seven pages, each with a missing alt on its own element and its own message, so the finding has more messages
  // and variants than it shows.
  const pages = Array.from({ length: 7 }, (_, i) => {
    const url = `https://a.test/${i}`
    const issue = {
      url,
      type: 'missing-alt',
      severity: 'error',
      category: 'accessibility',
      source: 'https://www.w3.org/WAI/tutorials/images/',
      message: `Image ${i} missing alt attribute`,
      context: '<img>',
      selector: `#i${i}`
    }
    return { url, finalUrl: url, status: 200, redirects: [], issues: [issue], facts: null }
  })
  const skipped = Array.from({ length: 7 }, (_, i) => ({ input: `x${i}`, source: 'argument', reason: 'not a URL' }))
  const digest = buildDigest(buildReport({ pages, site: [], skipped }))
  assert.deepEqual(checkDigest(digest), [])
  assert.deepEqual([digest.findings[0].moreMessages, digest.findings[0].moreVariants, digest.moreSkipped], [4, 2, 2])
})

test('schema: Lighthouse output built by the real code matches, with the summary fields the schema lists', async (t) => {
  const report = await fullReport(t)
  const summary = report.pages.find((p) => p.lighthouse?.audits[0]?.items).lighthouse
  assert.equal(summary.runs, 2)
  assert.ok(summary.scoreSpread.performance)
  assert.equal(summary.lcpElement.selector, 'main > img')
  assert.ok(summary.omittedAudits > 0)
  const audit = summary.audits.find((a) => a.id === 'unused-css')
  assert.deepEqual(Object.keys(audit.savings).toSorted(), ['bytes', 'metrics', 'ms'])
  assert.deepEqual(Object.keys(audit.savings.metrics).toSorted(), ['cls', 'lcp'])
  assert.deepEqual(Object.keys(audit.items[0]).toSorted(), [
    'explanation',
    'label',
    'line',
    'nodeLabel',
    'selector',
    'snippet',
    'totalBytes',
    'url',
    'wastedBytes',
    'wastedMs'
  ])
})

test('schema: failed Lighthouse runs match it - partial, total and a page that gave no HTML', async (t) => {
  const partial = await fullReport(t, ['--lighthouse-runs', '3'], (n) => (n % 3 === 0 ? 0.5 : 'fail'))
  assert.deepEqual(check(partial), [])
  assert.ok(partial.pages.some((p) => p.lighthouse?.runs === 1))
  const total = await fullReport(t, [], () => 'fail')
  assert.deepEqual(check(total), [])
  const failed = total.pages.filter((p) => p.lighthouse === null)
  assert.ok(failed.length > 0)
  for (const page of failed) assert.ok(page.issues.some((i) => i.type === 'lighthouse-failed' && i.id))
})

test('schema: a report without Lighthouse matches it', async (t) => {
  mockFixtureFetch(t)
  const out = []
  t.mock.method(console, 'log', (...a) => out.push(a.join(' ')))
  await run([url('good.html'), '--json', '--delay', '0'])
  const report = JSON.parse(out[0])
  assert.deepEqual(check(report), [])
  assert.equal('lighthouseAudits' in report, false)
})

const lighthouseOf = (r) => r.pages.find((p) => p.lighthouse).lighthouse

// Each change makes a valid report invalid, so the schema is strict enough to notice drift.
const BREAKING = {
  'an unknown top-level field': (r) => (r.extra = 1),
  'a missing schemaVersion': (r) => delete r.schemaVersion,
  'another schemaVersion': (r) => (r.schemaVersion = 2),
  'an unknown severity': (r) => (r.pages[0].issues[0].severity = 'fatal'),
  'an unknown issue field': (r) => (r.pages[0].issues[0].surprise = true),
  'a site issue without urls': (r) => delete r.site[0].urls,
  'a mistyped fact': (r) => (r.pages[0].facts.wordCount = '5'),
  'a negative count': (r) => (r.summary.errors = -1),
  'a mistyped metric': (r) => (lighthouseOf(r).metrics.lcp = 'slow'),
  'an unknown audit field': (r) => (lighthouseOf(r).audits[0].junk = 1),
  'a final URL without a status': (r) => (r.pages.find((p) => p.status === null).finalUrl = 'https://a.test/'),
  'an issue without an id': (r) => delete r.pages.find((p) => p.issues.length).issues[0].id,
  "an audit category outside Lighthouse's four": (r) => (lighthouseOf(r).audits[0].category = 'best-practice'),
  'no successful run': (r) => (lighthouseOf(r).runs = 0),
  'more audits than the cap': (r) => (lighthouseOf(r).audits = Array(11).fill(lighthouseOf(r).audits[0]))
}

test('schema: drift is caught - unknown, missing and mistyped fields all fail', async (t) => {
  const report = await fullReport(t)
  assert.deepEqual(check(report), [])
  for (const [name, change] of Object.entries(BREAKING)) {
    const copy = structuredClone(report)
    change(copy)
    assert.notDeepEqual(check(copy), [], name)
  }
})

// The fixture pages a check through the server completes. It gives up on a page it cannot fetch or that is not HTML.
const SERVER_PAGES = NAMES.filter((name) => name.endsWith('.html'))

// Checks each page through the server and returns the app and the audits as GET /audits/:id answers them.
async function serverAudits(t, names) {
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.215.14', family: 4 }])
  mockFixtureFetch(t)
  const app = makeApp(t)
  const audits = []
  for (const name of names) {
    const { id } = (await app.inject({ method: 'POST', url: '/audits', body: { url: url(name) } })).json()
    audits.push(await waitForAudit(app, id))
  }
  return { app, audits }
}

test('schema: the result the server stores and returns for a page matches it', async (t) => {
  const { app, audits } = await serverAudits(t, SERVER_PAGES)
  for (const audit of audits) {
    assert.equal(audit.status, 'completed', audit.url)
    assert.deepEqual(check(audit.result), [], audit.url)
    // Only the fields of the report, never the runner's links and response.
    assert.deepEqual(Object.keys(audit.result.pages[0]).toSorted(), schema.$defs.page.required.toSorted())
    const { result } = app.db.prepare('SELECT result FROM audits WHERE id = ?').get(audit.id)
    assert.deepEqual(JSON.parse(result), audit.result)
  }
})

test('schema: a result an older server stored as the runner page is returned in the report shape', async (t) => {
  const { app } = await serverAudits(t, [])
  await app.ready()
  const [page] = await runAudit([url('bad-overlong.html')], { pace: async () => {} })
  assert.ok(page.links && 'response' in page)
  app.db
    .prepare(
      `INSERT INTO audits (id, url, status, result, created_at) VALUES ('old', ?, 'completed', ?, '2026-11-01 10:00:00')`
    )
    .run(url('bad-overlong.html'), JSON.stringify(page))

  const audit = (await app.inject({ method: 'GET', url: '/audits/old' })).json()

  assert.deepEqual(check(audit.result), [])
  assert.equal(audit.result.generatedAt, '2026-11-01T10:00:00.000Z')
  assert.deepEqual(audit.result.pages[0].issues, page.issues)
})

test('schema: diff outputs validate against diff.schema.json and reject extra fields', async (t) => {
  const before = await fullReport(t, ['--lighthouse-device', 'both'], (n) => 0.4 + (n % 2) / 10)
  const after = structuredClone(before)
  // Produce every diff bucket: removed page, added page, fixed issue, new issue, changed issue, moved id and scores.
  const removed = after.pages.pop()
  const addedUrl = `${FIXTURE_HOST}/added-page`
  after.pages.push({
    ...removed,
    url: addedUrl,
    finalUrl: addedUrl,
    issues: removed.issues.map((item) => ({ ...item, id: `${item.id}-added`, url: addedUrl }))
  })
  const badPage = after.pages.find((p) => p.issues.length > 1)
  badPage.issues.shift()
  badPage.issues[0] = {
    ...badPage.issues[0],
    id: `${badPage.issues[0].id}-moved`,
    message: `${badPage.issues[0].message} (changed)`
  }
  const lhPage = after.pages.find((p) => p.lighthouse && p.lighthouseDesktop)
  lhPage.lighthouse.scores.performance = 90
  lhPage.lighthouseDesktop.scores.performance = 95

  const diff = buildDiff(before, after, { beforePath: 'before.json', afterPath: 'after.json' })
  assert.deepEqual(checkDiff(diff), [])
  assert.equal(diffSchema.properties.diffVersion.const, DIFF_VERSION)
  assert.ok(diff.fixed.length > 0)
  assert.ok(diff.changed.length > 0)
  assert.ok(diff.moved.length > 0)
  assert.ok(diff.notRechecked.length > 0)
  assert.ok(diff.notCheckedBefore.length > 0)
  assert.ok(diff.scores.average && diff.scores.desktopAverage && diff.scores.pages.length > 0)

  const extra = structuredClone(diff)
  extra.surprise = true
  assert.notDeepEqual(checkDiff(extra), [])
})
