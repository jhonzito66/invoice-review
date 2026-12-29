import { type APIRequestContext, expect, type Page, test as base } from '@playwright/test'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import type { InvoiceDetail, SaveRequest } from '../../server/src/schema.ts'
import { testDatabase } from '../../server/test/db/helpers.ts'
import { databaseUrl } from './database.ts'

export { expect }

type Server = { start: () => Promise<void>; stop: () => Promise<void> }

/** The real server with the built web app, in recorded mode, on an empty database. A test can stop it and start it again. */
export const test = base.extend<{ server: Server }>({
  server: [async ({ baseURL }, use, testInfo) => {
    await (await testDatabase(databaseUrl())).end()
    let log = ''
    let child: ReturnType<typeof spawn>
    const server: Server = {
      async start() {
        child = spawn(process.execPath, [fileURLToPath(new URL('../../server/src/main.ts', import.meta.url))], {
          // Only these variables: no API key can reach it, so no test can cost money.
          env: { PATH: process.env.PATH, DATABASE_URL: databaseUrl(), PORT: new URL(baseURL!).port, EXTRACTOR: 'recorded' },
        })
        const started = child
        process.once('exit', () => started.kill('SIGKILL')) // Also when this start never ends.
        await new Promise<void>((resolve, reject) => {
          const read = (text: Buffer) => {
            log += text
            if (log.includes('Server listening')) resolve()
          }
          log = ''
          child.stdout!.on('data', read)
          child.stderr!.on('data', read)
          child.once('exit', () => reject(new Error(`The server did not start:\n${log}`)))
        })
      },
      async stop() {
        if (child.exitCode !== null || child.signalCode !== null) return // It crashed, so no exit event will come.
        const exit = once(child, 'exit')
        child.kill('SIGKILL')
        await exit
      },
    }
    await server.start()
    await use(server)
    await server.stop()
    if (testInfo.status !== testInfo.expectedStatus) await testInfo.attach('server.log', { body: log })
  }, { auto: true }],
})

// What happens outside this browser tab is a plain API call.

/** A file without a stored response, so nothing was read. The number makes each file different. */
export const file = (name = 'invoice.pdf') => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4 ${randomUUID()}`) })

/** Adds a sample, or a file without values, and waits until it was read. */
export async function add(request: APIRequestContext, sample?: string): Promise<InvoiceDetail> {
  const response = await request.post(sample ? `/api/samples/${sample}` : '/api/invoices', sample ? {} : { multipart: { file: file() } })
  expect(response.ok(), await response.text()).toBe(true)
  const { id } = await response.json()
  await expect.poll(async () => (await detail(request, id)).status).toBe('needs_review')
  return detail(request, id)
}

export const detail = async (request: APIRequestContext, id: string): Promise<InvoiceDetail> => (await request.get(`/api/invoices/${id}`)).json()

/** Somebody else changes the invoice. */
export async function save(request: APIRequestContext, { id }: InvoiceDetail, change: Partial<SaveRequest['fields']>, supplier?: number | null) {
  const { version, supplierId, fields } = await detail(request, id)
  const empty = {
    supplierName: null, supplierTaxId: null, invoiceNumber: null, issueDate: null, dueDate: null, currency: null, lines: [],
    subtotal: null, discount: null, shipping: null, tax: null, total: null,
  }
  const data: SaveRequest = { version, reviewer: 'Bob', supplierId: supplier ?? supplierId, fields: { ...(fields ?? empty), ...change } }
  const response = await request.put(`/api/invoices/${id}/fields`, { data })
  expect(response.ok(), await response.text()).toBe(true)
}

/** Somebody else decides. */
export async function decide(request: APIRequestContext, { id, version }: InvoiceDetail, action: 'approve' | 'reject', reason?: string) {
  const response = await request.post(`/api/invoices/${id}/${action}`, { data: { version, reviewer: 'Bob', reason } })
  expect(response.ok(), await response.text()).toBe(true)
}

/** The person opens the invoice and types their name. */
export async function open(page: Page, { id }: InvoiceDetail) {
  await page.goto(`/invoices/${id}`)
  await page.getByLabel('Your name').fill('Ana')
}

/** As when the person comes back from another window: the page loads its data again. */
export const comeBack = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))

export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
export const total = (page: Page) => page.getByLabel(/^Total, /)
/** The bar after a decision, such as "Approved by Ana, 3 Nov 2026, 09:20". */
export const decision = (page: Page, text: string) => page.getByText(new RegExp(`^\\s*${text}, \\d`))
