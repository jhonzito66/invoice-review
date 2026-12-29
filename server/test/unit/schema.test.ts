import assert from 'node:assert/strict'
import { test } from 'node:test'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { type Extraction, extractionSchema, fieldsSchema } from '../../src/schema.ts'

const line = { sku: 'PW-100', description: 'A4 copy paper', quantity: '5', unitPrice: '8.90', amount: '44.50' }
const invoice: Extraction = {
  supplierName: 'Pebblewick', supplierTaxId: '00-0000001', invoiceNumber: 'PB-1',
  issueDate: '2026-11-03', dueDate: null, currency: 'USD', lines: [line],
  subtotal: '44.50', discount: null, shipping: null, tax: '0.00', total: '44.50',
}
const accepts = (change: object) => extractionSchema.safeParse({ ...invoice, ...change }).success

test('a complete answer is kept exactly as it was given', () => {
  assert.deepEqual(extractionSchema.parse(invoice), invoice)
})

test('every value may be null, and none may be missing', () => {
  for (const key of Object.keys(invoice)) {
    const { [key]: _, ...rest } = invoice as Record<string, unknown>
    assert.ok(!extractionSchema.safeParse(rest).success, `${key} missing`)
    assert.equal(accepts({ [key]: null }), key !== 'lines', `${key} null`)
  }
  for (const key of Object.keys(line)) {
    const { [key]: _, ...rest } = line as Record<string, unknown>
    assert.ok(!accepts({ lines: [rest] }), `line ${key} missing`)
    assert.ok(accepts({ lines: [{ ...line, [key]: null }] }), `line ${key} null`)
  }
  assert.ok(accepts({ lines: [] }))
})

test('unknown keys are refused, also inside a line', () => {
  for (const key of ['status', 'approved', 'supplierId', 'confidence']) {
    assert.ok(!accepts({ [key]: 'approved' }), key)
    assert.ok(!accepts({ lines: [{ ...line, [key]: 'approved' }] }), `line ${key}`)
  }
})

test('amounts are plain decimal strings, never numbers', () => {
  const bad = [44.5, 0, '', ' 1', '1e3', '1,234.56', '1.234,56', '1 234', '$5', '+1', '.5', '5.', '1'.repeat(16), '1.12345678901']
  const good = ['0', '-12.50', '1234.56', '1.005', '9'.repeat(15), '0.1234567890']
  for (const key of ['subtotal', 'discount', 'shipping', 'tax', 'total']) {
    for (const value of bad) assert.ok(!accepts({ [key]: value }), `${key} ${value}`)
    for (const value of good) assert.ok(accepts({ [key]: value }), `${key} ${value}`)
  }
  for (const key of ['quantity', 'unitPrice', 'amount']) {
    for (const value of bad) assert.ok(!accepts({ lines: [{ ...line, [key]: value }] }), `${key} ${value}`)
    for (const value of good) assert.ok(accepts({ lines: [{ ...line, [key]: value }] }), `${key} ${value}`)
  }
})

test('dates must exist and currencies are three capital letters', () => {
  for (const key of ['issueDate', 'dueDate']) {
    assert.ok(accepts({ [key]: '2028-02-29' }) && !accepts({ [key]: '2026-02-29' }), key)
  }
  for (const value of ['2026-02-29', '2026-13-01', '03/11/2026', '2026-1-3', '2026-11-03T00:00:00Z', '']) {
    assert.ok(!accepts({ issueDate: value }), value)
  }
  assert.ok(accepts({ currency: 'BRL' })) // Readable; the currency check explains that it is not supported.
  for (const value of ['usd', 'US', 'EURO', '$', '']) assert.ok(!accepts({ currency: value }), value)
})

test('text and lists have a maximum length', () => {
  assert.ok(accepts({ invoiceNumber: 'x'.repeat(100) }))
  assert.ok(!accepts({ invoiceNumber: 'x'.repeat(101) }))
  assert.ok(!accepts({ supplierName: 'x'.repeat(201) }))
  assert.ok(!accepts({ supplierTaxId: 'x'.repeat(201) }))
  assert.ok(!accepts({ lines: [{ ...line, sku: 'x'.repeat(201) }] }))
  assert.ok(!accepts({ lines: [{ ...line, description: 'x'.repeat(2001) }] }))
  assert.ok(accepts({ lines: Array(200).fill(line) }))
  assert.ok(!accepts({ lines: Array(201).fill(line) }))
})

test('text that PostgreSQL cannot store as jsonb is refused', () => {
  for (const value of ['a\0b', 'a\ud800b']) {
    assert.ok(!accepts({ supplierName: value }))
    assert.ok(!accepts({ lines: [{ ...line, description: value }] }))
  }
  assert.ok(accepts({ supplierName: '<b>Zoë</b> 😀\n' })) // Only text: escaping is the job of the screen.
})

test('edited lines have a unique id, or none if they are new', () => {
  const a = { ...line, id: '3f0c2a54-6a0e-4c43-9a43-0d3f4d1f9b11' }
  const b = { ...line, id: '8d3e1c77-52a5-4b0e-8a55-6f0f4f0a7c22' }
  const acceptsLines = (lines: object[]) => fieldsSchema.safeParse({ ...invoice, lines }).success
  assert.ok(acceptsLines([a, b]))
  assert.ok(!acceptsLines([a, a]))
  assert.ok(acceptsLines([a, line, line]))
  assert.ok(!acceptsLines([{ ...line, id: '1' }]))
  assert.ok(!acceptsLines(Array.from({ length: 201 }, () => ({ ...line, id: crypto.randomUUID() }))))
  assert.ok(!acceptsLines([{ ...a, status: 'approved' }]))
  assert.ok(!accepts({ lines: [a] }), 'the model must not choose line ids')
})

test('the schema sent to the API uses only what structured outputs support', () => {
  const allowed = ['type', 'anyOf', '$ref', '$defs', 'properties', 'required', 'additionalProperties', 'items', 'format', 'description']
  const visit = (schema: Record<string, any>) => {
    for (const key of Object.keys(schema)) assert.ok(allowed.includes(key), key)
    if (schema.type === 'object') {
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.required, Object.keys(schema.properties))
    }
    const children = [...Object.values(schema.properties ?? {}), ...Object.values(schema.$defs ?? {}), ...(schema.anyOf ?? []), ...(schema.items ? [schema.items] : [])]
    for (const child of children) visit(child as Record<string, any>)
  }
  const format = zodOutputFormat(extractionSchema)
  assert.equal(format.type, 'json_schema')
  assert.deepEqual(Object.keys(format.schema.properties as object), Object.keys(invoice))
  visit(format.schema)
})
