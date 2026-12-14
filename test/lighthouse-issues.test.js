import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ADVICE } from '../src/advice.js'
import { issueId } from '../src/issue-id.js'
import { lighthouseFailed } from '../src/lighthouse.js'
import {
  LIGHTHOUSE_ISSUE_TYPES,
  lighthouseIssueDevice,
  lighthouseIssueId,
  lighthouseIssues
} from '../src/lighthouse-issues.js'

const summary = (metrics = {}, scores = {}, extra = {}) => ({
  scores: { performance: 100, accessibility: 100, 'best-practices': 100, seo: 100, ...scores },
  metrics: { lcp: 1000, cls: 0, tbt: 0, ...metrics },
  ...extra
})
const URL_ = 'https://a.test/'
const found = (s) => lighthouseIssues(URL_, s).map((i) => [i.type, i.severity])

test('lighthouseIssues: a good page has none', () => {
  assert.deepEqual(lighthouseIssues(URL_, summary()), [])
})

test('lighthouseIssues: metrics are info past good and a warning past poor, with the limits themselves fine', () => {
  assert.deepEqual(found(summary({ lcp: 2500, cls: 0.1, tbt: 200 })), [])
  assert.deepEqual(found(summary({ lcp: 2501, cls: 0.11, tbt: 201 })), [
    ['lcp-slow', 'info'],
    ['cls-high', 'info'],
    ['tbt-high', 'info']
  ])
  assert.deepEqual(
    found(summary({ lcp: 4000, cls: 0.25, tbt: 600 })).map(([, s]) => s),
    ['info', 'info', 'info']
  )
  assert.deepEqual(
    found(summary({ lcp: 4001, cls: 0.26, tbt: 601 })).map(([, s]) => s),
    ['warning', 'warning', 'warning']
  )
})

test('lighthouseIssues: scores under 90 are info and under 50 a warning, never an error', () => {
  const issues = found(summary({}, { performance: 89, accessibility: 49, 'best-practices': 50, seo: 90 }))
  assert.deepEqual(issues, [
    ['score-low-performance', 'info'],
    ['score-low-accessibility', 'warning'],
    ['score-low-best-practices', 'info']
  ])
  const worst = found(
    summary({ lcp: 99999, cls: 9, tbt: 99999 }, { performance: 0, accessibility: 0, 'best-practices': 0, seo: 0 })
  )
  assert.ok(worst.every(([, severity]) => severity !== 'error'))
})

test('lighthouseIssues: missing metrics and scores are not issues', () => {
  const none = { scores: { performance: null, seo: undefined }, metrics: { lcp: null, cls: undefined } }
  assert.deepEqual(lighthouseIssues(URL_, none), [])
  assert.deepEqual(lighthouseIssues(URL_, {}), [])
})

test('lighthouseIssues: an issue has the usual fields, the measured value and the limit', () => {
  const [lcp] = lighthouseIssues(URL_, summary({ lcp: 3200 }))
  assert.deepEqual(Object.keys(lcp), [
    'url',
    'id',
    'type',
    'severity',
    'category',
    'source',
    'message',
    'context',
    'actual',
    'expected'
  ])
  assert.match(lcp.id, /^lcp-slow-[0-9a-f]{8}$/)
  assert.equal(lcp.category, 'performance')
  assert.equal(lcp.message, 'Largest Contentful Paint is 3.2 s in the lab test (good is 2.5 s or less)')
  assert.equal(lcp.actual, 3200)
  assert.equal(lcp.expected, 'at most 2500 ms')
  const [cls] = lighthouseIssues(URL_, summary({ cls: 0.31 }))
  assert.equal(cls.expected, 'at most 0.1')
  const [score] = lighthouseIssues(URL_, summary({}, { 'best-practices': 40 }))
  assert.equal(score.category, 'best-practice')
  assert.equal(score.expected, 'at least 90')
})

test('lighthouseIssues: the slow LCP names the element when Lighthouse found it', () => {
  const element = { selector: 'div.hero > img', snippet: '<img class="hero" src="h.jpg">' }
  const [lcp] = lighthouseIssues(URL_, summary({ lcp: 5000 }, {}, { lcpElement: element }))
  assert.equal(lcp.context, element.selector)
  assert.equal(lcp.selector, element.selector)
  assert.equal(lcp.html, element.snippet)
  const [bare] = lighthouseIssues(URL_, summary({ lcp: 5000 }, {}, { lcpElement: { selector: 'h1', snippet: null } }))
  assert.equal(bare.selector, 'h1')
  assert.equal('html' in bare, false)
  const [plain] = lighthouseIssues(URL_, summary({ lcp: 5000 }))
  assert.equal(plain.context, 'Largest Contentful Paint 5 s')
  assert.equal('selector' in plain, false)
})

test('lighthouseIssues: every rule has plain-language advice that says it is lab data where it should', () => {
  for (const type of ['lcp-slow', 'cls-high', 'tbt-high', 'score-low-performance']) {
    assert.match(ADVICE[type].why, /lab test on one machine/)
  }
})

test('lighthouseIssues: the shown value never looks compliant when the rule says it is not', () => {
  const [info] = lighthouseIssues(URL_, summary({ lcp: 2549 }))
  assert.equal(info.message, 'Largest Contentful Paint is 2.55 s in the lab test (good is 2.5 s or less)')
  const [warning] = lighthouseIssues(URL_, summary({ lcp: 4049 }))
  assert.equal(warning.severity, 'warning')
  assert.match(warning.message, /is 4\.05 s/)
})

test('lighthouseIssues: desktop issues use distinct ids, desktop wording and prefixed context', () => {
  const element = { selector: 'div.hero > img', snippet: '<img class="hero">' }
  const data = summary({ lcp: 4500 }, { performance: 40 }, { lcpElement: element })
  const mobile = lighthouseIssues(URL_, data)
  const explicitMobile = lighthouseIssues(URL_, data, 'mobile')
  assert.deepEqual(explicitMobile, mobile)
  const desktop = lighthouseIssues(URL_, data, 'desktop')
  assert.equal(desktop.length, mobile.length)
  for (let i = 0; i < mobile.length; i++) assert.notEqual(desktop[i].id, mobile[i].id)
  const [lcp, score] = desktop
  assert.equal(lcp.message, 'Largest Contentful Paint is 4.5 s in the desktop lab test (good is 2.5 s or less)')
  assert.equal(lcp.context, 'desktop: div.hero > img')
  assert.equal(lcp.selector, 'div.hero > img')
  assert.equal(score.message, 'The desktop Lighthouse performance score is 40 out of 100 (90 and up is good)')
  assert.equal(score.context, 'desktop: performance 40')
})

test('lighthouseIssueId: mobile ids have no device part, and every desktop issue uses the same desktop part', () => {
  assert.equal(lighthouseIssueId(URL_, 'lcp-slow'), issueId(URL_, 'lcp-slow', ''))
  assert.equal(lighthouseIssueId(URL_, 'lcp-slow', 'mobile'), issueId(URL_, 'lcp-slow', ''))
  assert.equal(lighthouseIssueId(URL_, 'lcp-slow', 'desktop'), issueId(URL_, 'lcp-slow', 'desktop'))
  const [lcp] = lighthouseIssues(URL_, summary({ lcp: 5000 }), 'desktop')
  assert.equal(lcp.id, lighthouseIssueId(URL_, 'lcp-slow', 'desktop'))
  assert.equal(lighthouseFailed(URL_, 'boom', 'desktop').id, lighthouseIssueId(URL_, 'lighthouse-failed', 'desktop'))
})

test('LIGHTHOUSE_ISSUE_TYPES: lists every metric, score and failure type', () => {
  assert.deepEqual([...LIGHTHOUSE_ISSUE_TYPES].toSorted(), [
    'cls-high',
    'lcp-slow',
    'lighthouse-failed',
    'score-low-accessibility',
    'score-low-best-practices',
    'score-low-performance',
    'score-low-seo',
    'tbt-high'
  ])
})

test('lighthouseIssueDevice: tells mobile and desktop issues apart, including lighthouse-failed', () => {
  const data = summary({ lcp: 5000, cls: 0.3, tbt: 700 }, { performance: 40, seo: 40 })
  for (const issue of lighthouseIssues(URL_, data, 'mobile')) assert.equal(lighthouseIssueDevice(issue), 'mobile')
  for (const issue of lighthouseIssues(URL_, data, 'desktop')) assert.equal(lighthouseIssueDevice(issue), 'desktop')
  assert.equal(lighthouseIssueDevice(lighthouseFailed(URL_, 'boom', 'mobile')), 'mobile')
  assert.equal(lighthouseIssueDevice(lighthouseFailed(URL_, 'boom', 'desktop')), 'desktop')
})
