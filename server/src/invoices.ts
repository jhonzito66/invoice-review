import type { FastifyInstance, FastifyRequest } from 'fastify'
import type pg from 'pg'
import { z } from 'zod'
import type { Deps } from './app.ts'
import { checkInvoice } from './checks.ts'
import { transaction } from './db.ts'
import { model } from './extractor.ts'
import { sha256 } from './samples.ts'
import type { CheckResult, Fields, HistoryEvent, InvoiceDetail, InvoiceSummary, Meta } from './schema.ts'
import { checkFile, cleanFileName, contentDisposition, HttpError, tooLarge } from './upload.ts'

const statusFilter = z.object({ status: z.enum(['queued', 'processing', 'needs_review', 'approved', 'rejected']).optional() })

export const noFields: Fields = {
  supplierName: null, supplierTaxId: null, invoiceNumber: null, issueDate: null, dueDate: null, currency: null, lines: [],
  subtotal: null, discount: null, shipping: null, tax: null, total: null,
}

export const notFound = () => new HttpError(404, 'not_found', 'This invoice does not exist.')

/** The id in the path. PostgreSQL would answer a malformed one with an error. */
export function invoiceId(request: FastifyRequest): string {
  const id = z.object({ id: z.uuid() }).safeParse(request.params)
  if (!id.success) throw notFound()
  return id.data.id
}

/** The checks as of now. Takes a client too, so that approval can run them inside its transaction. */
export async function currentChecks(
  db: pg.Pool | pg.PoolClient, invoice: { id: string; fields: Fields | null; supplierId: number | null },
): Promise<CheckResult[]> {
  const suppliers = await db.query('SELECT id, name, tax_id AS "taxId", aliases FROM suppliers ORDER BY id')
  const items = await db.query('SELECT sku, description FROM items WHERE supplier_id = $1', [invoice.supplierId])
  const others = await db.query(
    `SELECT other.id, other.status FROM invoices this JOIN invoices other USING (supplier_id, invoice_number_key)
     WHERE this.id = $1 AND other.id <> this.id
     ORDER BY other.created_at, other.id`, [invoice.id])
  return checkInvoice({
    fields: invoice.fields ?? noFields, // A failed extraction leaves null.
    supplierId: invoice.supplierId,
    suppliers: suppliers.rows,
    items: items.rows,
    others: others.rows,
    today: new Date().toISOString().slice(0, 10),
  })
}

/** Everything the review screen shows. The caller's transaction must keep the invoice from changing in between. */
export async function readDetail(client: pg.PoolClient, id: string): Promise<InvoiceDetail> {
  const { rows: [invoice] } = await client.query(
    `SELECT id, created_at AS "createdAt", status, version, file_name AS "fileName", file_type AS "fileType",
       last_error AS "lastError", extraction, extraction_meta AS "extractionMeta", fields, supplier_id AS "supplierId",
       decided_by AS "decidedBy", decided_at AS "decidedAt", decision_reason AS "decisionReason"
     FROM invoices WHERE id = $1`, [id])
  if (!invoice) throw notFound()
  const { rows: history } = await client.query<HistoryEvent>(
    `SELECT id, at, actor_type AS "actorType", actor, type, detail FROM audit_events WHERE invoice_id = $1 ORDER BY id`, [id])
  // A decided invoice keeps the checks as they were. The decision saves them in its event.
  const decision = history.find(({ type }) => type === 'approved' || type === 'rejected')
  const checks = (decision?.detail.checks as CheckResult[] | undefined) ?? await currentChecks(client, invoice)
  return { ...invoice, checks, history }
}

/** Stores the file and its first history entry in one statement, so in one transaction. */
async function intake(pool: pg.Pool, name: string, bytes: Buffer): Promise<{ id: string }> {
  const type = checkFile(bytes)
  const fileName = cleanFileName(name)
  const hash = sha256(bytes)
  const stored = await pool.query(
    `WITH stored AS (
       INSERT INTO invoices (file_name, file_type, file_size, file_sha256, file_bytes) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (file_sha256) WHERE status <> 'rejected' DO NOTHING RETURNING id
     ), event AS (
       INSERT INTO audit_events (invoice_id, actor_type, actor, type, detail) SELECT id, 'system', 'System', 'uploaded', $6 FROM stored
     )
     SELECT id FROM stored`,
    [fileName, type, bytes.length, hash, bytes, { fileName }])
  if (stored.rows[0]) return stored.rows[0]

  const existing = await pool.query(`SELECT id FROM invoices WHERE file_sha256 = $1 AND status <> 'rejected'`, [hash])
  // Rejected between the two queries: now it can be stored.
  if (!existing.rows[0]) return intake(pool, name, bytes)
  throw new HttpError(409, 'same_file', 'This file is already in the list.', { id: existing.rows[0].id })
}

/** The one file of a multipart request. The name of its form field does not matter. */
async function readUpload(request: FastifyRequest) {
  let upload: { name: string; bytes: Buffer } | undefined
  try {
    // To the end, or a second file would be ignored without a word.
    for await (const part of request.files()) upload = { name: part.filename, bytes: await part.toBuffer() }
  } catch (error) {
    const { code } = error as { code?: string }
    if (code === 'FST_REQ_FILE_TOO_LARGE') throw tooLarge()
    if (code === 'FST_FILES_LIMIT' || code === 'FST_PARTS_LIMIT') {
      throw new HttpError(400, 'one_file_only', 'Upload one file at a time.')
    }
    if (code === 'FST_INVALID_MULTIPART_CONTENT_TYPE') {
      throw new HttpError(415, 'not_multipart', 'Send the file as multipart/form-data.')
    }
    throw new HttpError(400, 'invalid_upload', 'The upload was incomplete or damaged. Try again.')
  }
  if (!upload) throw new HttpError(400, 'no_file', 'The request has no file.')
  return upload
}

export function invoiceRoutes(app: FastifyInstance, { pool, samples, mode }: Deps) {
  app.get('/api/health', async () => {
    await pool.query('SELECT 1').catch(() => {
      throw new HttpError(503, 'database_unavailable', 'The database is not responding.')
    })
    return { status: 'ok' }
  })

  app.get('/api/meta', async (): Promise<Meta> => {
    const suppliers = await pool.query('SELECT id, name FROM suppliers ORDER BY name')
    return { mode, model, samples: [...samples.values()].map((sample) => sample.name), suppliers: suppliers.rows }
  })

  app.get('/api/invoices', async (request): Promise<InvoiceSummary[]> => {
    const query = statusFilter.safeParse(request.query)
    if (!query.success) throw new HttpError(400, 'invalid_status', 'This status does not exist.')
    const { rows } = await pool.query(
      // Limit first: taking values out of the JSON of every invoice is slow.
      `SELECT newest.id, created_at AS "createdAt", status, file_name AS "fileName",
         coalesce(suppliers.name, fields->>'supplierName') AS "supplierName",
         fields->>'invoiceNumber' AS "invoiceNumber", fields->>'currency' AS currency, fields->>'total' AS total
       FROM (
         SELECT id, created_at, status, file_name, fields, supplier_id FROM invoices
         WHERE $1::text IS NULL OR status = $1
         ORDER BY created_at DESC, id LIMIT 100
       ) newest LEFT JOIN suppliers ON suppliers.id = supplier_id
       ORDER BY created_at DESC, newest.id`, [query.data.status])
    return rows
  })

  app.post('/api/invoices', async (request, reply) => {
    const { name, bytes } = await readUpload(request)
    return reply.code(201).send(await intake(pool, name, bytes))
  })

  app.post<{ Params: { name: string } }>('/api/samples/:name', async (request, reply) => {
    const sample = [...samples.values()].find(({ name }) => name === request.params.name)
    if (!sample) throw new HttpError(404, 'not_found', 'This sample does not exist.')
    return reply.code(201).send(await intake(pool, sample.fileName, sample.bytes))
  })

  app.get('/api/invoices/:id', async (request): Promise<InvoiceDetail> => {
    const id = invoiceId(request)
    return transaction(pool, async (client) => {
      // One snapshot, so that a decision made meanwhile cannot show in the history but not in the status.
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
      return readDetail(client, id)
    })
  })

  app.get('/api/invoices/:id/file', async (request, reply) => {
    const { rows: [file] } = await pool.query(
      'SELECT file_name AS name, file_type AS type, file_bytes AS bytes FROM invoices WHERE id = $1', [invoiceId(request)])
    if (!file) throw notFound()
    return reply.type(file.type).header('Content-Disposition', contentDisposition(file.name, file.type)).send(file.bytes)
  })
}
