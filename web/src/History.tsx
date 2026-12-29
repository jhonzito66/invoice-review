import type { ReactNode } from 'react'
import type { ExtractionMeta, FieldChange, HistoryEvent } from '../../server/src/schema.ts'
import { isAmount, labelOf } from './fields.ts'
import { formatMoney, fullTime } from './shared.tsx'

const incomplete = "The model's answer was incomplete or in the wrong format, so none of it was used."
const unavailable = 'The Claude API could not be reached or was too busy.'
const failures: Record<string, string> = {
  no_stored_response: 'This file has no recorded response.',
  refusal: 'The model declined to read this document.',
  max_tokens: incomplete,
  invalid_answer: incomplete,
  schema_enforcement_failed: incomplete,
  rate_limited: unavailable,
  server_error: unavailable,
  timeout: unavailable,
  connection_failed: unavailable,
  spend_limit_reached: 'The Claude API account has reached its spend limit.',
  authentication_failed: 'The Claude API refused the request. Check the server configuration.',
  rejected_request: 'The Claude API refused the request. Check the server configuration.',
  invalid_request: 'The Claude API did not accept the request. The file may be protected or damaged, or the API account may have a problem.',
  too_many_tokens: 'The document is too long to read automatically.',
  interrupted: 'Reading was interrupted on every attempt.',
}
export const failureText = (code: unknown) => failures[String(code)] ?? 'Something unexpected happened during reading.'

/** Says who produced the values. A hand-written sample must never look like the work of a model. */
export function originText({ origin, model, date }: ExtractionMeta) {
  if (origin === 'hand-written') return 'Hand-written sample response'
  return origin === 'recorded' ? `Recorded response, ${model}, ${date}` : `Read by ${model}, ${date}`
}

/** A person typed this answer, so the history must not show the model as its author. */
const isHandWritten = ({ type, detail }: HistoryEvent) => type === 'extracted' && detail.origin === 'hand-written'

function changeText(change: FieldChange) {
  const { field, line } = change
  if (change.change === 'added') return `added line ${line}`
  if (change.change === 'removed') {
    const { description, amount } = change.old
    return `removed line ${line}: ${description ?? 'no description'}, ${amount === null ? 'no amount' : formatMoney(amount, null)}`
  }
  const show = (value: string | null) => (value === null ? 'nothing' : isAmount(field) ? formatMoney(value, null) : value)
  return `changed ${labelOf(field, line)} from ${show(change.old)} to ${show(change.new)}`
}

/** One sentence. The changes of one save come together, one per row. */
function Entry({ events }: { events: HistoryEvent[] }): ReactNode {
  const { type, actor, detail } = events[0]!
  const person = <strong>{actor}</strong>
  switch (type) {
    case 'uploaded': return <><strong>System</strong> stored {String(detail.fileName)}</>
    case 'extracted': {
      if (isHandWritten(events[0]!)) return <><strong>System</strong> loaded a hand-written sample response</>
      const origin = originText(detail as ExtractionMeta)
      return <><strong>Model</strong> read the invoice ({origin[0]!.toLowerCase() + origin.slice(1)})</>
    }
    case 'extraction_failed':
      return detail.error === 'no_stored_response'
        ? <><strong>System</strong> found no recorded response for this file</>
        : <><strong>Model</strong> could not read the invoice: {failureText(detail.error)}</>
    case 'retry_requested': return <>{person} asked for another read</>
    case 'approved':
    case 'rejected': return <>{person} {type} the invoice.{typeof detail.reason === 'string' && ` Reason: ${detail.reason}`}</>
    case 'field_changed': {
      const changes = events.map((event) => changeText(event.detail as FieldChange))
      if (changes.length === 1) return <>{person} {changes[0]}</>
      return (
        <>
          {person} saved {changes.length} changes
          <ul>{changes.map((text, index) => <li key={index}>{text[0]!.toUpperCase() + text.slice(1)}</li>)}</ul>
        </>
      )
    }
  }
}

export function History({ events }: { events: HistoryEvent[] }) {
  const entries: HistoryEvent[][] = []
  for (const event of events) {
    const last = entries.at(-1)
    // Events of one save have the same time, because they are written in one transaction.
    const sameSave = event.type === 'field_changed' && last?.[0]!.type === 'field_changed' && last[0]!.at === event.at && last[0]!.actor === event.actor
    if (sameSave) last.push(event)
    else entries.push([event])
  }
  return (
    <section className="history">
      <h2>History</h2>
      <ol>
        {entries.map((entry) => (
          <li key={entry[0]!.id} className={isHandWritten(entry[0]!) ? 'system' : entry[0]!.actorType}>
            <div><Entry events={entry} /></div>
            <time dateTime={entry[0]!.at}>{fullTime(entry[0]!.at)}</time>
          </li>
        ))}
      </ol>
    </section>
  )
}
