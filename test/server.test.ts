import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { TestContext } from 'node:test'
import { test } from 'node:test'
import { portFrom } from '../src/api/port.ts'

const SERVER = new URL('../src/api/server.ts', import.meta.url).pathname

// The server as `npm start` runs it, in a folder of its own for its database file, removed after the test.
async function startServer(t: TestContext, env: Record<string, string>) {
  const cwd = await mkdtemp(join(tmpdir(), 'pageaudit-server-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const child = spawn(process.execPath, [SERVER], { cwd, env: { PATH: process.env.PATH, ...env } })
  t.after(() => child.kill('SIGKILL'))
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  const exited = once(child, 'exit').then(([code]) => ({ code, stderr }))
  return { child, cwd, exited }
}

// The address the server logs that it listens at.
async function listeningAt(child: ReturnType<typeof spawn>) {
  let out = ''
  for await (const chunk of child.stdout ?? []) {
    out += chunk
    const address = /Server listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(out)?.[1]
    if (address) return address
  }
  throw new Error(`The server stopped before it listened:\n${out}`)
}

// A page on this machine that answers only once `release` is called, so a test can act while an audit reads it.
async function heldPage(t: TestContext) {
  const requested = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  const server = createServer(async (request, response) => {
    if (request.url !== '/') return response.writeHead(404).end()
    requested.resolve()
    await released.promise
    response.setHeader('content-type', 'text/html')
    response.end('<html lang="en"><head><title>Held</title></head><body><h1>Held</h1></body></html>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    released.resolve()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}/`, requested: requested.promise, release: released.resolve }
}

test('server: SIGTERM lets the audit in progress finish, then exits', async (t: TestContext) => {
  const page = await heldPage(t)
  const { child, cwd, exited } = await startServer(t, { PORT: '0', ALLOW_PRIVATE_DESTINATIONS: '1' })
  const address = await listeningAt(child)
  await fetch(`${address}/audits`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: page.url })
  })
  await page.requested

  child.kill('SIGTERM')
  page.release()
  const { code } = await exited

  t.assert.strictEqual(code, 0)
  const db = new DatabaseSync(join(cwd, 'database.db'))
  const rows = db.prepare('SELECT status, attempts FROM audits').all()
  db.close()
  t.assert.deepStrictEqual(
    rows.map((row) => ({ ...row })),
    [{ status: 'completed', attempts: 1 }]
  )
})

test('server: a PORT that is not a port number stops it with a message', async (t: TestContext) => {
  const { exited } = await startServer(t, { PORT: 'abc' })

  const { code, stderr } = await exited

  t.assert.strictEqual(code, 1)
  t.assert.strictEqual(stderr, 'PORT must be a port number from 0 to 65535, not "abc"\n')
})

test('portFrom: 8080 when PORT is not set or empty, else the port it gives', (t: TestContext) => {
  t.assert.strictEqual(portFrom(undefined), 8080)
  t.assert.strictEqual(portFrom(''), 8080)
  t.assert.strictEqual(portFrom('0'), 0)
  t.assert.strictEqual(portFrom('3000'), 3000)
  t.assert.strictEqual(portFrom('65535'), 65535)
  for (const value of ['abc', '80x', '-1', '1.5', ' 80', '65536', '1e3']) {
    t.assert.throws(() => portFrom(value), /PORT must be a port number/, value)
  }
})
