import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import type { InvoiceStatus, InvoiceSummary, Meta } from '../../server/src/schema.ts'
import { request, RequestError, usePolled } from './api.ts'
import { formatMoney, isBeingRead, Notice, Page, Status, statuses, useAnnouncer } from './shared.tsx'

/** In the order of the screen, which is not the server's. Always shown, so the list below does not jump. */
const samples = [
  ['clean', 'Clean invoice'], ['messy-photo', 'Messy photo'], ['wrong-total', 'Wrong total'],
  ['duplicate', 'Duplicate'], ['injection', 'Hidden instructions'], ['two-page-eur', 'Two pages, EUR'],
] as const

const maxFileSize = 5 * 1024 * 1024

async function upload(file: File) {
  // The server also checks this, but it stops listening at the limit, and the browser then reports a lost connection.
  if (file.size > maxFileSize) {
    throw new RequestError(413, { code: 'file_too_large', message: 'This file is larger than 5 MB. Choose a smaller one.' })
  }
  const body = new FormData()
  try {
    // A folder, or a file deleted meanwhile, would also look like a lost connection.
    body.append('file', new Blob([await file.arrayBuffer()]), file.name)
  } catch {
    throw new RequestError(400, { code: 'unreadable', message: 'This file could not be opened. Choose another one.' })
  }
  await request('/api/invoices', { method: 'POST', body })
}

type Job = { name: string; send: () => Promise<unknown> }
type Result = Job & { error: RequestError | null }

/** Sends jobs one by one. Jobs added meanwhile wait for their turn; `results` holds those since it was last idle. */
function useIntake(onResult: (result: Result) => void) {
  const queue = useRef<Job[]>([])
  const [sending, setSending] = useState<string | null>(null)
  const [results, setResults] = useState<Result[]>([])

  async function add(jobs: Job[], keep: Result[] = []) {
    const idle = queue.current.length === 0
    queue.current.push(...jobs)
    if (!idle || jobs.length === 0) return
    setResults(keep)
    for (let job; (job = queue.current[0]); queue.current.shift()) {
      setSending(job.name)
      const result = { ...job, error: await job.send().then(() => null, (error: RequestError) => error) }
      setResults((all) => [...all, result])
      onResult(result)
    }
    setSending(null)
  }
  return { sending, results, add }
}

/** Refused files. With more than one result, also the accepted ones, so that every file has an answer. */
const Results = ({ results }: { results: Result[] }) => results.map(({ name, error }, index) => {
  if (!error) return results.length > 1 && <p key={index} className="note">Added {name}.</p>
  const existing = (error.details as { id?: string } | undefined)?.id
  return (
    <Notice key={index} about={name} message={error.message}>
      {existing && <a href={`/invoices/${existing}`}>Open the existing invoice</a>}
    </Notice>
  )
})

function Upload({ onResult }: { onResult: (result: Result) => void }) {
  const { sending, results, add } = useIntake(onResult)
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const addFiles = (files: File[]) => void add(files.map((file) => ({ name: file.name, send: () => upload(file) })))
  // Not refused, only lost: the same file may work now.
  const lost = results.filter(({ error }) => error && (error.status === 0 || error.status >= 500))

  function onDragOver(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDragging(true)
  }

  function onDrop(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    setDragging(false)
    addFiles([...event.dataTransfer.files])
  }

  return (
    <div
      className={dragging ? 'upload dragging' : 'upload'} onDragOver={onDragOver} onDrop={onDrop}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
    >
      <p><strong>{dragging ? 'Drop to upload' : sending ? `Uploading ${sending}...` : 'Drop an invoice here'}</strong></p>
      <p className="note" id="upload-hint">PDF, PNG, JPEG or WebP, up to 5 MB</p>
      <button ref={button} type="button" className="button primary" aria-describedby="upload-hint" onClick={() => input.current?.click()}>
        Choose a file
      </button>
      <input
        ref={input} type="file" hidden multiple accept="application/pdf,image/png,image/jpeg,image/webp"
        onChange={(event) => {
          addFiles([...event.target.files ?? []])
          event.target.value = '' // Or choosing the same file again would do nothing.
        }}
      />
      <Results results={results} />
      {lost.length > 0 && !sending && (
        <button
          type="button" className="button"
          onClick={() => {
            button.current?.focus() // This button is about to go.
            void add(lost, results.filter((result) => !lost.includes(result)))
          }}
        >
          Try again
        </button>
      )}
    </div>
  )
}

function Samples({ onResult }: { onResult: (result: Result) => void }) {
  const { sending, results, add } = useIntake(onResult)
  return (
    <section className="samples">
      <h2>Or try a sample</h2>
      <ul>
        {samples.map(([name, label]) => (
          <li key={name}>
            {label}
            <button
              type="button" className="button" aria-label={`Load sample: ${label}`} aria-disabled={sending === label}
              onClick={() => {
                if (sending !== label) void add([{ name: label, send: () => request(`/api/samples/${name}`, { method: 'POST' }) }])
              }}
            >
              {sending === label ? 'Loading...' : 'Load'}
            </button>
          </li>
        ))}
      </ul>
      <Results results={results.filter(({ error }) => error)} />
    </section>
  )
}

/** "09:12" today, "2 Nov" this year, "2 Nov 2025" before. */
function shortTime(iso: string) {
  const date = new Date(iso)
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  const year = date.getFullYear() === now.getFullYear() ? undefined : 'numeric'
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year })
}

const Row = ({ invoice }: { invoice: InvoiceSummary }) => (
  <li>
    <Status status={invoice.status} />
    <a href={`/invoices/${invoice.id}`}>{invoice.supplierName || invoice.fileName}</a>
    {invoice.invoiceNumber && <span className="number"><span className="visually-hidden">Number </span>{invoice.invoiceNumber}</span>}
    {invoice.total && (
      <span className="total">
        <span className="visually-hidden">Total </span>{invoice.currency} {formatMoney(invoice.total, invoice.currency)}
      </span>
    )}
    <span className="time"><span className="visually-hidden">Received </span><time dateTime={invoice.createdAt}>{shortTime(invoice.createdAt)}</time></span>
  </li>
)

export function Inbox({ meta }: { meta: Meta | null }) {
  const { data: invoices, error, reload } = usePolled<InvoiceSummary[]>('/api/invoices', (list) => list.some(isBeingRead))
  const { region, announce } = useAnnouncer()
  const heading = useRef<HTMLHeadingElement>(null)

  // Only what changed since the last answer, so a poll without news says nothing.
  const known = useRef<Map<string, InvoiceStatus> | null>(null)
  useEffect(() => {
    if (!invoices) return
    const before = known.current
    known.current = new Map(invoices.map(({ id, status }) => [id, status]))
    if (!before) return
    for (const { id, status, fileName } of invoices) {
      const text = status === 'queued' ? 'Waiting to be read' : statuses[status].label
      if (!before.has(id)) announce(`Added ${fileName}. ${text}.`)
      else if (before.get(id) !== status) announce(`${fileName}: ${text}.`)
    }
  }, [invoices, announce])

  const problem = error?.message
  useEffect(() => { if (problem) announce(problem) }, [problem, announce])

  function onResult({ name, error }: Result) {
    if (error) announce(`${name}: ${error.message}`)
    else reload()
  }

  // The notice leaves by itself. If its button has focus then, the focus would be lost.
  const keepFocus = useCallback((notice: HTMLDivElement) => () => {
    if (notice.contains(document.activeElement)) heading.current?.focus({ preventScroll: true })
  }, [])

  return (
    <Page title="Inbox" meta={meta}>
      <div className="inbox">
        <h1>Invoices</h1>
        <div className="intake">
          <Upload onResult={onResult} />
          <Samples onResult={onResult} />
        </div>
        <section className="received">
          <h2 ref={heading} tabIndex={-1}>Received</h2>
          {error && (
            <div ref={keepFocus}>
              <Notice message={error.message}><button type="button" className="button" onClick={reload}>Try again</button></Notice>
            </div>
          )}
          {!invoices && !error && <p className="sheet delayed">Loading invoices...</p>}
          {invoices?.length === 0 && <p className="sheet">No invoices yet. Upload one, or load a sample to see a full review.</p>}
          {!!invoices?.length && <ul className="sheet">{invoices.map((invoice) => <Row key={invoice.id} invoice={invoice} />)}</ul>}
        </section>
        {region}
      </div>
    </Page>
  )
}
