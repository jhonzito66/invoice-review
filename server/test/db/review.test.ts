import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type pg from 'pg'
import { createApp } from '../../src/app.ts'
import { createPool } from '../../src/db.ts'
import { type Outcome, validate } from '../../src/extractor.ts'
import { loadSamples } from '../../src/samples.ts'
import type { CheckResult, FieldChange, Fields, InvoiceDetail } from '../../src/schema.ts'
import { processNext } from '../../src/worker.ts'
import { testDatabase } from './helpers.ts'
import { blockNetwork } from './worker-child.ts'

blockNetwork()
const url = process.env.TEST_DATABASE_URL!
const samples = await loadSamples()
const pool = await testDatabase()
// Another process of the same app would have its own connections too.
const otherPool = createPool(url)
const app = createApp({ pool, samples, mode: 'recorded' })
const otherApp = createApp({ pool: otherPool, samples, mode: 'recorded' })
after(async () => {
  await pool.end()
  await otherPool.end()
})

const today = new Date().toISOString().slice(0, 10)
const line = (sku: string, description: string, quantity: string, unitPrice: string, amount: string) =>
  ({ id: randomUUID() as string, sku, description, quantity, unitPrice, amount })
/** Passes every check. */
const good = (invoiceNumber: string = randomUUID()): Fields => ({
  supplierName: 'Pebblewick', supplierTaxId: null, invoiceNumber, issueDate: today, dueDate: null, currency: 'USD',
  lines: [
    line('PW-100', 'A4 copy paper, 500 sheets', '2', '5.00', '10.00'),
    line('PW-210', 'Black gel pen, box of 12', '1', '8.00', '8.00'),
    line('PW-305', 'Desk lamp, adjustable', '1', '2.00', '2.00'),
  ],
  subtotal: null, discount: null, shipping: null, tax: null, total: '20.00',
})
const wrongTotal = (invoiceNumber?: string) => ({ ...good(invoiceNumber), total: '21.00' })

async function add(fields: Fields | null = good(), supplierId: number | null = fields && 1, status = 'needs_review') {
  const { rows } = await pool.query(
    `INSERT INTO invoices (file_name, file_type, file_size, file_sha256, file_bytes, status, extraction, fields, supplier_id, last_error, attempts)
     VALUES ('a.pdf', 'application/pdf', 1, $1, 'x', $2, $3, $3, $4, $5, 1) RETURNING id`,
    [randomUUID(), status, fields, supplierId, fields ? null : 'refusal'])
  return rows[0].id as string
}

type Response = Awaited<ReturnType<typeof get>>
const get = (id: string) => app.inject(`/api/invoices/${id}`)
const detail = async (id: string): Promise<InvoiceDetail> => (await get(id)).json()
const send = (id: string, action: 'fields' | 'approve' | 'reject' | 'retry', body: object, to = app) =>
  to.inject({ method: action === 'fields' ? 'PUT' : 'POST', url: `/api/invoices/${id}/${action}`, payload: { version: 1, reviewer: 'Ana', ...body } })
const save = (id: string, fields: object, body: object = {}, to = app) => send(id, 'fields', { supplierId: 1, fields, ...body }, to)

function accepted(response: Response): InvoiceDetail {
  assert.equal(response.statusCode, 200, response.body)
  return response.json()
}
function refused(response: Response, status: number, code: string) {
  assert.equal(response.statusCode, status, response.body)
  const { error } = response.json()
  assert.equal(error.code, code)
  assert.ok(error.message)
  return error
}
const events = (invoice: InvoiceDetail) => invoice.history.map(({ actorType, actor, type, detail }) => ({ actorType, actor, type, detail }))
const changes = (invoice: InvoiceDetail) => invoice.history.map((event) => event.detail as FieldChange)
const failed = (checks: CheckResult[]) => checks.filter((check) => !check.passed).map((check) => check.check)

/** The whole stored row and history, to prove that nothing was written. */
const stored = async (id: string) => [
  (await pool.query('SELECT * FROM invoices WHERE id = $1', [id])).rows, (await pool.query('SELECT * FROM audit_events WHERE invoice_id = $1', [id])).rows,
]

async function waitingForLock(count: number) {
  const deadline = performance.now() + 4_000 // Before their lock timeout.
  const sql = `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
  while ((await pool.query(sql)).rowCount !== count) {
    assert.ok(performance.now() < deadline, 'nobody waits for the lock')
    await sleep(5)
  }
}

/** Runs SQL that takes a lock, and holds it until `release`. */
async function hold(t: TestContext, sql: string, values: unknown[] = []) {
  const client: pg.PoolClient = await pool.connect()
  t.after(() => client.release(true))
  await client.query('BEGIN')
  await client.query(sql, values)
  return () => client.query('COMMIT')
}
const holdInvoice = (t: TestContext, id: string) => hold(t, 'SELECT 1 FROM invoices WHERE id = $1 FOR UPDATE', [id])

/** Writes of this kind wait inside PostgreSQL until `release`. */
async function gate(t: TestContext, on: 'BEFORE UPDATE ON invoices' | 'BEFORE INSERT ON audit_events') {
  await pool.query(`
    CREATE FUNCTION gate() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock_shared(9); RETURN NEW; END $$;
    CREATE TRIGGER gate ${on} FOR EACH ROW EXECUTE FUNCTION gate()`)
  t.after(() => pool.query('DROP FUNCTION gate CASCADE'))
  return hold(t, 'SELECT pg_advisory_xact_lock(9)')
}

test('AC14: a correction keeps the model\'s value, and adds one event per change with name and time', async () => {
  const fields = good()
  const id = await add(fields)
  const [first, second, third] = fields.lines as [Fields['lines'][0], Fields['lines'][0], Fields['lines'][0]]
  const added = { sku: 'PW-420', description: 'Lever arch file, blue', quantity: '1', unitPrice: '3.00', amount: '3.00' }
  const response = await save(id, {
    ...fields, total: '14.00', dueDate: today, lines: [{ ...first, quantity: '1', amount: '5.00' }, { ...third, description: 'Lamp' }, added],
  }, { reviewer: '  Ana Lima ', supplierId: 2 })
  const invoice = accepted(response)

  const newId = invoice.fields!.lines[2]!.id
  assert.deepEqual(invoice.fields, {
    ...fields, total: '14.00', dueDate: today,
    lines: [{ ...first, quantity: '1', amount: '5.00' }, { ...third, description: 'Lamp' }, { ...added, id: newId }],
  })
  assert.deepEqual([invoice.extraction, invoice.version, invoice.supplierId, invoice.status], [fields, 2, 2, 'needs_review'])
  assert.deepEqual(changes(invoice), [
    { change: 'changed', field: 'supplierId', old: 'Pebblewick Office Supplies Inc.', new: 'Quillmere Coffee Roasters Ltd' },
    { change: 'changed', field: 'dueDate', old: null, new: today },
    { change: 'changed', field: 'total', old: '20.00', new: '14.00' },
    { change: 'changed', field: `lines.${first.id}.quantity`, old: '2', new: '1', line: 1, description: first.description },
    { change: 'changed', field: `lines.${first.id}.amount`, old: '10.00', new: '5.00', line: 1, description: first.description },
    { change: 'removed', field: `lines.${second.id}`, line: 2, description: second.description, old: second },
    { change: 'changed', field: `lines.${third.id}.description`, old: third.description, new: 'Lamp', line: 3, description: third.description },
    { change: 'added', field: `lines.${newId}`, line: 3, description: added.description, new: { ...added, id: newId } },
  ])
  for (const event of invoice.history) {
    assert.deepEqual([event.actorType, event.actor, event.type], ['person', 'Ana Lima', 'field_changed'])
    assert.equal(event.at, invoice.history[0]!.at)
    assert.ok(Math.abs(Date.now() - Date.parse(event.at)) < 60_000)
  }
  assert.ok(failed(invoice.checks).includes('supplier_agrees'), 'the checks are those of the new values')
  assert.deepEqual(await detail(id), invoice)
})

test('a save without a change writes nothing, and lines keep their order', async () => {
  const fields = good()
  const id = await add(fields)
  const before = await stored(id)
  const invoice = accepted(await save(id, { ...fields, lines: fields.lines.toReversed() }))
  assert.deepEqual([invoice.version, invoice.fields, invoice.history], [1, fields, []])
  assert.deepEqual(await stored(id), before)
})

test('manual entry after a failed extraction: the first save creates the fields', async () => {
  const id = await add(null)
  const { lines: [first], ...rest } = good()
  const { id: _, ...newLine } = first!
  const empty = { ...Object.fromEntries(Object.keys(rest).map((name) => [name, null])), lines: [] }
  assert.equal(accepted(await save(id, empty, { supplierId: null })).fields, null, 'an empty form is not a change')
  const invoice = accepted(await save(id, { ...rest, total: '10.00', lines: [newLine] }))
  assert.deepEqual([failed(invoice.checks), invoice.extraction, invoice.version], [[], null, 2])
  assert.equal(accepted(await send(id, 'approve', { version: 2 })).status, 'approved')
})

test('values that cannot be stored are refused with a message for each field, and nothing is written', async () => {
  const fields = good()
  const [first, second] = fields.lines
  const id = await add(fields)
  const before = await stored(id)
  const problems = async (edited: object, body: object = {}) => refused(await save(id, edited, body), 422, 'invalid_request').details.problems
  const { id: _, ...newLine } = first!

  assert.deepEqual(await problems({
    ...fields, total: '1,234.56', dueDate: '3 Nov', currency: 'usd', supplierName: 'x'.repeat(201),
    lines: [{ ...first, amount: '' }, { ...newLine, quantity: 'two' }],
  }), [
    { field: 'supplierName', message: 'Use at most 200 characters.' },
    { field: 'dueDate', message: 'Enter a date as YYYY-MM-DD.' },
    { field: 'currency', message: 'Enter a currency code of three capital letters, such as USD.' },
    { field: `lines.${first!.id}.amount`, message: 'Enter a plain number, such as 1234.56.' },
    { field: 'lines.1.quantity', message: 'Enter a plain number, such as 1234.56.' },
    { field: 'total', message: 'Enter a plain number, such as 1234.56.' },
  ])
  const one = async (edited: object, body?: object) => {
    const [problem, ...more] = await problems(edited, body)
    assert.deepEqual(more, [])
    return problem.field
  }
  const unknown = randomUUID()
  assert.equal(await one({ ...fields, lines: [{ ...first, id: unknown }] }), `lines.${unknown}`)
  assert.equal(await one({ ...fields, lines: [first, second, first] }), 'lines')
  assert.equal(await one({ ...fields, lines: [null] }), 'lines.0')
  assert.equal(await one({ ...fields, lines: Array(201).fill(newLine) }), 'lines')
  for (const supplierId of [99, 2 ** 40, '1']) assert.equal(await one(fields, { supplierId }), 'supplierId')
  // PostgreSQL cannot store these.
  for (const bad of ['a\0b', 'a\ud800']) {
    assert.equal(await one({ ...fields, invoiceNumber: bad }), 'invoiceNumber')
    assert.equal(await one({ ...fields, lines: [{ ...first, description: bad }] }), `lines.${first!.id}.description`)
    assert.equal(await one(fields, { reviewer: bad }), 'reviewer')
  }
  assert.equal(await one({ ...fields, status: 'approved' }), 'fields')
  const { total: _total, ...missing } = fields
  assert.equal(await one(missing), 'total')
  assert.deepEqual(await stored(id), before)
})

test('every action needs a name and a version, and reads nothing else from the client', async () => {
  const id = await add()
  const before = await stored(id)
  const bodies = { fields: { supplierId: 1, fields: good() }, approve: {}, reject: { reason: 'No' }, retry: {} }
  for (const [action, body] of Object.entries(bodies) as [keyof typeof bodies, object][]) {
    // The last ones are invisible. PostgreSQL counts some of them as blank, so its constraint would refuse them.
    for (const reviewer of [undefined, null, '', '  ', '\u200b', '\u00a0', '\u001c']) {
      const { message, details } = refused(await send(id, action, { ...body, reviewer }), 422, 'invalid_request')
      assert.deepEqual([message, details.problems[0].field], ['Enter your name.', 'reviewer'])
    }
    refused(await send(id, action, { ...body, reviewer: 'x'.repeat(101) }), 422, 'invalid_request')
    refused(await send(id, action, { ...body, version: undefined }), 422, 'invalid_request')
    refused(await send(id, action, { ...body, checks: [] }), 422, 'invalid_request')
    refused(await send(randomUUID(), action, body), 404, 'not_found')
    refused(await send('x', action, body), 404, 'not_found')
  }
  assert.deepEqual(await stored(id), before)
})

test('the largest valid fields fit, in the longest way to write them', async () => {
  const id = await add(null)
  const wide = (length: number) => '\u6f22'.repeat(length)
  const number = '-123456789012345.1234567890'
  const lines = Array(200).fill({ sku: wide(200), description: wide(2000), quantity: number, unitPrice: number, amount: number })
  const body = { version: 1, reviewer: 'Ana', supplierId: 1, fields: { ...good(wide(100)), lines } }
  const payload = JSON.stringify(body).replaceAll('\u6f22', '\\u6f22')
  assert.ok(payload.length > 2_600_000)
  const invoice = accepted(await app.inject({ method: 'PUT', url: `/api/invoices/${id}/fields`, headers: { 'content-type': 'application/json' }, payload }))
  assert.equal(invoice.fields!.lines[199]!.description, wide(2000))
  assert.deepEqual(changes(invoice).slice(-200).map((change) => 'line' in change && change.line), lines.map((_, index) => index + 1))
})

test('AC15: a blocking check cannot be approved, even with a reason', async () => {
  const id = await add({ ...wrongTotal(), issueDate: null }, null)
  const before = await stored(id)
  const { message, details } = refused(await send(id, 'approve', { reason: 'Trust me' }), 422, 'blocking_checks')
  assert.equal(message, '2 problems must be fixed before approval.')
  assert.deepEqual(details.checks.map((check: CheckResult) => check.field), ['issueDate', 'supplierId'])
  const empty = await add(null)
  refused(await send(empty, 'approve', { reason: 'Trust me' }), 422, 'blocking_checks')
  assert.deepEqual(await stored(id), before)
})

test('AC8, AC15: a wrong total needs a reason, which the history keeps with the checks', async () => {
  const id = await add(wrongTotal())
  const before = await stored(id)
  for (const reason of [undefined, null, '', '  ', '\u200b']) {
    const { message, details } = refused(await send(id, 'approve', { reason }), 422, 'reason_required')
    assert.equal(message, 'Write why you are approving with 1 open problem.')
    assert.deepEqual(details, { checks: [{
      check: 'total', level: 'needs_reason', passed: false, field: 'total',
      message: 'The amounts add up to 20.00, but the total is 21.00. Difference: 1.00.',
    }] })
  }
  assert.deepEqual(await stored(id), before)

  const invoice = accepted(await send(id, 'approve', { reviewer: ' Ana ', reason: ' Agreed by phone ', seen: [{ check: 'total' }] }))
  assert.deepEqual([invoice.status, invoice.version, invoice.decidedBy, invoice.decisionReason], ['approved', 2, 'Ana', 'Agreed by phone'])
  assert.equal(invoice.checks.length, 11)
  assert.deepEqual(events(invoice), [{ actorType: 'person', actor: 'Ana', type: 'approved', detail: { reason: 'Agreed by phone', checks: invoice.checks } }])
  assert.equal(invoice.decidedAt, invoice.history[0]!.at)
})

test('a problem that the person has not seen stops the approval, also with a reason', async () => {
  const fields = wrongTotal()
  const id = await add(fields)
  assert.deepEqual(failed((await detail(id)).checks), ['total'])
  const copies = [await add(fields), await add(fields)]
  // The first by time, not by id.
  await pool.query(`UPDATE invoices SET created_at = now() - interval '1 hour' WHERE id = $1`, [copies.toSorted()[1]])
  const before = await stored(id)
  const reason = 'Agreed by phone'
  const total = { check: 'total' }
  const copy = { check: 'duplicate_open', invoiceId: copies.toSorted()[1] }
  // The last one was shown the other copy.
  for (const seen of [undefined, [], [total], [copy, { check: 'x' }], [total, { check: 'duplicate_open' }], [total, { ...copy, invoiceId: copies.toSorted()[0] }]]) {
    const { message, details } = refused(await send(id, 'approve', { reason, seen }), 422, 'new_problems')
    assert.equal(message, 'The problems of this invoice changed. Read them, then decide again.')
    assert.deepEqual(details.checks.map((check: CheckResult) => [check.check, check.invoiceId]),
      [['total', undefined], ['duplicate_open', copies.toSorted()[1]]])
  }
  refused(await send(id, 'approve', { seen: [total, copy] }), 422, 'reason_required')
  refused(await send(id, 'approve', { reason, seen: Array(1001).fill(total) }), 422, 'invalid_request')
  assert.deepEqual(await stored(id), before)
  const invoice = accepted(await send(id, 'approve', { reason, seen: [total, total, copy] }))
  assert.deepEqual(failed(invoice.checks), ['total', 'duplicate_open'])
})

test('an invoice without problems needs no reason to be approved, but always one to be rejected', async () => {
  assert.equal(accepted(await send(await add(), 'approve', {})).decisionReason, null)

  const id = await add(null)
  for (const reason of [undefined, null, ' ', '\u200b', 'x'.repeat(2001), 'a\0b']) {
    const { details } = refused(await send(id, 'reject', { reason }), 422, 'invalid_request')
    assert.equal(details.problems[0].field, 'reason')
  }
  const invoice = accepted(await send(id, 'reject', { reason: 'Not an invoice' }))
  assert.deepEqual([invoice.status, invoice.decidedBy, invoice.decisionReason], ['rejected', 'Ana', 'Not an invoice'])
  assert.deepEqual(events(invoice), [{ actorType: 'person', actor: 'Ana', type: 'rejected', detail: { reason: 'Not an invoice', checks: invoice.checks } }])
  assert.ok(failed(invoice.checks).includes('required'))
})

test('the checks of a decision stay as they were', async () => {
  const fields = good()
  const [approved, rejected] = [await add(fields), await add(fields)]
  const first = accepted(await send(approved, 'approve', { reason: 'The other one is a copy', seen: [{ check: 'duplicate_open', invoiceId: rejected }] }))
  assert.deepEqual(failed(first.checks), ['duplicate_open'])
  const second = accepted(await send(rejected, 'reject', { reason: 'Copy' }))
  assert.deepEqual(failed(second.checks), ['duplicate_approved'])
  const links = (invoice: InvoiceDetail) => invoice.checks.flatMap((check) => check.invoiceId ?? [])
  assert.deepEqual([links(first), links(second)], [[rejected], [approved]])

  await pool.query(`UPDATE items SET sku = 'X-' || sku, description = 'X'; UPDATE suppliers SET name = 'Renamed', aliases = '{}' WHERE id = 1`)
  try {
    assert.deepEqual(failed((await detail(await add(fields))).checks), ['supplier_agrees', 'known_items', 'known_items', 'known_items', 'duplicate_approved'])
    assert.deepEqual([await detail(approved), await detail(rejected)], [first, second])
  } finally {
    await pool.query(`UPDATE items SET sku = substr(sku, 3), description = 'restored';
      UPDATE suppliers SET name = 'Pebblewick Office Supplies Inc.', aliases = '{Pebblewick}' WHERE id = 1`)
  }
})

test('AC16: an old version is refused by every action, with the version to load', async () => {
  const fields = good()
  const id = await add(fields)
  accepted(await save(id, { ...fields, total: '1.00' }))
  const before = await stored(id)
  for (const version of [1, 3]) {
    for (const response of [
      await save(id, fields, { version }), await send(id, 'approve', { version, reason: 'x' }),
      await send(id, 'reject', { version, reason: 'x' }), await send(id, 'retry', { version }),
    ]) assert.deepEqual(refused(response, 409, 'stale_version').details, { version: 2, status: 'needs_review' })
  }
  assert.deepEqual(await stored(id), before)
})

test('only an invoice that waits for a person can be changed or decided', async () => {
  const decide = (id: string, status: string) =>
    pool.query(`UPDATE invoices SET status = $2, decided_by = 'Eva', decided_at = now() WHERE id = $1`, [id, status])
  for (const status of ['queued', 'processing', 'approved', 'rejected']) {
    const fields = good()
    const id = await add(fields)
    if (status === 'approved' || status === 'rejected') await decide(id, status)
    else await pool.query('UPDATE invoices SET status = $2 WHERE id = $1', [id, status])
    const before = await stored(id)
    for (const response of [
      await save(id, { ...fields, total: '1.00' }), await send(id, 'approve', { reason: 'x' }), await send(id, 'reject', { reason: 'x' }), await send(id, 'retry', {}),
    ]) assert.deepEqual(refused(response, 409, 'not_in_review').details, { version: 1, status })
    assert.deepEqual(await stored(id), before)
  }
  // The worker of a later test must not find them.
  await pool.query(`UPDATE invoices SET status = 'needs_review' WHERE status IN ('queued', 'processing')`)
})

test('AC9: two people approve the same invoice at the same moment', async (t) => {
  const id = await add()
  const release = await holdInvoice(t, id)
  const both = [send(id, 'approve', { reviewer: 'Ana' }), send(id, 'approve', { reviewer: 'Eva' }, otherApp)]
  await waitingForLock(2)
  await release()
  const [winner, loser] = (await Promise.all(both)).sort((a, b) => a.statusCode - b.statusCode) as [Response, Response]
  const invoice = accepted(winner)
  assert.deepEqual(refused(loser, 409, 'stale_version').details, { version: 2, status: 'approved' })
  assert.deepEqual(events(await detail(id)).map(({ type, actor }) => [type, actor]), [['approved', invoice.decidedBy]])
})

test('AC9: two invoices with the same supplier and number are approved at the same moment', async (t) => {
  // Not the same text: the database compares the key.
  const ids = [await add(good('TWIN-1')), await add(good('twin\u00a0-1'))] as const
  const release = await gate(t, 'BEFORE UPDATE ON invoices')
  const body = (other: string) => ({ reason: 'Mine', seen: [{ check: 'duplicate_open', invoiceId: other }] })
  const both = [send(ids[0], 'approve', body(ids[1])), send(ids[1], 'approve', body(ids[0]), otherApp)] as const
  await waitingForLock(2) // Both have passed their checks and are about to write.
  await release()
  const responses = await Promise.all(both)
  const won = responses.findIndex((response) => response.statusCode === 200)
  const lost = 1 - won
  assert.equal(accepted(responses[won]!).status, 'approved')
  const { details, message } = refused(responses[lost]!, 409, 'already_approved')
  assert.deepEqual(details, { id: ids[won] })
  assert.match(message, /twin.*is already approved/i)
  const loser = await detail(ids[lost]!)
  assert.deepEqual([loser.status, loser.version, loser.history, failed(loser.checks)], ['needs_review', 1, [], ['duplicate_approved']])
  const late = refused(await send(ids[lost]!, 'approve', body(ids[won]!)), 422, 'blocking_checks')
  assert.equal(late.details.checks[0].invoiceId, ids[won])
})

test('an edit and an approval at the same moment: the first one wins, and nobody approves values they did not see', async (t) => {
  const fields = good()
  for (const editFirst of [true, false]) {
    const id = await add(fields)
    const release = await holdInvoice(t, id)
    const actions = [() => save(id, { ...fields, total: '99.00' }), () => send(id, 'approve', { reason: 'Fine' }, otherApp)]
    if (!editFirst) actions.reverse()
    const first = actions[0]!()
    await waitingForLock(1)
    const second = actions[1]!()
    await waitingForLock(2)
    await release()
    const invoice = accepted(await first)
    refused(await second, 409, 'stale_version')
    assert.deepEqual([invoice.status, invoice.fields!.total], editFirst ? ['needs_review', '99.00'] : ['approved', '20.00'])
    assert.deepEqual(await detail(id), invoice)
    await send(id, 'reject', { version: 2, reason: 'Done' })
  }
})

test('a retry starts again from zero, only while there are no values', async () => {
  const id = await add(null)
  await pool.query(`UPDATE invoices SET attempts = 4, available_at = now() + interval '5 minutes' WHERE id = $1`, [id])
  const invoice = accepted(await send(id, 'retry', {}))
  assert.deepEqual([invoice.status, invoice.version, invoice.lastError], ['queued', 2, null])
  assert.deepEqual(events(invoice), [{ actorType: 'person', actor: 'Ana', type: 'retry_requested', detail: {} }])
  const { rows } = await pool.query('SELECT attempts, available_at <= now() AS due FROM invoices WHERE id = $1', [id])
  assert.deepEqual(rows, [{ attempts: 0, due: true }])

  const answer = validate([...samples.values()].find(({ name }) => name === 'messy-photo')!.response)
  assert.equal(await processNext(pool, async () => answer), true)
  const read = await detail(id)
  assert.deepEqual([read.status, read.version, read.history.map(({ type }) => type)], ['needs_review', 3, ['retry_requested', 'extracted']])
  assert.deepEqual(refused(await send(id, 'retry', { version: 3 }), 409, 'already_read').details, { version: 3, status: 'needs_review' })
})

test('a retry against the worker: it waits for the commit, and a late result of the old read is discarded', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const id = await add(null, null, 'queued')
  const late = Promise.withResolvers<Outcome>()
  const started = Promise.withResolvers<void>()
  const slow = processNext(pool, () => {
    started.resolve()
    return late.promise
  })
  await started.promise
  refused(await send(id, 'retry', {}), 409, 'not_in_review')
  // Its lease ends, and another worker gives up.
  await pool.query('UPDATE invoices SET available_at = now() WHERE id = $1', [id])
  await processNext(pool, async () => ({ ok: false, error: 'refusal', retry: false }))

  const release = await gate(t, 'BEFORE INSERT ON audit_events')
  const retry = send(id, 'retry', { version: 2 })
  await waitingForLock(1)
  assert.equal(await processNext(otherPool, () => assert.fail('must not read')), false)
  await release()
  assert.equal(accepted(await retry).status, 'queued')

  late.resolve({ ok: false, error: 'too_many_tokens', retry: false })
  await slow
  const invoice = await detail(id)
  assert.deepEqual([invoice.status, invoice.version, invoice.lastError], ['queued', 3, null])
  assert.equal(await processNext(otherPool, async () => ({ ok: false, error: 'refusal', retry: false })), true)
})

test('if the history cannot be written, the change is not made either', async (t) => {
  const fields = good()
  const [id, failedRead] = [await add(fields), await add(null)]
  const before = [await stored(id), await stored(failedRead)]
  // Refuses the second event of the save, after the first one was written.
  await pool.query(`ALTER TABLE audit_events ADD CONSTRAINT refuse CHECK (type NOT IN ('approved', 'rejected', 'retry_requested') AND detail->>'field' <> 'total') NOT VALID`)
  t.after(() => pool.query('ALTER TABLE audit_events DROP CONSTRAINT refuse'))
  refused(await save(id, { ...fields, dueDate: today, total: '1.00' }), 500, 'internal')
  refused(await send(id, 'approve', {}), 500, 'internal')
  refused(await send(id, 'reject', { reason: 'x' }), 500, 'internal')
  refused(await send(failedRead, 'retry', {}), 500, 'internal')
  assert.deepEqual([await stored(id), await stored(failedRead)], before)
})
