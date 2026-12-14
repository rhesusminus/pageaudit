import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { main } from '../src/main.js'

const tty = { isTTY: true }
const pipe = { isTTY: undefined }
const ARGS = ['https://a.test/', '--html', 'report.html']

// main with a wizard that gives `setup`, an audit that exits 1 and a diff that exits 0, all recording their calls.
function start(t, argv, setup, { stdin = tty, stdout = tty, env = { TERM: 'xterm-256color' } } = {}) {
  const ask = t.mock.fn(async () => setup)
  const audit = t.mock.fn(async () => 1)
  const diff = t.mock.fn(async () => 0)
  return { code: main(argv, { stdin, stdout, env, ask, audit, diff }), ask, audit, diff }
}

test('main: runs the setup from the wizard once when told to run it now', async (t) => {
  const { code, ask, audit } = start(t, [], { args: ARGS, runNow: true })
  assert.equal(await code, 1)
  assert.equal(ask.mock.callCount(), 1)
  assert.deepEqual(
    audit.mock.calls.map((call) => call.arguments),
    [[ARGS]]
  )
})

test('main: exits 0 without auditing when the wizard is told to run it later', async (t) => {
  const { code, audit } = start(t, [], { args: ARGS, runNow: false })
  assert.equal(await code, 0)
  assert.equal(audit.mock.callCount(), 0)
})

test('main: exits 130 without auditing when the wizard is cancelled', async (t) => {
  const { code, audit } = start(t, [], null)
  assert.equal(await code, 130)
  assert.equal(audit.mock.callCount(), 0)
})

test('main: audits the arguments as given, without the wizard, when given any, not in a terminal or in a dumb one', async (t) => {
  for (const [argv, options] of [
    [ARGS, {}],
    [[], { stdin: pipe }],
    [[], { stdout: pipe }],
    [[], { env: { TERM: 'dumb' } }]
  ]) {
    const { code, ask, audit } = start(t, argv, { args: ['https://b.test/'], runNow: true }, options)
    assert.equal(await code, 1)
    assert.equal(ask.mock.callCount(), 0)
    assert.deepEqual(
      audit.mock.calls.map((call) => call.arguments),
      [[argv]]
    )
  }
})

test('main: diff routes to the diff subcommand and never to the wizard', async (t) => {
  for (const argv of [['diff'], ['diff', 'before.json', 'after.json', '--json']]) {
    const { code, ask, audit, diff } = start(t, argv, { args: ARGS, runNow: true })
    assert.equal(await code, 0)
    assert.equal(ask.mock.callCount(), 0)
    assert.equal(audit.mock.callCount(), 0)
    assert.deepEqual(
      diff.mock.calls.map((call) => call.arguments),
      [[argv.slice(1)]]
    )
  }
})

test('main: bin/pageaudit.js runs it with the command line arguments', () => {
  const out = execFileSync(process.execPath, ['bin/pageaudit.js', '--help'], { encoding: 'utf8' })
  assert.match(out, /^Usage: pageaudit /)
  assert.match(out, /pageaudit diff/)
  const diffHelp = execFileSync(process.execPath, ['bin/pageaudit.js', 'diff', '--help'], { encoding: 'utf8' })
  assert.match(diffHelp, /^Usage: pageaudit diff /)
})
