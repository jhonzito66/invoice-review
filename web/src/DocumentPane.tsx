import { useState } from 'react'
import type { InvoiceDetail } from '../../server/src/schema.ts'

export const OpenOriginal = ({ id }: { id: string }) => (
  <a className="open-original" href={`/api/invoices/${id}/file`} target="_blank" rel="noreferrer">
    Open original<span className="visually-hidden"> in a new tab</span>
  </a>
)

/** The browser shows the file itself. It is somebody else's content, so nothing of it is read into the page. */
export function DocumentPane({ invoice: { id, fileName, fileType } }: { invoice: InvoiceDetail }) {
  const isPdf = fileType === 'application/pdf'
  const [failed, setFailed] = useState(isPdf && !navigator.pdfViewerEnabled)
  const src = `/api/invoices/${id}/file`
  const name = `Original document, ${fileName}`
  return (
    <aside aria-label="Original document" className="document">
      <h2>Original document</h2>
      <OpenOriginal id={id} />
      {failed ? <p className="document-missing">This browser cannot show the document here.</p>
        // Chromium: page width, without the thumbnails. Other browsers ignore this.
        : isPdf ? <iframe title={name} src={`${src}#navpanes=0&view=FitH`} />
          : <img alt={name} src={src} onError={() => setFailed(true)} />}
    </aside>
  )
}
