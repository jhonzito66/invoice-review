import type { Extraction } from './schema.ts'

export type Supplier = { id: number; name: string; taxId: string | null; aliases: string[] }
export type Item = { sku: string; description: string }

/**
 * For names, tax IDs and SKUs: no case, spaces or invisible characters. Empty means there is nothing to read.
 * Never compare invoice numbers with it: invoice_number_key does that, and PostgreSQL upper-cases some letters differently.
 * It must remove everything the database removes, or a number that is empty for the database would not count as missing.
 */
export const key = (text: string | null) => (text ?? '').replace(/[\s\p{C}\p{Default_Ignorable_Code_Point}]/gu, '').toUpperCase()

const same = (a: string | null, b: string | null) => key(a) !== '' && key(a) === key(b)

type Document = Pick<Extraction, 'supplierName' | 'supplierTaxId'>

/** The document shows the supplier's tax ID, name or an alias. */
export const agrees = (document: Document, supplier: Supplier) =>
  same(document.supplierTaxId, supplier.taxId) ||
  [supplier.name, ...supplier.aliases].some((name) => same(document.supplierName, name))

/** The only supplier that agrees with the document. With two candidates a person chooses. */
export function matchSupplier(document: Document, suppliers: Supplier[]): Supplier | null {
  const [first, second] = suppliers.filter((supplier) => agrees(document, supplier))
  return first && !second ? first : null
}

export const matchesItem = (line: { sku: string | null; description: string | null }, items: Item[]) =>
  items.some((item) => same(line.sku, item.sku) || same(line.description, item.description))
