import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkInvoice } from '../../src/checks.ts'
import type { CheckResult, Fields } from '../../src/schema.ts'

const A = '3f0c2a54-6a0e-4c43-9a43-0d3f4d1f9b11'
const B = '8d3e1c77-52a5-4b0e-8a55-6f0f4f0a7c22'
const lineA = { id: A, sku: 'NP-1', description: 'Blue card', quantity: '10', unitPrice: '4.20', amount: '42.00' }
const lineB = { id: B, sku: null, description: 'Red card', quantity: '5', unitPrice: '8.90', amount: '44.50' }
const fields: Fields = {
  supplierName: 'Northlight', supplierTaxId: null, invoiceNumber: 'NP-77',
  issueDate: '2026-11-03', dueDate: '2026-12-03', currency: 'USD', lines: [lineA, lineB],
  subtotal: '86.50', discount: '1.50', shipping: '9.50', tax: '5.50', total: '100.00',
}
const supplier = { id: 1, name: 'Northlight Paper Ltd', taxId: '00-0000011', aliases: ['Northlight'] }
const items = [{ sku: 'NP-1', description: 'Blue card, 50 sheets' }, { sku: 'NP-2', description: 'Red card' }]
const other = { id: 2, name: 'Southmoor Tea Ltd', taxId: 'GB000000022', aliases: ['Southmoor'] }
const input = { fields, supplierId: 1, suppliers: [supplier, other], items, others: [], today: '2026-11-10' }

type Other = Partial<Omit<Parameters<typeof checkInvoice>[0], 'fields'>>
const run = (change: Partial<Fields> = {}, other: Other = {}) =>
  checkInvoice({ ...input, ...other, fields: { ...fields, ...change } })
const passes = (results: CheckResult[], check: string) => results.some((result) => result.check === check && result.passed)

/** The change causes exactly these problems, and nothing else. */
function fails(change: Partial<Fields>, expected: string[][], other?: Other) {
  const results = run(change, other)
  const failed = results.filter((result) => !result.passed)
  assert.deepEqual(failed.map(({ check, field, message }) => [check, field, message]), expected)
  // A check may be absent only while approval is blocked, so a person never approves without seeing it.
  if (new Set(results.map((result) => result.check)).size < 11) assert.ok(failed.some((result) => result.level === 'blocking'))
}

test('a correct invoice passes every check, once each, at the level of the spec', () => {
  assert.deepEqual(run().map(({ check, level }) => [check, level]), [
    ['required', 'blocking'], ['currency', 'blocking'], ['known_supplier', 'blocking'], ['supplier_agrees', 'needs_reason'],
    ['line_amounts', 'needs_reason'], ['subtotal', 'needs_reason'], ['total', 'needs_reason'], ['dates', 'needs_reason'],
    ['known_items', 'needs_reason'], ['duplicate_approved', 'blocking'], ['duplicate_open', 'needs_reason'],
  ])
  assert.ok(run().every((result) => result.passed && result.field === null && result.message === null))
})

test('required: null, empty and invisible values are missing', () => {
  for (const value of [null, '', ' ', '\u00a0', '\u0085', '\u200b']) {
    fails({ supplierName: value }, [['required', 'supplierName', 'Enter the supplier name.']])
    fails({ invoiceNumber: value }, [['required', 'invoiceNumber', 'Enter the invoice number.']])
    fails({ issueDate: value }, [['required', 'issueDate', 'Enter the issue date.']])
    fails({ currency: value }, [['required', 'currency', 'Enter the currency.']])
    fails({ total: value }, [['required', 'total', 'Enter the total.']])
  }
  assert.equal(run({ total: null })[0]!.level, 'blocking')
})

test('required: at least one line has an amount', () => {
  const message = 'Add at least one line with an amount.'
  fails({ lines: [] }, [['required', 'lines', message]])
  fails({ lines: [{ ...lineA, amount: null }] }, [['required', `lines.${A}.amount`, message]])
})

test('currency: only the supported codes', () => {
  fails({ currency: 'BRL' }, [['currency', 'currency', 'BRL is not supported. Use USD, EUR, GBP, CAD, AUD or JPY.']])
  // A missing quantity needs no currency to be seen.
  const checks = run({ currency: 'BRL', lines: [{ ...lineA, quantity: null }] }).filter((result) => !result.passed).map((result) => result.check)
  assert.deepEqual(checks, ['currency', 'line_amounts'])
})

test('currency: amounts have no more decimals than the currency, unless they are zeros', () => {
  for (const name of ['subtotal', 'discount', 'shipping', 'tax', 'total'] as const) {
    fails({ [name]: '1.005' }, [['currency', name, '1.005 has more decimals than USD allows.']])
  }
  fails({ lines: [lineA, { ...lineB, amount: '44.501' }] },
    [['currency', `lines.${B}.amount`, '44.501 has more decimals than USD allows.']])
  fails({ total: '100.0000' }, [])
  // A unit price may be finer than a cent.
  fails({ lines: [{ ...lineA, quantity: '1000', unitPrice: '0.042' }, lineB] }, [])
})

test('known supplier: one must be selected, and checks that need it stay silent', () => {
  fails({}, [['known_supplier', 'supplierId', 'Choose a supplier from the catalogue. If it is not there, reject the invoice.']],
    { supplierId: null, others: [{ id: 'a', status: 'approved' }] })
})

test('supplier agrees: the document shows its name, alias or tax ID', () => {
  fails({ supplierName: 'NORTHLIGHT paper\u00a0ltd' }, [])
  fails({ supplierName: 'Other', supplierTaxId: '00-0000011' }, [])
  fails({ supplierName: 'Other' }, [['supplier_agrees', 'supplierId', 'The document says Other, but you chose Northlight Paper Ltd.']])
  fails({ supplierName: 'Other' }, [['supplier_agrees', 'supplierId', 'The document says Other, but you chose Example Inc.']], { suppliers: [{ ...supplier, name: 'Example Inc.' }] })
  fails({ supplierName: null, supplierTaxId: '99' }, [
    ['required', 'supplierName', 'Enter the supplier name.'],
    ['supplier_agrees', 'supplierId', 'The document says 99, but you chose Northlight Paper Ltd.'],
  ])
})

test('supplier agrees: a name or tax ID that contradicts the choice is shown', () => {
  const says = (value: string, chosen = 'Northlight Paper Ltd') =>
    [['supplier_agrees', 'supplierId', `The document says ${value}, but you chose ${chosen}.`]]
  fails({ supplierTaxId: 'GB000000022' }, says('GB000000022'))
  fails({ supplierTaxId: '99-9999999' }, says('99-9999999'))
  fails({ supplierName: 'Southmoor', supplierTaxId: '00-0000011' }, says('Southmoor'))
  fails({ supplierName: 'Southmoor', supplierTaxId: 'GB000000022' }, says('Southmoor'))
  // The chosen supplier has no tax ID in the catalogue, but the one on the document belongs to another.
  fails({ supplierTaxId: 'GB000000022' }, says('GB000000022'), { suppliers: [{ ...supplier, taxId: null }, other] })
  fails({ supplierTaxId: '99-9999999' }, [], { suppliers: [{ ...supplier, taxId: null }, other] })
})

test('line amounts: one minor unit of rounding is accepted, two are not', () => {
  const totals = { subtotal: null, discount: null, shipping: null, tax: null }
  const withAmount = (amount: string) => ({ ...totals, lines: [{ ...lineA, amount }], total: amount })
  fails(withAmount('42.01'), [])
  fails(withAmount('41.99'), [])
  fails(withAmount('42.02'), [['line_amounts', `lines.${A}.amount`, '10 x 4.20 = 42.00, but the line says 42.02.']])
  fails(withAmount('41.98'), [['line_amounts', `lines.${A}.amount`, '10 x 4.20 = 42.00, but the line says 41.98.']])
  fails({ ...withAmount('43'), currency: 'JPY' }, [])
  fails({ ...withAmount('44'), currency: 'JPY' }, [['line_amounts', `lines.${A}.amount`, '10 x 4.20 = 42, but the line says 44.']])
})

test('line amounts: a line that cannot be verified fails', () => {
  const message = 'Quantity or unit price is missing, so the amount cannot be verified.'
  for (const value of [null, '', 'abc']) {
    fails({ lines: [{ ...lineA, quantity: value }, lineB] }, [['line_amounts', `lines.${A}.quantity`, message]])
    fails({ lines: [lineA, { ...lineB, unitPrice: value }] }, [['line_amounts', `lines.${B}.unitPrice`, message]])
  }
  // The subtotal shows what the missing amount does to the sum.
  fails({ lines: [lineA, { ...lineB, amount: null }] }, [
    ['line_amounts', `lines.${B}.amount`, 'Enter the amount.'],
    ['subtotal', 'subtotal', 'The lines add up to 42.00, but the subtotal is 86.50. Difference: 44.50.'],
  ])
})

test('subtotal: equals the sum of the lines exactly, when there is one', () => {
  fails({ subtotal: '86.51', total: '100.01' },
    [['subtotal', 'subtotal', 'The lines add up to 86.50, but the subtotal is 86.51. Difference: 0.01.']])
  fails({ subtotal: null }, [])
})

test('total: subtotal - discount + shipping + tax, exactly', () => {
  fails({ total: '1100.00' }, [['total', 'total', 'The amounts add up to 100.00, but the total is 1,100.00. Difference: 1,000.00.']])
  fails({ total: '99.99' }, [['total', 'total', 'The amounts add up to 100.00, but the total is 99.99. Difference: 0.01.']])
  fails({ discount: null, shipping: '', tax: null, total: '86.50' }, [])
  fails({ subtotal: null, total: '100.01' }, [['total', 'total', 'The amounts add up to 100.00, but the total is 100.01. Difference: 0.01.']])
})

test('total: a discount is positive, except on a credit note', () => {
  const amounts = { lines: [{ ...lineA, quantity: '1', unitPrice: '1268', amount: '1268' }], subtotal: '1268', shipping: null, tax: '16' }
  fails({ ...amounts, discount: '-68', total: '1352' }, [['total', 'discount', 'Enter the discount as a positive amount.']])
  fails({ ...amounts, discount: '68', total: '1216' }, [])
  fails({
    lines: [{ ...lineA, quantity: '-1', unitPrice: '1268', amount: '-1268' }],
    subtotal: '-1268', discount: '-68', shipping: null, tax: '-16', total: '-1216',
  }, [])
})

test('dates: the issue date is at most 1 day ahead and 5 years old', () => {
  const issued = (issueDate: string) => ({ issueDate, dueDate: null })
  fails(issued('2026-11-11'), [])
  fails(issued('2026-11-12'), [['dates', 'issueDate', 'The issue date is in the future.']])
  fails(issued('2021-11-10'), [])
  fails(issued('2021-11-09'), [['dates', 'issueDate', 'The issue date is more than 5 years ago.']])
})

test('dates: the due date is from the issue date to 1 year after it', () => {
  fails({ dueDate: '2026-11-03' }, [])
  fails({ dueDate: '2026-11-02' }, [['dates', 'dueDate', 'The due date is before the issue date.']])
  fails({ dueDate: '2027-11-03' }, [])
  fails({ dueDate: '2027-11-04' }, [['dates', 'dueDate', 'The due date is more than 1 year after the issue date.']])
})

test('known items: every line is in the catalogue of the supplier', () => {
  const message = 'This line does not match a catalogue item of Northlight Paper Ltd.'
  fails({ lines: [{ ...lineA, sku: 'X' }, lineB] }, [['known_items', `lines.${A}.sku`, message]])
  fails({ lines: [lineA, { ...lineB, description: 'Green card' }] }, [['known_items', `lines.${B}.description`, message]])
})

test('duplicates: approved ones block, open ones need a reason, rejected ones do not count', () => {
  const approved = ['duplicate_approved', 'invoiceNumber', 'Invoice NP-77 from Northlight Paper Ltd is already approved.']
  const open = ['duplicate_open', 'invoiceNumber', 'Another open invoice has the same supplier and number.']
  fails({}, [approved], { others: [{ id: 'a', status: 'approved' }] })
  for (const status of ['queued', 'processing', 'needs_review'] as const) fails({}, [open], { others: [{ id: 'a', status }] })
  fails({}, [approved, open], { others: [{ id: 'a', status: 'needs_review' }, { id: 'b', status: 'approved' }] })
  fails({}, [], { others: [{ id: 'a', status: 'rejected' }] })
  // The first of each kind, for a link.
  const others = [['a', 'rejected'], ['b', 'queued'], ['c', 'approved'], ['d', 'queued']].map(([id, status]) => ({ id: id!, status: status as 'queued' }))
  assert.deepEqual(run({}, { others }).flatMap(({ check, invoiceId }) => (invoiceId ? [[check, invoiceId]] : [])),
    [['duplicate_approved', 'c'], ['duplicate_open', 'b']])
  // Two invoices without a number are not copies of each other.
  fails({ invoiceNumber: ' ' }, [['required', 'invoiceNumber', 'Enter the invoice number.']], { others: [{ id: 'a', status: 'needs_review' }] })
})

test('a check that could not run is absent, never passed', () => {
  for (const currency of [null, 'BRL']) {
    for (const check of ['currency', 'line_amounts', 'subtotal', 'total']) assert.ok(!passes(run({ currency }), check), check)
  }
  for (const check of ['supplier_agrees', 'known_items', 'duplicate_approved', 'duplicate_open']) {
    assert.ok(!passes(run({}, { supplierId: null }), check), check)
  }
  for (const check of ['line_amounts', 'subtotal', 'known_items']) assert.ok(!passes(run({ lines: [] }), check), check)
  assert.ok(!passes(run({ total: null }), 'total'))
  assert.ok(!passes(run({ tax: '5.501' }), 'total'))
  assert.ok(!passes(run({ issueDate: null }), 'dates'))
  assert.ok(!passes(run({ dueDate: 'soon' }), 'dates'))
})

test('a value that is not a decimal or a date never throws and blocks approval', () => {
  for (const value of ['abc', '1,234.56', '1e3', '1\n']) {
    for (const name of ['subtotal', 'discount', 'shipping', 'tax', 'total'] as const) {
      fails({ [name]: value }, [['required', name, `Enter the ${name}.`]])
    }
    fails({ lines: [{ ...lineA, amount: value }, lineB] }, [['required', `lines.${A}.amount`, 'Enter the amount.']])
  }
  fails({ issueDate: 'soon' }, [['required', 'issueDate', 'Enter the issue date.']])
  fails({ dueDate: 'soon' }, [['required', 'dueDate', 'Enter the due date.']])
})
