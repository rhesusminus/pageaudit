// portFrom(): the port the server listens on, from PORT.

const DEFAULT_PORT = 8080

// PORT, or 8080 when it is not set or empty. 0 picks a free port. Anything but a whole number from 0 to 65535 throws.
export function portFrom(value: string | undefined) {
  if (!value) return DEFAULT_PORT
  const port = Number(value)
  if (/^\d+$/.test(value) && port <= 65535) return port
  throw new Error(`PORT must be a port number from 0 to 65535, not "${value}"`)
}
