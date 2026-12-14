// The sections of the HTML report: cover, summary, what to fix, pages and method.
import { adviceFor } from '../advice.js'
import { countSeverities, worstFirst } from '../severity.js'
import {
  auditRow,
  evidence,
  hasEvidence,
  lcpElement,
  lighthouseNote,
  lighthouseWarnings,
  moreFacts,
  redirectList
} from './detail.js'
import { markup, raw } from './escape.js'
import { CATEGORY_NAMES, formatMetric, link, plural } from './format.js'
import { METRIC_BANDS, metricBand } from './model.js'

const SEVERITY_WORDS = { error: 'Needs fixing', warning: 'Should fix', info: 'Worth a look' }
const BAND_WORDS = { good: 'Good', average: 'Needs work', poor: 'Poor', unknown: 'Not measured' }
const MAX_AUDITS = 8
const RING_RADIUS = 52

// The audit date as the person running the audit saw it, in their own time zone.
export const formatDate = (iso, timeZone) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone }).format(new Date(iso))

const scoreBand = (score) => (score >= 90 ? 'good' : score >= 50 ? 'average' : 'poor')

export const severityBadge = (severity) => markup`<span class="sev sev-${severity}">${SEVERITY_WORDS[severity]}</span>`

// A zero score has no arc: a round cap on a zero-length dash would draw a stray dot.
const arc = (score) =>
  markup`<circle class="arc" cx="60" cy="60" r="${RING_RADIUS}" pathLength="100" stroke-dasharray="${score} 100" transform="rotate(-90 60 60)" />`

// A score from 0 to 100 drawn as an arc, with the number and its meaning also in text.
function ring(id, score) {
  const label = CATEGORY_NAMES[id] ?? id
  if (score === null) {
    return markup`<li class="ring"><span class="ring-na">n/a</span><span class="ring-label">${label}</span></li>`
  }
  const band = scoreBand(score)
  return markup`<li class="ring ring-${band}">
    <svg viewBox="0 0 120 120" role="img" aria-label="${label}: ${score} out of 100">
      <circle class="track" cx="60" cy="60" r="${RING_RADIUS}" pathLength="100" />
      ${score > 0 ? arc(score) : ''}
      <text class="num" x="60" y="60" text-anchor="middle" dominant-baseline="central">${score}</text>
    </svg>
    <span class="ring-label">${label}</span>
    <span class="ring-word">${BAND_WORDS[band]}</span>
  </li>`
}

export function scoreRings(scores, heading = '') {
  const aria = heading ? `${heading} speed and quality scores` : 'Speed and quality scores'
  return markup`${heading ? markup`<p class="rings-heading">${heading}</p>` : ''}
    <ul class="rings" aria-label="${aria}">
      ${Object.entries(scores.scores).map(([id, score]) => ring(id, score))}
    </ul>`
}

function coverScoresNote(scores, desktopScores) {
  if (scores && desktopScores && scores.pages !== desktopScores.pages) {
    return `Average of ${plural(scores.pages, 'page')} on mobile and ${desktopScores.pages} on desktop tested for speed and quality.`
  }
  const pages = (scores ?? desktopScores).pages
  return pages > 1 ? `Average of ${plural(pages, 'page')} tested for speed and quality.` : ''
}

function coverScores(scores, desktopScores) {
  if (!scores && !desktopScores) return ''
  const rings = markup`${scores ? scoreRings(scores, desktopScores ? 'Mobile' : '') : ''}${desktopScores ? scoreRings(desktopScores, 'Desktop') : ''}`
  const note = coverScoresNote(scores, desktopScores)
  return markup`${rings}${note ? markup`<p class="rings-note">${note}</p>` : ''}`
}

export function cover({ report, title, client, logo, timeZone, scores, desktopScores, verdict }) {
  return markup`<header class="cover">
    <div class="wrap">
      ${logo ? markup`<img class="logo" src="${logo}" alt="${client ? '' : 'Logo'}" />` : ''}
      ${client ? markup`<p class="client">${client}</p>` : ''}
      <h1>${title}</h1>
      <p class="verdict">${verdict}</p>
      <dl class="facts-line">
        <div>
          <dt>Audited</dt>
          <dd>${formatDate(report.generatedAt, timeZone)}</dd>
        </div>
        <div>
          <dt>Pages</dt>
          <dd>${report.summary.pages}</dd>
        </div>
      </dl>
      ${coverScores(scores, desktopScores)}
    </div>
  </header>`
}

const HEALTH_LABELS = { errors: 'with problems to fix', warnings: 'that could be improved', clean: 'with no problems' }
const HEALTH_SEVERITY = { errors: 'error', warnings: 'warning', clean: 'good' }

function inputNotes({ skipped, totalUrls }, pages) {
  const limited =
    totalUrls > pages
      ? markup`<p class="note">Audited ${plural(pages, 'page')} out of ${totalUrls} found, as asked.</p>`
      : ''
  if (!skipped.length) return limited
  return markup`${limited}<details class="skipped">
      <summary>${plural(skipped.length, 'address')} could not be used and ${skipped.length === 1 ? 'was' : 'were'} skipped</summary>
      <ul>${skipped.map((s) => markup`<li><code>${s.input}</code> <span class="note">${s.reason}</span></li>`)}</ul>
    </details>`
}

export function healthSection(health, { pages }, inputs) {
  const segments = Object.entries(health).filter(([, n]) => n > 0)
  return markup`<section class="panel" aria-labelledby="summary">
    <h2 id="summary">Summary</h2>
    <div class="health" role="img" aria-label="${plural(pages, 'page')} audited">
      ${segments.map(([key, n]) => markup`<span class="seg seg-${key}" style="flex-grow:${n}"></span>`)}
    </div>
    <ul class="legend">
      ${Object.entries(health).map(([key, n]) => markup`<li class="sev sev-${HEALTH_SEVERITY[key]}"><strong>${plural(n, 'page')}</strong> ${HEALTH_LABELS[key]}</li>`)}
    </ul>
    ${inputNotes(inputs, pages)}
  </section>`
}

// Evidence is shown for the first hits only, so a problem on hundreds of pages stays readable.
const MAX_EVIDENCE_HITS = 20

// Where the hits of a problem say different things, such as which fields a markup leaves out, each hit shows its own
// message, except one the heading already shows. One message shared by every hit is shown once, see fixItem().
function affectedItem(hit, { headline, mixed }, showEvidence) {
  const note = mixed && hit.message !== headline ? hit.message : ''
  return markup`<li>
    ${hit.context ? markup`<code>${hit.context}</code>` : ''}
    <span class="urls">${hit.urls.map((url) => link(url))}</span>
    ${note ? markup`<span class="note">${note}</span>` : ''}
    ${showEvidence ? evidence(hit) : ''}
  </li>`
}

export function fixItem(
  group,
  index,
  { showFix = true, badges = severityBadge(group.severity), hitItem, evidenceOf = (hit) => hit } = {}
) {
  const advice = adviceFor(group.type)
  // With advice, the heading is its title, so the message of the hits is not on the card yet.
  const messages = {
    headline: advice ? null : group.message,
    mixed: group.hits.some((hit) => hit.message !== group.message)
  }
  const renderHit = hitItem ?? ((hit, showEvidence) => affectedItem(hit, messages, showEvidence))
  const showSharedMessage = !hitItem && advice && !messages.mixed
  return markup`<li class="fix">
    <span class="fix-num" aria-hidden="true">${index + 1}</span>
    <div class="fix-body">
      <p class="fix-head">
        ${badges}<span class="fix-count">${plural(group.urls.length, 'page')} affected</span>
      </p>
      <h3>${advice?.title ?? group.message}</h3>
      ${
        advice
          ? markup`<p>${advice.why}</p>
              ${showFix ? markup`<p><strong>How to fix:</strong> ${advice.fix}</p>` : ''}`
          : ''
      }
      <details>
        <summary>Show where</summary>
        ${showSharedMessage ? markup`<p class="note">${group.message}</p>` : ''}
        <ul class="affected">
          ${group.hits.map((hit, i) => renderHit(hit, i < MAX_EVIDENCE_HITS))}
        </ul>
        ${
          group.hits.slice(MAX_EVIDENCE_HITS).some((hit) => hasEvidence(evidenceOf(hit)))
            ? markup`<p class="note">Element details are shown for the first ${MAX_EVIDENCE_HITS} of ${group.hits.length}.</p>`
            : ''
        }
      </details>
    </div>
  </li>`
}

export function fixesSection(groups) {
  return markup`<section aria-labelledby="fixes">
    <h2 id="fixes">What to fix</h2>
    ${
      groups.length
        ? markup`<p class="lede">
              Most important first. Each item is one kind of problem, with every page it appears on.
            </p>
            <ol class="fixes">
              ${groups.map((group, i) => fixItem(group, i))}
            </ol>`
        : markup`<p class="lede">Nothing to fix. The checks found no problems.</p>`
    }
  </section>`
}

// ---- pages ----

const issueCounts = ({ errors, warnings, infos }) =>
  [errors && `${errors} to fix`, warnings && `${warnings} to improve`, infos && `${plural(infos, 'note')}`]
    .filter(Boolean)
    .join(', ') || 'No problems'

function statusText(status) {
  if (status === null) return 'Not reachable'
  return status === 200 ? 'Reachable (200)' : `Error ${status}`
}

const missing = markup`<span class="missing">Missing</span>`

function pageFacts(facts) {
  if (!facts) return ''
  const rows = [
    ['Title', facts.title ?? missing],
    ['Description', facts.description ?? missing],
    ['Main heading', facts.h1s.length ? facts.h1s.join(' / ') : missing],
    ['Canonical address', facts.canonical ?? missing],
    ['Language', facts.lang ?? missing],
    [
      'Content',
      `${plural(facts.wordCount, 'word')}, ${plural(facts.links.internal, 'internal link')}, ${plural(facts.links.external, 'external link')}, ${plural(facts.images.total, 'image')}`
    ]
  ]
  return markup`<dl class="facts">
    ${rows.map(
      ([name, value]) =>
        markup`<div>
          <dt>${name}</dt>
          <dd>${value}</dd>
        </div>`
    )}
  </dl>`
}

function issueItem(issue) {
  const advice = adviceFor(issue.type)
  return markup`<li>
    ${severityBadge(issue.severity)}
    <span class="issue-text">${advice?.title ?? issue.message}</span>
    ${issue.context ? markup`<code>${issue.context}</code>` : ''}
    <span class="note">${advice ? markup`${issue.message}. ` : ''}${link(issue.source, 'Source')}</span>
  </li>`
}

function metricRow([key, { label }], metrics) {
  const band = metricBand(key, metrics[key])
  return markup`<tr>
    <th scope="row">${label}</th>
    <td>${formatMetric(key, metrics[key])}</td>
    <td><span class="band band-${band}">${BAND_WORDS[band]}</span></td>
  </tr>`
}

function lighthouseBlock(lighthouse, auditNotes, device = '') {
  if (!lighthouse) return ''
  const audits = lighthouse.audits.slice(0, MAX_AUDITS)
  const more = lighthouse.audits.length - audits.length + (lighthouse.omittedAudits ?? 0)
  const heading = device ? `Speed and quality test (${device})` : 'Speed and quality test'
  return markup`<h4>${heading}</h4>
    <ul class="chips">
      ${Object.entries(lighthouse.scores).map(([id, score]) => markup`<li class="chip chip-${score === null ? 'unknown' : scoreBand(score)}">${CATEGORY_NAMES[id] ?? id} <strong>${score ?? 'n/a'}</strong></li>`)}
    </ul>
    <table class="metrics">
      <tbody>
        ${Object.entries(METRIC_BANDS).map((entry) => metricRow(entry, lighthouse.metrics))}
      </tbody>
    </table>
    ${lcpElement(lighthouse.lcpElement)}
    ${
      audits.length
        ? markup`<h4>Biggest opportunities</h4>
            <ul class="audits">
              ${audits.map((a) => auditRow(a, auditNotes))}
            </ul>
            ${more > 0 ? markup`<p class="note">${plural(more, 'more finding')} not listed here.</p>` : ''}`
        : ''
    }
    ${lighthouseWarnings(lighthouse.warnings)} ${lighthouseNote(lighthouse)}`
}

function pageBody(page, auditNotes) {
  const both = Boolean(page.lighthouse && page.lighthouseDesktop)
  return markup`<div class="page-body">
    ${redirectList(page)} ${pageFacts(page.facts)} ${moreFacts(page.facts)}
    ${
      page.issues.length
        ? markup`<h4>Problems found</h4>
            <ul class="issues">
              ${page.issues.map(issueItem)}
            </ul>`
        : markup`<p class="clean">No problems found on this page.</p>`
    }
    ${lighthouseBlock(page.lighthouse, auditNotes, both ? 'mobile' : '')}
    ${lighthouseBlock(page.lighthouseDesktop, auditNotes, 'desktop')}
  </div>`
}

function pageCard(page, open, auditNotes) {
  return markup`<details class="page" ${open ? raw('open') : ''}>
    <summary>
      <h3 class="page-url">${page.url}</h3>
      <span class="page-chips"
        ><span class="chip">${statusText(page.status)}</span><span class="chip">${issueCounts(page.counts)}</span></span
      >
    </summary>
    ${pageBody(page, auditNotes)}
  </details>`
}

export function pagesSection(pages, auditNotes) {
  const open = pages.length <= 3
  return markup`<section aria-labelledby="pages">
    <h2 id="pages">Pages</h2>
    <p class="lede">Worst first. Open a page to see what was found on it.</p>
    <div class="pages">
      ${worstFirst(pages).map((page) => pageCard(page, open || countSeverities(page.issues).errors > 0, auditNotes))}
    </div>
  </section>`
}

export function methodSection(report) {
  const sources = [...new Set([...report.pages.flatMap((p) => p.issues), ...report.site].map((i) => i.source))].filter(
    Boolean
  )
  return markup`<section aria-labelledby="method">
    <h2 id="method">How this was checked</h2>
    <p class="lede">
      Each page is fetched like a search engine would and its HTML is checked for common search, accessibility and
      quality problems.
      ${report.pages.some((p) => p.lighthouse || p.lighthouseDesktop) ? 'Pages were also run through Google Lighthouse, a speed and quality test. Its scores vary a little from run to run.' : ''}
    </p>
    <p>
      The rules follow Google, web.dev and the W3C. Where they give no hard limit, the checks use soft warnings instead
      of errors.
    </p>
    ${
      sources.length
        ? markup`<ul class="sources">
            ${sources.map((url) => markup`<li>${link(url)}</li>`)}
          </ul>`
        : ''
    }
  </section>`
}
