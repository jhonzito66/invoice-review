import { createApp } from './app.ts'
import { extractorConfig } from './config.ts'
import { createPool } from './db.ts'
import { migrate } from './migrate.ts'
import { loadSamples } from './samples.ts'

const { mode } = extractorConfig() // First: a wrong configuration must stop the start.
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
const setup = createPool(process.env.DATABASE_URL, {})
await migrate(setup)
await setup.end()
const pool = createPool(process.env.DATABASE_URL)
const app = createApp({ pool, samples: await loadSamples(), mode }, true)

async function stop() {
  // A stalled client or database would delay a clean end forever. PostgreSQL rolls back what was not committed.
  setTimeout(() => process.exit(1), 5_000).unref()
  await app.close()
  await pool.end()
}
// "once": a second Ctrl+C ends the process immediately.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void stop())

// Reachable only from this computer unless HOST says otherwise: there is no login.
await app.listen({ host: process.env.HOST || '127.0.0.1', port: Number(process.env.PORT || 3000) })
