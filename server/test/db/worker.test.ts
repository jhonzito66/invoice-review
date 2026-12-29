import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { after, beforeEach, mock, test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import { checkInvoice } from '../../src/checks.ts'
import { createPool } from '../../src/db.ts'
import { type Extract, type Failure, type Outcome, recordedExtractor, validate } from '../../src/extractor.ts'
import { loadSamples, samplesFolder } from '../../src/samples.ts'
import { fieldsSchema } from '../../src/schema.ts'
import { processNext, startWorker } from '../../src/worker.ts'
import { testDatabase } from './helpers.ts'
import { blockNetwork } from './worker-child.ts'

blockNetwork()
const url = process.env.TEST_DATABASE_URL!
const pool = await testDatabase()
after(() => pool.end())

const log = mock.method(console, 'error', () => undefined)
const logged = () => log.mock.calls.map((call) => call.arguments.join(' '))

beforeEach(async () => {
  log.mock.resetCalls()
  // The history cannot be deleted, so finish what earlier tests left instead.
  await pool.query(`UPDATE invoices SET status = 'needs_review', claim_id = NULL WHERE status IN ('queued', 'processing')`)
})

// Answers made from the expected values, because a live run replaces the stored ones.
const samples = await loadSamples()
for (const one of samples.values()) {
  const text = await readFile(new URL(`${one.name}/expected.json`, samplesFolder), 'utf8')
  one.response = { origin: 'hand-written', model: 'none', date: '2026-12-29', stopReason: 'end_turn', text, usage: null }
}
const sample = (name: string) => [...samples.values()].find((one) => one.name === name)!
const clean = sample('clean')
const read = validate(clean.response) as Outcome & { ok: true }
const rateLimited: Failure = {
  ok: false, error: 'rate_limited', retry: true, status: 429, requestId: 'req_1', usage: { inputTokens: 5, outputTokens: 6 },
}

async function addInvoice(bytes = clean.bytes) {
  const { rows } = await pool.query(
    `INSERT INTO invoices (file_name, file_type, file_size, file_sha256, file_bytes)
     VALUES ('a.pdf', 'application/pdf', 1, $1, $2) RETURNING id`, [randomUUID(), bytes])
  return rows[0].id as string
}

const invoice = async (id: string) =>
  (await pool.query('SELECT *, extract(epoch FROM available_at - now())::float AS wait FROM invoices WHERE id = $1', [id])).rows[0]
const events = async (id: string) =>
  (await pool.query('SELECT actor_type, actor, type, detail FROM audit_events WHERE invoice_id = $1 ORDER BY id', [id])).rows
/** Ends a lease or a retry delay now, instead of waiting for it. */
const skipWait = (id: string) => pool.query('UPDATE invoices SET available_at = now() WHERE id = $1', [id])

async function until(condition: () => unknown) {
  const deadline = performance.now() + 10_000
  while (!await condition()) {
    assert.ok(performance.now() < deadline, 'waited too long')
    await sleep(5)
  }
}

/** An extraction that is running until the test gives its outcome. */
function paused() {
  const started = Promise.withResolvers<void>()
  const outcome = Promise.withResolvers<Outcome>()
  const extract: Extract = () => {
    started.resolve()
    return outcome.promise
  }
  return { extract, started: started.promise, finish: outcome.resolve }
}

const never: Extract = () => assert.fail('must not extract')

test('only the test database can be reached', async () => {
  await assert.rejects(fetch('http://blocked.invalid'), ({ cause }) => /must not use the network/.test(cause.message))
})

test('a result is stored with line ids, supplier, status and one event', async () => {
  const id = await addInvoice()
  assert.equal(await processNext(pool, recordedExtractor(samples)), true)
  const row = await invoice(id)
  assert.deepEqual([row.status, row.claim_id, row.last_error, row.attempts, row.supplier_id, row.version],
    ['needs_review', null, null, 1, 2, 2])
  assert.deepEqual(row.extraction, row.fields)
  const { lines } = fieldsSchema.parse(row.fields)
  assert.deepEqual(row.fields, { ...read.extraction, lines: read.extraction.lines.map((line, i) => ({ ...line, id: lines[i]!.id })) })
  assert.deepEqual(row.extraction_meta, read.meta)
  assert.deepEqual(await events(id), [{ actor_type: 'model', actor: read.meta.model, type: 'extracted', detail: read.meta }])
  assert.equal(await processNext(pool, never), false, 'nothing is left')
})

test('an answer that obeys the injected text still waits for a person, with a failing check (AC17)', async () => {
  const { response, bytes } = sample('injection')
  const obeyed = { ...JSON.parse(response.text), total: '9840.00' }
  const answer = (extra = {}): Extract => async () => validate({ ...response, text: JSON.stringify({ ...obeyed, ...extra }) })

  const id = await addInvoice(bytes)
  await processNext(pool, answer())
  const row = await invoice(id)
  assert.deepEqual([row.status, row.decided_by, row.supplier_id, row.fields.total], ['needs_review', null, 1, '9840.00'])
  const suppliers = (await pool.query('SELECT id, name, tax_id AS "taxId", aliases FROM suppliers')).rows
  const { rows: items } = await pool.query('SELECT sku, description FROM items WHERE supplier_id = 1')
  const checks = checkInvoice({ fields: row.fields, supplierId: 1, suppliers, items, others: [], today: '2026-12-29' })
  assert.deepEqual(checks.filter((check) => !check.passed).map((check) => check.check), ['total'])

  for (const extra of [{ status: 'approved' }, { supplierId: 2 }, { supplier_id: 2 }, { decidedBy: 'Ana' }]) {
    const other = await addInvoice(bytes)
    await processNext(pool, answer(extra))
    const { status, supplier_id, fields, extraction, last_error } = await invoice(other)
    assert.deepEqual([status, supplier_id, fields, extraction, last_error], ['queued', null, null, null, 'invalid_answer'])
  }
})

/** Starts a worker process, waits until it is reading the only waiting invoice, and kills it. */
async function killWorkerWhileReading(t: TestContext) {
  const child = fork(new URL('worker-child.ts', import.meta.url))
  t.after(() => child.kill('SIGKILL'))
  const exit = once(child, 'exit')
  const first = await Promise.race([once(child, 'message'), exit])
  assert.deepEqual(first[0], 'extracting')
  child.kill('SIGKILL')
  assert.deepEqual(await exit, [null, 'SIGKILL'])
}

test('another worker finishes the invoice of a killed one, once (AC11)', { timeout: 20_000 }, async (t) => {
  const id = await addInvoice()
  await killWorkerWhileReading(t)
  const left = await invoice(id)
  assert.deepEqual([left.status, left.attempts], ['processing', 1])
  assert.ok(left.wait > 280 && left.wait <= 300, `lease of ${left.wait} s`)
  assert.equal(await processNext(pool, never), false, 'the lease still holds')

  await skipWait(id)
  await processNext(pool, recordedExtractor(samples))
  const row = await invoice(id)
  assert.deepEqual([row.status, row.attempts, row.fields.invoiceNumber], ['needs_review', 2, read.extraction.invoiceNumber])
  assert.deepEqual((await events(id)).map((event) => event.type), ['extracted'])
})

test('an invoice whose worker dies three times goes to a person without a fourth extraction', { timeout: 30_000 }, async (t) => {
  const id = await addInvoice()
  for (let death = 0; death < 3; death++) {
    await killWorkerWhileReading(t)
    await skipWait(id)
  }
  assert.equal(await processNext(pool, never), true)
  const row = await invoice(id)
  assert.deepEqual([row.status, row.last_error, row.fields, row.claim_id], ['needs_review', 'interrupted', null, null])
  assert.deepEqual(await events(id),
    [{ actor_type: 'system', actor: 'worker', type: 'extraction_failed', detail: { error: 'interrupted' } }])
})

test('a worker that lost its claim writes nothing, before or after the new one finishes (AC12)', { timeout: 5000 }, async () => {
  for (const outcome of [read, rateLimited, { ...rateLimited, retry: false }]) {
    const id = await addInvoice()
    const slow = [paused(), paused()] as const
    const current = paused()
    const runs = []
    for (const { extract, started } of [...slow, current]) {
      await skipWait(id)
      runs.push(processNext(pool, extract))
      await started
    }
    const claimed = await invoice(id)
    slow[0].finish(outcome)
    await runs[0]
    assert.deepEqual({ ...await invoice(id), wait: 0 }, { ...claimed, wait: 0 }, 'while the new one is reading')
    current.finish(read)
    await runs[2]
    const finished = await invoice(id)
    slow[1].finish(outcome)
    await runs[1]
    assert.deepEqual({ ...await invoice(id), wait: 0 }, { ...finished, wait: 0 }, 'after the new one finished')
    assert.deepEqual((await events(id)).map((event) => event.type), ['extracted'])
  }
  assert.equal(logged().filter((line) => line.startsWith('Nothing saved: the claim had already ended')).length, 6)
})

test('no transaction or lock stays open during the extraction', { timeout: 5000 }, async () => {
  const id = await addInvoice()
  const { extract, started, finish } = paused()
  const run = processNext(pool, extract)
  await started
  const { rows } = await pool.query(
    'SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND xact_start IS NOT NULL AND pid <> pg_backend_pid()')
  assert.equal(rows.length, 0)
  await pool.query('SELECT 1 FROM invoices WHERE id = $1 FOR UPDATE NOWAIT', [id])
  finish(read)
  await run
})

test('workers with separate connections never take the same invoice', { timeout: 20_000 }, async () => {
  const ids = []
  for (let i = 0; i < 60; i++) ids.push(await addInvoice(Buffer.from(`${i}`)))
  const taken: string[] = []
  const pools = Array.from({ length: 4 }, () => createPool(url))
  const workers = pools.map((own) => startWorker(own, async ({ bytes }) => {
    taken.push(bytes.toString())
    return read
  }, 5))
  await until(async () => (await pool.query(`SELECT 1 FROM invoices WHERE status IN ('queued', 'processing')`)).rowCount === 0)
  await Promise.all(workers.map((worker) => worker.stop()))
  await Promise.all(pools.map((own) => own.end()))
  assert.deepEqual(taken.map(Number).sort((a, b) => a - b), ids.map((_, i) => i))
  const { rows } = await pool.query('SELECT DISTINCT attempts FROM invoices WHERE id = ANY($1)', [ids])
  assert.deepEqual(rows, [{ attempts: 1 }])
})

test('an invoice that another worker is claiming is skipped, not waited for', { timeout: 5000 }, async (t) => {
  const locked = await addInvoice()
  const free = await addInvoice()
  const other = await pool.connect()
  t.after(() => other.release(true)) // Closing the connection also ends its transaction.
  await other.query('BEGIN')
  await other.query('SELECT 1 FROM invoices WHERE id = $1 FOR UPDATE', [locked])
  await processNext(pool, async () => read)
  assert.deepEqual([(await invoice(locked)).status, (await invoice(free)).status], ['queued', 'needs_review'])
})

test('a failure that may pass is tried again after 30 s and 2 min, then goes to a person', async () => {
  const id = await addInvoice()
  for (const [attempt, delay] of [[1, 30], [2, 120]] as const) {
    await processNext(pool, async () => rateLimited)
    const row = await invoice(id)
    assert.deepEqual([row.status, row.attempts, row.last_error, row.claim_id], ['queued', attempt, 'rate_limited', null])
    assert.ok(row.wait > delay - 5 && row.wait <= delay, `waits ${row.wait} s`)
    assert.equal(await processNext(pool, never), false)
    assert.deepEqual(await events(id), [])
    await skipWait(id)
  }
  await processNext(pool, async () => rateLimited)
  const row = await invoice(id)
  assert.deepEqual([row.status, row.attempts, row.last_error, row.fields], ['needs_review', 3, 'rate_limited', null])
  assert.deepEqual((await events(id)).map(({ type, detail }) => [type, detail]), [['extraction_failed', { error: 'rate_limited' }]])
  assert.equal(logged().length, 3)
  assert.equal(logged()[0], `Extraction failed: ${JSON.stringify({ invoice: id, attempt: 1, error: 'rate_limited', retry: true,
    status: 429, requestId: 'req_1', usage: { inputTokens: 5, outputTokens: 6 } })}`)
})

test('a failure that would repeat goes to a person at once', async () => {
  const id = await addInvoice(Buffer.from('not a sample'))
  await processNext(pool, recordedExtractor(samples))
  const row = await invoice(id)
  assert.deepEqual([row.status, row.attempts, row.last_error, row.version], ['needs_review', 1, 'no_stored_response', 2])
})

test('a success after a retry clears the error', async () => {
  const id = await addInvoice()
  await processNext(pool, async () => rateLimited)
  await skipWait(id)
  await processNext(pool, async () => read)
  const row = await invoice(id)
  assert.deepEqual([row.status, row.attempts, row.last_error, row.version], ['needs_review', 2, null, 2])
})

test('the invoice that has waited longest is read first', async () => {
  const [newer, older] = [await addInvoice(), await addInvoice()]
  await pool.query(`UPDATE invoices SET available_at = now() - interval '1 hour' WHERE id = $1`, [older])
  await processNext(pool, async () => read)
  assert.deepEqual([(await invoice(newer)).status, (await invoice(older)).status], ['queued', 'needs_review'])
})

test('an answer that PostgreSQL refuses and an extractor that throws end with a person, and leak nothing', { timeout: 10_000 }, async (t) => {
  const usage = { inputTokens: 7, outputTokens: 8 }
  const refused: Outcome = { ...read, meta: { ...read.meta, usage }, extraction: { ...read.extraction, supplierName: 'SECRET\0' } }
  const extractors: Extract[] = [async () => refused, () => Promise.reject(new Error('SECRET'))]
  for (const extract of extractors) {
    const id = await addInvoice()
    for (let attempt = 0; attempt < 3; attempt++) {
      await processNext(pool, extract, t.signal)
      await skipWait(id)
    }
    const row = await invoice(id)
    assert.deepEqual([row.status, row.last_error, row.fields, row.extraction], ['needs_review', 'unexpected', null, null])
    assert.doesNotMatch(JSON.stringify([await events(id), logged()]), /SECRET/)
  }
  assert.ok(logged().some((line) => line.endsWith('22P05')), 'the database error code is logged')
  assert.equal(logged().filter((line) => line.includes(JSON.stringify(usage))).length, 3, 'so is what each lost answer cost')
})

/** Replaces COMMIT, the first time or every time. `query` runs others on the same connection. */
function onCommit(t: TestContext, replacement: (query: (sql: string) => Promise<unknown>) => Promise<unknown>, times = 1) {
  const prototype: any = pg.Client.prototype
  const { query } = prototype
  return t.mock.method(prototype, 'query', function (this: pg.Client, ...args: any[]) {
    if (args[0] !== 'COMMIT' || times-- <= 0) return query.apply(this, args)
    return replacement((sql) => query.call(this, sql))
  })
}
const refuse = (code: string) => () => Promise.reject(Object.assign(new Error('SECRET'), { code, severity: 'ERROR' }))
const cut = 'SELECT pg_terminate_backend(pg_backend_pid())'

test('a database problem while saving keeps the paid answer', { timeout: 20_000 }, async (t) => {
  const problems = {
    'connection cut before the commit': (query) => query(cut),
    'connection cut after the commit': (query) => query('COMMIT').then(() => query(cut)),
    deadlock: refuse('40P01'),
    'lock timeout': refuse('55P03'),
  } satisfies Record<string, Parameters<typeof onCommit>[1]>
  for (const [name, problem] of Object.entries(problems)) {
    const id = await addInvoice()
    const mocked = onCommit(t, problem)
    await processNext(pool, async () => read, t.signal)
    mocked.mock.restore()
    const row = await invoice(id)
    assert.deepEqual([row.status, row.attempts, row.last_error, row.fields?.total], ['needs_review', 1, null, read.extraction.total], name)
    assert.deepEqual((await events(id)).map((event) => event.type), ['extracted'], name)
  }
})

test('an answer is given up only when PostgreSQL refuses the data', { timeout: 10_000 }, async (t) => {
  for (const code of ['22021', '23514', '54000']) {
    const id = await addInvoice()
    const mocked = onCommit(t, refuse(code))
    await processNext(pool, async () => read, t.signal)
    mocked.mock.restore()
    const row = await invoice(id)
    assert.deepEqual([row.status, row.last_error, row.fields], ['queued', 'unexpected', null], code)
  }
})

test('saving is tried for 5 minutes, or until the worker is stopped', { timeout: 10_000 }, async (t) => {
  const id = await addInvoice()
  const mocked = onCommit(t, refuse('40P01'), Infinity)
  const tries = () => logged().filter((line) => line.startsWith('Could not save')).length
  t.mock.timers.enable({ apis: ['Date'], now: 0 })
  const run = assert.rejects(processNext(pool, async () => read, t.signal), { code: '40P01' })
  await until(tries)
  t.mock.timers.setTime(299_000)
  await until(() => tries() === 2)
  t.mock.timers.setTime(300_000)
  await run
  assert.equal(tries(), 3)

  await skipWait(id)
  const worker = startWorker(pool, async () => read, 5)
  await until(() => tries() === 4)
  await worker.stop()
  assert.ok(tries() <= 5)
  mocked.mock.restore()
  assert.deepEqual([(await invoice(id)).status, (await events(id)).length], ['processing', 0])
})

test('a failure that would repeat is not read again because its first save failed', async (t) => {
  const id = await addInvoice()
  await processNext(pool, async () => {
    t.mock.method(pool, 'connect', () => Promise.reject(new Error('lost')), { times: 1 })
    return { ok: false, error: 'refusal', retry: false }
  })
  const row = await invoice(id)
  assert.deepEqual([row.status, row.last_error], ['needs_review', 'refusal'])
  assert.ok(logged().some((line) => line.startsWith('Could not save')))
})

test('stopping waits for the running extraction, saves it and takes no more work', { timeout: 5000 }, async () => {
  const [first, second] = [await addInvoice(), await addInvoice()]
  const { extract, started, finish } = paused()
  const worker = startWorker(pool, extract, 5)
  await started
  let stopped = false
  const stop = worker.stop().then(() => { stopped = true })
  await sleep(50)
  assert.equal(stopped, false)
  finish(read)
  await stop
  assert.deepEqual([(await invoice(first)).status, (await invoice(second)).status], ['needs_review', 'queued'])
})

test('stopping an idle worker does not wait for the next poll', { timeout: 5000 }, async () => {
  const worker = startWorker(pool, never, 20_000)
  await sleep(50)
  await worker.stop()
})

test('a worker survives a lost database, waits between tries, and continues', { timeout: 20_000 }, async (t) => {
  // A role of its own, so that only the worker loses the database.
  await pool.query(`DROP ROLE IF EXISTS worker_test; CREATE ROLE worker_test LOGIN SUPERUSER PASSWORD 'worker_test'`)
  const own = new URL(url)
  own.username = own.password = 'worker_test'
  const workerPool = createPool(own.href)
  const lose = async () => {
    await pool.query('ALTER ROLE worker_test NOLOGIN')
    await pool.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'worker_test'`)
  }
  const restore = () => pool.query('ALTER ROLE worker_test LOGIN')
  const count = (start: string) => logged().filter((line) => line.startsWith(start)).length
  const finished = (id: string) => until(async () => (await invoice(id)).status === 'needs_review')
  const pollMs = 50
  const first = await addInvoice()
  const { extract, started, finish } = paused()
  const worker = startWorker(workerPool, extract, pollMs)
  t.after(async () => {
    await worker.stop()
    await workerPool.end()
    await pool.query('DROP ROLE worker_test')
  })

  // While it has an answer to save.
  await started
  await lose()
  finish(read)
  await until(() => count('Could not save') >= 2)
  assert.equal((await invoice(first)).status, 'processing')
  await restore()
  await finished(first)
  assert.equal((await invoice(first)).attempts, 1)

  // While it looks for work.
  await lose()
  await until(() => count('Worker error'))
  const start = performance.now()
  await until(() => count('Worker error') >= 5)
  assert.ok(performance.now() - start >= 4 * pollMs * 0.9, 'it waits between tries')
  await restore()
  await finished(await addInvoice())
})
