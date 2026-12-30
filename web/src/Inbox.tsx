import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import type { InvoiceStatus, InvoiceSummary, Meta } from '../../server/src/schema.ts'
import { request, RequestError, usePolled } from './api.ts'
import { formatMoney, isBeingRead, Notice, Page, Status, statuses, useAnnouncer } from './shared.tsx'

/** In the order of the screen, which is not the server's. Always shown, so the list below does not jump. */
const samples = [
  ['clean', 'Clean invoice', 'Everything adds up.'],
  ['messy-photo', 'Messy photo', 'A creased paper photo, not a PDF.'],
  ['wrong-total', 'Wrong total', 'The amounts do not add up.'],
  ['duplicate', 'Duplicate', 'Same number as the clean invoice.'],
  ['injection', 'Hidden instructions', 'Hidden text says to approve it.'],
  ['two-page-eur', 'Two pages, EUR', 'The lines continue on page 2.'],
] as const

const maxFileSize = 5 * 1024 * 1024

// The limit keeps one stuck request from blocking the queue. Sending again is safe: the server refuses a file it has.
const post = (path: string, body?: FormData) => request<{ id: string }>(path, { method: 'POST', body, signal: AbortSignal.timeout(120_000) })

async function upload(file: File) {
  // The server also checks this. Here it saves reading and sending a file that would be refused.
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
  return post('/api/invoices', body)
}

type Job = { name: string; send: () => Promise<{ id: string }> }
/** `id` is the invoice, also if the file was there before. */
type Result = Job & { id?: string; error: RequestError | null }

/** Sends jobs one by one. Jobs added meanwhile wait for their turn. `pending` names the one being sent, then those waiting. */
function useIntake(onResult: (result: Result) => void) {
  const queue = useRef<Job[]>([])
  const [pending, setPending] = useState<string[]>([])
  const [results, setResults] = useState<Result[]>([])

  const sending = pending.length > 0
  useEffect(() => {
    if (!sending) return
    // Leaving now would drop the files that wait, so the browser asks first.
    const ask = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [sending])

  async function add(jobs: Job[], keep: Result[] = []) {
    const idle = queue.current.length === 0
    queue.current.push(...jobs)
    setPending(queue.current.map(({ name }) => name))
    if (!idle || jobs.length === 0) return
    setResults(keep)
    for (let job; (job = queue.current[0]);) {
      const answer = await job.send().then(({ id }) => ({ id, error: null }), (error: RequestError) => ({ id: idOf(error), error }))
      const result = { ...job, ...answer }
      setResults((all) => [...all, result])
      queue.current.shift()
      setPending(queue.current.map(({ name }) => name))
      onResult(result)
    }
  }
  return { pending, results, add }
}

const idOf = (error: RequestError) => (error.details as { id?: string } | undefined)?.id

function Refused({ error, about }: { error: RequestError; about?: string }) {
  const existing = idOf(error)
  return (
    <Notice about={about} message={error.message}>
      {existing && <a href={`/invoices/${existing}`}>Open the existing invoice</a>}
    </Notice>
  )
}

function Upload({ meta, onResult }: { meta: Meta | null; onResult: (result: Result) => void }) {
  const { pending, results, add } = useIntake(onResult)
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
      <h2>{dragging ? 'Drop to upload' : pending[0] ? `Uploading ${pending[0]}...` : 'Upload an invoice'}</h2>
      <p className="note" id="upload-hint">Drop it here or choose a file. PDF, PNG, JPEG or WebP, up to 5&nbsp;MB</p>
      {meta?.mode !== 'live' && (
        <p className={meta ? 'note' : 'note pending'} id="recorded-hint">
          Recorded mode reads only the samples. For your own file, you type the values.
        </p>
      )}
      <button
        ref={button} type="button" className="button primary" onClick={() => input.current?.click()}
        aria-describedby={meta?.mode === 'recorded' ? 'upload-hint recorded-hint' : 'upload-hint'}
      >
        Choose a file
      </button>
      <input
        ref={input} type="file" hidden multiple accept="application/pdf,image/png,image/jpeg,image/webp"
        onChange={(event) => {
          addFiles([...event.target.files ?? []])
          event.target.value = '' // Or choosing the same file again would do nothing.
        }}
      />
      {results.map(({ name, error }, index) => (
        error ? <Refused key={index} about={name} error={error} /> : <p key={index} className="note">Added {name}.</p>
      ))}
      {lost.length > 0 && !pending.length && (
        <button
          type="button" className="button"
          onClick={() => {
            button.current?.focus() // This button is about to go.
            void add(lost, results.filter((result) => !lost.includes(result)))
          }}
        >
          Upload again
        </button>
      )}
    </div>
  )
}

function Samples({ onResult }: { onResult: (result: Result) => void }) {
  const { pending, results, add } = useIntake(onResult)

  function item([name, label, about]: typeof samples[number]) {
    const busy = pending.includes(label)
    const result = busy ? undefined : results.find((other) => other.name === label)
    const load = () => add(
      [{ name: label, send: () => post(`/api/samples/${name}`) }],
      results.filter((other) => other.name !== label),
    )
    return (
      <li key={name}>
        <div>
          {label}
          {result?.error && result.error.code !== 'same_file' ? <Refused error={result.error} /> : (
            <p className="note">
              {!result ? about : (
                <>
                  {result.error ? 'Already in the list.' : 'Added to the list below.'}{' '}
                  <a href={`/invoices/${result.id}`}>Open it<span className="visually-hidden"> ({label})</span></a>
                </>
              )}
            </p>
          )}
        </div>
        <button
          type="button" className="button" aria-label={`Load sample: ${label}`} aria-disabled={busy}
          // The second click of a double-click would find the sample already loaded, and hide that it was just added.
          onClick={(event) => { if (!busy && event.detail <= 1) void load() }}
        >
          {busy ? 'Loading...' : 'Load'}
        </button>
      </li>
    )
  }

  return (
    <section className="samples">
      <h2>Or try a sample</h2>
      <ul>{samples.map(item)}</ul>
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

function Row({ invoice }: { invoice: InvoiceSummary }) {
  const supplier = invoice.supplierName?.trim() // The model may read only spaces.
  return (
    <li>
      <Status status={invoice.status} />
      <a href={`/invoices/${invoice.id}`}>{supplier || invoice.fileName}</a>
      <div className="details">
        {invoice.invoiceNumber && <span className="number"><span className="visually-hidden">Number </span>{invoice.invoiceNumber}</span>}
        {invoice.invoiceNumber && supplier && <span className="dot" aria-hidden="true"> · </span>}
        {supplier && <span className="file"><span className="visually-hidden">File </span>{invoice.fileName}</span>}
      </div>
      {invoice.total && (
        <span className="total">
          <span className="visually-hidden">Total </span>{invoice.currency} {formatMoney(invoice.total, invoice.currency)}
        </span>
      )}
      <span className="time"><span className="visually-hidden">Received </span><time dateTime={invoice.createdAt}>{shortTime(invoice.createdAt)}</time></span>
    </li>
  )
}

export function Inbox({ meta }: { meta: Meta | null }) {
  const { data: invoices, error, busy, reload } = usePolled<InvoiceSummary[]>('/api/invoices', (list) => list.some(isBeingRead))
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

  useEffect(() => { if (error) announce(error.message) }, [error, announce])

  function onResult({ name, error }: Result) {
    if (error) announce(`${name}: ${error.message}`)
    // The answer that stored the file may have been lost, so the list may not show it yet.
    if (!error || error.code === 'same_file') reload()
  }

  // The notice leaves by itself. If its button has focus then, the focus would be lost.
  const keepFocus = useCallback((notice: HTMLDivElement) => () => {
    if (notice.contains(document.activeElement)) heading.current?.focus({ preventScroll: true })
  }, [])

  return (
    <Page title="Invoices" meta={meta}>
      <div className="inbox">
        <div className="intro">
          <h1>Invoices</h1>
          <p>A model reads each invoice. You check it against the original, correct it, then approve or reject it.</p>
        </div>
        <div className="intake">
          <Upload meta={meta} onResult={onResult} />
          <Samples onResult={onResult} />
        </div>
        <section className="received">
          <h2 ref={heading} tabIndex={-1}>Received</h2>
          {error && (
            <div ref={keepFocus}>
              <Notice message={error.message}>
                <button type="button" className="button" aria-disabled={busy} onClick={() => { if (!busy) reload() }}>
                  {busy ? 'Trying...' : 'Try again'}
                </button>
              </Notice>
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
