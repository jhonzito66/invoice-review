import { z } from 'zod'
import { key } from './matching.ts'
import { decimalPattern } from './money.ts'

// The API enforces the shape, but not patterns or lengths: the SDK moves those into descriptions.
// So every answer must also go through extractionSchema. The messages are for the person who corrects the values.

// jsonb cannot store a NUL or half of a surrogate pair. Without this, such an answer would fail on every save.
const storable = (max: number, string = z.string()) =>
  string.max(max, `Use at most ${max} characters.`)
    .refine((value) => value.isWellFormed() && !value.includes('\0'), 'This text has characters that cannot be stored. Type it again.')
const text = (max: number) => storable(max).nullable()
const name = text(200)
const decimal = z.string().regex(decimalPattern, 'Enter a plain number, such as 1234.56.').nullable()
const date = z.iso.date('Enter a date as YYYY-MM-DD.').nullable()

const tooManyLines = 'An invoice can have at most 200 lines.'

const lineSchema = z.strictObject({
  sku: name,
  description: text(2000),
  quantity: decimal,
  unitPrice: decimal,
  amount: decimal,
})

/** What the model may say. Null means "not in the document". It has no status, approval or supplier id on purpose. */
export const extractionSchema = z.strictObject({
  supplierName: name,
  supplierTaxId: name,
  // The unique index refuses entries over 2,704 bytes, which would make approval fail. 100 characters take at most
  // 300 bytes in UTF-8, and leave plenty of room for a real number.
  invoiceNumber: text(100),
  issueDate: date,
  dueDate: date,
  currency: z.string().regex(/^[A-Z]{3}$/, 'Enter a currency code of three capital letters, such as USD.').nullable(),
  lines: z.array(lineSchema).max(200, tooManyLines),
  subtotal: decimal,
  discount: decimal.describe('Positive: it is subtracted'),
  shipping: decimal,
  tax: decimal,
  total: decimal,
})

/** What a person sends: the same values, with the id of each saved line. A new line has none: the server gives it one. */
export const fieldsSchema = extractionSchema.extend({
  lines: z.array(lineSchema.extend({ id: z.uuid().optional() })).max(200, tooManyLines)
    .refine((lines) => {
      const ids = lines.flatMap((line) => line.id ?? [])
      return new Set(ids).size === ids.length
    }, 'Two lines have the same id.'),
})

// Bodies of endpoints 8 to 11.

const version = z.int()
const isBlank = (value: string) => key(value) === ''
/** A label, not proof of who typed it. */
const reviewer = storable(100, z.string('Enter your name.').trim()).refine((value) => !isBlank(value), 'Enter your name.')
const reason = storable(2000, z.string('Write a reason.').trim())

export const saveSchema = z.strictObject({ version, reviewer, supplierId: z.int().nullable(), fields: fieldsSchema })
export const approveSchema = z.strictObject({
  version, reviewer, reason: reason.nullish().transform((value) => (value && !isBlank(value) ? value : null)),
  /** The failed checks that the person was shown, with the invoice they point to. Repeated ones are fine: a check can fail once per line. */
  seen: z.array(z.strictObject({ check: z.string().max(100), invoiceId: z.string().max(100).optional() })).max(1000).default([]),
})
export const rejectSchema = z.strictObject({
  version, reviewer, reason: reason.refine((value) => !isBlank(value), 'Write why you are rejecting this invoice.'),
})
export const retrySchema = z.strictObject({ version, reviewer })

export type Extraction = z.infer<typeof extractionSchema>
export type Line = z.infer<typeof lineSchema> & { id: string }
/** What is stored: the id identifies each line in checks and history. */
export type Fields = Omit<Extraction, 'lines'> & { lines: Line[] }

// API types. The web app imports these and money.ts, and nothing else from the server.

export type InvoiceStatus = 'queued' | 'processing' | 'needs_review' | 'approved' | 'rejected'

export type CheckResult = {
  check: 'required' | 'currency' | 'known_supplier' | 'supplier_agrees' | 'line_amounts' | 'subtotal' | 'total' | 'dates'
    | 'known_items' | 'duplicate_approved' | 'duplicate_open'
  level: 'blocking' | 'needs_reason'
  passed: boolean
  /** Path of the field to correct, such as "total" or "lines.<id>.amount". */
  field: string | null
  message: string | null
  /** Of a failed duplicate check: the other invoice, for a link. */
  invoiceId?: string
}

export type ExtractionMeta = {
  origin: 'live' | 'recorded' | 'hand-written'
  model: string
  date: string
  usage: { inputTokens: number; outputTokens: number } | null
}

export type HistoryEvent = {
  id: string
  at: string
  actorType: 'system' | 'model' | 'person'
  actor: string
  type: 'uploaded' | 'extracted' | 'extraction_failed' | 'field_changed' | 'retry_requested' | 'approved' | 'rejected'
  detail: Record<string, unknown>
}

/**
 * "detail" of a field_changed event. "field" is a path as in CheckResult. "line" counts from 1: the position before the save,
 * or for an added line the position after it. "description" is the one before the save. For "supplierId", old and new are the
 * names in the catalogue, which may change later.
 */
export type FieldChange =
  | { change: 'changed'; field: string; old: string | null; new: string | null; line?: number; description?: string | null }
  | { change: 'added'; field: string; line: number; description: string | null; new: Line }
  | { change: 'removed'; field: string; line: number; description: string | null; old: Line }

export type InvoiceSummary = {
  id: string
  createdAt: string
  status: InvoiceStatus
  fileName: string
  supplierName: string | null
  invoiceNumber: string | null
  currency: string | null
  total: string | null
}

export type InvoiceDetail = {
  id: string
  createdAt: string
  status: InvoiceStatus
  version: number
  fileName: string
  fileType: string
  lastError: string | null
  /** What the model read, with the line ids given when it was stored, so an edited line can show its original. */
  extraction: Fields | null
  extractionMeta: ExtractionMeta | null
  fields: Fields | null
  supplierId: number | null
  checks: CheckResult[]
  history: HistoryEvent[]
  decidedBy: string | null
  decidedAt: string | null
  decisionReason: string | null
}

export type Meta = {
  mode: 'recorded' | 'live'
  model: string
  samples: string[]
  suppliers: { id: number; name: string }[]
}

export type SaveRequest = z.input<typeof saveSchema>
export type ApproveRequest = z.input<typeof approveSchema>
export type RejectRequest = z.input<typeof rejectSchema>
export type RetryRequest = z.input<typeof retrySchema>

/** "details" of a 422 invalid_request. "field" is a path as in CheckResult; a new line has its index from 0 instead of an id. */
export type InvalidDetails = { problems: { field: string; message: string }[] }
/** "details" of a 422 blocking_checks, reason_required or new_problems: the failed checks to show. */
export type ChecksDetails = { checks: CheckResult[] }
/** "details" of a 409 stale_version, not_in_review or already_read: the invoice as it is now. */
export type ConflictDetails = { version: number; status: InvoiceStatus }

export type ApiError = { error: { code: string; message: string; details?: unknown } }
