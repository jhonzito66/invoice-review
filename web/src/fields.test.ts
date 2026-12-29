import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CheckResult, Fields } from '../../server/src/schema.ts'
import { problemsOf, type Values } from './fields.ts'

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
