import { type ReactNode, useEffect, useRef, useState } from 'react'
import type {
  ApproveRequest, ChecksDetails, CheckResult, InvalidDetails, InvoiceDetail, Meta, RejectRequest, RetryRequest, SaveRequest,
} from '../../server/src/schema.ts'
import { request, type RequestError, usePolled } from './api.ts'
import { DocumentPane, OpenOriginal } from './DocumentPane.tsx'
import {
  countChanges, emptyLine, isEdited, isStored, labelOf, lineNumber, pathsOf, problemsOf, toSend, type Values, valuesOf, withLines, withValue,
} from './fields.ts'
import { FieldsForm, levels, ProblemText, Refusal } from './FieldsForm.tsx'
import { failureText, History, originText } from './History.tsx'
import { count, fullTime, Icon, isBeingRead, NotFound, Notice, Page, Status, statuses, useAnnouncer } from './shared.tsx'

const checkNames: Record<CheckResult['check'], string> = {
  required: 'Required fields', currency: 'Currency and decimals', known_supplier: 'Supplier is in the catalogue',
  supplier_agrees: 'Supplier agrees with the document', line_amounts: 'Quantity x unit price = amount', subtotal: 'Lines add up to the subtotal',
  total: 'Amounts add up to the total', dates: 'Issue and due dates', known_items: 'Lines match catalogue items',
  duplicate_approved: 'Not approved before', duplicate_open: 'No other open copy',
}

/** Shows it in the middle of the window, away from the sticky bar. The bar itself ("state") is nearly always on screen. */
function focusOn(id: string) {
  // The field may be in a line that was removed but not saved. "lines" is the button that adds one.
  const element = document.getElementById(id) ?? document.getElementById('lines')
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

/** How the summary looks when nothing is unsaved. */
function lookOf({ status, decidedAt, checks }: InvoiceDetail) {
  if (decidedAt) return { className: 'by-person', icon: statuses[status].icon }
  const failed = checks.filter(({ passed }) => !passed)
  if (!failed.length) return { className: 'passed', icon: 'done' } as const
  const level = failed.some((check) => check.level === 'blocking') ? 'blocking' : 'needs_reason'
  return { className: level, icon: levels[level].icon }
}

/** Somebody who decides on what is on screen would decide on something else. A decision or a new read is shown at once instead. */
function differs(shown: InvoiceDetail, latest: InvoiceDetail) {
  const failed = ({ checks }: InvoiceDetail) => JSON.stringify(checks.filter(({ passed }) => !passed))
  return shown.status === 'needs_review' && latest.status === 'needs_review' && (shown.version !== latest.version || failed(shown) !== failed(latest))
}

type ChecksProps = { invoice: InvoiceDetail; values: Values; problems: CheckResult[] }

function Problems({ invoice, values, problems }: ChecksProps) {
  return (
    <ul>
      {problems.map((problem) => {
        const path = problem.field!
        const past = invoice.decidedAt ? 'Failed' : isEdited(valuesOf(invoice), values, path) ? 'Edited, not checked yet' : null
        return (
          <li key={`${problem.check} ${path}`} className={past ? 'past' : problem.level}>
            <Icon name={levels[problem.level].icon} />
            <div>
              <a href={`#${path}`} onClick={(event) => { event.preventDefault(); focusOn(path) }}>
                {labelOf(path, lineNumber(values, path) || lineNumber(valuesOf(invoice), path))}
              </a>{' '}
              <span className="note">{past ?? levels[problem.level].label}</span>
              <p><ProblemText problem={problem} /></p>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** The same check can find another copy of the invoice. */
const isSame = (a: CheckResult, b: CheckResult) => a.check === b.check && a.invoiceId === b.invoiceId

function Checks({ problems, ...rest }: ChecksProps) {
  const passed = rest.invoice.checks.filter((check) => check.passed)
  const decided = rest.invoice.decidedAt !== null
  const more = problems.slice(3)
  return (
    <section className="checks">
      <h2 className="visually-hidden">Checks</h2>
      {!decided && problems.length > 0 && <Problems {...rest} problems={problems.slice(0, 3)} />}
      {!decided && more.length > 0 && (
        <details>
          <summary>{count(more.length, 'more problem')}</summary>
          <Problems {...rest} problems={more} />
        </details>
      )}
      {(decided || passed.length > 0) && (
        <details key={String(decided)} open={decided}>
          <summary>{decided ? 'Checks at the time of the decision' : `${count(passed.length, 'check')} passed`}</summary>
          {decided && problems.length > 0 && <Problems {...rest} problems={problems} />}
          <ul className="passed-checks">
            {passed.map(({ check }) => <li key={check} className="passed"><Icon name="done" /> <span>{checkNames[check]}</span></li>)}
          </ul>
        </details>
      )}
    </section>
  )
}

function ReadingFailed({ code, live, children }: { code: string | null; live: boolean; children: ReactNode }) {
  if (code === 'no_stored_response' && !live) {
    return (
      <p className="reading-failed">
        <strong>{failureText(code)}</strong> Recorded mode only reads the bundled samples. Type the values from the document, or start the app in live mode.
      </p>
    )
  }
  return <Notice message={`The invoice could not be read. ${failureText(code)} Type the values from the document, or reject it.`}>{children}</Notice>
}

type Body = { save: SaveRequest; approve: ApproveRequest; reject: RejectRequest; retry: RetryRequest }
type Action = keyof Body
type Trouble = { message: string; retry?: Action; approvedId?: string }

const outcomes = { approve: 'approved', reject: 'rejected' } as const
const notDone = { save: 'Your changes were not saved.', approve: 'The invoice was not approved.', reject: 'The invoice was not rejected.', retry: 'The new read was not started.' }
/** Without an answer, the server may have done it, or may still do it. */
const maybeDone = {
  save: 'Your changes may not be saved.', approve: 'The approval may not be saved.',
  reject: 'The rejection may not be saved.', retry: 'The new read may not have started.',
}

/** The name is a label, not a login, so this browser may remember it. Without storage it is typed each time. */
function useReviewer() {
  const [reviewer, setReviewer] = useState(() => {
    try { return localStorage.getItem('reviewer') ?? '' } catch { return '' }
  })
  useEffect(() => {
    try { localStorage.setItem('reviewer', reviewer) } catch { /* Storage is blocked. */ }
  }, [reviewer])
  return [reviewer, setReviewer] as const
}

type Polled = ReturnType<typeof usePolled<InvoiceDetail>>

function Loaded({ latest, meta, polled: { error, busy: polling, reload, replace } }: { latest: InvoiceDetail; meta: Meta; polled: Polled }) {
  // What is on screen. A save or a decision sends its version. Newer data never replaces it unseen, or a person could
  // overwrite what somebody else saved, or approve values they did not read.
  const [invoice, setInvoice] = useState(latest)
  const [draft, setDraft] = useState<Values | null>(null)
  const [reviewer, setReviewer] = useReviewer()
  const [reason, setReason] = useState('')
  const [refused, setRefused] = useState<Record<string, string>>({})
  const [trouble, setTrouble] = useState<Trouble | null>(null)
  const [busy, setBusy] = useState<Action | null>(null)
  const [asked, setAsked] = useState(false)
  const [settle, setSettle] = useState(false)
  const [last, setLast] = useState('')
  const { region, announce } = useAnnouncer()

  /** Somebody else decided, so the typed reason has no place any more. After this person's own decision it is the stored one. */
  const unsavedReason = ({ decidedAt, decisionReason }: InvoiceDetail) =>
    (decidedAt && reason.trim() && decisionReason !== reason.trim() ? ` Your reason was not saved: ${reason.trim()}` : '')
  const lostReason = () => (unsavedReason(latest) ? { message: `${latest.decidedBy} already ${latest.status} this invoice.${unsavedReason(latest)}` } : null)

  // Typed back to what it was, or already stored: a save can arrive although its answer was lost.
  const stored = draft !== null && isStored(draft, valuesOf(latest))
  if (draft && (stored || !countChanges(valuesOf(invoice), draft))) {
    setDraft(null)
    setTrouble(null)
    setRefused({})
  }
  if (stored || (!draft && invoice !== latest && !differs(invoice, latest))) {
    setInvoice(latest)
    if (invoice.status !== latest.status) setTrouble(lostReason())
  }

  const values = draft ?? valuesOf(invoice)
  const changes = draft ? count(countChanges(valuesOf(invoice), values), 'unsaved change') : null
  const stale = draft ? latest.version !== invoice.version && busy !== 'save' : differs(invoice, latest)
  const problems = problemsOf(invoice.checks, values)
  const targets = [...new Set(problems.map(({ field }) => field!))]
  const mustFix = problems.filter(({ level }) => level === 'blocking').length
  const decided = invoice.decidedAt !== null
  const reading = isBeingRead(invoice)
  const summary = summaryOf(invoice)
  const look = lookOf(invoice)

  // Focus moves after the screen has changed. Moving it is its own announcement, so the live region stays silent then.
  const goal = useRef<string | null>(null)
  const inside = useRef(false)
  useEffect(() => {
    const target = goal.current
    goal.current = null
    if (target) focusOn(target)
    // Polling can take away the element that has the focus. Without this, the focus would go to the start of the page.
    else if (inside.current && document.activeElement === document.body) focusOn('state')
  })

  const known = useRef(summary)
  useEffect(() => {
    if (known.current !== summary && document.activeElement?.id !== 'state') announce(`${invoice.fileName}: ${summary}.`)
    known.current = summary
  }, [summary, invoice.fileName, announce])
  useEffect(() => { if (error) announce(error.message) }, [error, announce])
  useEffect(() => { if (trouble && document.activeElement?.id !== 'notice') announce(trouble.message) }, [trouble, announce])
  useEffect(() => { if (stale && document.activeElement?.id !== 'notice') announce('This invoice changed since you opened it.') }, [stale, announce])

  const unsaved = draft !== null
  const typed = unsaved || (!decided && reason.trim() !== '')
  useEffect(() => {
    if (!typed) return
    const ask = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [typed])

  /** `path` is what changes. */
  function edit(next: Values, path: string, focus?: string) {
    if (busy) return // What is being sent must stay what is on screen.
    if (!draft) announce('1 unsaved change. Checks are from the last save.')
    goal.current = focus ?? null
    setDraft(next)
    setAsked(false)
    setSettle(false)
    setTrouble((old) => (old?.retry === 'save' ? old : null)) // Still not saved. Any other trouble was about something else.
    accept(path)
  }

  const change = (path: string, value: string | null) => edit(withValue(values, path, value), path)
  /** It was refused as it was. Now it is something else. */
  const accept = (path: string) => setRefused((old) => Object.fromEntries(Object.entries(old).filter(([other]) => other !== path)))

  function addLine() {
    const line = emptyLine()
    edit(withLines(values, [...values.fields.lines, line]), 'lines', `lines.${line.id}.sku`)
  }

  function removeLine(id: string) {
    const { lines } = values.fields
    const index = lines.findIndex((line) => line.id === id)
    const neighbour = lines[index + 1] ?? lines[index - 1]
    edit(withLines(values, lines.filter((line) => line.id !== id)), 'lines', neighbour ? `lines.${neighbour.id}.remove` : 'lines')
  }

  function showLatest() {
    if (busy) return
    const lost = lostReason()
    goal.current = lost ? 'notice' : 'state'
    setInvoice(latest)
    setDraft(null)
    setAsked(false)
    setTrouble(lost)
    setRefused({})
  }

  async function send<A extends Action>(action: A, body: Body[A]) {
    if (busy) return
    setBusy(action)
    const url = `/api/invoices/${invoice.id}`
    try {
      const done = await request<InvoiceDetail>(`${url}/${action === 'save' ? 'fields' : action}`, {
        method: action === 'save' ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      })
      const closes = ({ checks }: InvoiceDetail) => checks.some(({ check, passed }) => check === 'total' && passed)
      setSettle(!closes(invoice) && closes(done))
      succeed(done)
    } catch (failure) {
      const { code, details } = failure as RequestError
      if (code === 'invalid_request') refuse(action, (details as InvalidDetails).problems)
      // It may have worked although the answer was lost, and after a conflict the invoice is not what it was.
      else explain(action, failure as RequestError, await request<InvoiceDetail>(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null))
    }
    setBusy(null)
  }

  function succeed(done: InvoiceDetail) {
    replace(done)
    setInvoice(done)
    setDraft(null)
    setTrouble(null)
    setRefused({})
    goal.current = 'state'
  }

  /** The values themselves. The messages go to their inputs; what has no input goes in the notice. */
  function refuse(action: Action, list: InvalidDetails['problems']) {
    const inputs = ['reviewer', ...pathsOf(values), 'reason']
    // A new line has no id for the server, only its position.
    const found = list.map(({ field, message }) => ({
      message, field: field.replace(/^lines\.(\d+)(?=\.|$)/, (path, index: string) => (values.fields.lines[Number(index)] ? `lines.${values.fields.lines[Number(index)]!.id}` : path)),
    }))
    const others = found.filter(({ field }) => !inputs.includes(field))
    setRefused(Object.fromEntries(found.map(({ field, message }) => [field, message])))
    setTrouble(others.length ? { message: `${notDone[action]} ${[...new Set(others.map(({ message }) => message))].join(' ')}` } : null)
    goal.current = others.length ? 'notice' : inputs.find((path) => found.some(({ field }) => field === path))!
  }

  /** `now` is the invoice after the failure, or null if the server does not answer. */
  function explain(action: Action, { status, code, message, details }: RequestError, now: InvoiceDetail | null) {
    setRefused({})
    setTrouble(null)
    goal.current = 'notice'
    if (now) replace(now)
    // Somebody may also have changed it after this answer. Then only the notice about a changed invoice is true.
    const moved = now !== null && now.version !== invoice.version

    if (!moved && (code === 'blocking_checks' || code === 'reason_required' || code === 'new_problems')) {
      const { checks } = details as ChecksDetails
      const shown = now ?? { ...invoice, checks: [...checks, ...invoice.checks.filter(({ passed }) => passed)] }
      if (!now) replace(shown)
      setInvoice(shown)
      if (code === 'new_problems') return setTrouble({ message })
      if (code === 'reason_required' && checks.some((check) => !problems.some((problem) => isSame(problem, check)))) {
        return setTrouble({ message: 'The problems of this invoice changed. Read them, then decide again.' })
      }
      if (code === 'reason_required') setRefused({ reason: message })
      goal.current = code === 'reason_required' ? 'reason' : problemsOf(shown.checks, valuesOf(shown))[0]?.field ?? 'state'
      return
    }
    if (!moved && code === 'already_approved') {
      if (now) setInvoice(now)
      return setTrouble({ message, approvedId: (details as { id: string }).id })
    }
    if (!now) {
      const kept = action === 'save' ? 'They are still on screen. ' : ''
      return setTrouble({ message: `${maybeDone[action]} The server is not responding. ${kept}Check that the app is running, then try again.`, retry: action })
    }
    const failed = status === 0 ? `${maybeDone[action]} The server is not responding.` : `${notDone[action]} ${message.replace(/ Try again\.$/, '')}`

    if (action === 'save') {
      if (isStored(values, valuesOf(now))) goal.current = 'state' // Saved after all. The draft ends by itself.
      else if (!moved) setTrouble({ message: `${failed} ${status === 0 ? 'They' : 'Your changes'} are still on screen.`, retry: 'save' })
      return // With another version, the notice about a changed invoice shows.
    }
    if (!differs(invoice, now)) setInvoice(now)
    if (now.decidedAt) {
      const mine = action !== 'retry' && now.status === outcomes[action] && now.decidedBy === reviewer.trim() && (now.decisionReason ?? '') === reason.trim()
      if (mine) goal.current = 'state'
      else setTrouble({ message: `${notDone[action]} ${now.decidedBy} already ${now.status} it.${unsavedReason(now)}` })
    } else if (action === 'retry' && isBeingRead(now)) goal.current = 'state'
    else if (isBeingRead(now)) setTrouble({ message: 'This invoice changed since you opened it.' })
    else if (!differs(invoice, now)) setTrouble({ message: failed, retry: action })
  }

  const actions: Record<Action, () => void> = {
    save: () => {
      if (stale) focusOn('notice')
      else if (draft) void send('save', { version: invoice.version, reviewer, ...toSend(values) })
      else if (trouble?.retry === 'save') setTrouble(null) // It was saved after all: its answer was lost, not the save.
    },
    approve: () => {
      const seen = problems.map(({ check, invoiceId }) => ({ check, invoiceId }))
      if (draft) announce(undecidable)
      else if (stale) focusOn('notice')
      else if (mustFix) focusOn(targets[0]!)
      else void send('approve', { version: invoice.version, reviewer, reason, seen })
    },
    reject: () => {
      if (draft) announce(undecidable)
      else if (stale) focusOn('notice')
      else void send('reject', { version: invoice.version, reviewer, reason })
    },
    retry: () => {
      if (draft) announce('Discard your changes to read it again.')
      else if (stale) focusOn('notice')
      else void send('retry', { version: invoice.version, reviewer })
    },
  }
  const undecidable = 'Save or discard your changes before deciding.'
  const wait = unsaved ? undecidable : stale ? 'Show the current values before deciding.' : null
  const unapprovable = wait ?? (mustFix ? `${count(mustFix, 'problem')} must be fixed before approval.` : null)
  const goNext = (from: string) => focusOn(targets[(targets.indexOf(from) + 1) % targets.length]!)

  function notice() {
    if (stale && !draft) {
      return (
        <Notice message="This invoice changed since you opened it. Read the current values, then decide again.">
          <button type="button" className="button" onClick={showLatest}>Show the current values</button>
        </Notice>
      )
    }
    if (stale) {
      return (
        <Notice message={`This invoice changed since you opened it.${latest.decidedAt ? ` ${summaryOf(latest)}.` : ''} Your values are still on screen but not saved.`}>
          <div className="buttons">
            <a href={`/invoices/${invoice.id}`} target="_blank" rel="noreferrer">Open the latest version in a new tab</a>
            <button type="button" className="button" onClick={showLatest}>Discard mine and reload</button>
          </div>
        </Notice>
      )
    }
    if (trouble) {
      const { message, retry, approvedId } = trouble
      return (
        <Notice message={message}>
          {approvedId && <a href={`/invoices/${approvedId}`}>Open the approved invoice</a>}
          {retry && <button type="button" className="button" aria-disabled={busy !== null} onClick={actions[retry]}>{busy ? 'Trying...' : 'Try again'}</button>}
        </Notice>
      )
    }
    return error && <Unreachable message={error.message} busy={polling} reload={reload} />
  }

  function bar() {
    if (asked && draft) {
      return (
        <>
          <p id="state" tabIndex={-1}>Discard {count(countChanges(valuesOf(invoice), draft), 'change')}? This cannot be undone.</p>
          {/* Keys: reusing a button of the other state would submit the form with the same click. */}
          <div key="asked" className="buttons">
            <button type="button" id="keep" className="button" onClick={() => { goal.current = 'discard'; setAsked(false) }}>Keep editing</button>
            <button type="button" className="button" aria-disabled={busy !== null} onClick={({ detail }) => { if (detail <= 1) showLatest() }}>Discard changes</button>
          </div>
        </>
      )
    }
    if (draft) {
      return (
        <>
          <p id="state" tabIndex={-1} className="by-person">
            {stale ? 'This invoice changed. See the message above.' : <>{changes} <span className="note">Checks are from the last save.</span></>}
          </p>
          <div key="unsaved" className="buttons">
            <button type="submit" form="fields" className="button primary" aria-disabled={busy !== null || stale} aria-describedby={stale ? 'notice' : undefined}>
              {busy === 'save' ? 'Saving...' : 'Save and check'}
            </button>
            <button type="button" id="discard" className="button" aria-disabled={busy !== null} onClick={() => { if (!busy) { goal.current = 'keep'; setAsked(true) } }}>
              Discard
            </button>
          </div>
        </>
      )
    }
    return (
      <>
        <p id="state" tabIndex={-1} className={look.className}><Icon name={look.icon} /> {summary}</p>
        {decided ? <div className="buttons"><a className="text-button" href="/">All invoices</a></div> : (
          <div key="saved" className="buttons">
            {targets.length > 0 && (
              <button type="button" className="button" onClick={() => goNext(last)}>
                {targets.length > 1 && targets.includes(last) ? 'Next problem' : 'Go to problem'}
              </button>
            )}
            <button type="button" className={targets.length ? 'text-button' : 'button'} onClick={() => focusOn('decision')}>Go to decision</button>
          </div>
        )}
      </>
    )
  }

  const supplier = meta.suppliers.find(({ id }) => id === invoice.supplierId)?.name || invoice.fields?.supplierName?.trim()
  const title = reading ? invoice.fileName : [supplier || invoice.fileName, invoice.fields?.invoiceNumber].filter(Boolean).join(' ')
  const lead = changes ?? (decided || reading ? statuses[invoice.status].label : problems.length ? count(problems.length, 'problem') : summary)
  const current = notice()

  return (
    <Page title={`${lead} - ${title}`} meta={meta} aside={<DocumentPane invoice={latest} />}>
      <div
        className="paper" onBlur={() => { inside.current = false }}
        onFocus={({ target }) => {
          inside.current = true
          if (targets.includes(target.id)) setLast(target.id)
        }}
      >
        {!reading && <a className="skip" href="#state" onClick={(event) => { event.preventDefault(); focusOn('state') }}>Skip to problems</a>}
        <div className="masthead">
          <a href="/">All invoices</a>
          {reading && <OpenOriginal id={invoice.id} />}
          <h1>{!reading && supplier ? supplier : invoice.fileName}</h1>
          <p className="note">
            {[
              !reading && invoice.fields?.invoiceNumber, !reading && supplier && invoice.fileName,
              invoice.extractionMeta && originText(invoice.extractionMeta),
            ].filter(Boolean).join(' · ')}
          </p>
          <Status status={invoice.status} />
        </div>
        {!reading && !decided && (
          <div className="field reviewer">
            <label className="label" htmlFor="reviewer">Your name</label>
            <input
              id="reviewer" type="text" form="fields" autoComplete="name" className={refused.reviewer ? 'value blocking' : 'value'} value={reviewer}
              aria-invalid={refused.reviewer ? true : undefined} aria-describedby="reviewer-problem reviewer-hint"
              onChange={(event) => { setReviewer(event.target.value); accept('reviewer') }}
            />
            <div>
              <Refusal id="reviewer-problem" text={refused.reviewer} />
              <p id="reviewer-hint" className="note">Recorded with every change. This is a label, not a login.</p>
            </div>
          </div>
        )}
        {!invoice.fields && !decided && !reading && (
          <ReadingFailed code={invoice.lastError} live={meta.mode === 'live'}>
            <div className="buttons">
              <button type="button" className="button" aria-disabled={busy !== null || unsaved} aria-describedby="retry-note" onClick={actions.retry}>
                {busy === 'retry' ? 'Starting...' : 'Try reading again'}
              </button>
              {unsaved && <span id="retry-note" className="note">Discard your changes to read it again.</span>}
            </div>
          </ReadingFailed>
        )}
        {current && <div id="notice" tabIndex={-1}>{current}</div>}
        {reading ? (
          <p id="state" tabIndex={-1} className="being-read">This invoice is being read. You can leave this page; it will be in the list.</p>
        ) : (
          <>
            <div className="bar">{bar()}<OpenOriginal id={invoice.id} /></div>
            <Checks invoice={invoice} values={values} problems={problems} />
            <FieldsForm
              form={{
                invoice, values, suppliers: meta.suppliers, problems, decided, refused, busy: busy !== null, settle, unsaved,
                change, addLine, removeLine, save: actions.save, goNext: targets.length > 1 ? goNext : null,
              }}
            />
            <section className="decision">
              <h2 id="decision" tabIndex={-1}>Decision</h2>
              {decided ? (
                <p>{invoice.decisionReason ? `${statuses[invoice.status].label}. Reason: ${invoice.decisionReason}` : 'Approved. No reason was needed.'}</p>
              ) : (
                <>
                  <div className="field">
                    <label className="label" htmlFor="reason">Reason</label>
                    <textarea
                      id="reason" rows={3} className={refused.reason ? 'value blocking' : 'value'} value={reason} readOnly={busy !== null}
                      aria-invalid={refused.reason ? true : undefined} aria-describedby="reason-problem reason-hint"
                      onChange={(event) => { setReason(event.target.value); accept('reason') }}
                    />
                    <Refusal id="reason-problem" text={refused.reason} />
                    <p id="reason-hint" className="note">Needed to reject, or to approve with open problems.</p>
                  </div>
                  <div className="buttons">
                    <button type="button" className="button primary" aria-disabled={busy !== null || unapprovable !== null} aria-describedby="decision-note" onClick={actions.approve}>
                      {busy === 'approve' ? 'Approving...' : 'Approve invoice'}
                    </button>
                    <button type="button" className="button" aria-disabled={busy !== null || wait !== null} aria-describedby="decision-note" onClick={actions.reject}>
                      {busy === 'reject' ? 'Rejecting...' : 'Reject invoice'}
                    </button>
                  </div>
                  <p id="decision-note" className={unapprovable ? '' : 'note'}>{unapprovable ?? 'A decision is final. The invoice becomes read-only.'}</p>
                </>
              )}
            </section>
          </>
        )}
        <History events={invoice.history} />
        {region}
      </div>
    </Page>
  )
}

const Unreachable = ({ message, busy, reload }: { message: string; busy: boolean; reload: () => void }) => (
  <Notice message={message}>
    <button type="button" className="button" aria-disabled={busy} onClick={() => { if (!busy) reload() }}>{busy ? 'Trying...' : 'Try again'}</button>
  </Notice>
)

export function Review({ id, meta }: { id: string; meta: Meta | null }) {
  const polled = usePolled<InvoiceDetail>(`/api/invoices/${id}`, isBeingRead)
  const { data, error, busy, reload } = polled
  if (data && meta) return <Loaded latest={data} meta={meta} polled={polled} />
  if (error?.status === 404) return <NotFound message="This invoice does not exist." meta={meta} />
  return (
    <Page title="Invoice" meta={meta}>
      <div className={error ? 'inbox' : 'inbox delayed'}>
        <a href="/">All invoices</a>
        <h1>Invoice</h1>
        {error ? <Unreachable message={error.message} busy={busy} reload={reload} /> : <p>Loading invoice...</p>}
      </div>
    </Page>
  )
}
