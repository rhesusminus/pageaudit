// formatDiff(): formats a report diff as tables and summaries for the terminal.
import chalk from 'chalk'
import Table from 'cli-table3'
import { groupNotRechecked, hasScoreMove, totalIssues } from './diff.js'
import { compareSeverity } from './severity.js'
import { COLORS, columnWidths, fit, formatIssueTable, formatSiteTable, indented, plural, wrap } from './terminal.js'

const SCORE_COLUMNS = [
  ['performance', 'Perf'],
  ['accessibility', 'A11y'],
  ['best-practices', 'BP'],
  ['seo', 'SEO']
]

// One-line headline of fixed, new, changed and not-compared totals.
function formatHeadline(counts) {
  const fixed = totalIssues(counts.fixed)
  const added = totalIssues(counts.new)
  const changed = totalIssues(counts.changed)
  const notRechecked = totalIssues(counts.notRechecked)
  const notCheckedBefore = totalIssues(counts.notCheckedBefore)
  const newColor = counts.new.errors ? chalk.red : counts.new.warnings ? chalk.yellow : chalk.cyan
  const parts = [
    fixed ? chalk.green(`${fixed} fixed`) : '0 fixed',
    added ? newColor(`${added} new`) : '0 new',
    changed ? chalk.yellow(`${changed} changed`) : '0 changed',
    notRechecked ? chalk.dim(`${notRechecked} not re-checked`) : '0 not re-checked'
  ]
  if (notCheckedBefore) parts.push(chalk.dim(`${notCheckedBefore} not checked before`))
  return parts.join(', ')
}

// Groups page issues by URL in report order, then prints site issues underneath.
function formatIssueSection(heading, issues, columns) {
  if (!issues.length) return ''
  const byPage = new Map()
  const site = []
  for (const issue of issues) {
    if ('urls' in issue) {
      site.push(issue)
      continue
    }
    if (!byPage.has(issue.url)) byPage.set(issue.url, [])
    byPage.get(issue.url).push(issue)
  }
  const out = [`\n${chalk.bold(heading)}`]
  for (const [url, list] of byPage) {
    out.push(chalk.bold(url), formatIssueTable(list, columns))
  }
  if (site.length) {
    if (byPage.size) out.push(chalk.bold('Site'))
    out.push(formatSiteTable(site, columns))
  }
  return out.join('\n')
}

function severityTransition(before, after) {
  if (before === after) return COLORS[after](after)
  return `${COLORS[before](before)} -> ${COLORS[after](after)}`
}

function changedDetails({ before, after }, width) {
  const lines = []
  if ('urls' in after) lines.push(chalk.dim('Pages:'), ...after.urls.map((url) => wrap(url, width)))
  else lines.push(chalk.bold(wrap(after.url, width)))
  if (before.message !== after.message) {
    lines.push(chalk.dim(wrap(`Before: ${before.message}`, width)), wrap(`After:  ${after.message}`, width))
  } else {
    lines.push(wrap(after.message, width))
  }
  if (before.message === after.message && before.context !== after.context) {
    lines.push(chalk.dim(wrap(`Before: ${before.context}`, width)), wrap(`After:  ${after.context}`, width))
  } else if (after.context) {
    lines.push(chalk.dim(wrap(after.context, width)))
  }
  return lines.join('\n')
}

function formatChangedSection(changed, columns) {
  if (!changed.length) return ''
  const widths = columnWidths(columns, [{ width: 18 }, { width: 15 }, { weight: 1 }])
  const table = new Table({
    head: ['Severity', 'Category', 'Change'],
    colWidths: widths,
    style: { head: [] }
  })
  const sorted = changed.toSorted((a, b) => compareSeverity(a.after.severity, b.after.severity))
  for (const entry of sorted) {
    table.push([
      severityTransition(entry.before.severity, entry.after.severity),
      chalk.dim(entry.after.category),
      changedDetails(entry, widths[2])
    ])
  }
  return `\n${chalk.bold('Changed')}\n${table.toString()}`
}

function formatNotRecheckedSection(title, entries, columns) {
  if (!entries.length) return ''
  const out = [`\n${chalk.bold(title)}`]
  for (const [reason, issues] of groupNotRechecked(entries)) {
    out.push(indented(`${reason} (${plural(issues.length, 'issue')})`, columns))
    for (const issue of issues) {
      const where = 'urls' in issue ? issue.urls.join(', ') : issue.url
      const detail = issue.context ? ` - ${issue.context}` : ''
      out.push(chalk.dim(indented(`${issue.severity}  ${issue.type}  ${where}${detail}`, columns, 4)))
    }
  }
  return out.join('\n')
}

function formatPagesSection({ added, removed }, columns) {
  if (!added.length && !removed.length) return ''
  return [
    `\n${chalk.bold('Pages')}`,
    ...added.map((url) => chalk.green(indented(`+ ${url}`, columns))),
    ...removed.map((url) => chalk.red(indented(`- ${url}`, columns)))
  ].join('\n')
}

function scoreCell(comparison, id) {
  const after = comparison.after[id]
  const delta = comparison.delta[id]
  if (after === null || after === undefined) return { plain: 'n/a', colored: chalk.dim('n/a') }
  if (typeof delta !== 'number' || delta === 0) return { plain: String(after), colored: chalk.dim(String(after)) }
  const plain = `${after} (${delta > 0 ? `+${delta}` : delta})`
  return { plain, colored: delta > 0 ? chalk.green(plain) : chalk.red(plain) }
}

function movedScoreRows({ average, desktopAverage, pages }) {
  const rows = []
  if (hasScoreMove(average)) rows.push([desktopAverage ? 'Average (mobile)' : 'Average', average])
  if (hasScoreMove(desktopAverage)) rows.push(['Average (desktop)', desktopAverage])
  for (const page of pages) {
    if (hasScoreMove(page.mobile)) rows.push([page.desktop ? `${page.url} (mobile)` : page.url, page.mobile])
    if (hasScoreMove(page.desktop)) rows.push([`${page.url} (desktop)`, page.desktop])
  }
  return rows
}

function formatScoresSection(scores, columns) {
  const rows = movedScoreRows(scores)
  if (!rows.length) return ''
  const cells = rows.map(([, comparison]) => SCORE_COLUMNS.map(([id]) => scoreCell(comparison, id)))
  const scoreWidths = SCORE_COLUMNS.map(([, head], i) => ({
    width: fit(
      head,
      cells.map((row) => row[i].plain)
    )
  }))
  const widths = columnWidths(columns, [{ weight: 1 }, ...scoreWidths])
  const table = new Table({
    head: ['Page', ...SCORE_COLUMNS.map(([, head]) => head)],
    colWidths: widths,
    colAligns: ['left', 'right', 'right', 'right', 'right'],
    style: { head: [], compact: true }
  })
  for (let i = 0; i < rows.length; i++) {
    table.push([wrap(rows[i][0], widths[0]), ...cells[i].map((cell) => cell.colored)])
  }
  return `\n${chalk.bold('Scores')}\n${table.toString()}`
}

// Formats a diff from buildDiff() for the terminal, sized to 80 to 114 columns.
export function formatDiff(diff, columns) {
  return [
    formatHeadline(diff.counts),
    formatIssueSection('New', diff.new, columns),
    formatIssueSection('Fixed', diff.fixed, columns),
    formatChangedSection(diff.changed, columns),
    formatNotRecheckedSection('Not re-checked', diff.notRechecked, columns),
    formatNotRecheckedSection('Not checked before', diff.notCheckedBefore, columns),
    formatPagesSection(diff.pages, columns),
    formatScoresSection(diff.scores, columns)
  ]
    .filter(Boolean)
    .join('\n')
}
