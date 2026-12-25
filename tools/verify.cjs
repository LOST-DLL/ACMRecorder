const fs = require('node:fs')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')

function verify(raw) {
  const events = require('../dist/take.js').readRows(raw)
  const first = events[0],
    last = events.at(-1)
  assert.equal(first.type, 'session.start')
  assert.equal(first.data.schema, 1)
  assert.equal(last.type, 'session.end', '录制没有结束标记')
  let text = first.data.text,
    previous = 0,
    resets = 0
  const counts = {}
  const lists = new Map()
  for (const [i, { seq, tMs, type, data }] of events.entries()) {
    assert.equal(seq, i, '事件序号不连续')
    assert.ok(Number.isFinite(tMs) && tMs >= previous, '时间倒退')
    previous = tMs
    counts[type] = (counts[type] || 0) + 1
    if (type === 'edit') {
      let limit = text.length
      for (const change of data.changes) {
        const { from, to } = change
        assert.ok(
          Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to >= from && to <= limit,
        )
        text = text.slice(0, from) + change.text + text.slice(to)
        limit = from
      }
    }
    if (type === 'document.reset') {
      text = data.text
      resets++
    }
    if (type.startsWith('completion.') && data.items) lists.set(data.listId, data.items)
    if (type === 'completion.accept' && data.index !== null)
      assert.equal(lists.get(data.listId)?.[data.index]?.label, data.label, '补全项与记录不一致')
  }
  assert.equal(last.data.length, text.length)
  assert.equal(last.data.sha256, createHash('sha256').update(text).digest('hex'), '回放结果不一致')
  return {
    mode: first.data.mode,
    language: first.data.language,
    durationMs: previous,
    events: events.length,
    verified: last.data.verified,
    reason: last.data.reason,
    resets,
    counts,
    text,
  }
}
if (require.main === module) {
  const [file, out] = process.argv.slice(2)
  if (!file) throw Error('用法  node tools/verify.cjs recording.jsonl [restored.cpp]')
  const bytes = fs.readFileSync(file)
  const raw =
    bytes[0] === 31 && bytes[1] === 139
      ? require('node:zlib').gunzipSync(bytes, { maxOutputLength: 256 * 1024 * 1024 })
      : bytes
  const { text, ...summary } = verify(raw.toString('utf8'))
  console.log(JSON.stringify(summary, null, 2))
  if (out) fs.writeFileSync(out, text, { flag: 'wx' })
  if (!summary.verified || summary.resets) process.exitCode = 2
}
module.exports = verify
