import type { CheckResult, Fields, InvoiceDetail, SaveRequest } from '../../server/src/schema.ts'

// Every value on the form has a path, the same one the checks and the history use: "total" or "lines.<id>.amount".
// It is also the id of its element on the page.

const header = {
  supplierId: 'Supplier in catalogue', supplierName: 'Supplier name on document', supplierTaxId: 'Tax ID on document',
  invoiceNumber: 'Invoice number', currency: 'Currency', issueDate: 'Issue date', dueDate: 'Due date',
}
const totals = { subtotal: 'Subtotal', discount: 'Discount', shipping: 'Shipping', tax: 'Tax', total: 'Total' }
export const labels = { ...header, ...totals }
export const columns = { sku: 'SKU', description: 'Description', quantity: 'Quantity', unitPrice: 'Unit price', amount: 'Amount' }
export type Column = keyof typeof columns

/** The values on the form. An invoice that could not be read has none yet. */
export type Values = { supplierId: number | null; fields: Fields }

const noFields: Fields = {
  supplierName: null, supplierTaxId: null, invoiceNumber: null, issueDate: null, dueDate: null, currency: null, lines: [],
  subtotal: null, discount: null, shipping: null, tax: null, total: null,
}

export const valuesOf = ({ supplierId, fields }: InvoiceDetail): Values => ({ supplierId, fields: fields ?? noFields })

/** Undefined if there is no such line. */
export function valueAt({ supplierId, fields }: Values, path: string): string | null | undefined {
  if (path === 'supplierId') return supplierId === null ? null : String(supplierId)
  const [name, id, column] = path.split('.') as [Exclude<keyof Fields, 'lines'> | 'lines', string, Column]
  return name === 'lines' ? fields.lines.find((line) => line.id === id)?.[column] : fields[name]
}

/** In the order of the form. */
export const pathsOf = ({ fields }: Values) => [
  ...Object.keys(header),
  ...fields.lines.flatMap(({ id }) => Object.keys(columns).map((column) => `lines.${id}.${column}`)),
  ...Object.keys(totals),
]

export const isAmount = (path: string) => path in totals || /\.(unitPrice|amount)$/.test(path)

/** "Total", or "Line 2, amount". */
export function labelOf(path: string, line: number | undefined) {
  if (path === 'lines') return 'Lines'
  const column = columns[path.split('.')[2] as Column]
  if (!column) return labels[path as keyof typeof labels] ?? path
  return `Line ${line}, ${column === 'SKU' ? column : column.toLowerCase()}`
}

export const lineNumber = ({ fields }: Values, path: string) => fields.lines.findIndex(({ id }) => id === path.split('.')[1]) + 1

/** The failed checks, must-fix first, each group in the order of the form. */
export function problemsOf(checks: CheckResult[], values: Values) {
  const paths = pathsOf(values)
  // "lines" stands for the whole table, so it comes after its cells.
  const rank = ({ level, field }: CheckResult) =>
    (level === 'blocking' ? 0 : paths.length) + (field === 'lines' ? paths.indexOf('subtotal') - 0.5 : paths.indexOf(field!))
  return checks.filter(({ passed }) => !passed).sort((a, b) => rank(a) - rank(b))
}

// Corrections. A line that is not saved yet has a temporary id, so that its fields have paths too.

const isNew = ({ id }: { id: string }) => id.startsWith('new-')
let added = 0
export const emptyLine = () => ({ id: `new-${++added}`, sku: null, description: null, quantity: null, unitPrice: null, amount: null })

/** The server gives a new line its id. */
export const toSend = ({ supplierId, fields }: Values): Pick<SaveRequest, 'supplierId' | 'fields'> => ({
  supplierId, fields: { ...fields, lines: fields.lines.map((line) => (isNew(line) ? { ...line, id: undefined } : line)) },
})

export function withValue(values: Values, path: string, value: string | null): Values {
  if (path === 'supplierId') return { ...values, supplierId: value === null ? null : Number(value) }
  const [name, id, column] = path.split('.')
  if (name !== 'lines') return { ...values, fields: { ...values.fields, [name!]: value } }
  const lines = values.fields.lines.map((line) => (line.id === id ? { ...line, [column!]: value } : line))
  return withLines(values, lines)
}
export const withLines = (values: Values, lines: Fields['lines']): Values => ({ ...values, fields: { ...values.fields, lines } })

/** Its problem is from before the edit. "lines" is the whole table. */
export function isEdited(saved: Values, values: Values, path: string) {
  if (path === 'lines') return JSON.stringify(values.fields.lines) !== JSON.stringify(saved.fields.lines)
  const [before, after] = [valueAt(saved, path), valueAt(values, path)]
  return after === undefined ? before !== undefined : after !== (before ?? null) // Undefined: a removed line, or one not saved yet.
}

/** As the history will count them: one for each changed value, and one for each line added or removed. */
export function countChanges(before: Values, after: Values) {
  const missing = (from: Values, other: Values) =>
    from.fields.lines.filter(({ id }) => !other.fields.lines.some((line) => line.id === id)).length
  const changed = pathsOf(after).filter((path) => {
    const old = valueAt(before, path)
    return old !== undefined && old !== valueAt(after, path)
  })
  return changed.length + missing(before, after) + missing(after, before)
}

/** The server has these values, whoever sent them. New lines have another id there, but the same position. */
export function isStored(values: Values, stored: Values) {
  const lines = values.fields.lines.map((line, index) => (isNew(line) ? { ...line, id: stored.fields.lines[index]?.id ?? line.id } : line))
  return countChanges(stored, withLines(values, lines)) === 0
}
