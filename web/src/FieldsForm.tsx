import { Fragment, type ReactNode, useSyncExternalStore } from 'react'
import type { Currency } from '../../server/src/money.ts'
import type { CheckResult, InvoiceDetail, Meta } from '../../server/src/schema.ts'
import { type Column, columns, isAmount, isEdited, labelOf, labels, type Values, valueAt, valuesOf } from './fields.ts'
import { formatMoney, Icon } from './shared.tsx'

export type Form = {
  /** As saved, with the checks of the last save. */
  invoice: InvoiceDetail
  /** As on screen. */
  values: Values
  suppliers: Meta['suppliers']
  problems: CheckResult[]
  decided: boolean
  /** Values that the server refused, by path. */
  refused: Record<string, string>
  busy: boolean
  /** The total check has just passed: draw its second line. */
  settle: boolean
  unsaved: boolean
  change: (path: string, value: string | null) => void
  addLine: () => void
  removeLine: (id: string) => void
  save: () => void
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
  const { invoice: { extraction, extractionMeta, history }, values } = form
  if (!extraction) return null
  const value = valueAt(values, path)
  if (path === 'supplierId') {
    // Not in the model's answer: the server matched it. The first change in the history tells what it was.
    const first = history.find(({ type, detail }) => type === 'field_changed' && detail.field === path)
    const matched = first ? first.detail.old as string | null : supplierName(form, valueAt(valuesOf(form.invoice), path))
    return matched === supplierName(form, value) ? null : { source: 'System matched', value: matched }
  }
  const read = valueAt({ supplierId: null, fields: extraction }, path)
  return read === undefined || read === value ? null : { source: extractionMeta?.origin === 'hand-written' ? 'Sample response' : 'Model read', value: read }
}

/** Everything the control and its notes need. A new line has one note of its own, so its values have none. */
function look(form: Form, path: string) {
  const { decided, refused, invoice, values } = form
  const value = valueAt(values, path) ?? null
  const problems = decided ? [] : form.problems.filter(({ field }) => field === path)
  const saved = valueAt(valuesOf(invoice), path)
  const edited = isEdited(valuesOf(invoice), values, path)
  const original = originalOf(form, path)
  const level = refused[path] ? 'blocking' : edited ? 'edited' : problems.find((problem) => problem.level === 'blocking')?.level ?? problems[0]?.level
  return { value, problems, refusal: refused[path], edited, original, level, isNoted: original !== null || (edited && saved !== undefined && invoice.extraction !== null) }
}

const currencies: Currency[] = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY']

function optionsOf({ suppliers, invoice }: Form, path: string): [value: string, text: string][] | null {
  if (path === 'supplierId') return suppliers.map(({ id, name }) => [String(id), name])
  if (path !== 'currency') return null
  const read = [...new Set([invoice.extraction?.currency, invoice.fields?.currency])].filter((code) => code && !currencies.includes(code as Currency))
  return [...currencies.map((code): [string, string] => [code, code]), ...read.map((code): [string, string] => [code!, `${code} (not supported)`])]
}

/** An input, or plain text once the invoice is decided. `name` is for a control whose visible label is not enough. */
function Control({ form, path, name }: At & { name?: string }) {
  const { value, problems, refusal, level, isNoted } = look(form, path)
  if (form.decided) {
    const text = path === 'supplierId' ? supplierName(form, value) : value !== null && isAmount(path) ? formatMoney(value, form.values.fields.currency) : value
    return <span id={path} tabIndex={-1} className="value">{text ?? <span className="none">None</span>}</span>
  }
  const isNumber = isAmount(path) || path.endsWith('.quantity')
  const common = {
    id: path,
    className: `value ${level ?? ''}`,
    value: value ?? '',
    'aria-label': name,
    'aria-invalid': level === 'blocking' || level === 'needs_reason' || undefined,
    'aria-describedby': [(refusal || problems.length) && `${path}-problem`, isNoted && `${path}-note`].filter(Boolean).join(' ') || undefined,
    onChange: ({ target }: { target: { value: string } }) => {
      // A pasted number or date often brings spaces.
      const typed = isNumber || path.endsWith('Date') ? target.value.trim() : target.value
      form.change(path, typed || null)
    },
  }
  const options = optionsOf(form, path)
  if (options) {
    return (
      <select {...common}>
        <option value="">Choose</option>
        {options.map(([option, text]) => <option key={option} value={option}>{text}</option>)}
      </select>
    )
  }
  if (path.endsWith('.description')) {
    // It grows with its text, so a long one can be compared. Enter saves, as in the other fields.
    return (
      <textarea
        {...common} rows={1} readOnly={form.busy}
        onKeyDown={(event) => {
          // 229: in Safari, the Enter that ends a composition arrives just after it.
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          form.save()
        }}
      />
    )
  }
  return <input {...common} type="text" autoComplete="off" spellCheck={false} inputMode={isNumber ? 'decimal' : undefined} readOnly={form.busy} />
}

const Message = ({ level, children }: { level: keyof typeof levels; children: ReactNode }) => (
  <p className={level}><Icon name={levels[level].icon} /> <span className="visually-hidden">{levels[level].label}: </span>{children}</p>
)

/** What the server refused, under a field outside the invoice values. */
export const Refusal = ({ id, text }: { id: string; text: string | undefined }) =>
  text && <div id={id} className="problems"><Message level="blocking">{text}</Message></div>

/** Under the control: what is wrong, then what the model had read. `column` starts each text, for the row below a line. */
function Notes({ form, path, column }: At & { column?: string }) {
  const { problems, refusal, edited, original, isNoted } = look(form, path)
  const start = column ? `${column}: ` : ''
  return (
    <>
      {(refusal || problems.length > 0) && (
        <div className="problems">
          <div id={`${path}-problem`}>
            {refusal ? <Message level="blocking">{start}{refusal}</Message> : problems.map((problem) => (edited
              ? <p key={problem.check} className="note">{start}Last check: <ProblemText problem={problem} /></p>
              : <Message key={problem.check} level={problem.level}>{start}<ProblemText problem={problem} /></Message>
            ))}
          </div>
          {form.goNext && problems.length > 0 && !edited && (
            <>{' '}<button type="button" className="text-button" onClick={() => form.goNext!(path)}>Next problem</button></>
          )}
        </div>
      )}
      {isNoted && (
        <p id={`${path}-note`} className="note">
          {start}<strong className="by-person">{edited ? 'Edited.' : 'Corrected.'}</strong>
          {original && ` ${original.source}: ${original.value === null ? 'nothing' : isAmount(path) ? formatMoney(original.value, null) : original.value}`}
        </p>
      )}
    </>
  )
}

const Label = ({ form, path, className = 'label', children }: At & { className?: string; children: ReactNode }) =>
  form.decided ? <span className={className}>{children}</span> : <label className={className} htmlFor={path}>{children}</label>

function Field({ form, path, hint }: { form: Form; path: keyof typeof labels; hint?: string }) {
  return (
    <div className="field">
      <Label form={form} path={path}>{labels[path]}{hint && ` (${hint})`}</Label>
      <Control form={form} path={path} />
      <Notes form={form} path={path} />
    </div>
  )
}

const narrow = matchMedia('(width < 40em)')
const onNarrow = (changed: () => void) => {
  narrow.addEventListener('change', changed)
  return () => narrow.removeEventListener('change', changed)
}

function Lines({ form }: { form: Form }) {
  const { decided, values: { fields: { lines } }, invoice } = form
  const { extraction, extractionMeta } = invoice
  const about = look(form, 'lines')
  const isNarrow = useSyncExternalStore(onNarrow, () => narrow.matches)
  // Stacked, the description comes first. The order here is also the one of the Tab key.
  const names: Column[] = isNarrow ? ['description', 'sku', 'quantity', 'unitPrice', 'amount'] : ['sku', 'description', 'quantity', 'unitPrice', 'amount']
  return (
    <section className="lines">
      <h2>Lines</h2>
      {lines.length > 0 ? (
        <table>
          <caption className="visually-hidden">Invoice lines</caption>
          <thead>
            <tr>
              {names.map((name) => <th key={name} scope="col" className={name}>{name === 'quantity' ? 'Qty' : columns[name]}</th>)}
              {!decided && <th scope="col" className="remove"><span className="visually-hidden">Remove</span></th>}
            </tr>
          </thead>
          {lines.map(({ id }, index) => {
            const path = (column: Column) => `lines.${id}.${column}`
            // One note for the whole line, instead of one for each value.
            const isAdded = extraction ? !extraction.lines.some((line) => line.id === id) : !invoice.fields?.lines.some((line) => line.id === id)
            const noted = names.filter((column) => {
              const { problems, refusal, isNoted } = look(form, path(column))
              return problems.length || refusal || isNoted
            })
            return (
              <tbody key={id}>
                <tr>
                  {names.map((column) => (
                    <td key={column} className={column}>
                      {decided ? <span className="cell-label">{columns[column]}</span>
                        : <label className="cell-label" htmlFor={path(column)}>{columns[column]}</label>}
                      <Control form={form} path={path(column)} name={labelOf(path(column), index + 1)} />
                    </td>
                  ))}
                  {!decided && (
                    <td className="remove">
                      <button type="button" id={path('remove' as Column)} aria-label={`Remove line ${index + 1}`} onClick={() => form.removeLine(id)}>
                        {isNarrow ? `Remove line ${index + 1}` : <Icon name="cross" />}
                      </button>
                    </td>
                  )}
                </tr>
                {(isAdded || noted.length > 0) && (
                  <tr className="line-notes">
                    <td colSpan={names.length}>
                      {isAdded && <p className="note"><strong className="by-person">Added.</strong>{extraction && (extractionMeta?.origin === 'hand-written' ? ' Not in the sample response' : ' Not read by the model')}</p>}
                      {noted.map((column) => <Notes key={column} form={form} path={path(column)} column={columns[column]} />)}
                    </td>
                  </tr>
                )}
              </tbody>
            )
          })}
        </table>
      ) : decided ? <p id="lines" tabIndex={-1} className="note">No lines.</p>
        : <p className="note">No lines yet.{!about.problems.length && !about.refusal && ' An invoice needs at least one line with an amount.'}</p>}
      <Notes form={form} path="lines" />
      {!decided && (
        <button type="button" id="lines" className="button" aria-describedby="lines-problem" onClick={form.addLine}>Add line</button>
      )}
    </section>
  )
}

function Totals({ form }: { form: Form }) {
  const { invoice: { checks }, values: { fields: { currency } }, unsaved, settle } = form
  const closed = !unsaved && checks.some(({ check, passed }) => check === 'total' && passed)
  const signs: Record<string, [sign: string, meaning: string]> = {
    discount: ['− ', 'subtracted'], shipping: ['+ ', 'added'], tax: ['+ ', 'added'],
  }
  return (
    <div className="totals">
      {(['subtotal', 'discount', 'shipping', 'tax', 'total'] as const).map((path) => (
        <Fragment key={path}>
          <Label form={form} path={path} className={path === 'total' ? 'label total' : 'label'}>
            <span aria-hidden="true">{signs[path]?.[0]}</span>{labels[path]}{path === 'total' && currency && `, ${currency}`}
            {signs[path] && <span className="visually-hidden">, {signs[path][1]}</span>}
          </Label>
          <Control form={form} path={path} />
          {path === 'total' && <span aria-hidden="true" className={`rule ${closed ? 'closed' : ''} ${settle ? 'settle' : ''}`} />}
          <div className="notes"><Notes form={form} path={path} /></div>
        </Fragment>
      ))}
    </div>
  )
}

export function FieldsForm({ form }: { form: Form }) {
  const { extraction, extractionMeta } = form.invoice
  return (
    <form
      id="fields" className={form.decided ? 'fields decided' : 'fields'} noValidate autoComplete="off"
      onSubmit={(event) => { event.preventDefault(); form.save() }}
    >
      <section className="header-fields">
        <h2>Invoice</h2>
        {extraction && !form.decided && (
          <p className="note">
            Read from the document{extractionMeta?.origin !== 'hand-written' && ' by the model'}. Compare each value with the original.
          </p>
        )}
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
    </form>
  )
}
