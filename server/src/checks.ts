import { agrees, type Item, key, matchesItem, matchSupplier, type Supplier } from './matching.ts'
import { decimalPattern, formatMinor, isCurrency, multiply, toMinor } from './money.ts'
import type { CheckResult, Fields, InvoiceStatus } from './schema.ts'

type Input = {
  fields: Fields
  supplierId: number | null
  /** The whole catalogue: the document may point to a supplier that was not selected. */
  suppliers: Supplier[]
  /** Of the selected supplier only. */
  items: Item[]
  /** Other invoices with the same supplier_id and invoice_number_key. The database compares them, as its unique index does. */
  others: { id: string; status: InvoiceStatus }[]
  /** YYYY-MM-DD */
  today: string
}

const isMissing = (value: string | null): value is null => key(value) === ''
const isDecimal = (value: string | null): value is string => value !== null && decimalPattern.test(value)
/** "Example Inc." already ends with a full stop. */
const endOfSentence = (name: string) => name.replace(/\.?$/, '.')
const abs = (value: bigint) => (value < 0n ? -value : value)

/** Milliseconds, or NaN if it is not a date. */
function time(date: string | null, years = 0, days = 0) {
  const at = new Date(date ?? NaN)
  return at.setUTCFullYear(at.getUTCFullYear() + years, at.getUTCMonth(), at.getUTCDate() + days)
}

/**
 * One result per problem, or one passed result per check. A check that could not run is absent, never passed. That happens only
 * when a blocking check has failed, so nothing is hidden at approval.
 */
export function checkInvoice({ fields, supplierId, suppliers, items, others, today }: Input): CheckResult[] {
  const supplier = suppliers.find((one) => one.id === supplierId) ?? null
  const results: CheckResult[] = []
  const check = (name: CheckResult['check'], level: CheckResult['level'], run: (fail: (field: string, message: string, invoiceId?: string) => void) => boolean) => {
    const before = results.length
    const complete = run((field, message, invoiceId) =>
      results.push({ check: name, level, passed: false, field, message, ...(invoiceId && { invoiceId }) }))
    if (complete && results.length === before) results.push({ check: name, level, passed: true, field: null, message: null })
  }

  const { lines, subtotal, discount, shipping, tax, total } = fields
  const currency = fields.currency !== null && isCurrency(fields.currency) ? fields.currency : null
  const hasLineAmount = lines.some((line) => !isMissing(line.amount))
  const lineAmounts = lines.map((line) => ({ field: `lines.${line.id}.amount`, label: 'amount', value: line.amount }))
  const totals = Object.entries({ subtotal, discount, shipping, tax, total }).map(([name, value]) => ({ field: name, label: name, value }))
  const amounts = [...lineAmounts, ...totals]

  /** Minor units; a missing amount counts as zero. Null if the amount is unusable, which a blocking check reports. */
  const minor = (value: string | null) =>
    isMissing(value) ? 0n : currency && isDecimal(value) ? toMinor(value, currency) : null
  const sum = (values: (bigint | null)[]) =>
    values.reduce((result, value) => (result === null || value === null ? null : result + value), 0n)
  const lineSum = hasLineAmount ? sum(lines.map((line) => minor(line.amount))) : null

  // A value that is there but cannot be read counts as missing, even in an optional field.
  check('required', 'blocking', (fail) => {
    if (isMissing(fields.supplierName)) fail('supplierName', 'Enter the supplier name.')
    if (isMissing(fields.invoiceNumber)) fail('invoiceNumber', 'Enter the invoice number.')
    if (Number.isNaN(time(fields.issueDate))) fail('issueDate', 'Enter the issue date.')
    if (!isMissing(fields.dueDate) && Number.isNaN(time(fields.dueDate))) fail('dueDate', 'Enter the due date.')
    if (isMissing(fields.currency)) fail('currency', 'Enter the currency.')
    if (!hasLineAmount) fail(lineAmounts[0]?.field ?? 'lines', 'Add at least one line with an amount.')
    for (const { field, label, value } of amounts) {
      if (isMissing(value) ? field === 'total' : !isDecimal(value)) fail(field, `Enter the ${label}.`)
    }
    return true
  })

  check('currency', 'blocking', (fail) => {
    if (isMissing(fields.currency)) return false
    if (!currency) {
      fail('currency', `${fields.currency} is not supported. Use USD, EUR, GBP, CAD, AUD or JPY.`)
      return false
    }
    // Not quantity or unit price: a price per unit may be finer than a cent.
    for (const { field, value } of amounts) {
      if (isDecimal(value) && toMinor(value, currency) === null) fail(field, `${value} has more decimals than ${currency} allows.`)
    }
    return true
  })

  check('known_supplier', 'blocking', (fail) => {
    if (!supplier) fail('supplierId', 'Choose a supplier from the catalogue. If it is not there, reject the invoice.')
    return true
  })

  check('supplier_agrees', 'needs_reason', (fail) => {
    const { supplierName: name, supplierTaxId: taxId } = fields
    if (!supplier || (isMissing(name) && isMissing(taxId))) return false
    const taxIdDiffers = !isMissing(taxId) && key(taxId) !== key(supplier.taxId)
    if ((taxIdDiffers && !isMissing(supplier.taxId)) || matchSupplier(fields, suppliers) !== supplier) {
      // Show the value that contradicts the choice, not the one that agrees with it.
      const nameAgrees = agrees({ supplierName: name, supplierTaxId: null }, supplier)
      const shown = isMissing(name) || (nameAgrees && taxIdDiffers) ? taxId : name
      fail('supplierId', `The document says ${shown}, but you chose ${endOfSentence(supplier.name)}`)
    }
    return true
  })

  check('line_amounts', 'needs_reason', (fail) => {
    if (!hasLineAmount) return false
    let complete = true
    for (const { id, quantity, unitPrice, amount } of lines) {
      const value = minor(amount)
      if (!isDecimal(quantity) || !isDecimal(unitPrice)) {
        fail(`lines.${id}.${isDecimal(quantity) ? 'unitPrice' : 'quantity'}`, 'Quantity or unit price is missing, so the amount cannot be verified.')
      } else if (isMissing(amount)) {
        fail(`lines.${id}.amount`, 'Enter the amount.')
      } else if (!currency || value === null) {
        complete = false
      } else {
        const expected = multiply(quantity, unitPrice, currency)
        if (abs(expected - value) > 1n) {
          fail(`lines.${id}.amount`, `${quantity} x ${unitPrice} = ${formatMinor(expected, currency)}, but the line says ${formatMinor(value, currency)}.`)
        }
      }
    }
    return complete
  })

  check('subtotal', 'needs_reason', (fail) => {
    if (isMissing(subtotal)) return true
    const value = minor(subtotal)
    if (!currency || lineSum === null || value === null) return false
    if (lineSum !== value) {
      fail('subtotal', `The lines add up to ${formatMinor(lineSum, currency)}, but the subtotal is ${formatMinor(value, currency)}. Difference: ${formatMinor(abs(lineSum - value), currency)}.`)
    }
    return true
  })

  check('total', 'needs_reason', (fail) => {
    const value = minor(total)
    const less = minor(discount)
    const expected = sum([isMissing(subtotal) ? lineSum : minor(subtotal), less && -less, minor(shipping), minor(tax)])
    if (!currency || isMissing(total) || value === null || expected === null) return false
    if (less !== null && less < 0n && value > 0n) {
      // The sum would add this discount, so comparing it would only mislead.
      fail('discount', 'Enter the discount as a positive amount.')
    } else if (expected !== value) {
      fail('total', `The amounts add up to ${formatMinor(expected, currency)}, but the total is ${formatMinor(value, currency)}. Difference: ${formatMinor(abs(expected - value), currency)}.`)
    }
    return true
  })

  check('dates', 'needs_reason', (fail) => {
    const issued = time(fields.issueDate)
    const due = time(fields.dueDate)
    if (Number.isNaN(issued) || (!isMissing(fields.dueDate) && Number.isNaN(due))) return false
    if (issued > time(today, 0, 1)) fail('issueDate', 'The issue date is in the future.')
    if (issued < time(today, -5)) fail('issueDate', 'The issue date is more than 5 years ago.')
    // Without a due date, both comparisons with NaN are false.
    if (due < issued) fail('dueDate', 'The due date is before the issue date.')
    if (due > time(fields.issueDate, 1)) fail('dueDate', 'The due date is more than 1 year after the issue date.')
    return true
  })

  check('known_items', 'needs_reason', (fail) => {
    if (!supplier || !lines.length) return false
    for (const line of lines) {
      if (!matchesItem(line, items)) {
        fail(`lines.${line.id}.${isMissing(line.sku) ? 'description' : 'sku'}`, `This line does not match a catalogue item of ${endOfSentence(supplier.name)}`)
      }
    }
    return true
  })

  const comparable = supplier !== null && !isMissing(fields.invoiceNumber)
  check('duplicate_approved', 'blocking', (fail) => {
    const approved = others.find((other) => other.status === 'approved')
    if (comparable && approved) {
      fail('invoiceNumber', `Invoice ${fields.invoiceNumber} from ${supplier.name} is already approved.`, approved.id)
    }
    return comparable
  })

  check('duplicate_open', 'needs_reason', (fail) => {
    const open = others.find((other) => other.status !== 'approved' && other.status !== 'rejected')
    if (comparable && open) {
      fail('invoiceNumber', 'Another open invoice has the same supplier and number.', open.id)
    }
    return comparable
  })

  return results
}
