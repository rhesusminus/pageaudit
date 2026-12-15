// renderDiffHtml(): self-contained "What changed" HTML page for comparing two reports.
import { adviceFor } from '../advice.js'
import { groupNotRechecked, hasScoreMove, NOT_RECHECKED_REASONS, totalIssues } from '../diff.js'
import { CATEGORIES } from '../lighthouse.js'
import { groupIssueList } from '../overview.js'
import { worseSeverity } from '../severity.js'
import { evidence } from './detail.js'
import { markup } from './escape.js'
import { CATEGORY_NAMES, link, plural } from './format.js'
import { renderPage } from './render.js'
import { fixItem, formatDate, scoreRings, severityBadge } from './sections.js'

export const DEFAULT_DIFF_TITLE = 'What changed'

const REASON_SENTENCES = {
  [NOT_RECHECKED_REASONS.linksNotChecked]: 'Links were not checked in the newer audit',
  [NOT_RECHECKED_REASONS.notEveryLinkChecked]: 'Not every link was checked in the newer audit',
  [NOT_RECHECKED_REASONS.pageNotAudited]: 'These pages were not in the newer audit',
  [NOT_RECHECKED_REASONS.pageChecksDidNotRun]:
    'These pages could not be checked in the newer audit (they did not load or returned an error)',
  [NOT_RECHECKED_REASONS.lighthouseDidNotRun]: 'Lighthouse did not run on these pages in the newer audit',
  [NOT_RECHECKED_REASONS.sitemapSettingChanged]: 'Only one of the two audits used a sitemap'
}

const EARLIER_REASON_SENTENCES = {
  [NOT_RECHECKED_REASONS.linksNotChecked]: 'Links were not checked in the earlier audit',
  [NOT_RECHECKED_REASONS.notEveryLinkChecked]: 'Not every link was checked in the earlier audit',
  [NOT_RECHECKED_REASONS.pageNotAudited]: 'These pages were not in the earlier audit',
  [NOT_RECHECKED_REASONS.pageChecksDidNotRun]:
    'These pages could not be checked in the earlier audit (they did not load or returned an error)',
  [NOT_RECHECKED_REASONS.lighthouseDidNotRun]: 'Lighthouse did not run on these pages in the earlier audit',
  [NOT_RECHECKED_REASONS.sitemapSettingChanged]: 'Only one of the two audits used a sitemap'
}

function reasonSentence(reason, issues, sentences) {
  if (reason in sentences) return sentences[reason]
  if (issues.every((issue) => issue.type === 'orphan-page')) return `Orphan pages were not looked for: ${reason}`
  return reason
}

// One-sentence headline for the diff cover, such as "7 problems fixed, 1 new."
export function diffVerdict({ counts }) {
  const fixed = totalIssues(counts.fixed)
  const added = totalIssues(counts.new)
  const changed = totalIssues(counts.changed)
  if (!fixed && !added && !changed) return 'No problem changes found between these two audits.'
  if (fixed && !added && !changed) return `${plural(fixed, 'problem')} fixed, no new problems.`
  if (!fixed && !added && changed) return `${plural(changed, 'problem')} changed.`
  const parts = []
  if (fixed) parts.push(`${plural(fixed, 'problem')} fixed`)
  if (added) parts.push(fixed ? `${added} new` : plural(added, 'new problem'))
  if (changed) parts.push(`${changed} changed`)
  return `${parts.join(', ')}.`
}

function coverDiffScores({ average, desktopAverage }) {
  if (!average && !desktopAverage) return ''
  const both = Boolean(average && desktopAverage)
  const mobile = average
    ? markup`${scoreRings({ scores: average.before }, both ? 'Mobile - before' : 'Before')}
        ${scoreRings({ scores: average.after }, both ? 'Mobile - after' : 'After')}`
    : ''
  const desktop = desktopAverage
    ? markup`${scoreRings({ scores: desktopAverage.before }, 'Desktop - before')}
        ${scoreRings({ scores: desktopAverage.after }, 'Desktop - after')}`
    : ''
  return markup`${mobile}${desktop}
    <p class="rings-note">Speed and quality scores come from Google Lighthouse and vary a little from run to run.</p>`
}

function diffCover({ diff, title, client, logo, timeZone }) {
  const beforeInfo = `${formatDate(diff.before.generatedAt, timeZone)} (${plural(diff.before.summary.pages, 'page')})`
  const afterInfo = `${formatDate(diff.after.generatedAt, timeZone)} (${plural(diff.after.summary.pages, 'page')})`
  return markup`<header class="cover">
    <div class="wrap">
      ${logo ? markup`<img class="logo" src="${logo}" alt="${client ? '' : 'Logo'}" />` : ''}
      ${client ? markup`<p class="client">${client}</p>` : ''}
      <h1>${title}</h1>
      <p class="verdict">${diffVerdict(diff)}</p>
      <dl class="facts-line">
        <div>
          <dt>Before</dt>
          <dd>${beforeInfo}</dd>
        </div>
        <div>
          <dt>After</dt>
          <dd>${afterInfo}</dd>
        </div>
      </dl>
      ${coverDiffScores(diff.scores)}
    </div>
  </header>`
}

function pageChangesDetails({ added, removed }) {
  if (!added.length && !removed.length) return ''
  const parts = [
    added.length && `${plural(added.length, 'page')} added`,
    removed.length && `${plural(removed.length, 'page')} removed`
  ]
    .filter(Boolean)
    .join(', ')
  return markup`<details class="skipped">
    <summary>${parts}</summary>
    <ul>
      ${added.map((url) => markup`<li><span class="sev sev-good">Added</span> ${link(url)}</li>`)}
      ${removed.map((url) => markup`<li><span class="sev sev-info">Removed</span> ${link(url)}</li>`)}
    </ul>
  </details>`
}

function diffSummarySection(diff) {
  const { fixed, new: added, changed, unchanged, notRechecked, notCheckedBefore } = diff.counts
  const newClass = added.errors ? 'error' : added.warnings ? 'warning' : 'info'
  const items = [
    ['good', totalIssues(fixed), 'fixed'],
    [newClass, totalIssues(added), 'new'],
    ...(totalIssues(changed) ? [['warning', totalIssues(changed), 'changed']] : []),
    ...(totalIssues(unchanged) ? [['info', totalIssues(unchanged), 'unchanged']] : []),
    ...(totalIssues(notRechecked) ? [['info', totalIssues(notRechecked), 'not re-checked']] : []),
    ...(totalIssues(notCheckedBefore) ? [['info', totalIssues(notCheckedBefore), 'not checked before']] : [])
  ]
  return markup`<section class="panel" aria-labelledby="diff-summary">
    <h2 id="diff-summary">Summary</h2>
    <ul class="legend">
      ${items.map(([sev, count, label]) => markup`<li class="sev sev-${sev}"><strong>${plural(count, 'problem')}</strong> ${label}</li>`)}
    </ul>
    ${pageChangesDetails(diff.pages)}
  </section>`
}

function diffProblemsSection({ id, heading, lede, issues, showFix }) {
  if (!issues.length) return ''
  const groups = groupIssueList(issues)
  return markup`<section aria-labelledby="${id}">
    <h2 id="${id}">${heading}</h2>
    <p class="lede">${lede}</p>
    <ol class="fixes">
      ${groups.map((group, i) => fixItem(group, i, { showFix }))}
    </ol>
  </section>`
}

function groupChanged(changed) {
  const beforeByAfter = new Map(changed.map(({ before, after }) => [after, before]))
  return groupIssueList(
    changed.map((entry) => entry.after),
    (after, urls) => ({ urls, before: beforeByAfter.get(after), after })
  ).map((group) => ({
    ...group,
    beforeSeverity: group.hits.reduce(
      (worst, hit) => worseSeverity(worst, hit.before.severity),
      group.hits[0].before.severity
    )
  }))
}

function changedHitItem({ urls, before, after }, showEvidence) {
  const severityChanged = before.severity !== after.severity
  const messageChanged = before.message !== after.message
  const contextChanged = !messageChanged && before.context !== after.context
  return markup`<li>
    ${after.context ? markup`<code>${after.context}</code>` : ''}
    <span class="urls">${urls.map((url) => link(url))}</span>
    <div class="diff-change-lines">
      ${severityChanged ? markup`<span class="note">${severityBadge(before.severity)} <span class="sev-arrow">-&gt;</span> ${severityBadge(after.severity)}</span>` : ''}
      ${messageChanged ? markup`<span class="note">Before: ${before.message}</span><span class="note">After: ${after.message}</span>` : ''}
      ${contextChanged ? markup`<span class="note">Before: ${before.context}</span><span class="note">After: ${after.context}</span>` : ''}
    </div>
    ${showEvidence ? evidence(after) : ''}
  </li>`
}

function changedCard(group, index) {
  const badges =
    group.beforeSeverity !== group.severity
      ? markup`${severityBadge(group.beforeSeverity)}<span class="sev-arrow">-&gt;</span>${severityBadge(group.severity)}`
      : severityBadge(group.severity)
  return fixItem(group, index, { badges, hitItem: changedHitItem, evidenceOf: (hit) => hit.after })
}

function diffChangedSection(changed) {
  if (!changed.length) return ''
  const groups = groupChanged(changed)
  return markup`<section aria-labelledby="diff-changed">
    <h2 id="diff-changed">Changed problems</h2>
    <p class="lede">Still present in the newer report, with a different severity or wording.</p>
    <ol class="fixes">
      ${groups.map(changedCard)}
    </ol>
  </section>`
}

function scoreDeltaCell(comparison, id) {
  const before = comparison.before[id]
  const after = comparison.after[id]
  const delta = comparison.delta[id]
  if (after === null || after === undefined) return markup`<td>n/a</td>`
  if (typeof delta !== 'number' || delta === 0) return markup`<td>${after}</td>`
  const cls = delta > 0 ? 'delta-up' : 'delta-down'
  const sign = delta > 0 ? `+${delta}` : String(delta)
  return markup`<td>${before} -&gt; ${after} <span class="${cls}">(${sign})</span></td>`
}

function diffScoresSection(scores) {
  const rows = []
  for (const page of scores.pages) {
    if (hasScoreMove(page.mobile)) rows.push([page.desktop ? `${page.url} (mobile)` : page.url, page.url, page.mobile])
    if (hasScoreMove(page.desktop)) rows.push([`${page.url} (desktop)`, page.url, page.desktop])
  }
  if (!rows.length) return ''
  return markup`<section class="panel" aria-labelledby="diff-scores">
    <h2 id="diff-scores">Speed and quality score changes</h2>
    <p class="lede">Pages whose Lighthouse scores moved between the two audits.</p>
    <div class="table-scroll">
      <table class="metrics diff-scores-table">
        <thead>
          <tr>
            <th scope="col">Page</th>
            ${CATEGORIES.map((key) => markup`<th scope="col">${CATEGORY_NAMES[key] ?? key}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${rows.map(
            ([label, url, comparison]) =>
              markup`<tr>
                <th scope="row">${link(url, label)}</th>
                ${CATEGORIES.map((key) => scoreDeltaCell(comparison, key))}
              </tr>`
          )}
        </tbody>
      </table>
    </div>
  </section>`
}

function notRecheckedReasonItem(reason, issues, sentences) {
  const groups = groupIssueList(issues)
  return markup`<div>
    <p class="diff-reason-title">${reasonSentence(reason, issues, sentences)} (${plural(issues.length, 'problem')})</p>
    <details class="skipped">
      <summary>Show which</summary>
      <ul>
        ${groups.map((group) => {
          const advice = adviceFor(group.type)
          return markup`<li>
            ${severityBadge(group.severity)} <strong>${advice?.title ?? group.message}</strong>
            <span class="note">${plural(group.hits.length, 'problem')} on ${plural(group.urls.length, 'page')}</span>
            <span class="urls">${group.urls.map((url) => link(url))}</span>
          </li>`
        })}
      </ul>
    </details>
  </div>`
}

function diffNotRecheckedSection({ id, title, lede, entries, sentences }) {
  if (!entries.length) return ''
  return markup`<section class="panel" aria-labelledby="${id}">
    <h2 id="${id}">${title}</h2>
    <p class="lede">${lede}</p>
    <div class="diff-reasons">
      ${groupNotRechecked(entries).map(([reason, issues]) => notRecheckedReasonItem(reason, issues, sentences))}
    </div>
  </section>`
}

// Renders a report diff as one self-contained HTML document. `logo` is a data URI.
export function renderDiffHtml(diff, { title = DEFAULT_DIFF_TITLE, client = null, logo = null, timeZone } = {}) {
  const heading = client ? `${title} - ${client}` : title
  return renderPage(
    heading,
    markup`${diffCover({ diff, title, client, logo, timeZone })}
      <main class="wrap">
        ${diffSummarySection(diff)}
        ${diffProblemsSection({
          id: 'diff-new',
          heading: 'New problems',
          lede: 'Found in the newer report and not in the earlier one. Most important first.',
          issues: diff.new,
          showFix: true
        })}
        ${diffProblemsSection({
          id: 'diff-fixed',
          heading: 'Fixed problems',
          lede: 'Present in the earlier report and gone in the newer one.',
          issues: diff.fixed,
          showFix: false
        })}
        ${diffChangedSection(diff.changed)}
        ${diffScoresSection(diff.scores)}
        ${diffNotRecheckedSection({
          id: 'diff-not-rechecked',
          title: 'Not re-checked',
          lede: 'These problems from the earlier report could not be checked in the newer report, so they are not counted as fixed.',
          entries: diff.notRechecked,
          sentences: REASON_SENTENCES
        })}
        ${diffNotRecheckedSection({
          id: 'diff-not-checked-before',
          title: 'Not checked before',
          lede: 'These problems were found in the newer report, but the earlier report did not check them, so they are not counted as new.',
          entries: diff.notCheckedBefore,
          sentences: EARLIER_REASON_SENTENCES
        })}
      </main>`
  )
}
