import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadSamples } from '../../src/samples.ts'
import { checkFile, cleanFileName, contentDisposition, detectType, maxFileSize } from '../../src/upload.ts'

const pdf = (text = '') => Buffer.from(`%PDF-1.7\n${text}`)

test('the type comes from the first bytes', () => {
  const table = [
    [pdf(), 'application/pdf'],
    [Buffer.from('89504e470d0a1a0a00', 'hex'), 'image/png'],
    [Buffer.from('ffd8ffe0', 'hex'), 'image/jpeg'],
    [Buffer.from('RIFF1234WEBPVP8 '), 'image/webp'],
    [Buffer.from('RIFF1234WAVEfmt '), null],
    [Buffer.from('<html>%PDF-1.7'), null],
    [Buffer.from(' %PDF-1.7'), null],
    [Buffer.from('GIF89a'), null],
    [Buffer.from('%PD'), null],
    [Buffer.alloc(0), null],
  ] as const
  for (const [bytes, type] of table) assert.equal(detectType(bytes), type, bytes.toString('latin1'))
})

test('an empty, oversized or foreign file is refused with its own code', () => {
  assert.throws(() => checkFile(Buffer.alloc(0)), { statusCode: 400, code: 'empty_file' })
  assert.throws(() => checkFile(Buffer.from('<html></html>')), { statusCode: 415, code: 'unsupported_type' })
  const largest = Buffer.concat([pdf(), Buffer.alloc(maxFileSize)]).subarray(0, maxFileSize)
  assert.equal(checkFile(largest), 'application/pdf')
  assert.throws(() => checkFile(Buffer.concat([largest, Buffer.from('x')])), { statusCode: 413, code: 'file_too_large' })
})

test('an encrypted PDF is refused, wherever the entry is', () => {
  for (const entry of ['/Encrypt 12 0 R', '/Encrypt\r\n12 0 R', '/Encrypt<</Filter/Standard>>', '/Encrypt << /V 4 >>']) {
    assert.throws(() => checkFile(pdf(`\xff\xfe trailer <</Size 9 ${entry}/Root 1 0 R>>`)), { statusCode: 415, code: 'encrypted_pdf' }, entry)
  }
  assert.equal(checkFile(pdf('/EncryptMetadata true /Encrypted 1 0 R (How to /Encrypt a file)')), 'application/pdf')
  assert.equal(checkFile(Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.from('/Encrypt 12 0 R')])), 'image/jpeg')
})

test('every bundled sample is accepted with its own type', async () => {
  for (const { name, bytes, type } of (await loadSamples()).values()) assert.equal(checkFile(bytes), type, name)
})

test('a file name loses control and invisible characters, and is never empty', () => {
  assert.equal(cleanFileName('März 1.pdf'), 'März 1.pdf')
  assert.equal(cleanFileName('a\0b\r\nc\u202efdp.exe'), 'abcfdp.exe')
  assert.equal(cleanFileName('a'.repeat(199) + '😀'), 'a'.repeat(199))
  for (const name of [undefined, '', ' \0 ']) assert.equal(cleanFileName(name), 'document')
})

test('the download name cannot break the header or claim another type', () => {
  const table = [
    ['invoice.pdf', 'application/pdf', 'invoice.pdf'],
    ['PHOTO.JPEG', 'image/jpeg', 'PHOTO.JPEG'],
    ['invoice.html', 'application/pdf', 'invoice.html.pdf'],
    ['document', 'image/png', 'document.png'],
    ['a"; x=\'(1)*\r\n.webp', 'image/webp', 'a%22%3B%20x%3D%27%281%29%2A%0D%0A.webp'],
    ['März.pdf', 'application/pdf', 'M%C3%A4rz.pdf'],
  ] as const
  for (const [name, type, encoded] of table) assert.equal(contentDisposition(name, type), `inline; filename*=UTF-8''${encoded}`)
})
