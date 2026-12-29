import { useState } from 'react'
import type { InvoiceDetail } from '../../server/src/schema.ts'

export const OpenOriginal = ({ id }: { id: string }) => (
  <a className="open-original" href={`/api/invoices/${id}/file`} target="_blank" rel="noreferrer">
    Open original<span className="visually-hidden"> in a new tab</span>
  </a>
)

/** The browser shows the file itself. It is somebody else's content, so nothing of it is read into the page. */
export function DocumentPane({ invoice }: { invoice: InvoiceDetail }) {
  const { id, fileName, fileType } = invoice
  const isPdf = fileType === 'application/pdf'
  // One failed load says nothing about the next: the image is tried again when the invoice reloads.
  const [failed, setFailed] = useState<InvoiceDetail | null>(null)
  const src = `/api/invoices/${id}/file`
  const name = `Original document, ${fileName}`
  return (
    <aside aria-label="Original document" className="document">
      <h2>Original document</h2>
      <OpenOriginal id={id} />
      {isPdf && !navigator.pdfViewerEnabled ? <p className="document-missing">This browser cannot show the document here.</p>
        : failed === invoice ? <p className="document-missing">The document did not load.</p>
        // Chromium: page width, without the thumbnails. Other browsers ignore this.
        : isPdf ? <iframe title={name} src={`${src}#navpanes=0&view=FitH`} />
          : <img alt={name} src={src} onError={() => setFailed(invoice)} />}
    </aside>
  )
}
