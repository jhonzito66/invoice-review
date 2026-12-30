import { randomUUID } from 'node:crypto'
import { button, expect, file, test } from './app.ts'

test('the samples on screen are the ones the server has', async ({ page, request }) => {
  const { samples } = await (await request.get('/api/meta')).json()
  await page.goto('/')
  const buttons = page.getByRole('button', { name: /^Load sample: / })
  await expect(buttons).toHaveCount(samples.length)
  for (const one of await buttons.all()) await one.click()
  await expect(page.getByText('Added to the list below.')).toHaveCount(samples.length)
})

test('a loaded sample links to its invoice, also when it was there before', async ({ page }) => {
  await page.goto('/')
  const sample = page.getByRole('listitem').filter({ has: button(page, 'Load sample: Clean invoice') })
  const link = sample.getByRole('link', { name: 'Open it (Clean invoice)' })
  await expect(sample).toContainText('Everything adds up.')
  await sample.getByRole('button').click()
  await expect(sample).toContainText('Added to the list below.')
  const href = await link.getAttribute('href')
  await sample.getByRole('button').click()
  await expect(sample).toContainText('Already in the list.')
  await expect(link).toHaveAttribute('href', href!)
  await link.click()
  await expect(page.getByRole('heading', { name: 'Quillmere Coffee Roasters Ltd' })).toBeVisible()
})

test('a sample whose answer was lost is in the list after the next try', async ({ page }) => {
  await page.route('**/api/samples/clean', async (route) => {
    await route.fetch()
    await route.abort()
  }, { times: 1 })
  await page.goto('/')
  await button(page, 'Load sample: Clean invoice').click()
  await expect(page.getByRole('listitem').getByText('The server is not responding.')).toBeVisible()
  await expect(page.getByText('No invoices yet.')).toBeVisible()
  await button(page, 'Load sample: Clean invoice').click()
  await expect(page.getByRole('listitem').getByText('Already in the list.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Quillmere Coffee Roasters Ltd' })).toBeVisible()
})

test('several files at once each get a result', async ({ page }) => {
  await page.goto('/')
  const files = [file('march.pdf'), { ...file('letter.pdf'), buffer: Buffer.from('not a PDF') }]
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose a file').click()])
  await chooser.setFiles([...files, { ...files[0]!, name: 'copy.pdf' }])
  await expect(page.getByText('Added march.pdf.', { exact: true })).toBeVisible()
  await expect(page.getByText('This is not a PDF, PNG, JPEG or WebP file.', { exact: true })).toBeVisible()
  const link = page.getByRole('link', { name: 'Open the existing invoice' })
  await expect(link).toBeVisible()
  await expect(link).toHaveAttribute('href', (await page.getByRole('link', { name: 'march.pdf' }).getAttribute('href'))!)
})

test('leaving during an upload asks first', async ({ page }) => {
  await page.route('**/api/invoices', (route) => (route.request().method() === 'POST' ? undefined : route.continue())) // Never answers.
  await page.goto('/')
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose a file').click()])
  await chooser.setFiles(file('march.pdf'))
  await expect(page.getByRole('heading', { name: 'Uploading march.pdf...' })).toBeVisible()
  const [dialog] = await Promise.all([page.waitForEvent('dialog'), page.close({ runBeforeUnload: true })])
  expect(dialog.type()).toBe('beforeunload')
  await dialog.dismiss()
})

test('an error that is not from the app reads as no answer', async ({ page }) => {
  await page.route('**/api/samples/*', (route) => route.fulfill({ status: 502, json: { error: 'Bad Gateway' } }))
  await page.goto('/')
  await button(page, 'Load sample: Clean invoice').click()
  await expect(page.getByRole('listitem').getByText('The server is not responding.')).toBeVisible()
})

test('an invoice that does not exist is asked for once', async ({ page }) => {
  await page.clock.install()
  const path = `/invoices/${randomUUID()}`
  let requests = 0
  page.on('request', (request) => { if (request.url().endsWith(`/api${path}`)) requests++ })
  await page.goto(path)
  await expect(page.getByText('This invoice does not exist.')).toBeVisible()
  await page.clock.runFor(10_000) // Polling would ask again every two seconds.
  expect(requests).toBe(1)
})
