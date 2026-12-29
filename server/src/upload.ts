import type { InvoiceFile } from './extractor.ts'

/** An error the client may see. Anything else becomes a plain 500. */
export class HttpError extends Error {
  statusCode: number
  code: string
  details?: unknown
  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message)
    this.statusCode = statusCode
    this.code = code
    this.details = details
  }
}

export const maxFileSize = 5 * 1024 * 1024

export const tooLarge = () => new HttpError(413, 'file_too_large', 'This file is larger than 5 MB. Choose a smaller one.')

/** From the first bytes. The file name and the browser's type are never trusted. */
export function detectType(bytes: Buffer): InvoiceFile['type'] | null {
  const startsWith = (hex: string, at = 0) => bytes.subarray(at, at + hex.length / 2).toString('hex') === hex
  if (startsWith('255044462d')) return 'application/pdf' // %PDF-
  if (startsWith('89504e470d0a1a0a')) return 'image/png'
  if (startsWith('ffd8ff')) return 'image/jpeg'
  if (startsWith('52494646') && startsWith('57454250', 8)) return 'image/webp' // RIFF, size, WEBP
  return null
}

// shortcut: looks for the /Encrypt entry as plain text and does not parse the PDF. An entry with an escaped name is missed, and
// then the API refuses the file. The same characters in uncompressed page text would be a false alarm. If either happens with
// real files, use a PDF parser.
const encrypted = /\/Encrypt[\s\0]*(\d+[\s\0]+\d+[\s\0]+R|<<)/

/** Returns the detected type, or throws the reason for refusing the file. */
export function checkFile(bytes: Buffer): InvoiceFile['type'] {
  if (bytes.length === 0) throw new HttpError(400, 'empty_file', 'This file is empty. Choose another one.')
  if (bytes.length > maxFileSize) throw tooLarge()
  const type = detectType(bytes)
  if (!type) {
    throw new HttpError(415, 'unsupported_type', 'This is not a PDF, PNG, JPEG or WebP file. The content was checked, not the name.')
  }
  if (type === 'application/pdf' && encrypted.test(bytes.toString('latin1'))) {
    throw new HttpError(415, 'encrypted_pdf', 'This PDF is protected, so it cannot be read. Save a copy without protection and upload that.')
  }
  return type
}

/** Without control and invisible characters: PostgreSQL refuses NUL and half a surrogate pair, and others can disguise the extension. */
export const cleanFileName = (name = '') => name.slice(0, 200).replace(/\p{C}/gu, '').trim() || 'document'

const extensions = {
  'application/pdf': ['.pdf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
}

/** The saved copy always gets the extension of its real type: a PDF named "invoice.html" must not open as a page. */
export function contentDisposition(name: string, type: InvoiceFile['type']) {
  const matches = extensions[type].some((extension) => name.toLowerCase().endsWith(extension))
  const safe = matches ? name : name + extensions[type][0]
  return `inline; filename*=UTF-8''${encodeURIComponent(safe).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase())}`
}
