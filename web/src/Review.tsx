import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import type { CheckResult, InvoiceDetail, Meta } from '../../server/src/schema.ts'
import { usePolled } from './api.ts'
import { DocumentPane, OpenOriginal } from './DocumentPane.tsx'
import { labelOf, lineNumber, problemsOf, type Values, valuesOf } from './fields.ts'
import { FieldsForm, levels, ProblemText } from './FieldsForm.tsx'
import { failureText, History, originText } from './History.tsx'
import { count, fullTime, Icon, isBeingRead, Notice, Page, Status, statuses, useAnnouncer } from './shared.tsx'

const checkNames: Record<CheckResult['check'], string> = {
  required: 'Required fields', currency: 'Currency and decimals', known_supplier: 'Supplier is in the catalogue',
  supplier_agrees: 'Supplier agrees with the document', line_amounts: 'Quantity x unit price = amount', subtotal: 'Lines add up to the subtotal',
  total: 'Amounts add up to the total', dates: 'Issue and due dates', known_items: 'Lines match catalogue items',
  duplicate_approved: 'Not approved before', duplicate_open: 'No other open copy',
}

/** Shows the field in the middle of the window, away from the sticky bar. Other targets are on screen, or come into view. */
function focusOn(id: string) {
  const element = document.getElementById(id)
  if (!element) return
  element.focus({ preventScroll: true })
  const { top, bottom } = element.getBoundingClientRect()
  if (id !== 'state' || bottom < 0 || top > window.innerHeight) element.scrollIntoView({ block: 'center' })
}

/** The one thing to know about the invoice now. */
function summaryOf(invoice: InvoiceDetail) {
  const { status, decidedBy, decidedAt, checks } = invoice
  if (isBeingRead(invoice)) return statuses[status].label
  if (decidedAt) return `${statuses[status].label} by ${decidedBy}, ${fullTime(decidedAt)}`
  const problems = checks.filter(({ passed }) => !passed).length
  return problems ? `${count(problems, 'problem')} to review` : 'All checks pass'
}

function Bar({ invoice, action }: { invoice: InvoiceDetail; action: ReactNode }) {
  const failed = invoice.checks.filter(({ passed }) => !passed)
  const decided = invoice.decidedAt !== null
  const level = failed.some((check) => check.level === 'blocking') ? 'blocking' : 'needs_reason'
  const [look, icon] = decided ? ['by-person', statuses[invoice.status].icon] as const
    : failed.length ? [level, levels[level].icon] as const : ['passed', 'done'] as const
  return (
    <div className="bar">
      <p id="state" tabIndex={-1} className={look}><Icon name={icon} /> {summaryOf(invoice)}</p>
      {!decided && failed.length > 0 && action}
    </div>
  )
}

function Checks({ invoice, values, problems }: { invoice: InvoiceDetail; values: Values; problems: CheckResult[] }) {
  const passed = invoice.checks.filter((check) => check.passed)
  const decided = invoice.decidedAt !== null
  return (
    <section className="checks">
      <h2 className="visually-hidden">Problems</h2>
      {problems.length > 0 && (
        <ul>
          {problems.map((problem) => (
            <li key={`${problem.check} ${problem.field}`} className={problem.level}>
              <Icon name={levels[problem.level].icon} />
              <div>
                <a href={`#${problem.field}`} onClick={(event) => { event.preventDefault(); focusOn(problem.field!) }}>
                  {labelOf(problem.field!, lineNumber(values, problem.field!))}
                </a>{' '}
                <span className="note">{levels[problem.level].label}</span>
                <p><ProblemText problem={problem} /></p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {passed.length > 0 && (
        <details key={String(decided)} open={decided}>
          <summary>{decided ? 'Checks at the time of the decision' : `${count(passed.length, 'check')} passed`}</summary>
          <ul>{passed.map(({ check }) => <li key={check} className="passed"><Icon name="done" /> <span>{checkNames[check]}</span></li>)}</ul>
        </details>
      )}
    </section>
  )
}

function ReadingFailed({ code }: { code: string | null }) {
  if (code === 'no_stored_response') {
    return (
      <p className="reading-failed">
        <strong>{failureText(code)}</strong> Recorded mode only reads the bundled samples. Type the values from the document, or start the app in live mode.
      </p>
    )
  }
  return <Notice message={`The invoice could not be read. ${failureText(code)} Type the values from the document, or reject it.`} />
}

function Loaded({ invoice, meta, error }: { invoice: InvoiceDetail; meta: Meta; error: ReactNode }) {
  const values = valuesOf(invoice)
  const problems = problemsOf(invoice.checks, values)
  const targets = [...new Set(problems.map(({ field }) => field!))]
  const decided = invoice.decidedAt !== null
  const reading = isBeingRead(invoice)
  const { region, announce } = useAnnouncer()
  const [last, setLast] = useState('')
  const sheet = useRef<HTMLDivElement>(null)

  const goNext = (from: string) => focusOn(targets[(targets.indexOf(from) + 1) % targets.length]!)

  const summary = summaryOf(invoice)
  const known = useRef(summary)
  useEffect(() => {
    if (known.current !== summary) announce(`${invoice.fileName}: ${summary}.`)
    known.current = summary
  }, [summary, invoice.fileName, announce])

  // Polling can take away the element that has the focus. Without this, the focus would go to the start of the page.
  const inside = useRef(false)
  useEffect(() => {
    if (inside.current && document.activeElement === document.body) focusOn('state')
  })

  const supplier = meta.suppliers.find(({ id }) => id === invoice.supplierId)?.name || invoice.fields?.supplierName?.trim()
  const title = reading ? invoice.fileName : [supplier ?? invoice.fileName, invoice.fields?.invoiceNumber].filter(Boolean).join(' ')
  const lead = problems.length && !decided && !reading ? count(problems.length, 'problem') : decided || reading ? statuses[invoice.status].label : summary

  return (
    <Page title={`${lead} - ${title}`} meta={meta} aside={<DocumentPane invoice={invoice} />}>
      <div
        ref={sheet} className="paper"
        onFocus={(event) => { inside.current = true; setLast(event.target.id) }} onBlur={() => { inside.current = false }}
      >
        {!reading && <a className="skip" href="#state" onClick={(event) => { event.preventDefault(); focusOn('state') }}>Skip to problems</a>}
        <div className="masthead">
          <a href="/">All invoices</a>
          <OpenOriginal id={invoice.id} />
          <h1>{!reading && supplier ? supplier : invoice.fileName}</h1>
          <p className="note">
            {!reading && supplier && invoice.fileName}
            {!reading && supplier && invoice.extractionMeta && ' · '}
            {invoice.extractionMeta && originText(invoice.extractionMeta)}
          </p>
          <Status status={invoice.status} />
        </div>
        {error}
        {reading ? (
          <p id="state" tabIndex={-1} className="being-read">This invoice is being read. You can leave this page; it will be in the list.</p>
        ) : (
          <>
            {!invoice.fields && !decided && <ReadingFailed code={invoice.lastError} />}
            <Bar
              invoice={invoice}
              action={(
                <button type="button" className="button" onClick={() => goNext(last)}>
                  {targets.length > 1 && targets.includes(last) ? 'Next problem' : 'Go to problem'}
                </button>
              )}
            />
            <Checks invoice={invoice} values={values} problems={problems} />
            <FieldsForm form={{ invoice, values, suppliers: meta.suppliers, problems, decided, goNext: targets.length > 1 ? goNext : null }} />
            {decided && (
              <section className="decision">
                <h2>Decision</h2>
                <p>{invoice.decisionReason ? `${statuses[invoice.status].label}. Reason: ${invoice.decisionReason}` : 'Approved. No reason was needed.'}</p>
              </section>
            )}
          </>
        )}
        <History events={invoice.history} />
        {region}
      </div>
    </Page>
  )
}

export function Review({ id, meta }: { id: string; meta: Meta | null }) {
  const { data, error, busy, reload } = usePolled<InvoiceDetail>(`/api/invoices/${id}`, isBeingRead)

  const tryAgain = useCallback(() => { if (!busy) reload() }, [busy, reload])
  const unreachable = error && (
    <Notice message={error.message}>
      <button type="button" className="button" aria-disabled={busy} onClick={tryAgain}>{busy ? 'Trying...' : 'Try again'}</button>
    </Notice>
  )

  if (data && meta) return <Loaded invoice={data} meta={meta} error={unreachable} />
  return (
    <Page title="Invoice" meta={meta}>
      <div className={error ? 'inbox' : 'inbox delayed'}>
        <a href="/">All invoices</a>
        <h1>Invoice</h1>
        {!error ? <p>Loading invoice...</p>
          : error.status === 404 ? <Notice message="This invoice does not exist." /> : unreachable}
      </div>
    </Page>
  )
}
