// Starts the app on PORT, with PUBLIC_URL and ALLOW_PRIVATE_DESTINATIONS. Stops on SIGINT or SIGTERM.
import { build } from './app.ts'
import { portFrom } from './port.ts'

const SIGNALS = ['SIGINT', 'SIGTERM'] as const

const allowPrivateDestinations = process.env.ALLOW_PRIVATE_DESTINATIONS === '1'

let port: number
try {
  port = portFrom(process.env.PORT)
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}

const server = build({ logger: true }, { publicUrl: process.env.PUBLIC_URL || undefined, allowPrivateDestinations })

// Ctrl+C, or a stop from a process manager, lets the audit in progress finish, so it does not use up one of its
// attempts, and closes the database. A second signal stops at once, as it would without this, and the restart
// recovery then queues that audit again.
async function stop(signal: string) {
  for (const other of SIGNALS) process.removeListener(other, stop)
  server.log.info(`${signal}: stopping once the audit in progress is done`)
  try {
    await server.close()
  } catch (error) {
    server.log.error(error)
    process.exit(1)
  }
}

for (const signal of SIGNALS) process.on(signal, stop)

// Fastify logs each address it listens at, so only a failure and the warning are logged here.
server.listen({ port }, (err) => {
  if (err) {
    server.log.error(err)
    process.exit(1)
  }
  if (allowPrivateDestinations) {
    server.log.warn('ALLOW_PRIVATE_DESTINATIONS is set: audits can reach this machine and its private network')
  }
})
