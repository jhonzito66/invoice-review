import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createApp } from '../../src/app.ts'

const folder = await mkdtemp(join(tmpdir(), 'invoice-review-web-'))
const root = join(folder, 'dist')
await mkdir(join(root, 'assets'), { recursive: true })
await writeFile(join(root, 'index.html'), '<div id="root"></div>')
await writeFile(join(root, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
await writeFile(join(root, 'assets/index-abc.js'), 'export {}')
await writeFile(join(root, 'assets/index-abc.css'), 'body {}')
await writeFile(join(root, 'assets/font-abc.woff2'), 'font')
await writeFile(join(folder, 'secret.txt'), 'SECRET')

// None of these requests may need the database.
const app = createApp({ pool: undefined as any, samples: new Map(), mode: 'recorded' }, false, root)
after(async () => {
  await app.close()
  await rm(folder, { recursive: true })
})

test('both screens and their files have the right type, caching and security headers', async () => {
  const page = ['text/html; charset=utf-8', 'public, max-age=0'] as const
  const forever = 'public, max-age=31536000, immutable'
  const table = [
    ['/', ...page],
    ['/invoices/3f0c8a52-6f0e-4b43-9d53-0d6c3b1f7a10', ...page],
    ['/favicon.svg', 'image/svg+xml', 'public, max-age=0'],
    ['/assets/index-abc.js', 'application/javascript; charset=utf-8', forever],
    ['/assets/index-abc.css', 'text/css; charset=utf-8', forever],
    ['/assets/font-abc.woff2', 'font/woff2', forever],
  ] as const
  for (const [url, type, caching] of table) {
    const response = await app.inject(url)
    assert.equal(response.statusCode, 200, url)
    assert.equal(response.headers['content-type'], type, url)
    assert.equal(response.headers['cache-control'], caching, url)
    assert.match(String(response.headers['content-security-policy']), /^default-src 'self'/, url)
    assert.equal(response.headers['x-content-type-options'], 'nosniff', url)
    assert.equal((await app.inject({ url, headers: { 'if-none-match': response.headers.etag } })).statusCode, 304, url)
  }
})

test('every other address is a JSON 404, and none leaves the folder', async () => {
  const paths = [
    '/api', '/api/unknown', '/assets', '/assets/', '/assets/old.js', '/invoices', '/invoices/1/2',
    '/../secret.txt', '/assets/../../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/..%5csecret.txt',
    '/invoices/..%2f..%2fsecret.txt/', '//secret.txt',
  ]
  for (const url of paths) {
    const response = await app.inject(url)
    assert.equal(response.statusCode, 404, url)
    assert.equal(response.json().error.code, 'not_found', url)
  }
  // The id in the path never chooses the file.
  assert.equal((await app.inject('/invoices/..%2f..%2fsecret.txt')).body, '<div id="root"></div>')
})

test('the web app is refused to other Host names too', async () => {
  for (const url of ['/', '/assets/index-abc.js']) {
    const response = await app.inject({ url, headers: { host: 'evil.example' } })
    assert.equal(response.statusCode, 403, url)
    assert.equal(response.json().error.code, 'unknown_host', url)
  }
})
