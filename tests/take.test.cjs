const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { gzipSync } = require('node:zlib')
const {
  convert,
  pack,
  compact,
  summary,
  expand,
  display,
  replay,
  split,
} = require('../dist/take.js')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const ranges = (anchor, head = anchor) => [{ anchor, head }]
const start = (text = '', a = text.length, h = a) => [
  0,
  'session.start',
  {
    schema: 1,
    language: 'cpp',
    mode: 'native',
    eol: 'CRLF',
    ranges: ranges(a, h),
    text,
    nativeSuggestions: false,
    id: 'private-id',
    startedAt: 'private-time',
  },
]
const edit = (tMs, from, to, text, extra = {}) => [
  tMs,
  'edit',
  { changes: [{ from, to, text }], origin: 'unknown', ...extra },
]
const select = (at, a, h = a, origin = 'Keyboard') => [
  at,
  'selection',
  { ranges: ranges(a, h), origin },
]
const end = (at, text, extra = {}) => [
  at,
  'session.end',
  {
    verified: true,
    length: text.length,
    sha256: createHash('sha256').update(text).digest('hex'),
    ...extra,
  },
]
const log = (rows) =>
  Buffer.from(
    rows.map(([tMs, type, data], seq) => JSON.stringify({ seq, tMs, type, data })).join('\n'),
  )
const frames = (t) => {
  const out = []
  replay(t, (s, at) => out.push([at, s.text, s.anchor, s.caret]))
  return out
}
const roundtrip = (r) => {
  const t = expand(JSON.parse(JSON.stringify(pack(r))))
  assert.deepEqual(t, r.take)
  assert.deepEqual(frames(t), frames(r.take))
  return t
}
const sample = {
  v: 1,
  lang: 'cpp',
  eol: 'CRLF',
  text: '',
  ops: [
    [
      'run',
      1119,
      '#include <iost',
      [0, 502, 636, 757, 954, 1020, 1117, 1192, 1353, 1547, 1887, 1974, 2032, 2183],
    ],
    ['edit', 3854, 10, 4, 'iostream>', 19, 19],
    ['edit', 4037, 19, 0, '\r\n', 21, 21],
    ['run', 4445, 'using nam', [0, 119, 210, 329, 474, 601, 697, 814, 928]],
  ],
  partial: true,
}
function fragment() {
  const rows = [start()]
  function type(s, times, pos) {
    for (const [i, c] of [...s].entries()) rows.push(edit(times[i], pos + i, pos + i, c))
  }
  type(
    '#include <iost',
    [
      1119.064, 1620.868, 1755.288, 1876, 2073, 2139, 2236, 2311, 2472, 2666, 3006, 3093, 3151,
      3302.475,
    ],
    0,
  )
  rows.push(edit(3854.075, 10, 14, 'iostream>'), edit(4037.151, 19, 19, '\r\n'))
  type('using nam', [4445, 4564, 4655, 4774, 4919, 5046, 5142, 5259, 5372.957], 21)
  return log(
    rows.flatMap((r, i) =>
      i === 0 || i === 25
        ? [r]
        : [
            r,
            [r[0] + 0.1, 'viewport', { lines: [[0, i < 16 ? 0 : 1]] }],
            select(r[0] + 0.2, r[2].changes[0].from + r[2].changes[0].text.length),
          ],
    ),
  )
}
test('74 行截断旧档逐帧展开，保留原子替换和 CRLF 坐标', () => {
  const bytes = fragment(),
    r = convert(bytes)
  assert.deepEqual(pack(r), sample)
  const t = roundtrip(r)
  assert.equal(t.events.length, 25)
  assert.equal(r.report.rawEvents, 74)
  assert.equal(r.report.tailEstimated, true)
  assert.equal(r.report.complete, false)
  assert.equal(summary(r).asciiEditIntervalsMs.samples, 21)
  const final = replay(t)
  assert.deepEqual(final, { text: '#include <iostream>\r\nusing nam', anchor: 30, caret: 30 })
  assert.deepEqual(display(final), {
    text: '#include <iostream>\nusing nam',
    anchor: 29,
    caret: 29,
  })
  const clip = convert(bytes, 3854, 4037)
  assert.deepEqual(clip.take.initial, { text: '#include <iost', caret: 14, anchor: 14 })
  assert.deepEqual(roundtrip(clip).events, t.events.slice(14, 16))
  assert.deepEqual(pack(convert(gzipSync(bytes))), sample)
  assert.ok(!JSON.stringify(summary(r)).includes('iostream'))
  assert.ok(!JSON.stringify(pack(r, true)).includes('private-'))
})
test('括号中点、反向选区、快速独立移动、撤销重做和相同毫秒', () => {
  const r = convert(
    log([
      start(),
      edit(0, 0, 0, '()'),
      select(0.01, 1),
      select(0.02, 2, 0),
      edit(0.03, 0, 2, '中😀'),
      select(0.04, 3),
      select(0.06, 1),
      edit(10.49, 0, 3, '()', { origin: 'undo', ranges: ranges(2, 0) }),
      edit(10.5, 0, 2, '中😀', { origin: 'redo', ranges: ranges(3) }),
      end(20, '中😀'),
    ]),
  )
  const t = roundtrip(r)
  assert.deepEqual(frames(t), [
    [0, '', 0, 0],
    [1, '()', 1, 1],
    [2, '()', 2, 0],
    [3, '中😀', 3, 3],
    [4, '中😀', 1, 1],
    [10, '()', 2, 0],
    [11, '中😀', 3, 3],
  ])
  assert.deepEqual(
    t.events.map((e) => e.kind),
    ['edit', 'cursor', 'edit', 'cursor', 'undo', 'redo'],
  )
  assert.equal(r.report.corrections, 4)
  assert.equal(r.report.pairedCount, 1)
  assert.equal(r.report.complete, true)
})
test('旧坐标批量修改、非末尾初始主选区和末尾快照', () => {
  const tail = convert(log([start(), edit(5, 0, 0, '()'), end(90, '()', { ranges: ranges(1) })]))
  assert.deepEqual(frames(roundtrip(tail)), [
    [0, '', 0, 0],
    [5, '()', 1, 1],
  ])
  assert.equal(tail.report.tailEstimated, false)
  const r = convert(
    log([
      start('a😀b\r\ncd', 3, 1),
      [
        5,
        'edit',
        {
          changes: [
            { from: 6, to: 8, text: 'z' },
            { from: 1, to: 3, text: 'XYZ' },
          ],
          ranges: [...ranges(0), ...ranges(4, 2)],
          mainIndex: 1,
        },
      ],
      edit(9, 2, 4, '!'),
      end(30, 'aX!b\r\nz', { ranges: ranges(3) }),
    ]),
  )
  const t = roundtrip(r)
  assert.deepEqual(pack(r).sel, [3, 1])
  assert.deepEqual(t.events[0], {
    kind: 'edit',
    at: 5,
    offset: 1,
    remove: 7,
    insert: 'XYZb\r\nz',
    anchor: 4,
    caret: 2,
  })
  assert.equal(r.report.tailEstimated, false)
  assert.equal(replay(t).text, 'aX!b\r\nz')
})
test('粘贴不拆字，保留停顿和鼠标，换行及选择切断连打', () => {
  const literal = convert(
    log([start(), edit(1, 0, 0, 'a', { origin: 'input.paste' }), edit(2, 1, 1, 'b')]),
  )
  assert.equal(pack(literal).ops[0][0], 'edit')
  assert.equal(summary(literal).asciiEditIntervalsMs.samples, 0)
  const r = convert(
    log([
      start(),
      edit(1, 0, 0, 'a'),
      edit(3000, 1, 1, 'b'),
      edit(3001, 2, 2, '()', { origin: 'input.paste' }),
      select(3002, 3, 3, 'Mouse'),
      edit(3030, 3, 3, '中文'),
      edit(4000, 5, 5, '\r\n'),
      select(4001, 7, 3),
    ]),
  )
  assert.deepEqual(pack(r).ops[0], ['run', 1, 'ab', [0, 2999]])
  assert.equal(roundtrip(r).events.length, 7)
  assert.deepEqual(summary(r).pauses, [[1, 2999]])
  assert.equal(summary(r).asciiEditIntervalsMs.samples, 0)
})
test('缺行、损坏、重置、乱序、时间倒退与校验失败', () => {
  const rows = log([start(), edit(1, 0, 0, 'x'), select(2, 1), end(3, 'x')])
    .toString()
    .split('\n')
  const read = (...lines) => convert(Buffer.from(lines.join('\n')))
  assert.equal(read(rows[0], rows[2], rows[3]).take.events.length, 0)
  assert.ok(read(rows[0], rows[1], '{').take.partial)
  assert.ok(read(rows[0], rows[1], rows[1]).take.partial)
  assert.ok(convert(log([start(), [1, 'document.reset', { text: 'bad' }]])).take.partial)
  assert.equal(replay(read(rows[3], rows[2], rows[1], rows[0]).take).text, 'x')
  assert.equal(
    convert(log([start(), edit(4, 0, 0, 'x'), edit(3, 1, 1, 'a')])).report.corrections,
    1,
  )
  assert.throws(() => convert(log([start(), end(3, 'bad')])), /校验失败/)
})
test('拒绝原文、编辑、光标和简写越界', () => {
  for (const rows of [
    [start('a'.repeat(65537))],
    [start(), edit(1, 0, 1, '')],
    [start(), select(1, 1)],
    [
      start('ab'),
      [
        1,
        'edit',
        {
          changes: [
            { from: 1, to: 2, text: '' },
            { from: 0, to: 2, text: '' },
          ],
        },
      ],
    ],
  ])
    assert.throws(() => convert(log(rows)))
  for (const op of [
    ['run', 0, 'x', [0]],
    ['run', 1, 'xx', [0, 0]],
    ['run', 1, 'x', [3]],
    ['run', 1, '😀', [0, 1]],
    ['run', 1, '\n', [0]],
    ['cursor', 3, 1, 1],
    ['edit', 1, 2, 0, 'x', 1, 1],
    ['key', 1, 0, 0, 'x', 1, 1],
  ])
    assert.throws(() => expand({ ...sample, ops: [op] }))
})

test('长录制按动作分段，重建全文、选区和相对时间', () => {
  const t = convert(
    log([
      start(),
      ...Array.from({ length: 10001 }, (_, i) => edit(i + 1, i, i, 'x')),
      select(86450000, 20, 19),
    ]),
  ).take
  assert.throws(() => compact(t))
  const parts = split(t)
  assert.equal(parts.length, 3)
  const restored = []
  for (const [i, { take, baseMs }] of parts.entries()) {
    if (i) assert.deepEqual(take.initial, replay(parts[i - 1].take))
    assert.ok(take.partial)
    restored.push(...take.events.map((e) => ({ ...e, at: e.at + baseMs })))
  }
  assert.deepEqual(restored, t.events)
  const text = 'x'.repeat(65536)
  const big = convert(
    log([start(text), ...Array.from({ length: 9 }, (_, i) => edit(i + 1, 0, text.length, text))]),
  ).take
  assert.equal(split(big).length, 2)
})
test('原生实录候选去重、确认索引及目标扩展命令，剔除敏感元数据', () => {
  for (const name of ['native', 'practice', 'native-suggest']) {
    const r = convert(fs.readFileSync('examples/' + name + '.jsonl'))
    const c = pack(r, true),
      s = c.signals
    assert.deepEqual(expand(c), roundtrip(r))
    assert.ok(
      !/eventTimeMs|startedAt|editorVersion|detail|extension\.invoke|terminal\./.test(
        JSON.stringify(c),
      ),
    )
    if (name === 'native') {
      assert.deepEqual(
        s.events.map((e) => e[3]),
        ['cph.runTestCases', 'code-runner.run', 'code-runner.stop'],
      )
    } else if (name === 'native-suggest') {
      assert.equal(s.lists.length, 1)
      assert.equal(s.labels.length, 5)
      assert.equal(pack(r, true, true).signals.labels.length, 128)
      assert.equal(s.events.filter((e) => e[2] === 'list').length, 4)
      assert.deepEqual(
        s.events.filter((e) => e[2] === 'accept').map((e) => e[3]),
        [1, 1, 4],
      )
    }
  }
})
test('离线 CLI 读 gzip、导出、还原、不覆盖、默认无代码', () => {
  fs.mkdirSync('.cache', { recursive: true })
  const dir = fs.mkdtempSync('.cache/cli-')
  const run = (...args) =>
    execFileSync(process.execPath, [path.resolve('tools/take.cjs'), ...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: 'pipe',
    })
  const src = path.resolve('examples/native.jsonl')
  assert.ok(!run(src).includes('main()'))
  run(src, 'gzip', 'x.gz')
  run('x.gz', 'v1', 'v.json')
  run('v.json', 'pack', 'c.json')
  run('c.json', 'expand', 'e.json')
  run('e.json', 'restore', 'main.cpp')
  assert.deepEqual(fs.readFileSync(dir + '/e.json'), fs.readFileSync(dir + '/v.json'))
  assert.equal(fs.readFileSync(dir + '/main.cpp', 'utf8'), 'int main(){} // test')
  assert.throws(() => run(src, 'gzip', 'x.gz'))
})

test('紧凑录制按行排序，同毫秒、缺行、截断与旧档兼容', () => {
  const { shrink, readRows } = require('../dist/take.js')
  const verify = require('../tools/verify.cjs')
  for (const name of ['native', 'native-suggest', 'practice']) {
    const old = fs.readFileSync('examples/' + name + '.jsonl', 'utf8')
    const raw = shrink(old)
    assert.equal(shrink(raw), raw)
    assert.ok(!raw.includes('"seq":') && !raw.includes('"tMs":'))
    assert.deepEqual(verify(raw).counts, verify(old).counts)
    assert.deepEqual(
      readRows(raw).map((r) => [r.seq, r.tMs, r.type]),
      readRows(old).map((r) => [r.seq, Math.round(r.tMs), r.type]),
    )
    assert.deepEqual(roundtrip(convert(gzipSync(raw))), roundtrip(convert(Buffer.from(old))))
    for (const row of readRows(raw)) {
      if (row.data.eventTimeMs != null) assert.ok(Number.isInteger(row.data.eventTimeMs))
      if (row.data.items) assert.ok(row.data.items.length <= 5)
    }
    const lines = raw.trim().split('\n')
    assert.throws(() => readRows([lines[0], ...lines.slice(2)].join('\n')), /缺行|校验/)
    assert.throws(() => readRows(raw.replace(lines[1], lines[1] + ' ')), /校验/)
    assert.equal(convert(Buffer.from(lines.slice(0, -1).join('\n'))).report.complete, false)
  }
  const old = log([
    start(),
    edit(1.6, 0, 0, '😀'),
    select(1.8, 2),
    edit(2.2, 2, 2, '!'),
    end(3, '😀!'),
  ])
  const tiny = shrink(old.toString())
  assert.deepEqual(
    readRows(tiny).map((e) => e.tMs),
    [0, 2, 2, 2, 3],
  )
  assert.deepEqual(roundtrip(convert(Buffer.from(tiny))), convert(old).take)
})
test('最多五项，移出、返回、直接点选和初始高亮都保留原排名', () => {
  const { shrink, readRows } = require('../dist/take.js')
  const listId = 1
  const items = Array.from({ length: 1000 }, (_, i) => ({ label: 'opt' + i, detail: 'unused' }))
  const old = log([
    start(),
    [1, 'completion.list', { listId, index: 99, items }],
    [2, 'completion.highlight', { listId, index: 401 }],
    [3, 'completion.highlight', { listId, index: 4 }],
    [4, 'completion.accept', { listId, index: 567, label: 'opt567' }],
    [5, 'completion.close', { listId }],
    end(6, ''),
  ])
  const tiny = shrink(old.toString())
  assert.ok(!tiny.includes('unused') && !tiny.includes('opt998'))
  const rows = readRows(tiny)
  for (const [i, rank] of [99, 401, 4, 567].entries()) {
    const d = rows[i + 1].data
    assert.equal(d.items.length, 5)
    assert.equal(d.items[4].label, 'opt' + rank)
    assert.equal(d.originalIndex ?? d.index, rank)
    assert.equal(d.total, 1000)
  }
  const { signals } = pack(convert(Buffer.from(tiny)), true)
  assert.ok(signals.lists.every((l) => l.length === 5))
  assert.equal(signals.events.find((e) => e[2] === 'accept')[3], 4)
  assert.ok(require('../tools/verify.cjs')(tiny).verified)
})
