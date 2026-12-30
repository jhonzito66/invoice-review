import { AxeBuilder } from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { add, button, comeBack, decide, decision, expect, file, open, save, test, total } from './app.ts'

/** Soft: one run lists the findings of every state. */
async function scan(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).analyze()
  const found = violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')
  expect.soft(found.map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target).join(', ')}`), state).toEqual([])
}

for (const width of [1440, 360]) {
  test.describe(`${width} px`, () => {
    // Without motion, no colour is measured in the middle of a transition.
    test.use({ viewport: { width, height: 900 }, contextOptions: { reducedMotion: 'reduce' } })

    test('Inbox', async ({ page, request }) => {
      await page.goto('/')
      await expect(page.getByText('No invoices yet.')).toBeVisible()
      await scan(page, 'empty')

      await decide(request, await add(request, 'clean'), 'approve')
      await decide(request, await add(request, 'wrong-total'), 'reject', 'Wrong total')
      await add(request, 'messy-photo')
      await page.reload()
      await button(page, 'Load sample: Clean invoice').click()
      await expect(page.getByText('Already in the list. Open it')).toBeVisible()
      await scan(page, 'list, and a sample that was there before')
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose a file').click()])
      await chooser.setFiles({ ...file('letter.pdf'), buffer: Buffer.from('not a PDF') })
      await expect(page.getByText('This is not a PDF, PNG, JPEG or WebP file.', { exact: true })).toBeVisible()
      await scan(page, 'a refused file')
    })

    test('Review', async ({ page, request }) => {
      await open(page, await add(request))
      await expect(page.getByText('This file has no recorded response.')).toBeVisible()
      await scan(page, 'not read')

      const clean = await add(request, 'clean')
      await open(page, clean)
      await expect(page.getByText('All checks pass')).toBeVisible()
      await scan(page, 'clean')
      await button(page, 'Approve invoice').click()
      await expect(decision(page, 'Approved by Ana')).toBeVisible()
      await scan(page, 'approved')

      await open(page, await add(request, 'duplicate'))
      await expect(page.getByText('1 problem must be fixed before approval.')).toBeVisible()
      await scan(page, 'must fix')

      const wrong = await add(request, 'wrong-total')
      await open(page, wrong)
      await button(page, 'Approve invoice').click()
      await expect(page.getByLabel('Reason')).toBeFocused()
      await scan(page, 'needs a reason, and it is missing')
      await total(page).fill('1.00')
      await button(page, 'Add line').click()
      await scan(page, 'unsaved')
      await save(request, wrong, { dueDate: '2026-12-24' })
      await comeBack(page)
      await expect(button(page, 'Discard mine and reload')).toBeVisible()
      await scan(page, 'changed by somebody else')
    })
  })
}
