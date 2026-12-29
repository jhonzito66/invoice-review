import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import { transaction } from '../../src/db.ts'
import { key } from '../../src/matching.ts'
import { migrate } from '../../src/migrate.ts'
import { testDatabase } from './helpers.ts'

const pool = await testDatabase()
after(() => pool.end())

const suppliers = (await pool.query('SELECT id FROM suppliers ORDER BY id')).rows.map((row) => row.id)

async function insertInvoice({ number = 'INV-1' as string | null, supplier = suppliers[0], sha256 = randomUUID() } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO invoices (file_name, file_type, file_size, file_sha256, file_bytes, status, supplier_id, fields)
     VALUES ('a.pdf', 'application/pdf', 1, $1, 'x', 'needs_review', $2, $3) RETURNING id`,
    [sha256, supplier, { invoiceNumber: number }],
  )
  return rows[0].id as string
}

const decide = (id: string, status: string, by: string | null = 'Ana', at: string | null = '2026-01-02') =>
  pool.query('UPDATE invoices SET status = $2, decided_by = $3, decided_at = $4 WHERE id = $1', [id, status, by, at])

async function statusOf(id: string) {
  return (await pool.query('SELECT status FROM invoices WHERE id = $1', [id])).rows[0].status
}

test('migrating again changes nothing', async () => {
  const snapshot = async () => {
    const tables = ['schema_migrations', 'suppliers', 'items']
    return Promise.all(tables.map(async (table) => (await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows))
  }
  const before = await snapshot()
  assert.ok(before.every((rows) => rows.length > 0))
  await migrate(pool)
  assert.deepEqual(await snapshot(), before)
})

test('two migrations at once, from an empty database, apply each file once', async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
  await Promise.all([migrate(pool), migrate(pool)])
  assert.equal((await pool.query('SELECT * FROM suppliers')).rowCount, suppliers.length)
})

test('tests refuse a database whose name does not end in _test', async () => {
  const url = new URL(process.env.TEST_DATABASE_URL!)
  url.pathname = '/postgres'
  // If the guard ever breaks, this test must fail without erasing anything.
  url.searchParams.set('options', '-c default_transaction_read_only=on')
  await assert.rejects(testDatabase(url.href), /Refusing to erase database "postgres"/)
})

test('tests fail when TEST_DATABASE_URL is missing', async () => {
  await assert.rejects(testDatabase(''), /TEST_DATABASE_URL is not set/)
})

test('a connection lost during a transaction rejects without ending the process', async () => {
  await assert.rejects(transaction(pool, (client) => client.query('SELECT pg_terminate_backend(pg_backend_pid())')))
  assert.equal((await pool.query('SELECT 1')).rowCount, 1)
})

test('a transaction that cannot commit rejects, even if the failed query was swallowed', async () => {
  await assert.rejects(transaction(pool, (client) => client.query('SELECT 1/0').catch(() => 'swallowed')), /rolled back/)
})

test('a decision needs a name and a time', async () => {
  const id = await insertInvoice()
  for (const status of ['approved', 'rejected']) {
    for (const [by, at] of [[null, null], [null, '2026-01-02'], ['Ana', null], ['  ', '2026-01-02'], ['\t\n', '2026-01-02']] as const) {
      await assert.rejects(decide(id, status, by, at), { constraint: 'decided_by_a_person' }, JSON.stringify([status, by, at]))
    }
  }
  assert.equal(await statusOf(id), 'needs_review')
  await decide(id, 'rejected')
  await assert.rejects(decide(id, 'needs_review'), { constraint: 'decided_by_a_person' })
})

test('an approved invoice needs a supplier and a number', async () => {
  const unidentified = [{ supplier: null }, { number: null }, { number: ' ' }, { number: '\u00a0' }, { number: '\u200b' }]
  for (const invoice of unidentified) {
    await assert.rejects(decide(await insertInvoice(invoice), 'approved'), { constraint: 'approved_is_identifiable' })
  }
})

test('one approved invoice per supplier and number', async () => {
  const first = await insertInvoice({ number: 'AB-12' })
  const copy = await insertInvoice({ number: ' ab - 12 ' })
  await decide(first, 'approved')
  await assert.rejects(decide(copy, 'approved'), { code: '23505', constraint: 'one_approved_per_number' })
  assert.equal(await statusOf(copy), 'needs_review')

  // Spaces that PostgreSQL's \s misses, and characters that nobody can see.
  const hidden = ['\u00a0', '\u00ad', '\u2007', '\u200b', '\u200f', '\u202a', '\u202f', '\u2060', '\u2069', '\ufeff']
  for (const space of hidden) {
    const other = await insertInvoice({ number: `AB${space}-12` })
    await assert.rejects(decide(other, 'approved'), { constraint: 'one_approved_per_number' },
      `U+${space.charCodeAt(0).toString(16)}`)
  }

  // All of them at once, as Unicode lists them. key() decides what counts as missing, so it must remove them too.
  const all = Array.from({ length: 0x110000 }, (_, code) => code).filter((code) => code && (code < 0xd800 || code > 0xdfff))
    .map((code) => String.fromCodePoint(code)).filter((char) => /[\s\p{Cc}\p{Default_Ignorable_Code_Point}\ufff9-\ufffb]/u.test(char)).join('')
  const { rows } = await pool.query('SELECT invoice_number_key AS key FROM invoices WHERE id = $1', [await insertInvoice({ number: `ab${all}-12` })])
  assert.equal(rows[0].key, 'AB-12')
  assert.equal(key(all), '')

  await decide(copy, 'rejected')
  await decide(await insertInvoice({ number: 'AB-12', supplier: suppliers[1] }), 'approved')
  await decide(await insertInvoice({ number: 'AB12' }), 'approved')
  await decide(await insertInvoice({ number: 'AB\u201112' }), 'approved') // A no-break hyphen is punctuation.
})

test('one open copy per file, allowed again after a rejection', async () => {
  for (const status of ['queued', 'processing', 'needs_review', 'approved']) {
    const sha256 = randomUUID()
    const first = await insertInvoice({ sha256, number: sha256 })
    if (status === 'approved') await decide(first, status)
    else await pool.query('UPDATE invoices SET status = $2 WHERE id = $1', [first, status])
    await assert.rejects(insertInvoice({ sha256 }), { code: '23505', constraint: 'one_open_copy_per_file' }, status)
    await decide(first, 'rejected')
    await insertInvoice({ sha256 })
  }
})

test('history is append-only', async () => {
  const id = await insertInvoice()
  await pool.query(
    `INSERT INTO audit_events (invoice_id, actor_type, actor, type) VALUES ($1, 'person', 'Ana', 'uploaded')`, [id])
  const history = async () => (await pool.query('SELECT * FROM audit_events')).rows
  const before = await history()
  assert.equal(before.length, 1)
  for (const sql of [`UPDATE audit_events SET actor = 'Bo'`, 'DELETE FROM audit_events', 'TRUNCATE audit_events']) {
    await assert.rejects(pool.query(sql), /append-only/, sql)
  }
  assert.deepEqual(await history(), before)
})
