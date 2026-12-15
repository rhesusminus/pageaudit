import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { ADVICE } from '../src/advice.js'
import { buildDiff } from '../src/diff.js'
import { diffVerdict, renderDiffHtml } from '../src/html/diff.js'
import { escapeHtml, markup, raw } from '../src/html/escape.js'
import { formatPageDate } from '../src/html/format.js'
import { metricBand, siteWideIssues, verdict } from '../src/html/model.js'
import { renderHtml } from '../src/html/render.js'
import { averageScores, groupIssues, pageHealth, pagesWithSiteIssues } from '../src/overview.js'
import { buildReport } from '../src/report.js'
import { SOURCES } from '../src/sources.js'

const issue = (type, severity, extra = {}) => ({
  url: 'https://a.test/',
  type,
  severity,
  category: 'seo',
  source: 'https://developers.google.com/search/docs/appearance/title-link',
  message: `Message for ${type}`,
  context: '<head>',
  ...extra
})

const facts = {
  title: 'Home',
  description: null,
  h1s: ['Welcome'],
  canonical: null,
  lang: 'en',
  viewport: null,
  robots: null,
  robotsHeader: null,
  nosnippetElements: 0,
  headings: [{ level: 1, text: 'Welcome', excerpt: 'Hello there' }],
  wordCount: 120,
  mainText: null,
  links: { internal: 1, external: 0, nofollow: 0 },
  linkSamples: [{ href: 'https://a.test/b', text: 'Other page', internal: true, nofollow: false }],
  images: { total: 2, missingAlt: 1 },
  imageSamples: [{ src: 'https://a.test/x.png', alt: null, context: 'Next to the logo' }],
  openGraph: { title: null, description: null, image: null, type: null, url: null },
  twitterCard: null,
  jsonLdTypes: ['Organization'],
  hreflang: [{ lang: 'fi', href: 'https://a.test/fi' }],
  jsonLd: [],
  dates: { published: null, modified: null, lastModified: null, sitemapLastmod: null },
  author: null,
  products: [],
  platform: null
}
const lighthouse = {
  scores: { performance: 95, accessibility: 60, 'best-practices': 30, seo: null },
  metrics: { fcp: 900, lcp: 3000, tbt: 700, cls: 0.3, speedIndex: null },
  audits: [{ id: 'a', category: 'seo', title: 'Fix the thing', score: 10, displayValue: '3 KiB', items: [] }],
  warnings: []
}
const page = (url, issues, extra = {}) => ({
  url,
  finalUrl: url,
  status: 200,
  redirects: [],
  issues: issues.map((i) => ({ ...i, url })),
  facts,
  ...extra
})

const PAGES = [
  page('https://a.test/', [issue('missing-description', 'warning'), issue('http-status', 'error')], { lighthouse }),
  page('https://a.test/b', [issue('missing-description', 'warning')]),
  page('https://a.test/clean', [])
]
const SITE = [
  {
    ...issue('duplicate-title', 'warning'),
    url: undefined,
    urls: ['https://a.test/', 'https://a.test/b'],
    context: 'Same title'
  }
]
const NOW = new Date('2026-10-05T10:00:00Z')
const report = buildReport({ pages: PAGES, site: SITE, now: NOW })

test('html tag: escapes values, joins arrays and passes raw markup through', () => {
  const unsafe = '<b>"x" & \'y\'</b>'
  const text = String(markup`<p>${unsafe}</p>`)
  assert.equal(text, '<p>&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;</p>')
  const list = String(markup`${[raw('<i>1</i>'), 2, null, false]}`)
  assert.equal(list, '<i>1</i>2')
  assert.equal(escapeHtml('<'), '&lt;')
})

test('groupIssues: one group per type, worst first, with page and site issues together', () => {
  const groups = groupIssues(report)
  assert.deepEqual(
    groups.map((g) => [g.type, g.severity, g.urls.length]),
    [
      ['http-status', 'error', 1],
      ['duplicate-title', 'warning', 2],
      ['missing-description', 'warning', 2]
    ]
  )
})

test('pageHealth, averageScores, verdict and metricBand', () => {
  const health = pageHealth(report.pages)
  assert.deepEqual(health, { errors: 1, warnings: 1, clean: 1 })
  assert.match(verdict(report.summary, health), /^1 page out of 3 has problems/)
  assert.match(verdict({ pages: 2 }, { errors: 0, warnings: 0, clean: 2 }), /^No problems found on 2 pages/)
  assert.deepEqual(averageScores(report.pages), {
    pages: 1,
    scores: { performance: 95, accessibility: 60, 'best-practices': 30, seo: null }
  })
  assert.equal(averageScores([PAGES[1]]), null)
  assert.deepEqual(
    [2500, 3000, 4000, 4001, null].map((value) => metricBand('lcp', value)),
    ['good', 'average', 'average', 'poor', 'unknown']
  )
})

test('renderHtml: has every section, the branding and the page facts', () => {
  const out = renderHtml(report, {
    title: 'Site check',
    client: 'Acme Oy',
    logo: 'data:image/png;base64,AAAA',
    timeZone: 'UTC'
  })
  assert.match(out, /<title>Site check - Acme Oy<\/title>/)
  assert.match(out, /<h1>\s*Site check\s*<\/h1>/)
  assert.match(out, /<p class="client">\s*Acme Oy\s*<\/p>/)
  assert.match(out, /<img\s+class="logo"\s+src="data:image\/png;base64,AAAA"\s+alt=""/)
  assert.match(out, /5 October 2026/)
  for (const id of ['summary', 'fixes', 'pages', 'method']) assert.match(out, new RegExp(`<h2 id="${id}">`))
  assert.match(out, /The page returns an error/)
  assert.match(out, /How to fix:/)
  assert.match(out, /Fix the thing/)
  assert.match(out, /No problems found on this page/)
})

test('renderHtml: defaults to a plain title without a client or logo', () => {
  const out = renderHtml(report)
  assert.match(out, /<title>Website audit<\/title>/)
  assert.doesNotMatch(out, /class="client"|class="logo"/)
})

test('renderHtml: text from audited sites is escaped', () => {
  const evil = '<script>alert(1)</script> "quoted"'
  const bad = page('https://a.test/x?q="><script>', [issue('missing-title', 'error', { context: evil })], {
    facts: { ...facts, title: evil }
  })
  const out = renderHtml(buildReport({ pages: [bad], site: [], now: NOW }), { title: evil, client: evil })
  assert.doesNotMatch(out, /<script>alert/)
  assert.doesNotMatch(out, /x\?q="><script>/)
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  // The only script element is the print helper.
  assert.equal(out.match(/<script/g).length, 1)
})

test('renderHtml: is self-contained and links only with http(s) or none', () => {
  const out = renderHtml(report, { logo: 'data:image/png;base64,AAAA' })
  assert.doesNotMatch(out, /<link\b|@import|url\(|<script[^>]*\bsrc=|<iframe/i)
  const sources = [...out.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((m) => m[1])
  assert.ok(sources.length > 0)
  assert.ok(sources.every((value) => /^(https?:\/\/|data:image\/)/.test(value)))
})

test('renderHtml: a report with no problems and no Lighthouse data still renders', () => {
  const clean = buildReport({ pages: [page('https://a.test/', [])], site: [], now: NOW })
  const out = renderHtml(clean)
  assert.match(out, /Nothing to fix/)
  assert.doesNotMatch(out, /class="rings"/)
})

test('renderHtml: a page that could not be fetched has no facts and says so', () => {
  const failed = page('https://a.test/', [issue('fetch-failed', 'error')], {
    status: null,
    finalUrl: null,
    facts: null
  })
  const out = renderHtml(buildReport({ pages: [failed], site: [], now: NOW }))
  assert.match(out, /Not reachable/)
  assert.doesNotMatch(out, /class="facts"/)
})

// Every issue type a check can produce needs plain-language wording.
test('advice: covers every issue type in the checks and in Lighthouse', async () => {
  const files = ['src/lighthouse.js', 'src/lighthouse-issues.js']
  const dir = new URL('../src/checks/', import.meta.url)
  for (const entry of await readdir(dir, { recursive: true }))
    if (entry.endsWith('.js')) files.push(`src/checks/${entry}`)
  const types = new Set()
  for (const file of files) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8')
    for (const match of source.matchAll(/\btype: '([a-z0-9-]+)'/g)) types.add(match[1])
  }
  assert.ok(types.size > 25, `found only ${types.size} issue types`)
  const missing = [...types].filter((type) => !ADVICE[type])
  assert.deepEqual(missing, [])
  for (const { title, why, fix } of Object.values(ADVICE)) assert.ok(title && why && fix)
})

const wrap = (pages, site = [], skipped = []) => buildReport({ pages, site, skipped, now: NOW })
const bareLogo = 'data:image/png;base64,AAAA'

test('renderHtml: the logo is described only when no client name is shown next to it', () => {
  assert.match(renderHtml(report, { logo: bareLogo }), /alt="Logo"/)
  assert.match(renderHtml(report, { logo: bareLogo, client: 'Acme' }), /alt=""/)
})

test('renderHtml: the date uses the given time zone', () => {
  const late = buildReport({ pages: PAGES, site: [], now: new Date('2026-10-05T22:30:00Z') })
  assert.match(renderHtml(late, { timeZone: 'UTC' }), /5 October 2026/)
  assert.match(renderHtml(late, { timeZone: 'Europe/Helsinki' }), /6 October 2026/)
})

test('renderHtml: site-wide problems alone never make a page or the verdict "clean"', () => {
  const pages = [page('https://a.test/', []), page('https://a.test/b', [])]
  const site = [{ ...issue('duplicate-title', 'warning'), url: undefined, urls: pages.map((p) => p.url) }]
  const out = renderHtml(wrap(pages, site))
  assert.match(out, /No serious problems\. 2 pages could still be improved/)
  assert.doesNotMatch(out, /No problems found/)
  assert.equal(out.match(/Several pages share the same title/g).length, 3)
  assert.deepEqual(pageHealth(pagesWithSiteIssues({ pages, site })), { errors: 0, warnings: 2, clean: 0 })
})

test('pagesWithSiteIssues: each page gets the site issues listing it once, in report order', () => {
  const pages = [page('https://a.test/', [issue('missing-h1', 'warning')]), page('https://a.test/b', [])]
  const title = {
    ...issue('duplicate-title', 'warning'),
    urls: ['https://a.test/b', 'https://a.test/', 'https://a.test/b']
  }
  const robots = { ...issue('blocked-by-robots', 'warning'), urls: ['https://a.test/b'] }
  const [home, other] = pagesWithSiteIssues({ pages, site: [title, robots] })
  assert.deepEqual(
    home.issues.map((i) => i.type),
    ['missing-h1', 'duplicate-title']
  )
  assert.deepEqual(other.issues, [title, robots])
})

test('renderHtml: a site issue on no audited page, like a sitemap file, still moves the verdict', () => {
  const pages = [page('https://a.test/', [])]
  const site = [{ ...issue('sitemap-too-large', 'error'), urls: ['https://a.test/s.xml'] }]
  assert.deepEqual(siteWideIssues({ pages, site }), site)
  assert.deepEqual(siteWideIssues({ pages, site: [{ ...site[0], urls: ['https://a.test/'] }] }), [])
  const out = renderHtml(wrap(pages, site))
  assert.match(out, /1 site-wide problem should be fixed first/)
  assert.doesNotMatch(out, /No problems found on 1 page\./)
})

test('averageScores: inputs that redirect to one page count as one Lighthouse run', () => {
  const shared = { ...PAGES[0], url: 'http://a.test/' }
  const other = {
    ...PAGES[0],
    url: 'https://a.test/other',
    finalUrl: 'https://a.test/other',
    lighthouse: { ...lighthouse, scores: { performance: 55 } }
  }
  const result = averageScores([PAGES[0], shared, other])
  assert.equal(result.pages, 2)
  assert.equal(result.scores.performance, 75)
})

test('renderHtml: only http(s) addresses become links, whatever the report says', () => {
  const evil = page('https://a.test/', [issue('missing-title', 'error', { source: 'data:text/html,<b>x</b>' })], {
    finalUrl: 'javascript:alert(1)'
  })
  const out = renderHtml(wrap([evil]))
  assert.doesNotMatch(out, /href="(javascript|data):/i)
  assert.match(out, /javascript:alert\(1\)/)
})

test('renderHtml: mentions skipped inputs and a --limit that cut the list', () => {
  const skipped = [{ input: 'ftp://x', source: 'urls.txt:3', reason: 'not an http or https URL' }]
  const limited = { ...wrap([page('https://a.test/', [])], [], skipped), coverage: { urls: { found: 5, audited: 1 } } }
  const out = renderHtml(limited)
  assert.match(out, /Audited 1 page out of 5 found/)
  assert.match(out, /1 address could not be used and was skipped/)
  assert.match(out, /ftp:\/\/x/)
  const plain = renderHtml(wrap([page('https://a.test/', [])]))
  assert.doesNotMatch(plain, /class="skipped"|found, as asked/)
})

test('renderHtml: a zero score draws no arc, and page names are headings', () => {
  const zero = page('https://a.test/', [], { lighthouse: { ...lighthouse, scores: { performance: 0, seo: 80 } } })
  const out = renderHtml(wrap([zero]))
  assert.equal(out.match(/class="arc"/g).length, 1)
  assert.match(out, /<h3 class="page-url">\s*https:\/\/a\.test\/\s*<\/h3>/)
  assert.match(out, /<h4>\s*Speed and quality test\s*<\/h4>/)
  assert.match(out, /10\/100/)
})

test('renderHtml: the findings left out by the cap are counted in the "more" note', () => {
  const audits = Array.from({ length: 12 }, (_, i) => ({ ...lighthouse.audits[0], id: `a${i}` }))
  const out = renderHtml(
    wrap([page('https://a.test/', [], { lighthouse: { ...lighthouse, audits, omittedAudits: 5 } })])
  )
  assert.match(out, /9 more findings not listed here/)
})

test('renderHtml: a Lighthouse audit keeps its title, value and category in one row next to the score', () => {
  const out = renderHtml(report)
  assert.match(
    out,
    /<span class="audit-score">10\/100<\/span>\s*<div class="audit-body">\s*<p class="audit-head">\s*<span class="audit-title">Fix the thing<\/span>\s*<span class="note">3 KiB<\/span>\s*<span class="note audit-category">Search \(SEO\)<\/span>\s*<\/p>/
  )
})

test('renderHtml: each Lighthouse warning is listed after the audits, escaped', () => {
  const warnings = ['The test URL was redirected to <b>https://a.test/</b>.', 'Audit x failed: unknown error']
  const out = renderHtml(wrap([page('https://a.test/', [], { lighthouse: { ...lighthouse, warnings } })]))
  assert.equal(out.match(/<span class="sev sev-warning">Lighthouse warning<\/span>/g).length, 2)
  assert.match(out, /redirected to &lt;b&gt;https:\/\/a\.test\/&lt;\/b&gt;\./)
  assert.ok(out.indexOf('class="audits"') < out.indexOf('class="lh-warnings"'))
  assert.doesNotMatch(renderHtml(report), /class="lh-warnings"|Lighthouse warning/)
})

test('renderHtml: the Lighthouse issue types show their advice and escape the element', () => {
  const issues = [
    { ...issue('lcp-slow', 'warning'), context: '<h1 class="x">Hi</h1>', category: 'performance' },
    { ...issue('score-low-performance', 'info'), context: 'performance 40', category: 'performance' }
  ]
  const out = renderHtml(wrap([page('https://a.test/', issues)]))
  assert.match(out, /The main content appears slowly/)
  assert.match(out, /The page scores low on speed/)
  assert.match(out, /&lt;h1 class=&quot;x&quot;&gt;Hi&lt;\/h1&gt;/)
  assert.doesNotMatch(out, /<h1 class="x">/)
})

test('renderHtml: an issue with an element shows its selector, markup and measurement, escaped', () => {
  const found = issue('title-too-long', 'warning', {
    selector: 'html > head > title',
    html: '<title><script>alert(1)</script></title>',
    parentHtml: '<head>...</head>',
    actual: 74,
    expected: 'at most 60 characters'
  })
  const out = renderHtml(wrap([page('https://a.test/', [found])]))
  assert.match(out, /Show the element/)
  assert.match(out, /html &gt; head &gt; title/)
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.doesNotMatch(out, /<script>alert/)
  assert.match(out, /Found 74, expected at most 60 characters\./)
  // Once, under "Show where": the page card does not repeat it.
  assert.equal(out.match(/Show the element/g).length, 1)
  assert.doesNotMatch(renderHtml(report), /Show the (element|measurement)/)
})

test('renderHtml: a measurement with no found value says only what was expected', () => {
  const issues = [
    issue('missing-x-default', 'info', { expected: '<link hreflang="x-default">' }),
    issue('relative-hreflang', 'warning', { selector: 'link', actual: '', expected: 'an absolute URL' })
  ]
  const out = renderHtml(wrap([page('https://a.test/', issues)]))
  assert.match(out, /<p class="note">Expected &lt;link hreflang=&quot;x-default&quot;&gt;\.<\/p>/)
  assert.match(out, /<p class="note">Expected an absolute URL\.<\/p>/)
  assert.doesNotMatch(out, /Found/)
})

test('renderHtml: a problem with advice shows the technical message once, or each one where they differ', () => {
  const affected = (out) =>
    out.slice(out.indexOf('<summary>Show where</summary>'), out.indexOf('</ul>', out.indexOf('class="affected"')))
  const same = renderHtml(
    wrap([
      page('https://a.test/1', [issue('missing-alt', 'error')]),
      page('https://a.test/2', [issue('missing-alt', 'error')])
    ])
  )
  assert.equal(affected(same).match(/Message for missing-alt/g).length, 1)
  const differ = renderHtml(
    wrap([
      page('https://a.test/1', [issue('product-details-missing', 'info', { message: 'Leaves out brand' })]),
      page('https://a.test/2', [issue('product-details-missing', 'info', { message: 'Leaves out availability' })])
    ])
  )
  assert.match(affected(differ), /<span class="note">Leaves out brand<\/span>/)
  assert.match(affected(differ), /<span class="note">Leaves out availability<\/span>/)
})

test('renderHtml: element details are shown for the first 20 hits of a problem only', () => {
  const pages = Array.from({ length: 25 }, (_, i) =>
    page(`https://a.test/${i}`, [issue('missing-alt', 'warning', { selector: 'img', html: '<img>' })])
  )
  const out = renderHtml(wrap(pages))
  const group = out.slice(out.indexOf('class="affected"'), out.indexOf('</ul>', out.indexOf('class="affected"')))
  assert.equal(group.match(/Show the element/g).length, 20)
  assert.equal(group.match(/<li>/g).length, 25)
  assert.match(out, /Element details are shown for the first 20 of 25/)
})

const detailedLighthouse = {
  ...lighthouse,
  lighthouseVersion: '12.0.0',
  formFactor: 'mobile',
  runs: 3,
  scoreSpread: { performance: [70, 90], seo: null },
  lcpElement: { selector: 'img.hero', snippet: '<img class="hero">' },
  audits: [
    {
      id: 'unused-css',
      category: 'performance',
      title: 'Remove unused CSS',
      score: 20,
      displayValue: null,
      savings: { ms: 1200, bytes: 51200, metrics: { lcp: 800, cls: 0.05 } },
      items: [
        { url: 'https://a.test/app.css', line: 4, selector: 'div.x', snippet: '<div class="x">', wastedBytes: 2048 }
      ]
    }
  ]
}

test('renderHtml: Lighthouse audits show their category, savings, items and explanation', () => {
  const withNotes = buildReport({
    pages: [page('https://a.test/', [], { lighthouse: structuredClone(detailedLighthouse) })],
    site: [],
    now: NOW
  })
  withNotes.lighthouseAudits = { 'unused-css': { description: 'Cut <b>CSS</b>.', learnMore: 'https://web.dev/x' } }
  const out = renderHtml(withNotes)
  assert.match(out, /Speed<\/span>/)
  assert.match(out, /Could save about 1\.2 s and 50 KiB\./)
  assert.match(out, /Improves LCP 800 ms, CLS 0\.05\./)
  assert.match(out, /<a href="https:\/\/a\.test\/app\.css"[^>]*>https:\/\/a\.test\/app\.css<\/a>:4/)
  assert.match(out, /wastes 2 KiB/)
  assert.match(out, /Cut &lt;b&gt;CSS&lt;\/b&gt;\./)
  assert.match(out, /<a href="https:\/\/web\.dev\/x"[^>]*>\s*Learn more\s*<\/a>/)
  assert.match(out, /img\.hero/)
  assert.match(out, /Lighthouse 12\.0\.0, mobile\. The middle of 3 runs; scores ranged: speed 70 to 90\./)
  // Without notes, items or savings an audit has no details block.
  const plain = renderHtml(report)
  assert.doesNotMatch(plain, /Show details/)
})

test('formatPageDate: an ISO day becomes a long date, anything else stays as written', () => {
  assert.equal(formatPageDate('2026-03-02'), '2 March 2026')
  assert.equal(formatPageDate('2026-12-31T23:59:59-11:00'), '31 December 2026')
  assert.equal(formatPageDate('2026-02-30'), '2026-02-30')
  assert.equal(formatPageDate('2026-13-01'), '2026-13-01')
  assert.equal(formatPageDate('Mon, 19 Oct 2026'), 'Mon, 19 Oct 2026')
  assert.equal(formatPageDate('20260101'), '20260101')
})

test('renderHtml: "More about this page" lists the facts that are not shown at first', () => {
  const out = renderHtml(report)
  assert.match(out, /More about this page/)
  assert.match(out, /<strong>H1<\/strong>\s*Welcome/)
  assert.match(out, /Hello there/)
  assert.match(out, /Next to the logo/)
  assert.match(out, /Organization/)
  assert.match(out, /fi: https:\/\/a.test\/fi/)
  assert.match(out, /Other page/)
  // The author and date rows are only there when the page gives them.
  assert.doesNotMatch(out, /<dt>(Author|Published|Updated)<\/dt>/)
  const dated = page('https://a.test/', [], {
    facts: {
      ...facts,
      author: 'Maija',
      dates: { ...facts.dates, published: '2026-03-02', modified: '2026-09-15T23:30:00-05:00' }
    }
  })
  const datedOut = renderHtml(wrap([dated]))
  assert.match(datedOut, /<dt>Author<\/dt><dd>Maija<\/dd>/)
  assert.match(datedOut, /<dt>Published<\/dt><dd>2 March 2026<\/dd>/)
  // The day the page wrote, not converted to another time zone.
  assert.match(datedOut, /<dt>Updated<\/dt><dd>15 September 2026<\/dd>/)
  // The robots header row is only there when the page sent one.
  assert.doesNotMatch(out, /Robots header/)
  const sent = page('https://a.test/', [], { facts: { ...facts, robotsHeader: 'noarchive' } })
  assert.match(renderHtml(wrap([sent])), /<dt>Robots header<\/dt><dd>noarchive<\/dd>/)
  const failed = page('https://a.test/', [issue('fetch-failed', 'error')], {
    status: null,
    finalUrl: null,
    facts: null
  })
  assert.doesNotMatch(renderHtml(wrap([failed])), /More about this page/)
})

test('renderHtml: the products row shows each product with its price range, availability and brand', () => {
  // The row is only there when the page has Product markup.
  assert.doesNotMatch(renderHtml(report), /<dt>Products<\/dt>/)
  const product = {
    types: ['Product'],
    name: 'Hair oil',
    brand: 'Acme',
    sku: null,
    gtin: null,
    mpn: null,
    image: null,
    offers: { count: 2, lowPrice: 19.9, highPrice: 24, priceCurrency: 'EUR', availability: ['InStock'] },
    shipping: null,
    returnPolicy: null,
    rating: null
  }
  const shop = page('https://a.test/', [], {
    facts: { ...facts, products: [product, { ...product, name: null, brand: null, offers: null }] }
  })
  const shopOut = renderHtml(wrap([shop]))
  assert.match(shopOut, /<strong>Hair oil<\/strong> 19.90-24.00 EUR, InStock <span class="note">brand Acme<\/span>/)
  assert.match(shopOut, /<strong>No name<\/strong> no offers<\/li>/)
})

test('renderHtml: the platform row names the platform and its theme, and is left out without one', () => {
  assert.doesNotMatch(renderHtml(report), /<dt>Platform<\/dt>/)
  const on = (platform) => renderHtml(wrap([page('https://a.test/', [], { facts: { ...facts, platform } })]))
  assert.match(on({ name: 'Shopify', theme: 'Dawn' }), /<dt>Platform<\/dt><dd>Shopify, theme Dawn<\/dd>/)
  assert.match(on({ name: 'Wix', theme: null }), /<dt>Platform<\/dt><dd>Wix<\/dd>/)
  // A report written before platform was added.
  assert.doesNotMatch(on(undefined), /<dt>Platform<\/dt>/)
})

test('renderHtml: every redirect hop is listed, with its status', () => {
  const hops = [
    { url: 'http://a.test/', status: 301, location: 'https://a.test/' },
    { url: 'https://a.test/', status: 302, location: 'https://a.test/home' }
  ]
  const out = renderHtml(wrap([page('http://a.test/', [], { finalUrl: 'https://a.test/home', redirects: hops })]))
  assert.match(out, /class="redirects"/)
  assert.match(out, />301<\/span>/)
  assert.match(out, />302<\/span>/)
  assert.match(out, /Reachable \(200\)/)
  assert.doesNotMatch(renderHtml(report), /class="redirects"|Redirects to/)
})

test('renderHtml: the cap note appears only when later hits have details that were left out', () => {
  const bare = (i) => page(`https://a.test/${i}`, [issue('missing-alt', 'warning')])
  const rich = (i) => page(`https://a.test/${i}`, [issue('missing-alt', 'warning', { selector: 'img' })])
  const none = Array.from({ length: 25 }, (_, i) => bare(i))
  assert.doesNotMatch(renderHtml(wrap(none)), /Element details are shown/)
  const late = [...none.slice(0, 20), ...Array.from({ length: 5 }, (_, i) => rich(20 + i))]
  assert.match(renderHtml(wrap(late)), /Element details are shown for the first 20 of 25/)
  const early = Array.from({ length: 25 }, (_, i) => (i < 20 ? rich(i) : bare(i)))
  assert.doesNotMatch(renderHtml(wrap(early)), /Element details are shown/)
})

test('renderHtml: lists built from samples say how many are not shown', () => {
  const partial = {
    ...facts,
    images: { total: 80, missingAlt: 12 },
    imageSamples: [{ src: 'https://a.test/x.png', alt: null, context: null }],
    links: { internal: 290, external: 10, nofollow: 0 }
  }
  const out = renderHtml(wrap([page('https://a.test/', [], { facts: partial })]))
  assert.match(out, /11 more images without alt text not listed here/)
  assert.match(out, /The first 1 of 300 links/)
  const unseen = { ...partial, imageSamples: [] }
  const none = renderHtml(wrap([page('https://a.test/', [], { facts: unseen })]))
  assert.match(none, /12 images without alt text not listed here/)
  // Complete lists carry no note.
  assert.doesNotMatch(renderHtml(report), /not listed here|The first \d+ of/)
})

test('renderHtml: no structured data is not styled as a missing item', () => {
  const out = renderHtml(wrap([page('https://a.test/', [], { facts: { ...facts, jsonLdTypes: [] } })]))
  assert.match(out, /None found/)
})

test('renderHtml: renders desktop Lighthouse alone and alongside mobile with labeled cover scores and page headings', () => {
  const desktopLh = {
    ...lighthouse,
    formFactor: 'desktop',
    scores: { performance: 99, accessibility: 85, 'best-practices': 90, seo: 100 }
  }
  const desktopOnly = renderHtml(wrap([page('https://a.test/', [], { lighthouseDesktop: desktopLh })]))
  assert.match(desktopOnly, /<p class="rings-heading">Desktop<\/p>/)
  assert.match(desktopOnly, /aria-label="Desktop speed and quality scores"/)
  assert.match(desktopOnly, /<h4>Speed and quality test \(desktop\)<\/h4>/)
  assert.match(desktopOnly, /Google Lighthouse, a speed and quality test/)
  assert.doesNotMatch(desktopOnly, /<p class="rings-heading">Mobile<\/p>/)

  const mobileLh = { ...lighthouse, formFactor: 'mobile' }
  const both = renderHtml(wrap([page('https://a.test/', [], { lighthouse: mobileLh, lighthouseDesktop: desktopLh })]))
  assert.match(both, /<p class="rings-heading">Mobile<\/p>/)
  assert.match(both, /<p class="rings-heading">Desktop<\/p>/)
  assert.match(both, /aria-label="Mobile speed and quality scores"/)
  assert.match(both, /aria-label="Desktop speed and quality scores"/)
  assert.match(both, /<h4>Speed and quality test \(mobile\)<\/h4>/)
  assert.match(both, /<h4>Speed and quality test \(desktop\)<\/h4>/)
  assert.ok(both.indexOf('Speed and quality test (mobile)') < both.indexOf('Speed and quality test (desktop)'))

  // Mobile-only keeps the original unlabeled layout.
  const mobileOnly = renderHtml(wrap([page('https://a.test/', [], { lighthouse: mobileLh })]))
  assert.doesNotMatch(mobileOnly, /class="rings-heading"/)
  assert.match(mobileOnly, /<h4>Speed and quality test<\/h4>/)
})

test('renderHtml: cover average note appears once with both devices and notes differing page counts', () => {
  const desktopLh = { ...lighthouse, formFactor: 'desktop' }
  const sameCount = renderHtml(
    wrap([
      page('https://a.test/1', [], { lighthouse, lighthouseDesktop: desktopLh }),
      page('https://a.test/2', [], { lighthouse, lighthouseDesktop: desktopLh })
    ])
  )
  assert.equal(sameCount.match(/class="rings-note"/g).length, 1)
  assert.match(sameCount, /<p class="rings-note">Average of 2 pages tested for speed and quality\.<\/p>/)
  assert.ok(sameCount.indexOf('Desktop speed and quality scores') < sameCount.indexOf('class="rings-note"'))

  const diffCount = renderHtml(
    wrap([
      page('https://a.test/1', [], { lighthouse, lighthouseDesktop: desktopLh }),
      page('https://a.test/2', [], { lighthouse, lighthouseDesktop: desktopLh }),
      page('https://a.test/3', [], { lighthouse, lighthouseDesktop: null })
    ])
  )
  assert.equal(diffCount.match(/class="rings-note"/g).length, 1)
  assert.match(
    diffCount,
    /<p class="rings-note">Average of 3 pages on mobile and 2 on desktop tested for speed and quality\.<\/p>/
  )
})

function sampleHtmlDiff() {
  const before = buildReport({
    pages: [
      page(
        'https://a.test/',
        [
          issue('missing-alt', 'error', { id: 'fix-1', context: '<img src="/a.jpg">' }),
          issue('long-title', 'info', { id: 'chg-1', message: 'Title is 65 chars', context: '<title>Long</title>' })
        ],
        { lighthouse: { ...lighthouse, scores: { performance: 60, accessibility: 90, 'best-practices': 90, seo: 80 } } }
      ),
      page('https://a.test/removed', [issue('missing-h1', 'warning', { id: 'nr-1' })])
    ],
    site: [],
    now: new Date('2026-10-04T10:00:00Z')
  })
  const after = buildReport({
    pages: [
      page(
        'https://a.test/',
        [
          issue('missing-title', 'error', { id: 'new-1', context: '<head>' }),
          issue('long-title', 'warning', {
            id: 'chg-1',
            message: 'Title is 80 chars',
            context: '<title>Longer</title>'
          })
        ],
        { lighthouse: { ...lighthouse, scores: { performance: 88, accessibility: 90, 'best-practices': 90, seo: 95 } } }
      ),
      page('https://a.test/added', [])
    ],
    site: [],
    now: NOW
  })
  return buildDiff(before, after, { now: NOW })
}

test('renderDiffHtml: renders cover, score rings, new/fixed/changed problems, score table and not re-checked', () => {
  const diff = sampleHtmlDiff()
  const out = renderDiffHtml(diff, {
    title: 'Release check',
    client: 'Acme Oy',
    logo: bareLogo,
    timeZone: 'UTC'
  })
  assert.match(out, /<title>Release check - Acme Oy<\/title>/)
  assert.match(out, /<h1>\s*Release check\s*<\/h1>/)
  assert.match(out, /<p class="client">\s*Acme Oy\s*<\/p>/)
  assert.match(out, /1 problem fixed, 1 new, 1 changed\./)
  assert.match(out, /4 October 2026/)
  assert.match(out, /5 October 2026/)
  for (const id of ['diff-summary', 'diff-new', 'diff-fixed', 'diff-changed', 'diff-scores', 'diff-not-rechecked']) {
    assert.match(out, new RegExp(`<h2 id="${id}">`))
  }
  assert.match(out, /Before speed and quality scores/)
  assert.match(out, /After speed and quality scores/)
  assert.match(out, /Show where/)
  assert.match(out, /These pages were not in the newer audit/)
  assert.match(out, /not counted as fixed/)
})

// The part of the diff page from the section with this heading id up to the next section.
const diffSection = (out, id) => {
  const start = out.indexOf(`<h2 id="${id}">`)
  assert.ok(start >= 0, id)
  const end = out.indexOf('</section>', start)
  return out.slice(start, end)
}

test('renderDiffHtml: fixed cards leave out the fix, changed cards show the severity change and their own lines', () => {
  const out = renderDiffHtml(sampleHtmlDiff())
  const fixed = diffSection(out, 'diff-fixed')
  assert.match(fixed, new RegExp(ADVICE['missing-alt'].title))
  assert.doesNotMatch(fixed, /How to fix:/)
  assert.match(diffSection(out, 'diff-new'), /How to fix:/)

  const changed = diffSection(out, 'diff-changed')
  const head = changed.match(/<p class="fix-head">([\s\S]*?)<\/p>/)[1]
  assert.match(head, /Worth a look[\s\S]*sev-arrow[\s\S]*Should fix/)
  // A changed card lists its own before and after lines, not the shared message of an audit card.
  assert.doesNotMatch(changed, /<p class="note">[^<]*<\/p>\s*<ul class="affected">/)
  assert.match(changed, /Before: Title is 65 chars/)
  assert.match(changed, /After: Title is 80 chars/)
})

test('renderDiffHtml: changed cards past the evidence cap say how many show element details', () => {
  const issues = (prefix, severity) =>
    Array.from({ length: 21 }, (_, i) =>
      issue('long-title', severity, {
        id: `${prefix}-${i}`,
        url: `https://a.test/${i}`,
        message: `Title is ${prefix === 'b' ? 65 : 80} chars`,
        selector: 'html > head > title',
        html: '<title>Long</title>'
      })
    )
  const report = (list) => buildReport({ pages: list.map((one) => page(one.url, [one])), site: [], now: NOW })
  const diff = buildDiff(report(issues('b', 'info')), report(issues('a', 'info')), { now: NOW })
  assert.equal(diff.changed.length, 21)
  assert.match(diffSection(renderDiffHtml(diff), 'diff-changed'), /Element details are shown for the first 20 of 21\./)
})

test('renderDiffHtml: escapes untrusted text, works without JS and makes no external requests', () => {
  const evil = '<script>alert(1)</script> "quoted"'
  const before = buildReport({
    pages: [page('https://a.test/x?q="><script>', [issue('missing-alt', 'error', { id: 'a1', context: evil })])],
    site: [],
    now: NOW
  })
  const after = buildReport({
    pages: [page('https://a.test/x?q="><script>', [issue('missing-title', 'error', { id: 'a2', context: evil })])],
    site: [],
    now: NOW
  })
  const out = renderDiffHtml(buildDiff(before, after, { now: NOW }), {
    title: evil,
    client: evil,
    logo: bareLogo
  })
  assert.doesNotMatch(out, /<script>alert/)
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  // Only the inline print helper script is present; disclosure uses native <details>.
  assert.equal(out.match(/<script/g).length, 1)
  assert.match(out, /<details>/)
  assert.doesNotMatch(out, /<link\b|@import|url\(|<script[^>]*\bsrc=|<iframe/i)
  const sources = [...out.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((m) => m[1])
  assert.ok(sources.every((value) => /^(https?:\/\/|data:image\/)/.test(value)))
})

test('diffVerdict: plain-language verdicts for each combination', () => {
  const zero = { errors: 0, warnings: 0, infos: 0 }
  assert.equal(
    diffVerdict({ counts: { fixed: zero, new: zero, changed: zero } }),
    'No problem changes found between these two audits.'
  )
  assert.equal(
    diffVerdict({
      counts: { fixed: { errors: 5, warnings: 2, infos: 0 }, new: { errors: 1, warnings: 0, infos: 0 }, changed: zero }
    }),
    '7 problems fixed, 1 new.'
  )
  assert.equal(
    diffVerdict({ counts: { fixed: { errors: 2, warnings: 0, infos: 0 }, new: zero, changed: zero } }),
    '2 problems fixed, no new problems.'
  )
})

test('renderDiffHtml: omits zero changed/unchanged/not-rechecked summary rows, keeps fixed and new', () => {
  const clean = buildReport({ pages: [page('https://a.test/', [])], site: [], now: NOW })
  const out = renderDiffHtml(buildDiff(clean, clean, { now: NOW }))
  assert.match(out, /<strong>0 problems<\/strong> fixed/)
  assert.match(out, /<strong>0 problems<\/strong> new/)
  assert.doesNotMatch(out, /0 problems<\/strong> changed/)
  assert.doesNotMatch(out, /0 problems<\/strong> unchanged/)
  assert.doesNotMatch(out, /0 problems<\/strong> not re-checked/)
  assert.doesNotMatch(out, /0 problems<\/strong> not checked before/)
  assert.doesNotMatch(out, /id="diff-not-checked-before"/)
})

test('renderDiffHtml: Not re-checked groups by issue type and uses plain customer sentences', () => {
  const p1 = 'https://a.test/1'
  const p2 = 'https://a.test/2'
  const broken = Array.from({ length: 8 }, (_, i) => ({
    ...issue('broken-link', 'warning', { id: `bl-${i}`, context: `https://a.test/dead-${i} (HTTP 404)` }),
    url: undefined,
    urls: i < 4 ? [p1] : [p1, p2]
  }))
  const orphan = {
    ...issue('orphan-page', 'info', { id: 'orph-1', context: '1 of 2 sitemap pages' }),
    url: undefined,
    urls: [p2]
  }
  const before = buildReport({ pages: [page(p1, []), page(p2, [])], site: [...broken, orphan], now: NOW })
  const after = buildReport({
    pages: [page(p1, []), page(p2, [])],
    site: [],
    coverage: {
      tool: { name: 'pageaudit', version: '2.0.0' },
      settings: {
        limit: 1,
        concurrency: 3,
        delay: 0,
        sitemaps: ['https://a.test/sitemap.xml'],
        lighthouse: false,
        lighthousePages: 0,
        lighthouseRuns: null,
        lighthouseDevice: null,
        checkLinks: true
      },
      urls: { found: 2, audited: 1 },
      links: { checked: 10, unchecked: 3, complete: false },
      notRun: [{ check: 'orphan-page', reason: 'only 1 of 2 URLs were audited' }]
    },
    now: NOW
  })
  const out = renderDiffHtml(buildDiff(before, after, { now: NOW }))
  assert.match(out, /Not every link was checked in the newer audit \(8 problems\)/)
  assert.match(out, /Orphan pages were not looked for: only 1 of 2 URLs were audited \(1 problem\)/)
  assert.doesNotMatch(out, /links not checked \(/)
  assert.equal(out.match(new RegExp(ADVICE['broken-link'].title, 'g')).length, 1)
  assert.match(out, /8 problems on 2 pages/)
  assert.equal(out.match(/https:\/\/a\.test\/1/g).length, 2) // href + link text, once (not 8 times)
})

test('renderDiffHtml: distinct customer sentences for every not-rechecked reason, orphan prefix only for orphan-page', () => {
  const p1 = 'https://a.test/1'
  const p2 = 'https://a.test/2'
  const before = buildReport({
    pages: [
      page(p1, [issue('missing-alt', 'error', { id: 'alt-1' })]),
      page(p2, [issue('lcp-slow', 'warning', { id: 'lcp-1' })], { lighthouse })
    ],
    site: [{ ...issue('broken-link', 'warning', { id: 'bl-1' }), url: undefined, urls: [p1] }],
    now: NOW
  })
  const after = buildReport({
    pages: [page(p1, [], { facts: null }), page(p2, [])],
    site: [],
    now: NOW
  })
  const diff = buildDiff(before, after, { now: NOW })
  // Also verify an unknown reason on a non-orphan issue does not get the orphan-page prefix.
  diff.notRechecked.push({ issue: issue('missing-h1', 'warning', { id: 'u-1' }), reason: 'custom check skipped' })
  const out = renderDiffHtml(diff)
  assert.match(out, /Links were not checked in the newer audit \(1 problem\)/)
  assert.match(
    out,
    /These pages could not be checked in the newer audit \(they did not load or returned an error\) \(1 problem\)/
  )
  assert.match(out, /Lighthouse did not run on these pages in the newer audit \(1 problem\)/)
  assert.match(out, /custom check skipped \(1 problem\)/)
  assert.doesNotMatch(out, /Orphan pages were not looked for: custom check skipped/)
})

test('renderDiffHtml: Not checked before renders summary tile and earlier-audit sentences', () => {
  const p1 = 'https://a.test/1'
  const p2 = 'https://a.test/2'
  const before = buildReport({ pages: [page(p1, [], { facts: null })], site: [], now: NOW })
  const after = buildReport({
    pages: [
      page(
        p1,
        [
          issue('missing-alt', 'error', { id: 'alt-1', url: p1 }),
          issue('lcp-slow', 'warning', { id: 'lcp-1', url: p1 })
        ],
        {
          lighthouse
        }
      ),
      page(p2, [issue('missing-h1', 'warning', { id: 'h1-1', url: p2 })])
    ],
    site: [{ ...issue('broken-link', 'warning', { id: 'bl-1' }), url: undefined, urls: [p1] }],
    now: NOW
  })
  const out = renderDiffHtml(buildDiff(before, after, { now: NOW }))
  assert.match(out, /<strong>4 problems<\/strong> not checked before/)
  const section = diffSection(out, 'diff-not-checked-before')
  assert.match(section, /Not checked before/)
  assert.match(section, /not counted as new/)
  assert.match(
    section,
    /These pages could not be checked in the earlier audit \(they did not load or returned an error\) \(1 problem\)/
  )
  assert.match(section, /Lighthouse did not run on these pages in the earlier audit \(1 problem\)/)
  assert.match(section, /These pages were not in the earlier audit \(1 problem\)/)
  assert.match(section, /Links were not checked in the earlier audit \(1 problem\)/)
})

test('renderDiffHtml: sitemap setting change uses plain customer sentence in both directions', () => {
  const p1 = 'https://a.test/1'
  const sitemapIssue = {
    ...issue('sitemap-url-noindex', 'warning', { id: 'sm-1', source: SOURCES.sitemaps }),
    url: undefined,
    urls: [p1]
  }
  const withSitemap = buildReport({
    pages: [page(p1, [])],
    site: [sitemapIssue],
    coverage: { settings: { sitemaps: ['https://a.test/sitemap.xml'] } },
    now: NOW
  })
  const withoutSitemap = buildReport({
    pages: [page(p1, [])],
    site: [],
    coverage: { settings: { sitemaps: [] } },
    now: NOW
  })
  const dropped = renderDiffHtml(buildDiff(withSitemap, withoutSitemap, { now: NOW }))
  assert.match(diffSection(dropped, 'diff-not-rechecked'), /Only one of the two audits used a sitemap \(1 problem\)/)
  const added = renderDiffHtml(buildDiff(withoutSitemap, withSitemap, { now: NOW }))
  assert.match(diffSection(added, 'diff-not-checked-before'), /Only one of the two audits used a sitemap \(1 problem\)/)
})
