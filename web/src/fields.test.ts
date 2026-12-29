import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CheckResult, Fields } from '../../server/src/schema.ts'
import { countChanges, emptyLine, isEdited, isStored, problemsOf, toSend, type Values, withLines, withValue } from './fields.ts'

const line = (id: string, amount: string | null = '1.00') => ({ id, sku: null, description: null, quantity: '1', unitPrice: '1', amount })
const values = (change: Partial<Fields> = {}): Values => ({
  supplierId: 1,
  fields: {
    supplierName: 'Example', supplierTaxId: null, invoiceNumber: 'E-1', issueDate: '2026-01-01', dueDate: null, currency: 'USD',
    lines: [line('a'), line('b')], subtotal: null, discount: null, shipping: null, tax: null, total: '2.00', ...change,
  },
})

test('problems: must-fix first, then in the order of the form', () => {
  const failed = (level: CheckResult['level'], field: string): CheckResult => ({ check: 'required', level, passed: false, field, message: field })
  const checks = [
    failed('needs_reason', 'total'), failed('blocking', 'subtotal'), failed('needs_reason', 'lines.b.sku'), failed('needs_reason', 'lines.a.amount'),
    failed('blocking', 'lines'), failed('blocking', 'invoiceNumber'), { ...failed('blocking', 'tax'), passed: true },
  ]
  assert.deepEqual(problemsOf(checks, values()).map(({ field }) => field),
    ['invoiceNumber', 'lines', 'subtotal', 'lines.a.amount', 'lines.b.sku', 'total'])
})

test('corrections: counted as the history does, and recognised once they are stored', () => {
  const saved = values()
  assert.equal(countChanges(saved, saved), 0)

  const total = withValue(saved, 'total', '3.00')
  const cell = withValue(total, 'lines.b.amount', null)
  const removed = withLines(cell, cell.fields.lines.slice(1))
  const added = emptyLine()
  const all = withLines(removed, [...removed.fields.lines, added])
  assert.equal(countChanges(saved, all), 4)
  assert.equal(countChanges(saved, withValue(total, 'total', '2.00')), 0)
  assert.equal(countChanges(saved, withValue(saved, 'supplierId', '2')), 1)
  assert.equal(countChanges(saved, withValue(saved, 'lines.b.amount', null)), 1)
  assert.equal(toSend(withValue(saved, 'supplierId', '2')).supplierId, 2)

  assert.deepEqual(['total', 'lines', 'lines.a.amount', 'lines.b.amount', 'lines.b.sku', 'tax'].filter((path) => isEdited(saved, all, path)),
    ['total', 'lines', 'lines.a.amount', 'lines.b.amount'])

  // An empty value of a removed line. A new line was never saved, so its empty values are not edits.
  assert.equal(isEdited(saved, all, 'lines.a.sku'), true)
  assert.equal(isEdited(saved, all, `lines.${added.id}.sku`), false)

  assert.equal(isStored(all, saved), false)
  assert.equal(isStored(all, withLines(all, [all.fields.lines[0]!, { ...added, id: 'from-the-server' }])), true)
  assert.equal(isStored(all, withLines(all, [all.fields.lines[0]!, { ...added, id: 'from-the-server', sku: 'other' }])), false)
  // The new line was not stored: it must not take the place of a saved one.
  assert.equal(isStored(withLines(saved, [...saved.fields.lines, added]), saved), false)
  assert.equal('id' in JSON.parse(JSON.stringify(toSend(all))).fields.lines[1], false)
})
