import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runDiff } from '../src/diff-cli.js'
import { buildReport } from '../src/report.js'

const makeIssue = (type, severity, url = 'https://a.test/') => ({
  url,
  id: `${type}-11111111`,
  type,
  severity,
  category: 'seo',
  source: 'https://developers.google.com/',
  message: `Message for ${type}`,
  context: '<head>'
})

const makePage = (url, issues = []) => ({
  url,
  finalUrl: url,
  status: 200,
  redirects: [],
  issues,
  facts: { title: 'Home', description: null, h1s: ['Home'], hreflang: [] }
})

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pageaudit-diff-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function writeJson(dir, name, value) {
  const path = join(dir, name)
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  return path
}

async function execDiff(t, args) {
  const stdout = []
  const stderr = []
  t.mock.method(console, 'log', (...a) => stdout.push(a.join(' ')))
  t.mock.method(console, 'error', (...a) => stderr.push(a.join(' ')))
  const code = await runDiff(args)
  return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') }
}

test('diff cli: --help prints usage and exits 0', async (t) => {
  const { code, stdout } = await execDiff(t, ['--help'])
  assert.equal(code, 0)
  assert.match(stdout, /^Usage: pageaudit diff /)
  for (const flag of ['--fail-on', '--out', '--json']) assert.match(stdout, new RegExp(flag))
})

test('diff cli: exit 2 for missing files, bad JSON, wrong schemaVersion, missing fields and bad --out', async (t) => {
  const dir = await tempDir(t)
  const valid = await writeJson(dir, 'valid.json', buildReport({ pages: [makePage('https://a.test/')], site: [] }))
  const badJson = await writeJson(dir, 'bad.json', '{not json')
  const wrongVersion = await writeJson(dir, 'v2.json', {
    ...buildReport({ pages: [], site: [] }),
    schemaVersion: 99
  })
  const missingSite = await writeJson(dir, 'nosite.json', { schemaVersion: 1, pages: [] })

  for (const args of [
    [],
    [valid],
    [valid, valid, valid],
    ['--fail-on', 'info', valid, valid],
    ['--out', '', valid, valid],
    [join(dir, 'nope.json'), valid],
    [badJson, valid],
    [wrongVersion, valid],
    [missingSite, valid],
    [valid, valid, '--out', dir],
    [valid, valid, '--out', join(dir, 'no-such-folder', 'diff.json')]
  ]) {
    const { code, stderr } = await execDiff(t, args)
    assert.equal(code, 2, args.join(' '))
    assert.ok(stderr.length > 0, args.join(' '))
  }
})

test('diff cli: malformed issues, severities, coverage and Lighthouse blocks exit 2 with file name', async (t) => {
  const dir = await tempDir(t)
  const base = buildReport({ pages: [makePage('https://a.test/')], site: [] })
  const valid = await writeJson(dir, 'valid.json', base)
  const cases = [
    ['site-empty.json', { ...base, site: [{}] }],
    ['site-null.json', { ...base, site: [null] }],
    [
      'site-bad-urls.json',
      { ...base, site: [{ ...makeIssue('duplicate-title', 'warning'), url: undefined, urls: [1] }] }
    ],
    ['issue-null.json', { ...base, pages: [{ ...base.pages[0], issues: [null] }] }],
    ['issue-empty.json', { ...base, pages: [{ ...base.pages[0], issues: [{}] }] }],
    ['bad-severity.json', { ...base, pages: [{ ...base.pages[0], issues: [makeIssue('missing-h1', 'bogus')] }] }],
    ['bad-coverage.json', { ...base, coverage: 'nope' }],
    ['bad-coverage-notrun.json', { ...base, coverage: { settings: {}, notRun: [null] } }],
    ['bad-lh.json', { ...base, pages: [{ ...base.pages[0], lighthouse: 'nope' }] }],
    ['bad-lh-scores.json', { ...base, pages: [{ ...base.pages[0], lighthouseDesktop: { scores: null } }] }],
    ['bad-lh-score-val.json', { ...base, pages: [{ ...base.pages[0], lighthouse: { scores: { seo: '90' } } }] }],
    ['bad-date.json', { ...base, generatedAt: 'bogus' }],
    ['empty-summary.json', { ...base, summary: {} }],
    ['neg-summary.json', { ...base, summary: { pages: -1, errors: 0, warnings: 0, infos: 0 } }],
    ['fraction-summary.json', { ...base, summary: { pages: 1.5, errors: 0, warnings: 0, infos: 0 } }]
  ]
  for (const [name, payload] of cases) {
    const file = await writeJson(dir, name, payload)
    const { code, stderr } = await execDiff(t, [file, valid, '--json'])
    assert.equal(code, 2, name)
    assert.ok(stderr.includes(name), `${name}: ${stderr}`)
  }
})

test('diff cli: exit 1 on new error, exit 1 on new warning only with --fail-on warning, exit 0 otherwise', async (t) => {
  const dir = await tempDir(t)
  const clean = await writeJson(dir, 'clean.json', buildReport({ pages: [makePage('https://a.test/')], site: [] }))
  const withWarn = await writeJson(
    dir,
    'warn.json',
    buildReport({ pages: [makePage('https://a.test/', [makeIssue('missing-h1', 'warning')])], site: [] })
  )
  const withErr = await writeJson(
    dir,
    'err.json',
    buildReport({ pages: [makePage('https://a.test/', [makeIssue('missing-title', 'error')])], site: [] })
  )

  // Identical reports -> 0, even when both have an existing error.
  assert.equal((await execDiff(t, [withErr, withErr, '--json'])).code, 0)
  // Fixed error -> 0.
  assert.equal((await execDiff(t, [withErr, clean, '--json'])).code, 0)
  // New error -> 1.
  assert.equal((await execDiff(t, [clean, withErr, '--json'])).code, 1)
  // New warning -> 0 by default, 1 with --fail-on warning.
  assert.equal((await execDiff(t, [clean, withWarn, '--json'])).code, 0)
  assert.equal((await execDiff(t, [clean, withWarn, '--json', '--fail-on', 'warning'])).code, 1)
  // Error only on an added page (not checked before) -> 0.
  const withAddedErr = await writeJson(
    dir,
    'added-err.json',
    buildReport({
      pages: [
        makePage('https://a.test/'),
        makePage('https://a.test/new-page', [makeIssue('missing-title', 'error', 'https://a.test/new-page')])
      ],
      site: []
    })
  )
  assert.equal((await execDiff(t, [clean, withAddedErr, '--json'])).code, 0)
})

test('diff cli: --json prints parseable diff and --out writes it to disk', async (t) => {
  const dir = await tempDir(t)
  const before = await writeJson(
    dir,
    'before.json',
    buildReport({ pages: [makePage('https://a.test/', [makeIssue('missing-alt', 'error')])], site: [] })
  )
  const after = await writeJson(dir, 'after.json', buildReport({ pages: [makePage('https://a.test/')], site: [] }))
  const outPath = join(dir, 'diff.json')

  const { code, stdout, stderr } = await execDiff(t, [before, after, '--json', '--out', outPath])
  assert.equal(code, 0)
  const parsed = JSON.parse(stdout)
  assert.equal(parsed.diffVersion, 2)
  assert.equal(parsed.before.path, before)
  assert.equal(parsed.after.path, after)
  assert.equal(parsed.fixed.length, 1)
  assert.deepEqual(JSON.parse(await readFile(outPath, 'utf8')), parsed)
  assert.match(stderr, /JSON diff written to/)
})

test('diff cli: --no-json prints the terminal diff when stdout is not a TTY', async (t) => {
  const dir = await tempDir(t)
  const report = buildReport({ pages: [makePage('https://a.test/')], site: [] })
  const [before, after] = await Promise.all([writeJson(dir, 'b.json', report), writeJson(dir, 'a.json', report)])
  const { code, stdout } = await execDiff(t, [before, after, '--no-json'])
  assert.equal(code, 0)
  assert.throws(() => JSON.parse(stdout))
})

test('diff cli: --html writes self-contained diff page and validates branding and paths', async (t) => {
  const dir = await tempDir(t)
  const before = await writeJson(
    dir,
    'before.json',
    buildReport({ pages: [makePage('https://a.test/', [makeIssue('missing-alt', 'error')])], site: [] })
  )
  const after = await writeJson(dir, 'after.json', buildReport({ pages: [makePage('https://a.test/')], site: [] }))
  const logoPath = join(dir, 'logo.svg')
  await writeFile(logoPath, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>')
  const htmlPath = join(dir, 'diff.html')
  const outPath = join(dir, 'diff.json')

  const { code, stderr } = await execDiff(t, [
    before,
    after,
    '--json',
    '--html',
    htmlPath,
    '--title',
    'After fixes',
    '--client',
    'Acme',
    '--logo',
    logoPath
  ])
  assert.equal(code, 0)
  assert.match(stderr, /HTML diff written to/)
  const html = await readFile(htmlPath, 'utf8')
  assert.match(html, /<title>After fixes - Acme<\/title>/)
  assert.match(html, /data:image\/svg\+xml;base64,/)

  // Invalid branding/path combinations exit 2.
  for (const args of [
    [before, after, '--client', 'Acme'],
    [before, after, '--html', dir],
    [before, after, '--out', outPath, '--html', outPath],
    [before, after, '--html', htmlPath, '--logo', join(dir, 'missing.svg')]
  ]) {
    assert.equal((await execDiff(t, args)).code, 2, args.join(' '))
  }
})
