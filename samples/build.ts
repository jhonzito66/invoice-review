// Renders every samples/<name>/source.html to document.pdf, or document.jpg for the simulated photo.
// Run from the repository root with `node samples/build.ts`. It uses the system fonts of the machine:
// the committed documents were built on macOS, so look at every page again after building elsewhere.
import { readdir, writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 2000 } })

for (const entry of await readdir(import.meta.dirname, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const folder = new URL(`${entry.name}/`, import.meta.url)
  await page.goto(new URL('source.html', folder).href)
  if (entry.name === 'messy-photo') {
    await page.screenshot({ path: new URL('document.jpg', folder).pathname, type: 'jpeg', quality: 80 })
  } else {
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true })
    // A fixed date of the same length keeps the file identical when nothing changed.
    const fixed = pdf.toString('latin1').replace(/(Date \(D:)\d{14}/g, '$120260101000000')
    await writeFile(new URL('document.pdf', folder), fixed, 'latin1')
  }
}

await browser.close()
