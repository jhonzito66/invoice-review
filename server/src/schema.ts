import { z } from 'zod'
import { decimalPattern } from './money.ts'

// The API enforces the shape, but not patterns or lengths: the SDK moves those into descriptions.
// So every answer must also go through extractionSchema.

// jsonb cannot store a NUL or half of a surrogate pair. Without this, such an answer would fail on every save.
const text = (max: number) =>
  z.string().max(max).refine((value) => value.isWellFormed() && !value.includes('\0'), 'Contains invalid characters').nullable()
const name = text(200)
const decimal = z.string().regex(decimalPattern).nullable()
const date = z.iso.date().nullable()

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
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  lines: z.array(lineSchema).max(200),
  subtotal: decimal,
  discount: decimal.describe('Positive: it is subtracted'),
  shipping: decimal,
  tax: decimal,
  total: decimal,
})

/** What a person edits: the same values, with an id that identifies each line in checks and history. */
export const fieldsSchema = extractionSchema.extend({
  lines: z.array(lineSchema.extend({ id: z.uuid() })).max(200)
    .refine((lines) => new Set(lines.map((line) => line.id)).size === lines.length, 'Line ids must be unique'),
})

export type Extraction = z.infer<typeof extractionSchema>
export type Fields = z.infer<typeof fieldsSchema>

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

export type ApiError = { error: { code: string; message: string; details?: unknown } }
