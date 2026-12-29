import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import type { Answer, InvoiceFile } from './extractor.ts'

export const samplesFolder = new URL('../../samples/', import.meta.url)

export type Sample = InvoiceFile & { name: string; fileName: string; response: Answer }

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** The bundled samples in name order, indexed by the SHA-256 of the document. */
export async function loadSamples(folder = samplesFolder): Promise<Map<string, Sample>> {
  const samples = new Map<string, Sample>()
  const entries = await readdir(folder, { withFileTypes: true })
  for (const name of entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()) {
    const files = new URL(`${name}/`, folder)
    const isPhoto = (await readdir(files)).includes('document.jpg')
    const extension = isPhoto ? 'jpg' : 'pdf'
    const bytes = await readFile(new URL(`document.${extension}`, files))
    const response = JSON.parse(await readFile(new URL('response.json', files), 'utf8')) as Answer
    samples.set(sha256(bytes), {
      name, fileName: `${name}.${extension}`, type: isPhoto ? 'image/jpeg' : 'application/pdf', bytes, response,
    })
  }
  return samples
}
