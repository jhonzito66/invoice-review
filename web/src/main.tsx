import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Meta } from '../../server/src/schema.ts'
import { usePolled } from './api.ts'
import { Inbox } from './Inbox.tsx'
import { Review } from './Review.tsx'
import { Notice, Page } from './shared.tsx'
import './styles.css'

// A file dropped outside the upload area would replace the app with that file.
for (const type of ['dragover', 'drop'] as const) {
  window.addEventListener(type, (event) => {
    if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'none'
  })
}

const never = () => false

/** Two screens with real addresses: every link is a full page load. */
function App() {
  const { data: meta } = usePolled<Meta>('/api/meta', never)
  if (location.pathname === '/') return <Inbox meta={meta} />
  const id = /^\/invoices\/([^/]+)\/?$/.exec(location.pathname)?.[1]
  if (id) return <Review id={id} meta={meta} />
  return (
    <Page title="Not found" meta={meta}>
      <div className="inbox">
        <h1>Not found</h1>
        <Notice message="This page does not exist."><a href="/">All invoices</a></Notice>
      </div>
    </Page>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
