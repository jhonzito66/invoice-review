import assert from 'node:assert/strict'
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock, test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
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

/** runLive with a fake server and copies of the samples. "replies" are for the paid calls, in sample order. */
async function live(t: TestContext, replies: Reply[], confirm = async () => true) {
  const folder = await mkdtemp(join(tmpdir(), 'invoice-review-eval-'))
  t.after(() => rm(folder, { recursive: true }))
  await cp(samplesFolder, folder, { recursive: true })
  const responses = pathToFileURL(`${folder}/`)
  const results = new URL('results/', responses)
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
  const run = () => runLive({ client, confirm, responses, results })
  const response = (name: string) => readJson(new URL(`${name}/response.json`, responses))
  const original = (name: string) => readJson(new URL(`${name}/response.json`, samplesFolder))
  return { run, output, results, response, original, calls: () => calls }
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
      text: JSON.stringify(expected[name]), usage: { inputTokens: 2500, outputTokens: 700 },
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

  await run()
  assert.deepEqual((await readdir(results)).sort(), [`2027-01-02-${model}-2.json`, `2027-01-02-${model}.json`])
  assert.equal(await readFile(file, 'utf8'), text, 'the first result stays')
})

test('a failure midway keeps the paid answers, names what is missing and leaves good responses alone', async (t) => {
  const failed: Reply = () => Response.json({ type: 'error', error: { type: 'x', message: 'SECRET' } }, { status: 500 })
  const { run, output, results, response, original } = await live(t, [
    answer(expected.clean!), failed, answer(expected.injection!, 'refusal'), ...names.slice(3).map((name) => answer(expected[name]!)),
  ])
  const evaluation = await run()
  assert.equal((await response('clean')).origin, 'recorded')
  assert.equal((await response('wrong-total')).origin, 'recorded')
  for (const name of ['duplicate', 'injection']) assert.deepEqual(await response(name), await original(name), name)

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
  assert.equal(result.documents[2].failure.error, 'not_attempted')
  assert.equal(duplicate.origin, 'recorded')
})
