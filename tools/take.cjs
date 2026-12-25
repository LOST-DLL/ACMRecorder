const fs = require('node:fs')
const path = require('node:path')
const { gzipSync } = require('node:zlib')
const {
  shrink,
  convert,
  rawBytes,
  summary,
  pack,
  replay,
  compact,
  expand,
  split,
} = require('../dist/take.js')
const write = (out, data) =>
  fs.writeFileSync(
    out,
    Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data),
    { flag: 'wx', mode: 0o600 },
  )
function run([input, mode = 'summary', out, from, to, ...extra]) {
  if (
    !input ||
    extra.length ||
    ![
      'summary',
      'v1',
      'compact',
      'signals',
      'gzip',
      'shrink',
      'split',
      'expand',
      'pack',
      'restore',
    ].includes(mode)
  )
    throw Error(
      'node tools/take.cjs 输入文件 [summary|v1|compact|signals|gzip|shrink|split|expand|pack|restore] [输出文件] [起始毫秒 结束毫秒]',
    )
  if (!out && mode !== 'summary') throw Error('请指定新输出文件或分段目录')
  if (from !== undefined && !['compact', 'v1'].includes(mode))
    throw Error('只有 compact 和 v1 支持截取')
  const bytes = fs.readFileSync(input)
  if (mode === 'shrink') return write(out, shrink(rawBytes(bytes).toString('utf8')))
  if (mode === 'gzip') return write(out, gzipSync(rawBytes(bytes), { level: 9 }))
  if (['expand', 'pack', 'restore'].includes(mode)) {
    const obj = JSON.parse(bytes.toString('utf8'))
    const take = obj.v === 1 ? expand(obj) : obj
    const final = replay(take)
    write(out, mode === 'restore' ? final.text : mode === 'pack' ? compact(take) : take)
    console.log(
      JSON.stringify({
        events: take.events.length,
        partial: !!take.partial,
        caret: final.caret,
        anchor: final.anchor,
      }),
    )
    return
  }
  const r = convert(
    bytes,
    from === undefined ? undefined : Number(from),
    to === undefined ? undefined : Number(to),
  )
  const report = summary(r)
  console.log(JSON.stringify(report, null, 2))
  if (mode === 'summary') {
    if (out) write(out, report)
    return
  }
  if (mode === 'split') {
    const parts = split(r.take)
    fs.mkdirSync(out, { mode: 0o700 })
    const index = parts.map(({ baseMs, take }, i) => {
      const file = String(i + 1).padStart(4, '0') + '.take.json'
      write(path.join(out, file), take)
      return { file, baseMs }
    })
    write(path.join(out, 'index.json'), { complete: report.complete, parts: index })
    return
  }
  replay(r.take)
  write(out, mode === 'v1' ? r.take : pack(r, mode === 'signals'))
  console.log('UTF-8 bytes', fs.statSync(out).size)
}
try {
  run(process.argv.slice(2))
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
}
