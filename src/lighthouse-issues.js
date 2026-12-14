// lighthouseIssues(): slow LCP, CLS, TBT and low scores as issues.
import { issueId } from './issue-id.js'
import { METRIC_BANDS } from './lighthouse-limits.js'
import { SOURCES } from './sources.js'

// Lighthouse numbers come from simulated loads on one machine, so they are lab data and vary from run to run.
// Two levels keep them from shouting: a value past "good" is only info, one past "poor" is a warning. They are
// never errors, so at the default --fail-on error a noisy run cannot fail a build. With --fail-on warning it can.
//
// Metric limits follow web.dev and are shared with the HTML report (lighthouse-limits.js). TBT is the lab
// stand-in for responsiveness. A category score under 90 is info and under 50 a warning, which is how Lighthouse
// colors them.
const METRIC_RULES = [
  {
    type: 'lcp-slow',
    metric: 'lcp',
    category: 'performance',
    source: SOURCES.lcp,
    format: (value) => `${Number((value / 1000).toFixed(2))} s`,
    name: 'Largest Contentful Paint'
  },
  {
    type: 'cls-high',
    metric: 'cls',
    category: 'performance',
    source: SOURCES.cls,
    format: (value) => String(value),
    name: 'Cumulative Layout Shift'
  },
  {
    type: 'tbt-high',
    metric: 'tbt',
    category: 'performance',
    source: SOURCES.tbt,
    format: (value) => `${value} ms`,
    name: 'Total Blocking Time'
  }
]

const limits = (metric) => METRIC_BANDS[metric]

const SCORE_RULES = [
  { type: 'score-low-performance', score: 'performance', category: 'performance', name: 'performance' },
  { type: 'score-low-accessibility', score: 'accessibility', category: 'accessibility', name: 'accessibility' },
  { type: 'score-low-best-practices', score: 'best-practices', category: 'best-practice', name: 'best practices' },
  { type: 'score-low-seo', score: 'seo', category: 'seo', name: 'SEO' }
]
const SCORE_GOOD = 90
const SCORE_POOR = 50
const DESKTOP_CONTEXT_PREFIX = 'desktop: '

// All issue types produced by a Lighthouse run, including a failed run.
export const LIGHTHOUSE_ISSUE_TYPES = new Set([
  ...METRIC_RULES.map((rule) => rule.type),
  ...SCORE_RULES.map((rule) => rule.type),
  'lighthouse-failed'
])

// The id of a Lighthouse issue, from the page, the type and the device, so mobile and desktop issues of one type
// never collide on a page. Mobile ids carry no device part, so they stay the ids of reports from before desktop runs.
export const lighthouseIssueId = (url, type, device = 'mobile') =>
  issueId(url, type, device === 'desktop' ? 'desktop' : '')

// Which device ('mobile' or 'desktop') a Lighthouse issue came from.
export function lighthouseIssueDevice(issue) {
  if (issue.context?.startsWith(DESKTOP_CONTEXT_PREFIX)) return 'desktop'
  if (issue.url && issue.id === lighthouseIssueId(issue.url, issue.type, 'desktop')) return 'desktop'
  return 'mobile'
}

const make = (url, rule, fields, device) => {
  const desktop = device === 'desktop'
  return {
    url,
    id: lighthouseIssueId(url, rule.type, device),
    type: rule.type,
    severity: fields.severity,
    category: rule.category,
    source: rule.source ?? SOURCES.lighthouse,
    message: fields.message,
    context: desktop ? `${DESKTOP_CONTEXT_PREFIX}${fields.context}` : fields.context,
    ...fields.evidence,
    actual: fields.actual,
    expected: fields.expected
  }
}

function metricIssue(url, rule, summary, device) {
  const value = summary.metrics?.[rule.metric]
  const { good, poor } = limits(rule.metric)
  if (typeof value !== 'number' || value <= good) return []
  const severity = value > poor ? 'warning' : 'info'
  const element = rule.metric === 'lcp' ? summary.lcpElement : undefined
  const lab = device === 'desktop' ? 'desktop lab test' : 'lab test'
  return [
    make(
      url,
      rule,
      {
        severity,
        message: `${rule.name} is ${rule.format(value)} in the ${lab} (good is ${rule.format(good)} or less)`,
        context: element?.selector ?? `${rule.name} ${rule.format(value)}`,
        evidence: element ? { selector: element.selector, ...(element.snippet ? { html: element.snippet } : {}) } : {},
        actual: value,
        expected: `at most ${good}${rule.metric === 'cls' ? '' : ' ms'}`
      },
      device
    )
  ]
}

function scoreIssue(url, rule, summary, device) {
  const value = summary.scores?.[rule.score]
  if (typeof value !== 'number' || value >= SCORE_GOOD) return []
  const prefix = device === 'desktop' ? 'desktop Lighthouse' : 'Lighthouse'
  return [
    make(
      url,
      rule,
      {
        severity: value < SCORE_POOR ? 'warning' : 'info',
        message: `The ${prefix} ${rule.name} score is ${value} out of 100 (90 and up is good)`,
        context: `${rule.score} ${value}`,
        evidence: {},
        actual: value,
        expected: `at least ${SCORE_GOOD}`
      },
      device
    )
  ]
}

// The issues for one page from its Lighthouse summary, so the exit code, the rules and the reports treat them
// like any other finding. The audits behind them stay in the summary.
export const lighthouseIssues = (url, summary, device = 'mobile') => [
  ...METRIC_RULES.flatMap((rule) => metricIssue(url, rule, summary, device)),
  ...SCORE_RULES.flatMap((rule) => scoreIssue(url, rule, summary, device))
]
