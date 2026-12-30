import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Meta } from '../../server/src/schema.ts'
import { usePolled } from './api.ts'
import { Inbox } from './Inbox.tsx'
import { Review } from './Review.tsx'
import { NotFound } from './shared.tsx'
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
  return <NotFound message="This page does not exist." meta={meta} />
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
