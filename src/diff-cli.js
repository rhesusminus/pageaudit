// runDiff(): compares two saved JSON reports from the command line.
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { loadLogo } from './cli.js'
import { buildDiff } from './diff.js'
import { formatDiff } from './diff-terminal.js'
import { DEFAULT_DIFF_TITLE, renderDiffHtml } from './html/diff.js'
import { checkBranding, parseFailOn, requireValues } from './options.js'
import { reportPathProblems, writeReportFile } from './output.js'
import { SCHEMA_VERSION } from './report.js'

const DIFF_OPTIONS = {
  out: { type: 'string' },
  html: { type: 'string' },
  title: { type: 'string' },
  client: { type: 'string' },
  logo: { type: 'string' },
  'fail-on': { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' }
}

export const DIFF_USAGE = `Usage: pageaudit diff <before.json> <after.json> [options]
Run "pageaudit diff --help" for all options.`

export const DIFF_HELP = `Usage: pageaudit diff <before.json> <after.json> [options]

Compares two saved JSON reports and lists fixed, new, changed and not re-checked
issues, plus Lighthouse score changes. Sends no network requests.

Options:
  --fail-on <level>    exit 1 on any new "error" (default) or on any new "warning" or error
  --out <path>         also write the JSON diff to a file
  --html <path>        also write a "What changed" report as one self-contained HTML file
  --title <text>       report title in the HTML report (default "${DEFAULT_DIFF_TITLE}")
  --client <name>      client name shown in the HTML report
  --logo <file>        logo for the HTML report (png, jpg, gif, webp or svg, at most 512 KB)
  --json               print the diff as JSON (default when stdout is not a TTY)
  --no-json            print the terminal diff even when stdout is not a TTY, for example into less -R
  -h, --help           show this help`

export function parseDiffOptions(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    allowNegative: true,
    options: DIFF_OPTIONS
  })
  requireValues(values, ['out', 'html', 'title', 'client', 'logo'])
  const failOn = parseFailOn(values)
  checkBranding(values)
  return {
    help: values.help,
    files: positionals,
    out: values.out,
    html: values.html,
    branding: { title: values.title, client: values.client, logo: values.logo },
    failOn,
    json: values.json
  }
}

const VALID_SEVERITIES = new Set(['error', 'warning', 'info'])
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function validateIssue(issue, kind, path) {
  if (!isObject(issue)) throw new Error(`${path} has a non-object ${kind} issue`)
  for (const field of ['id', 'type', 'message', 'context']) {
    if (typeof issue[field] !== 'string') throw new Error(`${path} has a ${kind} issue with invalid ${field}`)
  }
  if (!VALID_SEVERITIES.has(issue.severity)) {
    throw new Error(`${path} has a ${kind} issue with invalid severity "${issue.severity}"`)
  }
  if (kind === 'page' && typeof issue.url !== 'string') {
    throw new Error(`${path} has a page issue with invalid url`)
  }
  if (kind === 'site' && (!Array.isArray(issue.urls) || issue.urls.some((u) => typeof u !== 'string'))) {
    throw new Error(`${path} has a site issue with invalid urls`)
  }
}

function validateLighthouseBlock(block, key, path) {
  if (block === undefined || block === null) return
  if (!isObject(block) || !isObject(block.scores)) {
    throw new Error(`${path} has an invalid ${key} block`)
  }
  for (const score of Object.values(block.scores)) {
    if (score !== null && typeof score !== 'number') throw new Error(`${path} has an invalid score in ${key}`)
  }
}

function validatePage(page, path) {
  if (!isObject(page) || typeof page.url !== 'string' || !Array.isArray(page.issues)) {
    throw new Error(`${path} has an invalid page entry`)
  }
  for (const issue of page.issues) validateIssue(issue, 'page', path)
  validateLighthouseBlock(page.lighthouse, 'lighthouse', path)
  validateLighthouseBlock(page.lighthouseDesktop, 'lighthouseDesktop', path)
}

function validateCoverage(coverage, path) {
  if (coverage === undefined) return
  if (!isObject(coverage)) throw new Error(`${path} has an invalid coverage field`)
  if (coverage.settings !== undefined && !isObject(coverage.settings)) {
    throw new Error(`${path} has an invalid coverage.settings field`)
  }
  if (coverage.links !== undefined && !isObject(coverage.links)) {
    throw new Error(`${path} has an invalid coverage.links field`)
  }
  if (coverage.notRun !== undefined) {
    const valid =
      Array.isArray(coverage.notRun) &&
      coverage.notRun.every(
        (item) => isObject(item) && typeof item.check === 'string' && typeof item.reason === 'string'
      )
    if (!valid) throw new Error(`${path} has an invalid coverage.notRun field`)
  }
}

const SUMMARY_FIELDS = ['pages', 'errors', 'warnings', 'infos']
const isNonNegInt = (value) => Number.isInteger(value) && value >= 0

function validateSummary(summary, path) {
  if (!isObject(summary) || SUMMARY_FIELDS.some((field) => !isNonNegInt(summary[field]))) {
    throw new Error(`${path} has an invalid summary`)
  }
}

function validateReport(data, path) {
  if (!isObject(data)) throw new Error(`${path} is not a pageaudit JSON report`)
  if (data.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`${path} has unsupported schemaVersion ${data.schemaVersion} (expected ${SCHEMA_VERSION})`)
  }
  if (!Array.isArray(data.pages) || !Array.isArray(data.site)) {
    throw new Error(`${path} is missing pages or site arrays`)
  }
  if (typeof data.generatedAt !== 'string' || Number.isNaN(Date.parse(data.generatedAt))) {
    throw new Error(`${path} has an invalid generatedAt date`)
  }
  validateSummary(data.summary, path)
  for (const page of data.pages) validatePage(page, path)
  for (const issue of data.site) validateIssue(issue, 'site', path)
  validateCoverage(data.coverage, path)
  return data
}

async function readReport(path) {
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (err) {
    throw new Error(`Could not read ${path}: ${err.code ?? err.message}`)
  }
  let data
  try {
    data = JSON.parse(text)
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${err.message}`)
  }
  return validateReport(data, path)
}

function diffPathsUsable(options) {
  const problems = reportPathProblems([
    ['--out', options.out],
    ['--html', options.html]
  ])
  if (problems.length) console.error(problems.join('\n'))
  return problems.length === 0
}

async function writeDiffFiles(options, diff, logo) {
  const files = []
  if (options.out) files.push(['JSON diff', options.out, `${JSON.stringify(diff, null, 2)}\n`])
  if (options.html) {
    const { title, client } = options.branding
    files.push(['HTML diff', options.html, renderDiffHtml(diff, { title, client, logo })])
  }
  let ok = true
  for (const [label, path, text] of files) {
    const failure = await writeReportFile(path, text)
    console.error(failure ?? `${label} written to ${path}`)
    ok &&= !failure
  }
  return ok
}

// Entry point for `pageaudit diff`. Returns 0, 1 (new issues at --fail-on level) or 2 (usage/input/output error).
export async function runDiff(argv) {
  let options
  try {
    options = parseDiffOptions(argv)
  } catch (err) {
    console.error(`${err.message}\n${DIFF_USAGE}`)
    return 2
  }
  if (options.help) {
    console.log(DIFF_HELP)
    return 0
  }
  if (options.files.length !== 2) {
    console.error(DIFF_USAGE)
    return 2
  }
  if (!diffPathsUsable(options)) return 2
  const logo = await loadLogo(options.branding.logo)
  if (logo === undefined) return 2

  const [beforePath, afterPath] = options.files
  let before
  let after
  try {
    ;[before, after] = await Promise.all([readReport(beforePath), readReport(afterPath)])
  } catch (err) {
    console.error(err.message)
    return 2
  }

  const diff = buildDiff(before, after, { beforePath, afterPath })
  const json = options.json ?? !process.stdout.isTTY
  console.log(json ? JSON.stringify(diff, null, 2) : formatDiff(diff, process.stdout.columns))
  if (!(await writeDiffFiles(options, diff, logo))) return 2

  const { errors, warnings } = diff.counts.new
  return errors > 0 || (options.failOn === 'warning' && warnings > 0) ? 1 : 0
}
