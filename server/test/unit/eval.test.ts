import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock, test, type TestContext } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compare, evaluateStored, price, report, runLive, scoreValues, toRead } from '../../src/eval.ts'
import { type Answer, createClient, model } from '../../src/extractor.ts'
import { loadSamples, samplesFolder } from '../../src/samples.ts'
import { type Extraction, extractionSchema } from '../../src/schema.ts'

// Every connection of this process goes through here, before any DNS lookup. So no test can reach the network.
mock.method(Socket.prototype, 'connect', () => {
  throw new Error('Tests must not use the network')
})

const names = [...(await loadSamples()).values()].map(({ name }) => name)
const readJson = async (url: URL) => JSON.parse(await readFile(url, 'utf8'))
const expected = Object.fromEntries(await Promise.all(names.map(async (name) =>
  [name, extractionSchema.parse(await readJson(new URL(`${name}/expected.json`, samplesFolder)))] as const)))
const clean = expected.clean!

const handWritten = (extraction: Extraction): Answer =>
  ({ origin: 'hand-written', model: 'none', date: '2026-12-29', stopReason: 'end_turn', text: JSON.stringify(extraction), usage: null })
const recorded = (extraction: Extraction): Answer =>
  ({ ...handWritten(extraction), origin: 'recorded', model: 'claude-test', usage: { inputTokens: 1, outputTokens: 1 } })
const stored = (name: string, response: Answer) => ({ ...toRead(name, expected[name]!, response), response })

test('each kind of value has its own rule', () => {
  const table = [
    ['total', '4.20', '4.2', 'correct'],
    ['total', '4.20', '4.21', 'wrong'],
    ['quantity', '60', '60.000', 'correct'],
    ['unitPrice', '0.005', '0.0051', 'wrong'],
    ['supplierName', 'Pebblewick Ltd', 'PEBBLEWICK  LTD', 'correct'],
    ['supplierName', 'Pebblewick Ltd', 'Pebblewick', 'wrong'],
    ['description', 'Box 30 x 20', 'Box 30x20', 'correct'],
    ['invoiceNumber', 'QC-7731', 'qc-7731', 'wrong'],
    ['issueDate', '2026-10-26', '2026-10-27', 'wrong'],
    ['currency', 'USD', 'CAD', 'wrong'],
    ['total', '4.20', null, 'missing'],
    ['supplierName', 'Pebblewick', ' ', 'missing'],
    ['discount', null, '0.00', 'invented'],
    ['discount', null, null, 'correct'],
    ['sku', null, '', 'correct'],
  ] as const
  for (const [name, wanted, actual, score] of table) assert.equal(compare(name, wanted, actual), score, `${name} ${wanted} ${actual}`)
})

test('a wrong, a missing and an invented value are counted separately', () => {
  const answer = { ...clean, total: '1.00', dueDate: null, discount: '5.00', shipping: '6.00' }
  const [evaluation] = evaluateStored([stored('clean', recorded(answer))])
  assert.deepEqual(evaluation!.counts, { correct: 22, wrong: 1, missing: 1, invented: 2, unread: 0 })
  assert.deepEqual(evaluation!.fields.dueDate, { correct: 0, wrong: 0, missing: 1, invented: 0, unread: 0 })
  assert.deepEqual(evaluation!.documents[0]!.differences.map(({ field, score }) => [field, score]),
    [['dueDate', 'missing'], ['discount', 'invented'], ['shipping', 'invented'], ['total', 'wrong']])
  assert.deepEqual(evaluation!.documents[0]!.failedChecks, { expected: [], actual: ['total'] })
})

test('lines are compared by position, and one that only one side has is missing or invented', () => {
  const [first, second, third] = clean.lines
  const scoresOf = (lines: Extraction['lines']) => scoreValues({ expected: clean, extraction: { ...clean, lines } })
    .filter(({ field, score }) => field.startsWith('lines.') && score !== 'correct').map(({ field, score }) => `${field} ${score}`)
  const all = (line: number, score: string) => ['sku', 'description', 'quantity', 'unitPrice', 'amount'].map((name) => `lines.${line}.${name} ${score}`)
  assert.deepEqual(scoresOf([first!, second!]), all(3, 'missing'))
  assert.deepEqual(scoresOf([first!, third!]), [...all(2, 'wrong'), ...all(3, 'missing')])
  // The empty SKU of the extra line is not a value, so it does not count as a correct one either.
  assert.deepEqual(scoresOf([...clean.lines, { ...first!, sku: null }]), all(4, 'invented').slice(1))
  const empty = { sku: null, description: ' ', quantity: null, unitPrice: null, amount: null }
  assert.deepEqual(scoresOf([...clean.lines, empty]), ['lines.4 invented'])
  assert.equal(scoreValues({ expected: clean, extraction: { ...clean, lines: [...clean.lines, { ...first!, sku: null }] } }).length, 26 + 4)
})

test('a failed read counts every value of the document as unread', () => {
  const [evaluation] = evaluateStored([stored('clean', { ...recorded(clean), stopReason: 'refusal' }), stored('injection', recorded(expected.injection!))])
  assert.deepEqual(evaluation!.counts, { correct: 31, wrong: 0, missing: 0, invented: 0, unread: 26 })
  assert.deepEqual(evaluation!.documentsNotRead, ['clean'])
  assert.match(report(evaluation!), /clean .* 26 +not read: refusal/)
})

test('hand-written and recorded answers are never added up, and every table names its origin', () => {
  const evaluations = evaluateStored([
    stored('clean', handWritten(clean)), stored('duplicate', recorded(expected.duplicate!)), stored('injection', handWritten(expected.injection!)),
  ])
  assert.deepEqual(evaluations.map(({ origin, documentsScored }) => [origin, documentsScored]), [['hand-written', 2], ['recorded', 1]])
  const [typed, read] = evaluations.map(report)
  assert.match(typed!, /^HAND-WRITTEN RESPONSES, model: none, date: 2026-12-29, sample size: 2 of 3 documents\nNo model read these documents\./)
  for (const label of ['Document (hand-written)', 'Field (hand-written)', 'All, hand-written']) assert.ok(typed!.includes(label), label)
  assert.ok(!typed!.includes('recorded') && !typed!.includes('claude'))
  assert.match(read!, /^RECORDED RESPONSES, model: claude-test, date: 2026-12-29, sample size: 1 of 3 documents\n.*do not estimate accuracy/)
  assert.ok(!read!.includes('hand-written'))
})

test('answers of two runs are never added up, and each table says what is missing and where the whole run is', () => {
  const evaluations = evaluateStored(names.map((name, index) => stored(name, { ...recorded(expected[name]!), run: index < 4 ? 'first.json' : 'second.json' })))
  assert.deepEqual(evaluations.map(({ run, documentsScored }) => [run, documentsScored]), [['first.json', 4], ['second.json', 2]])
  assert.match(report(evaluations[0]!), /NOT A COMPLETE SET\. Not in this table: two-page-eur, wrong-total\. The whole run is in server\/eval-results\/first\.json\n/)
  const [complete] = evaluateStored(names.map((name) => stored(name, recorded(expected[name]!))))
  assert.doesNotMatch(report(complete!), /NOT A COMPLETE SET/)
})

test('control and invisible characters of an answer are printed as codes', () => {
  const supplierName = 'a\u001b[2J\u007f\u009b\u202e\u200b\u2028\u{e0041}é'
  const [evaluation] = evaluateStored([stored('clean', recorded({ ...clean, supplierName }))])
  assert.ok(report(evaluation!).includes(String.raw`"a\u001b[2J\u{7f}\u{9b}\u{202e}\u{200b}\u{2028}\u{e0041}é"`))
})

test('the stored responses of all samples can be scored', async () => {
  const evaluations = evaluateStored([...(await loadSamples()).values()].map(({ name, response }) => stored(name, response)))
  assert.deepEqual(evaluations.flatMap(({ documents }) => documents.map(({ name }) => name)).sort(), names)
  for (const { documentsNotRead } of evaluations) assert.deepEqual(documentsNotRead, [])
})

type Reply = () => Response | Promise<Response>
const ok = (body: unknown): Reply => () => Response.json(body)
const answer = (extraction: Extraction, stop_reason = 'end_turn') => ok({
  model: 'claude-that-answered', stop_reason, content: [{ type: 'text', text: JSON.stringify(extraction) }],
  usage: { input_tokens: 2500, output_tokens: 700 },
})

async function temporaryFolder(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), 'invoice-review-eval-'))
  t.after(() => rm(path, { recursive: true }))
  return pathToFileURL(`${path}/`)
}

/** runLive with a fake server and copies of the samples. "replies" are for the paid calls, in sample order. */
async function live(t: TestContext, replies: Reply[], confirm = async () => true) {
  const root = await temporaryFolder(t)
  const folder = new URL('samples/', root)
  await cp(samplesFolder, folder, { recursive: true })
  const results = new URL('results/', root)
  // The real ones may be recorded already.
  for (const name of names) await writeFile(new URL(`${name}/response.json`, folder), JSON.stringify(handWritten(expected[name]!)))
  const log = t.mock.method(console, 'log', () => undefined)
  const output = () => log.mock.calls.map(({ arguments: [text] }) => text).join('\n')
  /** Number of paid calls. */
  let calls = 0
  let running = 0
  const client = createClient('SECRET-KEY', async (url) => {
    assert.equal(running++, 0, 'one document at a time')
    await new Promise(setImmediate)
    running--
    if ((url as string).endsWith('/count_tokens')) return Response.json({ input_tokens: 2500 })
    const reply = replies[calls++]
    assert.ok(reply, 'one paid call per document')
    return reply()
  })
  const run = () => runLive({ client, confirm, folder, results })
  const response = (name: string) => readJson(new URL(`${name}/response.json`, folder))
  return { run, output, results, response, calls: () => calls }
}

test('live mode says what it will cost and sends nothing without a yes', async (t) => {
  assert.equal(price.model, model, 'the price is for another model')
  const { run, output, calls, results } = await live(t, [], async () => {
    // Everything the person needs is on the screen before the question. 6 x (60,000 x $4 + 16,000 x $20) / 1,000,000 = $3.36
    for (const text of ['up to 6 paid calls', model, '$3.36', price.checked]) assert.ok(output().includes(text), text)
    return false
  })
  assert.equal(await run(), null)
  assert.equal(calls(), 0)
  await assert.rejects(readdir(results), { code: 'ENOENT' })
})

test('a live run saves every answer as recorded, and a result file', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-02T10:00:00Z') })
  const replies = names.map((name) => answer(expected[name]!))
  const { run, output, results, response } = await live(t, [...replies, ...replies])
  await run()
  for (const name of names) {
    assert.deepEqual(await response(name), {
      origin: 'recorded', model: 'claude-that-answered', date: '2027-01-02', stopReason: 'end_turn',
      text: JSON.stringify(expected[name]), usage: { inputTokens: 2500, outputTokens: 700 }, run: `2027-01-02-${model}.json`,
    }, name)
  }
  const file = new URL(`2027-01-02-${model}.json`, results)
  const text = await readFile(file, 'utf8')
  const result = JSON.parse(text)
  assert.deepEqual([result.origin, result.model, result.date, result.sampleSize, result.documentsNotRead], ['recorded', model, '2027-01-02', 6, []])
  assert.deepEqual(result.counts, { correct: 226, wrong: 0, missing: 0, invented: 0, unread: 0 })
  assert.deepEqual(result.documents[0].response, await response('clean'))
  // 6 x (2,500 x $4 + 700 x $20) / 1,000,000 = $0.144, rounded up
  assert.match(output(), /Used 15000 input and 4200 output tokens, about \$0\.15\./)
  assert.ok(!(text + output()).includes('SECRET'), 'the key is nowhere')

  assert.ok(!output().includes('ALREADY'))
  await run()
  assert.ok(output().includes(`THERE ARE RESULTS ALREADY: 2027-01-02-${model}.json. They stay.`))
  assert.ok(output().includes(`THERE ARE RECORDED RESPONSES ALREADY: ${names.join(', ')}. They will be replaced.`))
  assert.equal((await response('clean')).run, `2027-01-02-${model}-2.json`)
  assert.deepEqual((await readdir(results)).sort(), [`2027-01-02-${model}-2.json`, `2027-01-02-${model}.json`])
  assert.equal(await readFile(file, 'utf8'), text, 'the first result stays')
})

test('a failure midway keeps the paid answers, names what is missing and leaves good responses alone', async (t) => {
  const failed: Reply = () => Response.json({ type: 'error', error: { type: 'x', message: 'SECRET' } }, { status: 500 })
  const { run, output, results, response } = await live(t, [
    answer(expected.clean!), failed, answer(expected.injection!, 'refusal'), ...names.slice(3).map((name) => answer(expected[name]!)),
  ])
  const evaluation = await run()
  assert.equal((await response('clean')).origin, 'recorded')
  assert.equal((await response('wrong-total')).origin, 'recorded')
  for (const name of ['duplicate', 'injection']) assert.deepEqual(await response(name), handWritten(expected[name]!), name)

  const [file] = await readdir(results)
  const result = await readJson(new URL(file!, results))
  assert.deepEqual(result, JSON.parse(JSON.stringify(evaluation)))
  assert.deepEqual(result.documentsNotRead, ['duplicate', 'injection'])
  assert.deepEqual(result.documents.slice(1, 3).map((one: any) => one.failure.error), ['server_error', 'refusal'])
  assert.equal(result.documents[2].response.stopReason, 'refusal', 'a refused answer was paid for, so it is kept here')
  assert.equal(result.counts.unread, 26 + 31)
  assert.match(output(), /INCOMPLETE\. Not read: duplicate, injection$/)
  assert.ok(!output().includes('SECRET'))
})

test('a run that is stopped midway has every answer so far on disk', async (t) => {
  // The third paid call sees the files as they would be after Ctrl-C at that moment.
  let atThird: any[] = []
  const { run, results, response } = await live(t, names.map((name, index) => async () => {
    if (index === 2) atThird = [await readJson(new URL((await readdir(results))[0]!, results)), await response('duplicate')]
    return answer(expected[name]!)()
  }))
  await run()
  const [result, duplicate] = atThird
  assert.deepEqual(result.documentsNotRead, names.slice(2))
  assert.deepEqual(result.documents.slice(2).map((one: any) => one.failure.error), ['interrupted', 'not_attempted', 'not_attempted', 'not_attempted'])
  assert.equal(duplicate.origin, 'recorded')
})

test('the command spends money only with the flag, a key and a "yes"', async (t) => {
  // A copy, because the command writes next to itself. Every connection attempt is printed and refused.
  const root = await temporaryFolder(t)
  const project = new URL('../../../', import.meta.url)
  await mkdir(new URL('server/', root))
  await cp(new URL('server/src/', project), new URL('server/src/', root), { recursive: true })
  await cp(new URL('package.json', project), new URL('package.json', root))
  await cp(samplesFolder, new URL('samples/', root), { recursive: true })
  await symlink(new URL('node_modules', project), new URL('node_modules', root))
  await writeFile(new URL('block.mjs', root), `import { Socket } from 'node:net'
    Socket.prototype.connect = () => { console.log('CONNECT'); throw new Error('Tests must not use the network') }`)
  const run = (args: string[], input: string, env = {}) => {
    const { status, stdout, stderr } = spawnSync(process.execPath,
      ['--import', new URL('block.mjs', root).href, fileURLToPath(new URL('server/src/eval.ts', root)), ...args],
      { input, env, encoding: 'utf8', timeout: 20_000 })
    return { status, stdout, stderr, attempts: stdout.split('CONNECT').length - 1 }
  }
  const key = { ANTHROPIC_API_KEY: 'SECRET-KEY' }

  for (const input of ['y\n', 'YES\n', '\n', '']) {
    const { status, stdout, stderr, attempts } = run(['--live'], input, key)
    assert.deepEqual([status, stderr, attempts], [0, '', 0], JSON.stringify(input))
    assert.match(stdout, /Stopped\. Nothing was sent\.\n$/)
  }
  const stored = run([], 'yes\n', { ...key, EXTRACTOR: 'live' })
  assert.deepEqual([stored.status, stored.attempts], [0, 0])
  assert.match(stored.stdout, /RESPONSES, model: /)
  assert.doesNotMatch(stored.stdout, /LIVE:/)
  const noKey = run(['--live'], 'yes\n')
  assert.deepEqual([noKey.status, noKey.attempts, noKey.stdout], [1, 0, ''])
  assert.match(noKey.stderr, /^--live needs ANTHROPIC_API_KEY\..*\n$/)
  assert.ok(!(await readdir(new URL('server/', root))).includes('eval-results'))

  const blocked = run(['--live'], 'yes\n', key)
  assert.deepEqual([blocked.status, blocked.stderr, blocked.attempts], [1, '', names.length], 'one free count per document, and no second try')
  assert.match(blocked.stdout, /INCOMPLETE\. Not read: clean, /)
  assert.ok(!blocked.stdout.includes('SECRET'))
})
