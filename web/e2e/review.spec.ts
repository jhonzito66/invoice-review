import type { Page } from '@playwright/test'
import { add, button, comeBack, decide, decision, detail, expect, open, save, test, total } from './app.ts'

const changed = 'This invoice changed since you opened it.'
/** The history, in the order of the page. */
const history = (page: Page) => page.getByRole('list').last().getByRole('listitem')

/** Everything the page asks the server to change. */
function writes(page: Page) {
  const list: string[] = []
  page.on('request', (request) => { if (request.method() !== 'GET') list.push(request.url().split('/').pop()!) })
  return list
}

test('AC20: a sample is read, corrected, approved with a reason, and its history tells the story', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Load sample: Messy photo').click()
  const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Pebblewick Office Supplies Inc.' }) })
  await expect(row).toContainText('Needs review')
  await row.getByRole('link').click()

  await page.getByLabel('Your name').fill('Ana')
  await expect(page.getByText('1 problem to review')).toBeVisible()
  await button(page, 'Go to problem').click()
  await expect(total(page)).toBeFocused()
  await expect(total(page)).toHaveValue('176.64')
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('170.64')
  await expect(button(page, 'Save and check')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.getByText('All checks pass')).toBeVisible()
  await expect(page.getByText('Corrected. Sample response: 176.64')).toBeVisible()

  await page.getByLabel('Reason').fill('Agreed by phone')
  await button(page, 'Approve invoice').click()
  await expect(decision(page, 'Approved by Ana')).toBeFocused()
  await expect(page.getByLabel('Your name')).toHaveCount(0)
  await expect(history(page)).toHaveText([
    /^System stored/, /^System loaded a hand-written sample response/, /^Ana changed Total from 176\.64 to 170\.64/, /^Ana approved the invoice\. Reason: Agreed by phone/,
  ])

  // The way back is the next stop after the result.
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'All invoices' }).last()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(row).toContainText('Approved')
  await expect(row).toContainText('USD 170.64')
})

test('an answer recorded from the model is shown as read by the model', async ({ page, request }) => {
  const invoice = await add(request, 'clean')
  await save(request, invoice, { total: '1.00' })
  await page.route(`**/api/invoices/${invoice.id}`, async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, body: (await response.text()).replaceAll('"hand-written"', '"recorded"') })
  })
  await open(page, invoice)
  await expect(page.getByText('Corrected. Model read: 1,284.00')).toBeVisible()
  await expect(history(page).nth(1)).toHaveText(/^Model read the invoice \(recorded response/)
})

test('a rejection needs a reason', async ({ page, request }) => {
  const invoice = await add(request, 'wrong-total')
  await open(page, invoice)
  await button(page, 'Reject invoice').click()
  await expect(page.getByText('Write why you are rejecting this invoice.')).toBeVisible()
  await expect(page.getByLabel('Reason')).toBeFocused()
  expect((await detail(request, invoice.id)).status).toBe('needs_review')

  await page.keyboard.type('The total is wrong')
  await button(page, 'Reject invoice').click()
  await expect(decision(page, 'Rejected by Ana')).toBeVisible()
  await expect(history(page).last()).toContainText('Ana rejected the invoice. Reason: The total is wrong')
})

test('an invoice that is already approved cannot be approved again', async ({ page, request }) => {
  const first = await add(request, 'clean')
  await decide(request, first, 'approve')
  const copy = await add(request, 'duplicate')
  await open(page, copy)
  await expect(page.getByText('1 problem must be fixed before approval.')).toBeVisible()
  await button(page, 'Approve invoice').press('Enter')
  await expect(page.getByLabel('Invoice number')).toBeFocused()
  expect((await detail(request, copy.id)).status).toBe('needs_review')
  await page.getByRole('link', { name: 'Open the approved invoice' }).first().click()
  await expect(page).toHaveURL(`/invoices/${first.id}`)
})

// The rule of this product: a person decides on the values that are on screen, and on no others.

test('values that somebody else saved are not approved before they were shown', async ({ page, request }) => {
  const invoice = await add(request, 'two-page-eur')
  await open(page, invoice)
  const before = await total(page).inputValue()
  const sent = writes(page)
  await save(request, invoice, { shipping: '1.00', total: '9999.00' })
  await comeBack(page)

  await expect(button(page, 'Show the current values')).toBeVisible()
  await expect(total(page)).toHaveValue(before)
  await button(page, 'Approve invoice').press('Enter')
  await button(page, 'Reject invoice').press('Enter')
  await button(page, 'Show the current values').click()
  await expect(total(page)).toHaveValue('9999.00')
  expect(sent).toEqual([])
  expect((await detail(request, invoice.id)).status).toBe('needs_review')

  await page.getByLabel('Reason').fill('Read them')
  await button(page, 'Approve invoice').click()
  await expect(decision(page, 'Approved by Ana')).toBeVisible()
})

test('"Try again" after a lost approval does not approve what somebody else saved meanwhile', async ({ page, request, server }) => {
  const invoice = await add(request, 'two-page-eur')
  await open(page, invoice)
  const before = await total(page).inputValue()
  await server.stop()
  await button(page, 'Approve invoice').click()
  await expect(page.getByText('The approval may not be saved.')).toBeVisible()

  await server.start()
  await save(request, invoice, { total: '9999.00' })
  await button(page, 'Try again').click()
  await expect(button(page, 'Show the current values')).toBeVisible()
  await expect(total(page)).toHaveValue(before)
  expect((await detail(request, invoice.id)).status).toBe('needs_review')
})

test('"Try reading again" does not take over the values that somebody else typed meanwhile', async ({ page, request }) => {
  // In recorded mode another read cannot help, so the button is only there in live mode. Only the page is told so: the server cannot call a model.
  await page.route('**/api/meta', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), mode: 'live' } })
  })
  const invoice = await add(request)
  await open(page, invoice)
  await save(request, invoice, { invoiceNumber: 'BOB-1' })
  await button(page, 'Try reading again').click()
  await expect(button(page, 'Show the current values')).toBeVisible()
  await expect(page.getByLabel('Invoice number')).toHaveValue('')
  await button(page, 'Show the current values').click()
  await expect(page.getByLabel('Invoice number')).toHaveValue('BOB-1')
})

test('an open copy counts as seen only if it is the one on screen', async ({ page, request }) => {
  const copy = await add(request, 'duplicate')
  const invoice = await add(request, 'clean')
  await open(page, invoice)
  await page.getByLabel('Reason').fill('The other one is a mistake')
  await decide(request, copy, 'reject', 'A mistake')
  const other = await add(request)
  const { fields, supplierId } = invoice
  await save(request, other, { ...fields!, lines: fields!.lines.map((line) => ({ ...line, id: undefined })) }, supplierId)

  await button(page, 'Approve invoice').click()
  await expect(page.getByText('The problems of this invoice changed.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open the other invoice' }).first()).toHaveAttribute('href', `/invoices/${other.id}`)
  expect((await detail(request, invoice.id)).status).toBe('needs_review')
})

test('typed values survive a conflict and are not saved over somebody else', async ({ page, request }) => {
  const invoice = await add(request, 'wrong-total')
  await open(page, invoice)
  await total(page).fill('739.47')
  await save(request, invoice, { dueDate: '2026-12-24' })
  await total(page).press('Enter')
  await expect(page.getByText(changed).first()).toBeVisible()
  await expect(total(page)).toHaveValue('739.47')
  expect((await detail(request, invoice.id)).fields).toMatchObject({ total: '793.47', dueDate: '2026-12-24' })

  await button(page, 'Discard mine and reload').click()
  await expect(total(page)).toHaveValue('793.47')
  await expect(page.getByLabel(/^Due date/)).toHaveValue('2026-12-24')
})

test('leaving with unsaved values asks first', async ({ page, request }) => {
  await open(page, await add(request, 'wrong-total'))
  await total(page).fill('1.00')
  const asked: string[] = []
  page.on('dialog', async (dialog) => {
    asked.push(dialog.type())
    await dialog.dismiss()
  })
  await page.getByRole('link', { name: 'All invoices' }).click()
  await expect.poll(() => asked).toEqual(['beforeunload'])
  await expect(total(page)).toHaveValue('1.00')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 360, height: 740 } })

  test('a browser without a PDF viewer gets a link in place of the document', async ({ page, request }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'pdfViewerEnabled', { value: false }))
    await open(page, await add(request, 'clean'))
    const pane = page.getByRole('complementary', { name: 'Original document' })
    await expect(pane.getByText('This browser cannot show the document here.')).toBeVisible()
    await expect(pane.getByRole('link', { name: 'Open original' })).toBeVisible()
  })

  test('"Go to problem" shows the whole field, clear of the sticky bar', async ({ page, request }) => {
    await open(page, await add(request, 'wrong-total'))
    await button(page, 'Go to problem').click()
    await expect(total(page)).toBeFocused()
    await expect(total(page)).toBeInViewport({ ratio: 1 })
    // Nothing lies over its first or last row of pixels.
    expect(await total(page).evaluate((field) => {
      const { left, width, top, bottom } = field.getBoundingClientRect()
      return [top + 1, bottom - 1].map((y) => document.elementFromPoint(left + width / 2, y) === field)
    })).toEqual([true, true])
  })
})
