// runLighthouse(urls): optional Lighthouse run, trimmed to scores, metrics and failing audits.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { describe, itemsOf, savings } from './lighthouse-detail.js'
import { lighthouseIssueId } from './lighthouse-issues.js'
import { SOURCES } from './sources.js'

export const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo']

// Audits scoring below this are kept. Lighthouse itself calls 0.9 and up "good".
const GOOD_SCORE = 0.9
// The worst audits kept per page. The rest are only counted, so one page cannot grow the report without bound.
const MAX_AUDITS = 10
// Display modes that carry a real score. Informative and manual audits have none.
const SCORED_MODES = new Set(['binary', 'numeric', 'metricSavings'])
const METRICS = {
  fcp: 'first-contentful-paint',
  lcp: 'largest-contentful-paint',
  tbt: 'total-blocking-time',
  cls: 'cumulative-layout-shift',
  speedIndex: 'speed-index'
}

// The audits that name the element behind the largest contentful paint: the breakdown insight of current
// Lighthouse and the element audit of older versions.
const LCP_ELEMENT_AUDITS = ['lcp-breakdown-insight', 'largest-contentful-paint-element']

const percent = (score) => (score === null || score === undefined ? null : Math.round(score * 100))

function metricValue(audit) {
  if (audit?.numericValue === undefined) return null
  // Layout shift is unitless, so keep its decimals. Times are rounded milliseconds.
  return audit.id === METRICS.cls ? Number(audit.numericValue.toFixed(3)) : Math.round(audit.numericValue)
}

// Which category an audit counts toward, so the report can group findings.
function categoryByAudit(categories) {
  const map = new Map()
  for (const [id, category] of Object.entries(categories)) {
    for (const ref of category.auditRefs) if (!map.has(ref.id)) map.set(ref.id, id)
  }
  return map
}

function summarizeAudit(audit, category) {
  return {
    id: audit.id,
    category,
    title: audit.title,
    score: percent(audit.score),
    displayValue: audit.displayValue ?? null,
    ...describe(audit),
    ...savings(audit),
    items: itemsOf(audit.details)
  }
}

// An audit that crashed inside Lighthouse has no score, so say why instead of dropping it.
const isBroken = (audit) => audit.scoreDisplayMode === 'error'
const brokenMessage = (audit) => `Audit ${audit.id} failed: ${audit.errorMessage ?? 'unknown error'}`

// Reduces a Lighthouse result (lhr) to what is worth reading: category scores, the
// core metrics and the audits that did not pass. The full lhr is far too big to hand
// to a person or a model.
export function summarize(lhr, runInfo = {}) {
  const categoryOf = categoryByAudit(lhr.categories)
  const audits = Object.values(lhr.audits)
  const failing = audits
    .filter((a) => SCORED_MODES.has(a.scoreDisplayMode) && a.score !== null && a.score < GOOD_SCORE)
    .filter((a) => categoryOf.has(a.id))
    .sort((a, b) => a.score - b.score)
  const lcpElement = LCP_ELEMENT_AUDITS.flatMap((id) => itemsOf(lhr.audits[id]?.details, 10)).find(
    (item) => item.selector
  )
  return {
    ...(lhr.lighthouseVersion ? { lighthouseVersion: lhr.lighthouseVersion } : {}),
    ...(lhr.configSettings?.formFactor ? { formFactor: lhr.configSettings.formFactor } : {}),
    scores: Object.fromEntries(Object.entries(lhr.categories).map(([id, { score }]) => [id, percent(score)])),
    ...runInfo,
    metrics: Object.fromEntries(Object.entries(METRICS).map(([key, id]) => [key, metricValue(lhr.audits[id])])),
    ...(lcpElement ? { lcpElement: { selector: lcpElement.selector, snippet: lcpElement.snippet ?? null } } : {}),
    audits: failing.slice(0, MAX_AUDITS).map((a) => summarizeAudit(a, categoryOf.get(a.id))),
    ...(failing.length > MAX_AUDITS ? { omittedAudits: failing.length - MAX_AUDITS } : {}),
    warnings: [...(lhr.runWarnings ?? []), ...audits.filter(isBroken).map(brokenMessage)]
  }
}

// The short form for pages that were not picked: scores, metrics and one line per failing audit, without the
// affected items, descriptions and savings.
export const shortSummary = (summary) => ({
  ...summary,
  audits: summary.audits.map(({ id, category, title, score, displayValue }) => ({
    id,
    category,
    title,
    score,
    displayValue
  }))
})

// Lighthouse reports its phases as 'status' events on its logger. The logger is resolved from Lighthouse's own
// location, so the emitter is the one Lighthouse writes to even if npm installs a second copy. The phases are only a
// nicety, so a logger that cannot be loaded means no phases rather than no Lighthouse.
export async function loadStatusEvents() {
  try {
    const path = createRequire(import.meta.resolve('lighthouse')).resolve('lighthouse-logger')
    return (await import(pathToFileURL(path).href)).default.events
  } catch {
    return undefined
  }
}

// Loaded on demand: Lighthouse is heavy and most runs never use it.
async function loadDefaults() {
  const [{ default: lighthouse }, { launch }, events, { default: desktopConfig }] = await Promise.all([
    import('lighthouse'),
    import('chrome-launcher'),
    loadStatusEvents(),
    import('lighthouse/core/config/desktop-config.js')
  ])
  return { lighthouse, launch, events, desktopConfig }
}

// The status messages that start a phase worth showing, by prefix, in the order Lighthouse sends them, with how far
// into a run the phase starts. Everything else (config steps, the machine benchmark, one message per gatherer and per
// audit, internal computations) keeps the phase it falls in. Lighthouse also opens about:blank before the page itself,
// which is still preparation. The starts come from timing real runs and are only approximate: the page load and data
// collection take most of a run, while the audits, which send most of the messages, take a few percent of it.
const PHASES = [
  ['Connecting to browser', 'Opening browser...', 0.05],
  ['Navigating to about:blank', null],
  ['Navigating to ', 'Loading page...', 0.2],
  ['Getting artifact: ', 'Gathering data...', 0.6],
  ['Analyzing and running audits', 'Running audits...', 0.95],
  ['Auditing: ', 'Running audits...', 0.95],
  ['Generating results', 'Scoring results...', 0.99]
]

// The phase a Lighthouse status message starts as { text, progress }, progress being how far into the run it starts
// (0 to 1), or null for a message that stays in the current phase.
export function phaseOf(message) {
  if (typeof message !== 'string') return null
  const [, text, progress] = PHASES.find(([prefix]) => message.startsWith(prefix)) ?? []
  return text ? { text, progress } : null
}

async function runOnce(url, { lighthouse, port, config }) {
  const flags = { port, output: 'json', logLevel: 'silent', onlyCategories: CATEGORIES }
  const result = await lighthouse(url, flags, config)
  if (!result?.lhr) throw new Error('no result')
  if (result.lhr.runtimeError) throw new Error(result.lhr.runtimeError.message)
  return result.lhr
}

const performanceOf = (lhr) => lhr.categories?.performance?.score ?? -1

// The lowest and highest score of each category over the runs, to show how much the numbers move.
function scoreSpread(lhrs) {
  const ids = new Set(lhrs.flatMap((lhr) => Object.keys(lhr.categories ?? {})))
  return Object.fromEntries(
    [...ids].map((id) => {
      const scores = lhrs.map((lhr) => percent(lhr.categories?.[id]?.score)).filter((score) => score !== null)
      return [id, scores.length ? [Math.min(...scores), Math.max(...scores)] : null]
    })
  )
}

const IMAGE_TYPES = { jpeg: 'jpg', webp: 'webp', png: 'png' }
const DATA_URI = /^data:image\/(jpeg|webp|png);base64,([A-Za-z0-9+/=\s]+)$/i

function decodeScreenshot(uri) {
  if (typeof uri !== 'string') return null
  const match = DATA_URI.exec(uri)
  if (!match) return null
  const data = Buffer.from(match[2], 'base64')
  return data.length ? { type: IMAGE_TYPES[match[1].toLowerCase()], data } : null
}

// The viewport and full-page screenshots Lighthouse already captured, decoded from their data URIs, or null when
// missing. The file extension comes from the MIME type rather than guessing.
export function screenshotsOf(lhr) {
  return {
    viewport: decodeScreenshot(lhr?.audits?.['final-screenshot']?.details?.data),
    fullPage: decodeScreenshot(lhr?.fullPageScreenshot?.screenshot?.data)
  }
}

// Runs the page `runs` times, one after another, and keeps the run in the middle by performance score. Scores and
// metrics then come from the same run. A failed run is dropped. Only when every run fails is it an error, and a
// result that cannot be read is an error too instead of an exception.
async function auditOne(url, { lighthouse, port, config, runs, onRun, beforeRun, withScreenshots }) {
  const lhrs = []
  let failure
  for (let i = 0; i < runs; i++) {
    await beforeRun?.(url)
    onRun(i + 1)
    try {
      lhrs.push(await runOnce(url, { lighthouse, port, config }))
    } catch (err) {
      failure = err
    }
  }
  if (!lhrs.length) return { result: { error: failure.message }, shots: null }
  try {
    const median = lhrs.toSorted((a, b) => performanceOf(a) - performanceOf(b))[Math.floor((lhrs.length - 1) / 2)]
    const summary = summarize(median, runs > 1 ? { runs: lhrs.length, scoreSpread: scoreSpread(lhrs) } : {})
    return { result: { summary }, shots: withScreenshots ? screenshotsOf(median) : null }
  } catch (err) {
    return { result: { error: err.message }, shots: null }
  }
}

// Turns Lighthouse's status messages, which arrive as ['status', message], into onStatus(phase, run) calls. Only a
// change of phase is passed on, so the hundred audits of a run do not each redraw the spinner. `onRun` is told when
// a new run starts, which shows its first phase again.
function phaseReporter(onStatus) {
  let run = 1
  let shown = null
  return {
    listener: ([, message]) => {
      const phase = phaseOf(message)
      if (!phase || phase.text === shown) return
      shown = phase.text
      onStatus(phase, run)
    },
    onRun: (n) => {
      run = n
      shown = null
    }
  }
}

// Fills in any runner pieces the caller did not inject, only loading defaults when something is missing.
async function resolveRunner({ launch, lighthouse, events, desktopConfig, load, device }) {
  const needsDesktop = device === 'desktop' && !desktopConfig
  const defaults = launch && lighthouse && !needsDesktop ? {} : await load()
  return {
    launch: launch ?? defaults.launch,
    lighthouse: lighthouse ?? defaults.lighthouse,
    events: events ?? defaults.events,
    config: device === 'desktop' ? (desktopConfig ?? defaults.desktopConfig) : undefined
  }
}

// Runs Lighthouse for every URL, one at a time in a single Chrome: parallel runs
// compete for the CPU and skew each other's performance numbers. Never throws, each
// entry is { summary } or { error }, in input order. `runs` is how many times each page is run. `device` is
// 'mobile' (default) or 'desktop'. `onStatus(phase, run)` is called when the current page enters a new phase, with
// the run it is on. The phase is { text, progress } as from phaseOf. `onScreenshots(url, shots)` is called after
// each page's run with its decoded screenshots so they are never all held in memory; without it nothing is decoded.
// `beforeRun(url)` is awaited before every single run, for pacing runs per host; waiting happens outside runOnce so
// it never counts toward Lighthouse's timings.
// `launch`, `lighthouse`, `events` (the emitter of Lighthouse's status messages), `desktopConfig` and `load` can be
// injected so tests do not need Chrome.
export async function runLighthouse(
  urls,
  {
    launch,
    lighthouse,
    events,
    desktopConfig,
    load = loadDefaults,
    onProgress = () => {},
    onStatus = () => {},
    onScreenshots,
    beforeRun,
    runs = 1,
    device = 'mobile'
  } = {}
) {
  let chrome
  let runner
  const fail = (message) => urls.map(() => ({ error: message }))
  try {
    runner = await resolveRunner({ launch, lighthouse, events, desktopConfig, load, device })
  } catch (err) {
    return fail(`Could not load Lighthouse: ${err.message}`)
  }
  const chromeFlags = process.env.PAGEAUDIT_CHROME_NO_SANDBOX === '1' ? ['--headless', '--no-sandbox'] : ['--headless']
  try {
    chrome = await runner.launch({ chromeFlags })
  } catch (err) {
    return fail(`Could not start Chrome: ${err.message}`)
  }
  const { listener, onRun } = phaseReporter(onStatus)
  runner.events?.on('status', listener)
  try {
    const results = []
    for (const url of urls) {
      const { result, shots } = await auditOne(url, {
        lighthouse: runner.lighthouse,
        port: chrome.port,
        config: runner.config,
        runs,
        onRun,
        beforeRun,
        withScreenshots: Boolean(onScreenshots)
      })
      if (shots) await onScreenshots(url, shots)
      results.push(result)
      onProgress(results.length)
    }
    return results
  } finally {
    runner.events?.off('status', listener)
    // A Chrome that already died must not throw away the results. chrome-launcher's
    // kill() is synchronous while other launchers return a promise, so await either.
    try {
      await chrome.kill()
    } catch {
      // Nothing left to clean up.
    }
  }
}

// A page Lighthouse could not audit. Only informational so that a runner without Chrome
// never fails `--fail-on warning`: the static checks still ran. The category is the
// tooling one because the failed run covered all four Lighthouse categories.
export const lighthouseFailed = (url, message, device = 'mobile') => {
  const desktop = device === 'desktop'
  return {
    url,
    id: lighthouseIssueId(url, 'lighthouse-failed', device),
    type: 'lighthouse-failed',
    severity: 'info',
    category: 'best-practice',
    source: SOURCES.lighthouse,
    message: desktop
      ? `Lighthouse could not audit the page on desktop: ${message}`
      : `Lighthouse could not audit the page: ${message}`,
    context: ''
  }
}
