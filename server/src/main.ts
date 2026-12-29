import { fileURLToPath } from 'node:url'
import { createApp } from './app.ts'
import { extractorConfig } from './config.ts'
import { createPool } from './db.ts'
import { createClient, liveExtractor, recordedExtractor } from './extractor.ts'
import { migrate } from './migrate.ts'
import { loadSamples } from './samples.ts'
import { startWorker } from './worker.ts'

const config = extractorConfig() // First: a wrong configuration must stop the start.
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
const setup = createPool(process.env.DATABASE_URL, {})
await migrate(setup)
await setup.end()
const pool = createPool(process.env.DATABASE_URL)
const samples = await loadSamples()
const app = createApp({ pool, samples, mode: config.mode }, true, fileURLToPath(new URL('../../web/dist', import.meta.url)))
let worker: ReturnType<typeof startWorker> | undefined
let stopping = false

/** New requests are refused at once and open ones get 5 seconds. A running read is waited for: it may already be paid for. */
async function stop() {
  stopping = true
  // A live read ends within 255 seconds, and saving it takes a moment. PostgreSQL rolls back what was not committed.
  setTimeout(() => process.exit(1), 270_000).unref()
  setTimeout(() => app.server.closeAllConnections(), 5_000).unref()
  await Promise.all([app.close(), worker?.stop()])
  await pool.end()
}
// The second signal, of either kind, ends the process immediately.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => (stopping ? process.exit(1) : void stop()))

// Reachable only from this computer unless HOST says otherwise: there is no login.
await app.listen({ host: process.env.HOST || '127.0.0.1', port: Number(process.env.PORT || 3000) })
// Last: a second copy of the app, whose port is taken, must not start a read.
if (!stopping) worker = startWorker(pool, config.mode === 'live' ? liveExtractor(createClient(config.apiKey)) : recordedExtractor(samples))
