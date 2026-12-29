import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type pg from 'pg'
import type { z } from 'zod'
import type { Deps } from './app.ts'
import { transaction } from './db.ts'
import { currentChecks, invoiceId, noFields, notFound, readDetail } from './invoices.ts'
import {
  approveSchema, type ChecksDetails, type CheckResult, type ConflictDetails, type FieldChange, type Fields, type InvalidDetails,
  type InvoiceDetail, type InvoiceStatus, type Line, rejectSchema, retrySchema, saveSchema,
} from './schema.ts'
import { HttpError } from './upload.ts'

// The largest valid body is about 2.7 MB: 200 lines of 2,200 characters, each escaped as \uXXXX.
const bodyLimit = 4 * 1024 * 1024

type Invoice = { id: string; version: number; status: InvoiceStatus; fields: Fields | null; supplierId: number | null }

function invalid(problems: InvalidDetails['problems']) {
  const message = problems.length === 1 ? problems[0]!.message : `Correct ${problems.length} values, then try again.`
  return new HttpError(422, 'invalid_request', message, { problems } satisfies InvalidDetails)
}

/** Paths are the ones the checks use: "total" or "lines.<id>.amount", with the index for a line that has no id. */
function parseBody<T extends z.ZodType>(schema: T, { body }: FastifyRequest): z.output<T> {
  const result = schema.safeParse(body)
  if (result.success) return result.data
  throw invalid(result.error.issues.map(({ path, message }) => {
    const [first, ...rest] = path
    if (first !== 'fields' || !rest.length) return { field: path.join('.'), message }
    if (rest.length > 1) rest[1] = (body as any).fields.lines[rest[1]!]?.id ?? rest[1]!
    return { field: rest.join('.'), message }
  }))
}

/** Locks the invoice until the transaction ends. Only the version that the person saw, and only while it waits for a person. */
async function lockForReview(client: pg.PoolClient, id: string, version: number): Promise<Invoice> {
  const { rows: [invoice] } = await client.query<Invoice>(
    'SELECT id, version, status, fields, supplier_id AS "supplierId" FROM invoices WHERE id = $1 FOR UPDATE', [id])
  if (!invoice) throw notFound()
  const now: ConflictDetails = { version: invoice.version, status: invoice.status }
  if (invoice.version !== version) throw new HttpError(409, 'stale_version', 'This invoice changed since you opened it.', now)
  if (invoice.status !== 'needs_review') {
    const decided = invoice.status === 'approved' || invoice.status === 'rejected'
    throw new HttpError(409, 'not_in_review', decided ? `This invoice is already ${invoice.status}.` : 'This invoice is still being read.', now)
  }
  return invoice
}

const addEvents = (client: pg.PoolClient, id: string, reviewer: string, type: string, details: object[]) =>
  client.query(
    `INSERT INTO audit_events (invoice_id, actor_type, actor, type, detail)
     SELECT $1, 'person', $2, $3, detail FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS list (detail, n) ORDER BY n`,
    [id, reviewer, type, JSON.stringify(details)])

/** The values to store and what changed. Saved lines keep their order; new ones go to the end. */
function applyEdit(saved: Fields, edited: z.output<typeof saveSchema>['fields']): { fields: Fields; changes: FieldChange[] } {
  const changes: FieldChange[] = []
  const compare = (before: object, after: object, prefix = '', about = {}) => {
    for (const [name, value] of Object.entries(after)) {
      const old = (before as Record<string, unknown>)[name] as string | null
      if (name !== 'lines' && value !== old) changes.push({ change: 'changed', field: prefix + name, old, new: value, ...about })
    }
  }
  const unknown = edited.lines.filter(({ id }) => id !== undefined && !saved.lines.some((line) => line.id === id))
  if (unknown.length) {
    throw invalid(unknown.map(({ id }) => ({ field: `lines.${id}`, message: 'This line is not part of the saved invoice. Add it as a new line.' })))
  }

  compare(saved, edited)
  const lines: Line[] = []
  for (const [index, old] of saved.lines.entries()) {
    const field = `lines.${old.id}`
    const about = { line: index + 1, description: old.description }
    const line = edited.lines.find(({ id }) => id === old.id)
    if (line) {
      compare(old, line, `${field}.`, about)
      lines.push({ ...line, id: old.id })
    } else {
      changes.push({ change: 'removed', field, ...about, old })
    }
  }
  for (const line of edited.lines.filter(({ id }) => id === undefined)) {
    const added = { ...line, id: randomUUID() }
    lines.push(added)
    changes.push({ change: 'added', field: `lines.${added.id}`, line: lines.length, description: added.description, new: added })
  }
  return { fields: { ...edited, lines }, changes }
}

async function supplierChange(client: pg.PoolClient, from: number | null, to: number | null): Promise<FieldChange[]> {
  if (from === to) return []
  const { rows } = await client.query<{ id: number; name: string }>('SELECT id, name FROM suppliers')
  const name = (id: number | null) => rows.find((supplier) => supplier.id === id)?.name ?? null
  if (to !== null && name(to) === null) throw invalid([{ field: 'supplierId', message: 'Choose a supplier from the catalogue.' }])
  return [{ change: 'changed', field: 'supplierId', old: name(from), new: name(to) }]
}

/** The database refuses a second approved invoice with the same supplier and number, also when both are approved at once. */
async function decide(
  client: pg.PoolClient, { id, fields }: Invoice, status: 'approved' | 'rejected', reviewer: string, reason: string | null, checks: CheckResult[],
) {
  await client.query('SAVEPOINT before_decision')
  await client.query(
    `UPDATE invoices SET status = $2, decided_by = $3, decided_at = now(), decision_reason = $4, version = version + 1 WHERE id = $1`,
    [id, status, reviewer, reason],
  ).catch(async (error) => {
    if (error.constraint !== 'one_approved_per_number') throw error
    await client.query('ROLLBACK TO before_decision')
    const { rows: [other] } = await client.query(
      `SELECT other.id FROM invoices this JOIN invoices other USING (supplier_id, invoice_number_key)
       WHERE this.id = $1 AND other.status = 'approved'`, [id])
    throw new HttpError(409, 'already_approved', `Invoice ${fields?.invoiceNumber} is already approved. It cannot be approved twice.`, { id: other.id })
  })
  await addEvents(client, id, reviewer, status, [{ reason, checks }])
}

export function reviewRoutes(app: FastifyInstance, { pool }: Deps) {
  app.put('/api/invoices/:id/fields', { bodyLimit }, async (request): Promise<InvoiceDetail> => {
    const id = invoiceId(request)
    const { version, reviewer, supplierId, fields: edited } = parseBody(saveSchema, request)
    return transaction(pool, async (client) => {
      const invoice = await lockForReview(client, id, version)
      const { fields, changes } = applyEdit(invoice.fields ?? noFields, edited)
      changes.unshift(...await supplierChange(client, invoice.supplierId, supplierId))
      if (changes.length) {
        await client.query('UPDATE invoices SET fields = $2, supplier_id = $3, version = version + 1 WHERE id = $1', [id, fields, supplierId])
        await addEvents(client, id, reviewer, 'field_changed', changes)
      }
      return readDetail(client, id)
    })
  })

  app.post('/api/invoices/:id/approve', async (request): Promise<InvoiceDetail> => {
    const id = invoiceId(request)
    const { version, reviewer, reason, seen } = parseBody(approveSchema, request)
    return transaction(pool, async (client) => {
      const invoice = await lockForReview(client, id, version)
      const checks = await currentChecks(client, invoice)
      const refuse = (code: string, message: string, failed: CheckResult[]) =>
        new HttpError(422, code, message, { checks: failed } satisfies ChecksDetails)
      const failed = checks.filter((check) => !check.passed)
      const blocking = failed.filter((check) => check.level === 'blocking')
      if (blocking.length) {
        throw refuse('blocking_checks', `${blocking.length} ${blocking.length === 1 ? 'problem' : 'problems'} must be fixed before approval.`, blocking)
      }
      if (failed.length && !reason) {
        throw refuse('reason_required', `Write why you are approving with ${failed.length} open ${failed.length === 1 ? 'problem' : 'problems'}.`, failed)
      }
      // Without a new version, a copy may have arrived or been decided, a date may have passed or the catalogue may have changed.
      if (failed.some(({ check, invoiceId }) => !seen.some((one) => one.check === check && one.invoiceId === invoiceId))) {
        throw refuse('new_problems', 'The problems of this invoice changed. Read them, then decide again.', failed)
      }
      await decide(client, invoice, 'approved', reviewer, reason, checks)
      return readDetail(client, id)
    })
  })

  app.post('/api/invoices/:id/reject', async (request): Promise<InvoiceDetail> => {
    const id = invoiceId(request)
    const { version, reviewer, reason } = parseBody(rejectSchema, request)
    return transaction(pool, async (client) => {
      const invoice = await lockForReview(client, id, version)
      await decide(client, invoice, 'rejected', reviewer, reason, await currentChecks(client, invoice))
      return readDetail(client, id)
    })
  })

  app.post('/api/invoices/:id/retry', async (request): Promise<InvoiceDetail> => {
    const id = invoiceId(request)
    const { version, reviewer } = parseBody(retrySchema, request)
    return transaction(pool, async (client) => {
      const { status, fields } = await lockForReview(client, id, version)
      if (fields) {
        throw new HttpError(409, 'already_read', 'This invoice already has values, so it cannot be read again.', { version, status } satisfies ConflictDetails)
      }
      await client.query(
        `UPDATE invoices SET status = 'queued', attempts = 0, available_at = now(), last_error = NULL, version = version + 1 WHERE id = $1`, [id])
      await addEvents(client, id, reviewer, 'retry_requested', [{}])
      return readDetail(client, id)
    })
  })
}
