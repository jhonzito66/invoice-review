import { Fragment, type ReactNode } from 'react'
import type { CheckResult, InvoiceDetail, Meta } from '../../server/src/schema.ts'
import { type Column, columns, isAmount, labels, type Values, valueAt, valuesOf } from './fields.ts'
import { formatMoney, Icon } from './shared.tsx'

export type Form = {
  /** As saved, with the checks of the last save. */
  invoice: InvoiceDetail
  /** As on screen. */
  values: Values
  suppliers: Meta['suppliers']
  problems: CheckResult[]
  decided: boolean
  /** Moves to the problem after this one. Null if there is no other. */
  goNext: ((from: string) => void) | null
}
type At = { form: Form; path: string }

export const levels = { blocking: { label: 'Must fix', icon: 'refused' }, needs_reason: { label: 'Needs a reason', icon: 'attention' } } as const

export const ProblemText = ({ problem: { message, invoiceId, check } }: { problem: CheckResult }) => (
  <>
    {message}
    {invoiceId && <> <a href={`/invoices/${invoiceId}`}>{check === 'duplicate_approved' ? 'Open the approved invoice' : 'Open the other invoice'}</a></>}
  </>
)

const supplierName = ({ suppliers }: Form, id: string | null | undefined) => suppliers.find((one) => String(one.id) === id)?.name ?? null

/** What the value was before a person changed it, or null if it is still that. */
function originalOf(form: Form, path: string): { source: string; value: string | null } | null {
  const { invoice: { extraction, history }, values } = form
  if (!extraction) return null
  const value = valueAt(values, path)
  if (path === 'supplierId') {
    // Not in the model's answer: the server matched it. The first change in the history tells what it was.
    const first = history.find(({ type, detail }) => type === 'field_changed' && detail.field === path)
    const matched = first ? first.detail.old as string | null : supplierName(form, valueAt(valuesOf(form.invoice), path))
    return matched === supplierName(form, value) ? null : { source: 'Matched by software', value: matched }
  }
  const read = valueAt({ supplierId: null, fields: extraction }, path)
  return read === undefined || read === value ? null : { source: 'Model read', value: read }
}

function look(form: Form, path: string) {
  const problems = form.decided ? [] : form.problems.filter(({ field }) => field === path)
  const original = originalOf(form, path)
  return { value: valueAt(form.values, path) ?? null, problems, original }
}

function Control({ form, path }: At) {
  const { value } = look(form, path)
  const text = path === 'supplierId' ? supplierName(form, value) : value !== null && isAmount(path) ? formatMoney(value, form.values.fields.currency) : value
  return <span id={path} tabIndex={-1} className="value">{text ?? <span className="none">None</span>}</span>
}

/** Under the control: what is wrong, then what the model had read. `column` starts each text, for the row below a line. */
function Notes({ form, path, column }: At & { column?: string }) {
  const { problems, original } = look(form, path)
  const start = column ? `${column}: ` : ''
  return (
    <>
      {problems.length > 0 && (
        <div className="problems">
          <div id={`${path}-problem`}>
            {problems.map((problem) => (
              <p key={problem.check} className={problem.level}>
                <Icon name={levels[problem.level].icon} /> <span className="visually-hidden">{levels[problem.level].label}: </span>
                {start}<ProblemText problem={problem} />
              </p>
            ))}
          </div>
          {form.goNext && <button type="button" className="text-button" onClick={() => form.goNext!(path)}>Next problem</button>}
        </div>
      )}
      {original && (
        <p id={`${path}-note`} className="note">
          {start}<strong className="by-person">Corrected.</strong>{' '}
          {original.source}: {original.value === null ? 'nothing' : isAmount(path) ? formatMoney(original.value, null) : original.value}
        </p>
      )}
    </>
  )
}

function Field({ form, path, hint }: { form: Form; path: keyof typeof labels; hint?: string }) {
  return (
    <div className="field">
      <span className="label">{labels[path]}{hint && ` (${hint})`}</span>
      <Control form={form} path={path} />
      <Notes form={form} path={path} />
    </div>
  )
}

function Lines({ form }: { form: Form }) {
  const { fields: { lines } } = form.values
  const { extraction } = form.invoice
  const names = Object.keys(columns) as Column[]
  return (
    <section className="lines">
      <h2>Lines</h2>
      {lines.length > 0 ? (
        <table>
          <caption className="visually-hidden">Invoice lines</caption>
          <thead>
            <tr>
              {names.map((name) => <th key={name} scope="col" className={name}>{name === 'quantity' ? 'Qty' : columns[name]}</th>)}
            </tr>
          </thead>
          {lines.map(({ id }) => {
            const path = (column: Column) => `lines.${id}.${column}`
            const noted = names.filter((column) => {
              const { problems, original } = look(form, path(column))
              return problems.length || original
            })
            const added = extraction && !extraction.lines.some((line) => line.id === id)
            return (
              <tbody key={id}>
                <tr>
                  {names.map((column) => (
                    <td key={column} className={column}>
                      <span className="cell-label">{columns[column]}</span>
                      <Control form={form} path={path(column)} />
                    </td>
                  ))}
                </tr>
                {(added || noted.length > 0) && (
                  <tr className="line-notes">
                    <td colSpan={names.length}>
                      {added && <p className="note"><strong className="by-person">Added.</strong> Not read by the model</p>}
                      {noted.map((column) => <Notes key={column} form={form} path={path(column)} column={columns[column]} />)}
                    </td>
                  </tr>
                )}
              </tbody>
            )
          })}
        </table>
      ) : <p id="lines" tabIndex={-1} className="note">No lines.</p>}
      <Notes form={form} path="lines" />
    </section>
  )
}

function Totals({ form }: { form: Form }) {
  const { invoice: { checks }, values: { fields: { currency } } } = form
  const closed = checks.some(({ check, passed }) => check === 'total' && passed)
  const signs: Record<string, ReactNode> = { discount: '− ', shipping: '+ ', tax: '+ ' }
  return (
    <div className="totals">
      {(['subtotal', 'discount', 'shipping', 'tax', 'total'] as const).map((path) => (
        <Fragment key={path}>
          <span className={path === 'total' ? 'label total' : 'label'}>
            <span aria-hidden="true">{signs[path]}</span>{labels[path]}{path === 'total' && currency && `, ${currency}`}
          </span>
          <Control form={form} path={path} />
          {path === 'total' && <span aria-hidden="true" className={closed ? 'rule closed' : 'rule'} />}
          <div className="notes"><Notes form={form} path={path} /></div>
        </Fragment>
      ))}
    </div>
  )
}

export function FieldsForm({ form }: { form: Form }) {
  return (
    <div className="fields">
      <section className="header-fields">
        <h2>Invoice</h2>
        <Field form={form} path="supplierId" />
        <Field form={form} path="supplierName" />
        <Field form={form} path="supplierTaxId" />
        <Field form={form} path="invoiceNumber" />
        <Field form={form} path="currency" />
        <Field form={form} path="issueDate" hint="YYYY-MM-DD" />
        <Field form={form} path="dueDate" hint="YYYY-MM-DD" />
      </section>
      <Lines form={form} />
      <Totals form={form} />
    </div>
  )
}
