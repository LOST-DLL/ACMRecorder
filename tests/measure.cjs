const fs = require('node:fs'),
  assert = require('node:assert/strict')
const { gzipSync } = require('node:zlib')
const { convert, pack, replay, expand, summary, display } = require('../dist/take.js')
const verify = require('../tools/verify.cjs')
const size = (o) => Buffer.byteLength(JSON.stringify(o))
function measure(bytes, first = false) {
  const r = convert(bytes)
  const c = pack(r),
    full = pack(r, true)
  for (const val of [c, full]) {
    const decoded = expand(JSON.parse(JSON.stringify(val)))
    assert.deepEqual(decoded, r.take)
    const a = [],
      b = []
    replay(decoded, (s, t) => a.push([s, t]))
    replay(r.take, (s, t) => b.push([s, t]))
    assert.deepEqual(a, b)
  }
  const end = replay(r.take)
  if (first) {
    assert.equal(end.text, '#include <iostream>\r\nusing nam')
    assert.equal(end.caret, 30)
    assert.equal(display(end).caret, 29)
    assert.equal(r.take.events.length, 25)
    assert.equal(r.report.complete, false)
    console.log(c)
  } else {
    assert.equal(end.text, verify(bytes.toString('utf8')).text)
    assert.ok(r.report.complete)
  }
  console.log(summary(r))
  console.log({
    raw: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    v1: size(r.take),
    compact: size(c),
    signals: size(full),
    summary: size(summary(r)),
  })
}
if (process.argv[2]) {
  const input = require('../dist/take.js').rawBytes(fs.readFileSync(process.argv[2]))
  if (input.toString('utf8').trim().split('\n').length === 601 && input[0] === 123)
    measure(Buffer.from(input.toString('utf8').split('\n').slice(0, 74).join('\n')), true)
  measure(input)
} else {
  for (const name of ['native', 'practice', 'native-suggest'])
    measure(fs.readFileSync('examples/' + name + '.jsonl'))
}
