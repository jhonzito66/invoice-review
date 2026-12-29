import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type pg from 'pg'
import { transaction } from './db.ts'
import type { Extract, Failure, InvoiceFile, Outcome } from './extractor.ts'
import { matchSupplier, type Supplier } from './matching.ts'
import type { Fields } from './schema.ts'

/** Seconds to wait after the first and the second failed attempt. The third is the last. */
const retryDelays = [30, 120]
const maxAttempts = retryDelays.length + 1

type Job = { id: string; claimId: string; attempts: number; bytes: Buffer; type: InvoiceFile['type'] }
type Interrupted = { ok: false; error: 'interrupted'; retry: false }
type Result = Outcome | Interrupted

const unexpected: Failure = { ok: false, error: 'unexpected', retry: true }
/** In every attempt the worker died or could not save. Another one could be another paid call. */
const interrupted: Interrupted = { ok: false, error: 'interrupted', retry: false }

/**
 * Reads queued invoices one at a time. `stop` resolves when the running extraction is saved, or could not be saved.
 * A claim that is already running when it is called still starts its extraction.
 */
export function startWorker(pool: pg.Pool, extract: Extract, pollMs = 1000): { stop: () => Promise<void> } {
  const stopping = new AbortController()
  const { signal } = stopping
  const run = async () => {
    while (!signal.aborted) {
      const worked = await processNext(pool, extract, signal).catch((error) => logError('Worker error, trying again:', error))
      if (!worked) await sleep(pollMs, undefined, { signal }).catch(() => undefined) // Rejects only when stopped.
    }
  }
  const stopped = run()
  return {
    stop: () => {
      stopping.abort()
      return stopped
    },
  }
}

/** Claims and finishes one invoice. False if none is waiting. Exported for the tests. */
export async function processNext(pool: pg.Pool, extract: Extract, signal?: AbortSignal): Promise<boolean> {
  const job = await claim(pool)
  if (!job) return false
  const result = job.attempts > maxAttempts ? interrupted : await read(job, extract)
  if (!result.ok) logFailure(job, result)
  try {
    await keepSaving(pool, job, result, signal)
  } catch (error) {
    if (!result.ok || !isRefused(error)) throw error
    logFailure(job, { ...unexpected, ...(result.meta.usage && { usage: result.meta.usage }) })
    await keepSaving(pool, job, unexpected, signal)
  }
  return true
}

/** PostgreSQL refuses the data itself (SQLSTATE classes 22, 23 and 54), so saving it again would fail again. */
const isRefused = (error: any) => /^(22|23|54)...$/.test(error?.code)

/**
 * The answer may be paid for, so a database problem must not lose it: tries every second for 5 minutes, or until stopped.
 * Repeating is safe: if a save did commit, the claim is gone and the next one changes nothing.
 */
async function keepSaving(pool: pg.Pool, job: Job, result: Result, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + 5 * 60_000
  while (true) {
    try {
      return await save(pool, job, result)
    } catch (error) {
      logError(`Could not save, invoice ${job.id}:`, error)
      if (isRefused(error) || signal?.aborted || Date.now() >= deadline) throw error
      await sleep(1000, undefined, { signal }).catch(() => undefined) // Rejects only when stopped.
    }
  }
}

const read = (job: Job, extract: Extract): Promise<Outcome> =>
  extract({ bytes: job.bytes, type: job.type }).catch((error) => {
    logError(`Extractor error, invoice ${job.id}:`, error)
    return unexpected
  })

/**
 * The claim is a 5-minute lease: after it, a "processing" invoice can be claimed again. All times come from the database
 * clock. The attempt counts from here, so it also counts if the worker dies.
 */
async function claim(pool: pg.Pool): Promise<Job | undefined> {
  const { rows } = await pool.query<Job>(
    `UPDATE invoices
     SET status = 'processing', attempts = attempts + 1, claim_id = gen_random_uuid(), available_at = now() + interval '5 minutes'
     WHERE id = (
       SELECT id FROM invoices WHERE status IN ('queued', 'processing') AND available_at <= now()
       ORDER BY available_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING id, claim_id AS "claimId", attempts, file_bytes AS bytes, file_type AS type`)
  return rows[0]
}

/** Writes the result, the status and the event together, only while the claim is still ours. */
async function save(pool: pg.Pool, job: Job, result: Result): Promise<void> {
  const saved = await transaction(pool, async (client) => {
    if (result.ok) {
      const { extraction, meta } = result
      const { rows: suppliers } = await client.query<Supplier>('SELECT id, name, tax_id AS "taxId", aliases FROM suppliers')
      const fields: Fields = { ...extraction, lines: extraction.lines.map((line) => ({ ...line, id: randomUUID() })) }
      const { rowCount } = await client.query(
        `UPDATE invoices
         SET status = 'needs_review', claim_id = NULL, last_error = NULL, version = version + 1,
             extraction = $3, fields = $3, extraction_meta = $4, supplier_id = $5
         WHERE id = $1 AND claim_id = $2`,
        [job.id, job.claimId, fields, meta, matchSupplier(extraction, suppliers)?.id])
      if (rowCount) await addEvent(client, job, 'model', meta.model, 'extracted', meta)
      return rowCount
    }
    const delay = result.retry ? retryDelays[job.attempts - 1] : undefined
    if (delay !== undefined) {
      const { rowCount } = await client.query(
        `UPDATE invoices
         SET status = 'queued', claim_id = NULL, last_error = $3, available_at = now() + make_interval(secs => $4)
         WHERE id = $1 AND claim_id = $2`,
        [job.id, job.claimId, result.error, delay])
      return rowCount
    }
    const { rowCount } = await client.query(
      `UPDATE invoices SET status = 'needs_review', claim_id = NULL, last_error = $3, version = version + 1
       WHERE id = $1 AND claim_id = $2`,
      [job.id, job.claimId, result.error])
    if (rowCount) await addEvent(client, job, 'system', 'worker', 'extraction_failed', { error: result.error })
    return rowCount
  })
  if (!saved) console.error(`Nothing saved: the claim had already ended, invoice ${job.id}`)
}

const addEvent = (client: pg.PoolClient, job: Job, actorType: string, actor: string, type: string, detail: object) =>
  client.query('INSERT INTO audit_events (invoice_id, actor_type, actor, type, detail) VALUES ($1, $2, $3, $4, $5)',
    [job.id, actorType, actor, type, detail])

function logFailure(job: Job, failure: Failure | Interrupted) {
  const { ok: _, ...details } = failure
  console.error('Extraction failed:', JSON.stringify({ invoice: job.id, attempt: job.attempts, ...details }))
}

/** Never the message: PostgreSQL's can quote the document. */
function logError(what: string, error: any) {
  console.error(what, error?.code ?? error?.name ?? 'unknown')
}
