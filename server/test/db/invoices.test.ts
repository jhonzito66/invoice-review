import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { connect, createServer, Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { after, mock, test, type TestContext } from 'node:test'
import pg from 'pg'
import { createApp } from '../../src/app.ts'
import { createPool, transaction } from '../../src/db.ts'
import { model } from '../../src/extractor.ts'
import { loadSamples } from '../../src/samples.ts'
import { maxFileSize } from '../../src/upload.ts'
import { testDatabase } from './helpers.ts'

const url = process.env.TEST_DATABASE_URL!

// Every connection of this process goes through here. Only the test database and this computer can be reached.
const realConnect = Object.getOwnPropertyDescriptor(Socket.prototype, 'connect')!.value
const allowed = ['127.0.0.1', 'localhost', url && new URL(url).hostname]
mock.method(Socket.prototype, 'connect', function (this: Socket, ...args: any[]) {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args
  const host = typeof first === 'object' ? first.host : second
  if (!allowed.includes(host ?? 'localhost')) throw new Error('Tests must not use the network')
  return Reflect.apply(realConnect, this, args)
})

const pool = await testDatabase()
const samples = await loadSamples()
const app = createApp({ pool, samples, mode: 'recorded' })
after(async () => {
  await app.close()
  await pool.end()
})

const pdf = (text: string = randomUUID()) => Buffer.from(`%PDF-1.7\n${text}`)
const get = (path: string) => app.inject(path)
const post = (path: string, headers = {}) => app.inject({ method: 'POST', url: path, headers })

async function upload(files: [bytes: Buffer, name: string][], headers = {}, to = app) {
  const form = new FormData()
  for (const [bytes, name] of files) form.append('file', new Blob([new Uint8Array(bytes)]), name)
  const body = new Response(form)
  return to.inject({
    method: 'POST', url: '/api/invoices', payload: Buffer.from(await body.arrayBuffer()),
    headers: { 'content-type': body.headers.get('content-type')!, ...headers },
  })
}

async function stored(bytes = pdf(), name = 'a.pdf') {
  const response = await upload([[bytes, name]])
  assert.equal(response.statusCode, 201, response.body)
  return response.json().id as string
}

const count = async () => Number((await pool.query('SELECT count(*) FROM invoices')).rows[0].count)
const setFields = (id: string, fields: object, supplierId: number | null = 1) =>
  pool.query(`UPDATE invoices SET status = 'needs_review', fields = $2, supplier_id = $3 WHERE id = $1`, [id, fields, supplierId])

/** Runs `action` once, right before the first query that matches: what another person does at the worst moment. */
function justBefore(t: TestContext, sql: RegExp, action: () => Promise<unknown>) {
  const query = Object.getOwnPropertyDescriptor(pg.Client.prototype, 'query')!.value
  let done = false
  t.mock.method(pg.Client.prototype, 'query', function (this: pg.Client, ...args: any[]) {
    if (done || !sql.test(String(args[0]))) return Reflect.apply(query, this, args)
    done = true
    return action().then(() => Reflect.apply(query, this, args))
  })
  return () => assert.ok(done, 'the query was never made')
}

async function refused(response: Awaited<ReturnType<typeof get>>, status: number, code: string) {
  assert.equal(response.statusCode, status, response.body)
  assert.equal(response.json().error.code, code)
  assert.ok(response.json().error.message)
  assert.equal(response.headers['x-content-type-options'], 'nosniff')
}

test('the network block stops other hosts', async () => {
  await assert.rejects(fetch('http://192.0.2.1/'), (error: Error) => /must not use the network/.test(String(error.cause)))
})

test('health and meta', async () => {
  assert.deepEqual((await get('/api/health')).json(), { status: 'ok' })
  assert.deepEqual((await get('/api/meta')).json(), {
    mode: 'recorded',
    model,
    samples: ['clean', 'duplicate', 'injection', 'messy-photo', 'two-page-eur', 'wrong-total'],
    suppliers: [
      { id: 3, name: 'Falkenbruck Verpackungen GmbH' },
      { id: 1, name: 'Pebblewick Office Supplies Inc.' },
      { id: 2, name: 'Quillmere Coffee Roasters Ltd' },
    ],
  })
})

test('an upload is stored as sent, waits for the worker, and starts its history', async () => {
  const bytes = pdf()
  const response = await upload([[bytes, 'Rechnung März.pdf']])
  assert.equal(response.statusCode, 201)
  const { id } = response.json()
  assert.deepEqual(response.json(), { id })
  const { rows } = await pool.query('SELECT file_bytes, file_size, attempts, claim_id FROM invoices WHERE id = $1', [id])
  assert.deepEqual(rows[0], { file_bytes: bytes, file_size: bytes.length, attempts: 0, claim_id: null })
  const { checks, history, createdAt, ...detail } = (await get(`/api/invoices/${id}`)).json()
  assert.deepEqual(detail, {
    id, status: 'queued', version: 1, fileName: 'Rechnung März.pdf', fileType: 'application/pdf', lastError: null,
    extraction: null, extractionMeta: null, fields: null, supplierId: null, decidedBy: null, decidedAt: null, decisionReason: null,
  })
  assert.ok(checks.length > 0)
  assert.equal(new Date(createdAt).toISOString(), createdAt)
  assert.deepEqual(history, [{
    id: history[0].id, at: createdAt, actorType: 'system', actor: 'System', type: 'uploaded', detail: { fileName: 'Rechnung März.pdf' },
  }])
})

test('AC19: a .pdf file with HTML in it, an oversized file and a cross-site POST are refused', async () => {
  const before = await count()
  await refused(await upload([[Buffer.from('<!doctype html><script>alert(1)</script>'), 'invoice.pdf']]), 415, 'unsupported_type')
  await refused(await upload([[Buffer.concat([pdf(), Buffer.alloc(maxFileSize)]), 'large.pdf']]), 413, 'file_too_large')
  await refused(await upload([[pdf(), 'a.pdf']], { origin: 'https://evil.example' }), 403, 'cross_site')
  assert.equal(await count(), before)
})

test('exactly 5 MB is accepted and one more byte is not', async () => {
  const largest = Buffer.concat([pdf(), Buffer.alloc(maxFileSize)]).subarray(0, maxFileSize)
  await stored(largest)
  await refused(await upload([[Buffer.concat([largest, Buffer.from('x')]), 'a.pdf']]), 413, 'file_too_large')
})

test('the content decides the type, not the name', async () => {
  const id = await stored(pdf(), 'invoice.html')
  const file = await get(`/api/invoices/${id}/file`)
  assert.equal(file.headers['content-type'], 'application/pdf')
  assert.equal(file.headers['content-disposition'], `inline; filename*=UTF-8''invoice.html.pdf`)
})

test('every other bad upload is refused with a reason', async () => {
  const before = await count()
  await refused(await upload([[Buffer.alloc(0), 'a.pdf']]), 400, 'empty_file')
  await refused(await upload([[pdf(), 'a.pdf'], [pdf(), 'b.pdf']]), 400, 'one_file_only')
  await refused(await upload([]), 400, 'no_file')
  await refused(await post('/api/invoices'), 415, 'not_multipart')
  const send = (type: string, payload: string) =>
    app.inject({ method: 'POST', url: '/api/invoices', headers: { 'content-type': type }, payload })
  await refused(await send('application/json', '{}'), 415, 'not_multipart')
  await refused(await send('application/pdf', '%PDF-'), 415, 'bad_request')
  await refused(await send('multipart/form-data', 'x'), 400, 'invalid_upload')
  await refused(await send('multipart/form-data; boundary=b', '--b\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\n\r\n%PDF-cut'), 400, 'invalid_upload')
  await refused(await send('multipart/form-data; boundary=b', '--b\r\nContent-Disposition: form-data; name="note"\r\n\r\nhi\r\n--b--\r\n'), 400, 'no_file')
  const field = '--b\r\nContent-Disposition: form-data; name="note"\r\n\r\nhi\r\n'
  await refused(await send('multipart/form-data; boundary=b', field.repeat(2) + '--b--\r\n'), 400, 'one_file_only')
  assert.equal(await count(), before)
})

test('the same file again gives 409 with the first id, until that one is rejected', async () => {
  const bytes = pdf()
  const id = await stored(bytes)
  const again = await upload([[bytes, 'other-name.pdf']])
  await refused(again, 409, 'same_file')
  assert.deepEqual(again.json().error.details, { id })
  await pool.query(`UPDATE invoices SET status = 'rejected', decided_by = 'Ana', decided_at = now() WHERE id = $1`, [id])
  const second = await stored(bytes)
  assert.notEqual(second, id)
  assert.deepEqual((await upload([[bytes, 'a.pdf']])).json().error.details, { id: second })
})

test('the same file at the same moment on two connections is stored once', async (t) => {
  const bytes = pdf()
  // The first upload holds its row uncommitted, so the second one has to wait inside its INSERT.
  const other = createPool(url)
  const second = createApp({ pool: other, samples, mode: 'recorded' })
  const client = await pool.connect()
  t.after(async () => {
    client.release(true)
    await other.end()
  })
  await client.query('BEGIN')
  const first = createApp({ pool: client as any, samples, mode: 'recorded' })
  const winner = await upload([[bytes, 'a.pdf']], {}, first)
  assert.equal(winner.statusCode, 201)
  const waiting = upload([[bytes, 'b.pdf']], {}, second)
  while (!(await pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rowCount);
  await client.query('COMMIT')
  const loser = await waiting
  await refused(loser, 409, 'same_file')
  assert.deepEqual(loser.json().error.details, winner.json())
  assert.equal((await pool.query(`SELECT 1 FROM audit_events WHERE invoice_id = $1`, [winner.json().id])).rowCount, 1)
})

test('a copy rejected just before its id is read does not block the upload', async (t) => {
  const bytes = pdf()
  const id = await stored(bytes)
  const check = justBefore(t, /^SELECT id FROM invoices WHERE file_sha256/, () =>
    pool.query(`UPDATE invoices SET status = 'rejected', decided_by = 'Ana', decided_at = now() WHERE id = $1`, [id]))
  assert.notEqual(await stored(bytes), id)
  check()
})

test('a sample goes through the same intake', async () => {
  const response = await post('/api/samples/messy-photo')
  assert.equal(response.statusCode, 201)
  const { id } = response.json()
  const detail = (await get(`/api/invoices/${id}`)).json()
  assert.deepEqual([detail.fileName, detail.fileType, detail.status], ['messy-photo.jpg', 'image/jpeg', 'queued'])
  const again = await post('/api/samples/messy-photo')
  await refused(again, 409, 'same_file')
  assert.deepEqual(again.json().error.details, { id })
  await refused(await post('/api/samples/unknown'), 404, 'not_found')
  await refused(await post('/api/samples/..%2Fclean'), 404, 'not_found')
})

test('only the own origin, or none, may change data', async () => {
  const host = 'localhost:3000'
  for (const origin of ['http://localhost:3001', 'http://localhost', 'http://localhost:3000.evil.example', 'http://evil.example', 'null', '']) {
    await refused(await post('/api/samples/unknown', { host, origin }), 403, 'cross_site')
  }
  await refused(await post('/api/samples/unknown', { host, origin: 'http://localhost:3000' }), 404, 'not_found')
  await refused(await post('/api/samples/unknown', { host }), 404, 'not_found')
  for (const method of ['PUT', 'DELETE'] as const) {
    await refused(await app.inject({ method, url: '/api/anything', headers: { host, origin: 'http://evil.example' } }), 403, 'cross_site')
  }
  assert.equal((await app.inject({ url: '/api/health', headers: { host, origin: 'http://evil.example' } })).statusCode, 200)
})

test('only this computer\'s own names are answered, so a hostile domain that points here reads nothing', async () => {
  for (const host of ['evil.example', 'evil.example:3000', 'localhost.evil.example', 'evil-localhost', 'localhost:3000.evil.example', '127.0.0.1.evil.example', '127.0.0.2', '[::2]', 'localhost:']) {
    await refused(await app.inject({ url: '/api/invoices', headers: { host } }), 403, 'unknown_host')
  }
  await refused(await post('/api/samples/unknown', { host: 'evil.example', origin: 'http://evil.example' }), 403, 'unknown_host')
  for (const host of ['localhost', 'LOCALHOST:3000', '127.0.0.1:3000', '[::1]', '[::1]:3000']) {
    assert.equal((await app.inject({ url: '/api/invoices', headers: { host } })).statusCode, 200, host)
  }
  // inject() always adds a Host, and Node itself refuses HTTP/1.1 without one.
  const listening = createApp({ pool, samples, mode: 'recorded' })
  await listening.listen({ host: '127.0.0.1', port: 0 })
  const client = connect((listening.server.address() as AddressInfo).port, '127.0.0.1')
  client.end('GET /api/invoices HTTP/1.0\r\n\r\n')
  let answer = ''
  for await (const chunk of client) answer += chunk
  await listening.close()
  assert.match(answer, /^HTTP\/1\.1 403 [^]*unknown_host/)
})

test('unknown and malformed ids are 404, and so is an unknown address', async () => {
  for (const id of [randomUUID(), 'x', '1', `${randomUUID()}x`, 'a'.repeat(90)]) {
    await refused(await get(`/api/invoices/${id}`), 404, 'not_found')
    await refused(await get(`/api/invoices/${id}/file`), 404, 'not_found')
  }
  await refused(await get('/api/nothing'), 404, 'not_found')
  const { statusCode, body } = await get('/api/invoices/%zz')
  assert.deepEqual([statusCode, JSON.parse(body).error.code], [400, 'bad_request'])
})

test('the list has what a row shows, newest first, filtered by status', async () => {
  const older = await stored(pdf(), 'older.pdf')
  const newer = await stored(pdf(), 'newer.pdf')
  await setFields(older, { supplierName: 'Pebblewick', invoiceNumber: 'PB-1', currency: 'USD', total: '10.00' })
  const list = (await get('/api/invoices')).json()
  const [first, second] = list
  assert.deepEqual([first, second], [
    { id: newer, createdAt: first.createdAt, status: 'queued', fileName: 'newer.pdf', supplierName: null, invoiceNumber: null, currency: null, total: null },
    { id: older, createdAt: second.createdAt, status: 'needs_review', fileName: 'older.pdf', supplierName: 'Pebblewick Office Supplies Inc.', invoiceNumber: 'PB-1', currency: 'USD', total: '10.00' },
  ])
  assert.ok(first.createdAt > second.createdAt)
  // Without a selected supplier, the name on the document.
  await setFields(older, { supplierName: 'Somebody Else' }, null)
  const filtered = (await get('/api/invoices?status=needs_review')).json()
  assert.deepEqual(filtered.map((row: any) => [row.id, row.supplierName]), [[older, 'Somebody Else']])
  for (const query of ['status=done', 'status=', 'status=queued&status=approved']) {
    await refused(await get(`/api/invoices?${query}`), 400, 'invalid_status')
  }
})

test('the list stops at 100', async () => {
  await pool.query(`INSERT INTO invoices (file_name, file_type, file_size, file_sha256, file_bytes)
    SELECT 'many.pdf', 'application/pdf', 1, 'many-' || n, 'x' FROM generate_series(1, 101) n`)
  assert.equal((await get('/api/invoices')).json().length, 100)
})

test('only the file route reads the file bytes', async (t) => {
  const id = await stored()
  // Every query ends here, from the pool or in a transaction.
  const query = t.mock.method(pg.Client.prototype, 'query')
  await get('/api/invoices')
  await get(`/api/invoices/${id}`)
  const texts = query.mock.calls.map((call) => String(call.arguments[0]))
  assert.equal(texts.filter((text) => /last_error|LIMIT 100/.test(text)).length, 2)
  assert.deepEqual(texts.filter((text) => /file_bytes|\*/.test(text)), [])
})

test('the original is served as its detected type, and cannot act as a page', async () => {
  const bytes = pdf('<script>alert(1)</script>')
  const response = await get(`/api/invoices/${await stored(bytes, 'März.pdf')}/file`)
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.rawPayload, bytes)
  assert.equal(response.headers['content-type'], 'application/pdf')
  assert.equal(response.headers['x-content-type-options'], 'nosniff')
  assert.equal(response.headers['content-disposition'], `inline; filename*=UTF-8''M%C3%A4rz.pdf`)
  assert.match(String(response.headers['content-security-policy']), /default-src 'self'.*frame-ancestors 'self'/)
})

const line = { id: randomUUID(), sku: 'PW-100', description: 'A4 copy paper, 500 sheets', quantity: '2', unitPrice: '5.00', amount: '10.00' }
const fields = {
  supplierName: 'Pebblewick', supplierTaxId: null, invoiceNumber: 'PB-77', issueDate: new Date().toISOString().slice(0, 10), dueDate: null,
  currency: 'USD', lines: [line], subtotal: null, discount: null, shipping: null, tax: null, total: '10.00',
}
const failed = (detail: any) => detail.checks.filter((check: any) => !check.passed).map((check: any) => `${check.check}:${check.field}`)

test('the detail has the current checks, the origin of the answer and the history', async () => {
  const id = await stored()
  const meta = { origin: 'hand-written', model: 'none', date: '2026-12-29', usage: null }
  await setFields(id, fields)
  await pool.query('UPDATE invoices SET extraction = fields, extraction_meta = $2 WHERE id = $1', [id, meta])
  await pool.query(`INSERT INTO audit_events (invoice_id, actor_type, actor, type, detail) VALUES ($1, 'model', 'none', 'extracted', $2)`, [id, meta])
  const detail = (await get(`/api/invoices/${id}`)).json()
  assert.deepEqual([detail.extraction, detail.fields, detail.extractionMeta, detail.supplierId], [fields, fields, meta, 1])
  assert.equal(detail.checks.length, 11)
  assert.deepEqual(failed(detail), [])
  assert.deepEqual(detail.history.map((event: any) => [event.type, event.actor]), [['uploaded', 'System'], ['extracted', 'none']])

  await setFields(id, { ...fields, total: '11.00', lines: [{ ...line, sku: 'X', description: 'Unknown' }] })
  assert.deepEqual(failed((await get(`/api/invoices/${id}`)).json()), ['total:total', `known_items:lines.${line.id}.sku`])
  // The items are those of the selected supplier.
  await setFields(id, { ...fields, supplierName: 'Quillmere Coffee' }, 2)
  assert.deepEqual(failed((await get(`/api/invoices/${id}`)).json()), [`known_items:lines.${line.id}.sku`])
  // The tax ID points to a supplier that was not selected: only the whole catalogue shows it.
  await pool.query('UPDATE suppliers SET tax_id = NULL WHERE id = 1')
  await setFields(id, { ...fields, supplierTaxId: 'GB000000002' })
  assert.deepEqual(failed((await get(`/api/invoices/${id}`)).json()), ['supplier_agrees:supplierId'])
  await pool.query(`UPDATE suppliers SET tax_id = '00-0000001' WHERE id = 1`)
})

test('duplicates are found by the database key, among other invoices of the same supplier', async () => {
  const [id, copy] = [await stored(), await stored()]
  await setFields(id, { ...fields, invoiceNumber: 'DUP-1' })
  await setFields(copy, { ...fields, invoiceNumber: 'dup\u00a0-1' }, 2)
  const problems = async () => failed((await get(`/api/invoices/${id}`)).json())
  assert.deepEqual(await problems(), [])
  await pool.query('UPDATE invoices SET supplier_id = 1 WHERE id = $1', [copy])
  assert.deepEqual(await problems(), ['duplicate_open:invoiceNumber'])
  await pool.query(`UPDATE invoices SET status = 'approved', decided_by = 'Ana', decided_at = now() WHERE id = $1`, [copy])
  assert.deepEqual(await problems(), ['duplicate_approved:invoiceNumber'])
})

test('a failed extraction is checked as an empty form', async () => {
  const id = await stored()
  await pool.query(`UPDATE invoices SET status = 'needs_review', last_error = 'no_stored_response' WHERE id = $1`, [id])
  const detail = (await get(`/api/invoices/${id}`)).json()
  assert.deepEqual([detail.fields, detail.lastError], [null, 'no_stored_response'])
  assert.deepEqual(failed(detail), ['supplierName', 'invoiceNumber', 'issueDate', 'currency', 'lines', 'total'].map((field) => `required:${field}`)
    .concat('known_supplier:supplierId'))
})

test('a decided invoice shows the checks saved with the decision', async () => {
  const id = await stored()
  await setFields(id, { ...fields, invoiceNumber: 'DEC-1' })
  await pool.query(`UPDATE invoices SET status = 'approved', decided_by = 'Ana', decided_at = now() WHERE id = $1`, [id])
  const checks = [{ check: 'total', level: 'needs_reason', passed: false, field: 'total', message: 'As it was.' }]
  await pool.query(`INSERT INTO audit_events (invoice_id, actor_type, actor, type, detail) VALUES ($1, 'person', 'Ana', 'approved', $2)`, [id, { checks }])
  const detail = (await get(`/api/invoices/${id}`)).json()
  assert.deepEqual([detail.checks, detail.status, detail.decidedBy], [checks, 'approved', 'Ana'])
})

test('a decision made while the detail is read shows completely or not at all', async (t) => {
  const id = await stored()
  await setFields(id, { ...fields, invoiceNumber: 'MID-1' })
  const check = justBefore(t, /FROM audit_events/, () => transaction(pool, async (client) => {
    await client.query(`UPDATE invoices SET status = 'approved', decided_by = 'Ana', decided_at = now() WHERE id = $1`, [id])
    await client.query(`INSERT INTO audit_events (invoice_id, actor_type, actor, type) VALUES ($1, 'person', 'Ana', 'approved')`, [id])
  }))
  const seen = async () => {
    const { status, history } = (await get(`/api/invoices/${id}`)).json()
    return [status, history.map((event: any) => event.type)]
  }
  assert.deepEqual(await seen(), ['needs_review', ['uploaded']])
  check()
  assert.deepEqual(await seen(), ['approved', ['uploaded', 'approved']])
})

test('a database error is a plain 500, and the log has its code and constraint only', async () => {
  const lines: string[] = []
  const logged = createApp({ pool, samples, mode: 'recorded' }, { stream: { write: (text: string) => void lines.push(text) } })
  await pool.query(`ALTER TABLE invoices ADD CONSTRAINT no_secrets CHECK (file_name <> 'SECRET.pdf')`)
  try {
    const response = await upload([[pdf('SECRET'), 'SECRET.pdf']], {}, logged)
    await refused(response, 500, 'internal')
    assert.doesNotMatch(response.body, /SECRET|no_secrets/)
  } finally {
    await pool.query('ALTER TABLE invoices DROP CONSTRAINT no_secrets')
  }
  const failure = lines.map((text) => JSON.parse(text)).find(({ msg }) => msg === 'Request failed')
  assert.deepEqual(failure.error, { code: '23514', constraint: 'no_secrets' })
  assert.doesNotMatch(lines.join(''), /SECRET/)
})

test('another error is logged without its message, which may quote a value', async () => {
  const lines: string[] = []
  const broken = { query: async () => JSON.parse('SECRET') }
  const logged = createApp({ pool: broken as any, samples, mode: 'recorded' }, { stream: { write: (text: string) => void lines.push(text) } })
  await refused(await logged.inject('/api/invoices'), 500, 'internal')
  const failure = lines.map((text) => JSON.parse(text)).find(({ msg }) => msg === 'Request failed')
  assert.equal(failure.error.name, 'SyntaxError')
  assert.match(failure.error.at.join(), /invoices\.test\.ts/)
  assert.doesNotMatch(lines.join(''), /SECRET/)
})

test('a database that stops answering fails the request instead of hanging it', async () => {
  const { connectionTimeoutMillis, query_timeout, lock_timeout } = createPool(url).options
  assert.deepEqual([connectionTimeoutMillis, query_timeout, lock_timeout], [5_000, 10_000, 5_000])
  assert.equal((await pool.query('SHOW lock_timeout')).rows[0].lock_timeout, '5s')

  // Accepts the connection and never says a word.
  const silent = createServer().listen(0, '127.0.0.1')
  await once(silent, 'listening')
  const stuck = createPool(`postgres://x:x@127.0.0.1:${(silent.address() as AddressInfo).port}/x?connectionTimeoutMillis=200`)
  const down = createApp({ pool: stuck, samples, mode: 'recorded' })
  await refused(await down.inject('/api/health'), 503, 'database_unavailable')
  await refused(await down.inject('/api/invoices'), 500, 'internal')
  silent.close()

  // A connection whose query timed out must not be given to the next request.
  const slow = createPool(`${url}${url.includes('?') ? '&' : '?'}query_timeout=300&max=1`)
  await assert.rejects(transaction(slow, (client) => client.query('SELECT pg_sleep(3)')), /timeout/)
  assert.equal((await slow.query('SELECT 1')).rowCount, 1)
  await slow.end()
})

const start = (env: NodeJS.ProcessEnv, file = 'main.ts') =>
  spawn(process.execPath, [new URL(`../../src/${file}`, import.meta.url).pathname], { env: { PATH: process.env.PATH, ...env } })

test('a client that stops sending is cut off', () => {
  assert.equal(app.server.requestTimeout, 60_000)
})

const listening = (server: ReturnType<typeof start>) => new Promise<number>((resolve) => {
  let output = ''
  server.stdout.on('data', (chunk) => {
    output += chunk
    const port = /listening at http:\/\/127\.0\.0\.1:(\d+)/.exec(output)
    if (port) resolve(Number(port[1]))
  })
})

test('migrations may wait for a lock and run long, unlike requests', { timeout: 60_000 }, async (t) => {
  const { connectionTimeoutMillis, query_timeout, lock_timeout } = createPool(url, {}).options
  assert.deepEqual([connectionTimeoutMillis, query_timeout, lock_timeout], [5_000, undefined, undefined])

  // The seed inserts suppliers on every start, so a trigger sees the limits of the connection that migrates.
  await pool.query(`CREATE TABLE seen (lock_timeout text);
    CREATE FUNCTION see() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN INSERT INTO seen VALUES (current_setting('lock_timeout')); RETURN NULL; END $$;
    CREATE TRIGGER see BEFORE INSERT ON suppliers FOR EACH STATEMENT EXECUTE FUNCTION see()`)
  t.after(() => pool.query('DROP FUNCTION see CASCADE; DROP TABLE seen'))
  await once(start({ DATABASE_URL: url }, 'migrate.ts'), 'exit')
  const server = start({ DATABASE_URL: url, PORT: '0' })
  t.after(() => server.kill('SIGKILL'))
  await listening(server)
  assert.deepEqual((await pool.query('SELECT lock_timeout FROM seen')).rows, [{ lock_timeout: '0' }, { lock_timeout: '0' }])
})

test('a wrong live configuration stops the server at once', async () => {
  const server = start({ EXTRACTOR: 'live' })
  let output = ''
  server.stderr.on('data', (chunk) => { output += chunk })
  const [code] = await once(server, 'close')
  assert.equal(code, 1)
  assert.match(output, /EXTRACTOR=live needs ANTHROPIC_API_KEY/)
})

test('SIGTERM ends the server cleanly, and a stalled client is cut off after 5 seconds', { timeout: 60_000 }, async (t) => {
  for (const stalled of [false, true]) {
    const server = start({ DATABASE_URL: url, PORT: '0' })
    t.after(() => server.kill('SIGKILL'))
    let output = ''
    server.stdout.on('data', (chunk) => { output += chunk })
    const port = await listening(server)
    const client = connect(port, '127.0.0.1').on('error', () => undefined)
    // Promises more than it sends.
    if (stalled) client.write('POST /api/invoices HTTP/1.1\r\nHost: localhost\r\nContent-Type: multipart/form-data; boundary=b\r\nContent-Length: 999\r\n\r\n--b')
    else assert.equal((await fetch(`http://127.0.0.1:${port}/api/health`)).status, 200)
    while (stalled && !output.includes('incoming request')) await new Promise((resolve) => setTimeout(resolve, 20))
    const asked = Date.now()
    server.kill('SIGTERM')
    const [code] = await once(server, 'exit')
    client.destroy()
    assert.equal(code, 0)
    assert.ok(Date.now() - asked < 8_000)
    if (stalled) assert.ok(Date.now() - asked > 4_500)
  }
})

/** Starts the server on one waiting sample whose save takes 7 seconds: longer than open requests get. */
async function serverSavingSlowly(t: TestContext, nodeOptions = '') {
  await pool.query(`UPDATE invoices SET status = 'needs_review', claim_id = NULL WHERE status IN ('queued', 'processing')`)
  const id = await stored()
  await pool.query(`
    CREATE FUNCTION slow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(7); RETURN NEW; END $$;
    CREATE TRIGGER slow BEFORE INSERT ON audit_events FOR EACH ROW WHEN (NEW.type = 'extraction_failed') EXECUTE FUNCTION slow()`)
  const sleeping = `FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'PgSleep'`
  const server = start({ DATABASE_URL: url, PORT: '0', NODE_OPTIONS: nodeOptions })
  t.after(async () => {
    server.kill('SIGKILL')
    // PostgreSQL finishes the sleep even though its client is gone.
    await pool.query(`SELECT pg_terminate_backend(pid) ${sleeping}`)
    await pool.query('DROP FUNCTION slow CASCADE')
  })
  const port = await listening(server)
  while (!(await pool.query(`SELECT 1 ${sleeping}`)).rowCount) await new Promise((resolve) => setTimeout(resolve, 20))
  const status = async () => (await pool.query('SELECT status FROM invoices WHERE id = $1', [id])).rows[0].status
  return { server, port, status }
}

test('stopping refuses requests at once, but waits for the result that is being saved', { timeout: 60_000 }, async (t) => {
  const { server, port, status } = await serverSavingSlowly(t)
  const asked = Date.now()
  server.kill('SIGTERM')
  await new Promise((resolve) => setTimeout(resolve, 500))
  await assert.rejects(fetch(`http://127.0.0.1:${port}/api/health`))
  assert.equal(server.exitCode, null)
  assert.deepEqual(await once(server, 'exit'), [0, null])
  assert.ok(Date.now() - asked > 5_500)
  assert.equal(await status(), 'needs_review')
})

test('a second signal, also of the other kind, ends the server immediately', { timeout: 60_000 }, async (t) => {
  const { server, status } = await serverSavingSlowly(t)
  server.kill('SIGTERM')
  await new Promise((resolve) => setTimeout(resolve, 500))
  const asked = Date.now()
  server.kill('SIGINT')
  assert.deepEqual(await once(server, 'exit'), [1, null])
  assert.ok(Date.now() - asked < 2_000)
  assert.equal(await status(), 'processing')
})

test('the server ends after 270 seconds even if the worker does not', { timeout: 60_000 }, async (t) => {
  // In the child, 270 seconds pass in one.
  const shorter = 'const real = setTimeout; globalThis.setTimeout = (run, ms, ...rest) => real(run, ms === 270000 ? 1000 : ms, ...rest)'
  const { server } = await serverSavingSlowly(t, `--import data:text/javascript,${encodeURIComponent(shorter)}`)
  const asked = Date.now()
  server.kill('SIGTERM')
  assert.deepEqual(await once(server, 'exit'), [1, null])
  assert.ok(Date.now() - asked < 4_000)
})

test('a stop signal at the moment the port opens does not start the worker', { timeout: 60_000 }, async (t) => {
  const id = await stored()
  const signal = `import net from 'node:net'
    const { listen } = net.Server.prototype
    net.Server.prototype.listen = function (...args) {
      this.once('listening', () => process.emit('SIGTERM'))
      return listen.apply(this, args)
    }`
  const server = start({ DATABASE_URL: url, PORT: '0', NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(signal)}` })
  t.after(() => server.kill('SIGKILL'))
  assert.deepEqual(await once(server, 'exit'), [0, null])
  const { rows } = await pool.query('SELECT status, attempts FROM invoices WHERE id = $1', [id])
  assert.deepEqual(rows, [{ status: 'queued', attempts: 0 }])
})
