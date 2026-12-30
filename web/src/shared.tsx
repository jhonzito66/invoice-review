import { useCallback, useState, type ReactNode } from 'react'
import { type Currency, formatMinor, isCurrency, toMinor } from '../../server/src/money.ts'
import type { InvoiceStatus, Meta } from '../../server/src/schema.ts'

const icons = {
  waiting: <circle cx="8" cy="8" r="6.5" />,
  reading: <><circle cx="8" cy="8" r="6.5" /><path d="M8 1.5a6.5 6.5 0 0 1 0 13z" fill="currentColor" /></>,
  attention: <><path d="M8 1.2 14.8 8 8 14.8 1.2 8z" strokeLinejoin="round" /><path d="M8 5v3.4M8 10.1v1.2" /></>,
  // In the two solid icons the sign is a hole, so it also shows in forced colours.
  refused: <path fill="currentColor" stroke="none" fillRule="evenodd"
    d="M5 .8h6L15.2 5v6L11 15.2H5L.8 11V5zM7.1 4v5h1.8V4zM7.1 10.4v1.8h1.8v-1.8z" />,
  done: <><circle cx="8" cy="8" r="6.5" /><path d="m5.2 8.2 2 2 3.6-4" /></>,
  rejected: <path fill="currentColor" stroke="none" fillRule="evenodd"
    d="M8 .6a7.4 7.4 0 0 0 0 14.8A7.4 7.4 0 0 0 8 .6zM8 6.8l2.2-2.2 1.2 1.2L9.2 8l2.2 2.2-1.2 1.2L8 9.2l-2.2 2.2-1.2-1.2L6.8 8 4.6 5.8l1.2-1.2z" />,
  cross: <path d="m3.5 3.5 9 9m0-9-9 9" />,
}

/** Always beside a word, or in a button with a name, which carries the meaning. */
export const Icon = ({ name }: { name: keyof typeof icons }) => (
  <svg className="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    {icons[name]}
  </svg>
)

export const statuses: Record<InvoiceStatus, { label: string; icon: keyof typeof icons }> = {
  queued: { label: 'Waiting', icon: 'waiting' },
  processing: { label: 'Reading', icon: 'reading' },
  needs_review: { label: 'Needs review', icon: 'attention' },
  approved: { label: 'Approved', icon: 'done' },
  rejected: { label: 'Rejected', icon: 'rejected' },
}

export const isBeingRead = ({ status }: { status: InvoiceStatus }) => status === 'queued' || status === 'processing'

export const Status = ({ status }: { status: InvoiceStatus }) => (
  <span className={`status ${status}`}><Icon name={statuses[status].icon} /> {statuses[status].label}</span>
)

/** "What happened. What to do.": the first sentence is bold. `about` names the file concerned; children are the action. */
export function Notice({ message, about, children }: { message: string; about?: string; children?: ReactNode }) {
  const end = message.indexOf('. ') + 1 || message.length
  return (
    <div className="notice">
      <Icon name="refused" />
      <div>
        {about && <p className="note">{about}</p>}
        <p><strong>{message.slice(0, end)}</strong>{message.slice(end)}</p>
        {children}
      </div>
    </div>
  )
}

/** The screen's one polite live region. Messages are added, not replaced, so quick ones are not lost. */
export function useAnnouncer() {
  const [messages, setMessages] = useState<{ id: number; text: string }[]>([])
  const announce = useCallback((text: string) => {
    setMessages((all) => [...all.slice(-19), { id: (all.at(-1)?.id ?? 0) + 1, text }])
  }, [])
  const region = (
    <div className="visually-hidden" aria-live="polite">{messages.map(({ id, text }) => <p key={id}>{text}</p>)}</div>
  )
  return { region, announce }
}

/** For text outside inputs: "1,284.00". An amount that does not fit its currency keeps the decimals it has. */
export function formatMoney(value: string, currency: string | null): string {
  const minor = currency && isCurrency(currency) ? toMinor(value, currency) : null
  if (minor !== null) return formatMinor(minor, currency as Currency)
  return value.replace(/(?<!\.\d*)\B(?=(\d{3})+(\.|$))/g, ',')
}

/** "3 Nov 2026, 09:12", in local time. In one call, Safari writes "at" instead of the comma. */
export function fullTime(iso: string) {
  const date = new Date(iso)
  return `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
}

/** "1 problem", "2 problems" */
export const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** Browser title, header with the mode banner, and the screen itself. `aside` goes beside or below the main content. */
export const Page = ({ title, meta, aside, children }: { title: string; meta: Meta | null; aside?: ReactNode; children: ReactNode }) => (
  <>
    <title>{`${title} - Invoice review`}</title>
    <header className="page-header">
      <strong>Invoice review</strong>
      {meta?.mode !== 'live' ? (
        // Until the mode is known, the hidden text keeps its place, so nothing moves.
        <p className={meta ? undefined : 'pending'}>Recorded mode. Samples replay stored responses. Nothing is sent to an AI provider.</p>
      ) : (
        <p className="live"><Icon name="attention" /> Live mode. Files you upload are sent to the Claude API, and each read costs money.</p>
      )}
    </header>
    {aside ? <div className="review"><main>{children}</main>{aside}</div> : <main>{children}</main>}
  </>
)

export const NotFound = ({ message, meta }: { message: string; meta: Meta | null }) => (
  <Page title="Not found" meta={meta}>
    <div className="inbox">
      <h1>Not found</h1>
      <Notice message={message}><a href="/">All invoices</a></Notice>
    </div>
  </Page>
)
