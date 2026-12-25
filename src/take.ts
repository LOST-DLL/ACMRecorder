import { readRows, Row, Menu } from './journal'
export { readRows, shrink } from './journal'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { applyEdits, Edit } from './session'
import actions from './actions.json'
export const scenes = ['模板', '声明', 'cin', '算法骨架', '边界推导', '修错']

type Point = { anchor: number; caret: number }
type State = Point & { text: string }
type Change = Point & {
  at: number
  kind: 'edit' | 'undo' | 'redo'
  offset: number
  remove: number
  insert: string
}
type Action = Change | (Point & { at: number; kind: 'cursor' })
type Take = {
  format: 'ubian.take'
  version: 1
  language: string
  initial: State
  events: Action[]
  partial?: true
}
type Run = ['run', number, string, number[]]
type Op =
  | Run
  | ['cursor', number, number, number]
  | [Change['kind'], number, number, number, string, number, number]
type Compact = {
  v: 1
  lang: string
  eol: string
  text: string
  sel?: number[]
  ops: Op[]
  partial?: true
}
const maxTime = 86400000,
  maxEvents = 10000,
  maxBytes = 8388608,
  maxInserted = 524288
const integer = (x: unknown) => Number.isSafeInteger(x) && Number(x) >= 0
const check = (b: unknown, msg: string) => {
  if (!b) throw Error(msg)
}
const same = (x: Point, y: Point) => x.anchor === y.anchor && x.caret === y.caret
const collapsed = (caret: number) => ({ caret, anchor: caret })
function point(text: string, p: Point) {
  check(typeof text === 'string' && text.length <= 65536, '文本超过 65536 个 UTF-16 单元或格式错误')
  check(
    [p.caret, p.anchor].every((n) => integer(n) && n <= text.length),
    '光标或选区越界',
  )
  return { caret: p.caret, anchor: p.anchor }
}
function main(text: string, d: any) {
  const r = d.ranges?.[d.mainIndex ?? 0]
  check(r, '缺少主选区')
  return point(text, { caret: r.head, anchor: r.anchor })
}
function initial(language: string, text: string, p: Point): Take {
  check(typeof language === 'string' && /^[\w+.#-]{1,80}$/.test(language), '无效的语言标识')
  return {
    format: 'ubian.take',
    version: 1,
    language,
    initial: { text, ...point(text, p) },
    events: [],
  }
}
function apply(text: string, e: Action) {
  if (e.kind !== 'cursor') {
    check(
      ['edit', 'undo', 'redo'].includes(e.kind) &&
        integer(e.offset) &&
        integer(e.remove) &&
        e.offset + e.remove <= text.length &&
        typeof e.insert === 'string',
      '无效操作或编辑越界',
    )
    text = text.slice(0, e.offset) + e.insert + text.slice(e.offset + e.remove)
  }
  return { text, ...point(text, e) }
}
export function replay(t: Take, visit?: (s: State, at: number) => void) {
  check(
    t?.format === 'ubian.take' && t.version === 1 && Array.isArray(t.events),
    '需要 Ubian Take v1',
  )
  check(t.events.length <= maxEvents, '事件超过一万，请分段')
  let state = initial(t.language, t.initial.text, t.initial).initial,
    prev = 0,
    inserted = 0
  visit?.(state, 0)
  for (const e of t.events) {
    check(integer(e.at) && e.at > prev && e.at <= maxTime, '时间未严格递增或超过 24 小时')
    state = apply(state.text, e)
    if (e.kind !== 'cursor') inserted += e.insert.length
    visit?.(state, e.at)
    prev = e.at
  }
  check(
    inserted <= maxInserted && Buffer.byteLength(JSON.stringify(t)) <= maxBytes,
    '数据过大，请分段',
  )
  return state
}
export function display(s: State) {
  const lf = (t: string) => t.replace(/\r\n/g, '\n')
  return {
    text: lf(s.text),
    caret: lf(s.text.slice(0, s.caret)).length,
    anchor: lf(s.text.slice(0, s.anchor)).length,
  }
}
function single(p: Point, e: Action): boolean {
  return (
    e.kind === 'edit' &&
    p.anchor === p.caret &&
    e.offset === p.caret &&
    e.remove === 0 &&
    e.insert.length === 1 &&
    /^[ -~]$/.test(e.insert) &&
    same(e, collapsed(e.offset + 1))
  )
}
export function compact(
  t: Take,
  eol = t.initial.text.includes('\r\n') ||
  t.events.some((e) => e.kind !== 'cursor' && e.insert.includes('\r\n'))
    ? 'CRLF'
    : 'LF',
  breaks = new Set<number>(),
  literal = new Set<number>(),
) {
  replay(t)
  const { text, anchor, caret } = t.initial
  const c: Compact = { v: 1, lang: t.language, eol, text, ops: [] }
  if (anchor !== text.length || caret !== text.length) c.sel = [anchor, caret]
  if (t.partial) c.partial = true
  let p: Point = t.initial,
    run: Run | undefined
  for (const e of t.events) {
    if (breaks.has(e.at)) run = undefined
    if (e.kind !== 'cursor' && !literal.has(e.at) && single(p, e)) {
      if (!run) {
        run = ['run', e.at, '', []]
        c.ops.push(run)
      }
      run[2] += e.insert
      run[3].push(e.at - run[1])
    } else {
      run = undefined
      c.ops.push(
        e.kind === 'cursor'
          ? ['cursor', e.at, e.anchor, e.caret]
          : [e.kind, e.at, e.offset, e.remove, e.insert, e.anchor, e.caret],
      )
    }
    p = e
  }
  return c
}
export function expand(c: Compact) {
  check(
    c?.v === 1 &&
      Array.isArray(c.ops) &&
      typeof c.text === 'string' &&
      ['LF', 'CRLF'].includes(c.eol),
    '简写格式错误',
  )
  check(c.sel === undefined || (Array.isArray(c.sel) && c.sel.length === 2), '简写选区错误')
  const t = initial(
    c.lang,
    c.text,
    c.sel ? { anchor: c.sel[0], caret: c.sel[1] } : collapsed(c.text.length),
  )
  if (c.partial) t.partial = true
  for (const op of c.ops) {
    check(Array.isArray(op) && integer(op[1]), '简写操作格式错误')
    const [kind, at] = op
    if (kind === 'run') {
      const [, , s, times] = op
      const p = t.events.at(-1) ?? t.initial
      check(
        op.length === 4 &&
          p.anchor === p.caret &&
          typeof s === 'string' &&
          /^[ -~]+$/.test(s) &&
          Array.isArray(times) &&
          times.length === s.length &&
          times[0] === 0 &&
          s.length + t.events.length <= maxEvents,
        '无效 run',
      )
      for (let i = 0; i < s.length; i++) {
        check(integer(times[i]), 'run 时间错误')
        const offset = p.caret + i
        t.events.push({
          at: at + times[i],
          kind: 'edit',
          offset,
          remove: 0,
          insert: s[i],
          ...collapsed(offset + 1),
        })
      }
    } else if (kind === 'cursor') {
      check(op.length === 4, 'cursor 长度错误')
      t.events.push({ at, kind, caret: op[3], anchor: op[2] })
    } else {
      check(op.length === 7 && ['edit', 'undo', 'redo'].includes(kind), '简写操作错误')
      t.events.push({
        at,
        kind,
        offset: op[2],
        remove: op[3],
        insert: op[4],
        caret: op[6],
        anchor: op[5],
      })
    }
    check(t.events.length <= maxEvents, '简写超过一万事件')
  }
  replay(t)
  return t
}

// Edits are descending offsets into the same old buffer. Keep the whole observed span.
function batch(text: string, changes: Edit[], before: Point) {
  check(Array.isArray(changes) && changes.length, '缺少编辑范围')
  const after = applyEdits(text, changes)
  const offset = changes.at(-1)!.from,
    right = changes[0].to
  const insert = after.slice(offset, right + after.length - text.length)
  let caret = before.caret
  for (const c of changes) {
    if (caret >= c.to) caret += c.from - c.to + c.text.length
    else if (caret >= c.from) caret = c.from + c.text.length
  }
  if (changes.length === 1) caret = offset + insert.length
  return { after, offset, remove: right - offset, insert, caret }
}

// Legacy native events lack a transaction ID. Require a matching structural
// landing. A long delay can veto the match, but timing alone never proves it.
function paired(before: Point, e: Change, d: any, p: Point) {
  if (
    !same(before, collapsed(e.offset)) ||
    e.remove ||
    e.kind !== 'edit' ||
    p.anchor !== p.caret ||
    !['Keyboard', 'unknown', undefined].includes(d.origin)
  )
    return false
  if (['()', '[]', '{}', '""', "''", '\x60\x60'].includes(e.insert)) return p.caret === e.offset + 1
  const lines = e.insert.match(/^(\r?\n[ \t]+)\r?\n[ \t]*$/)
  return !!lines && p.caret === e.offset + lines[1].length
}

export function rawBytes(input: Buffer) {
  return input[0] === 31 && input[1] === 139
    ? gunzipSync(input, { maxOutputLength: 256 * 1024 * 1024 })
    : input
}
export function convert(input: Buffer, from = 0, to = Number.MAX_SAFE_INTEGER) {
  check(integer(from) && integer(to) && from <= to, '片段范围错误')
  const raw = rawBytes(input)
  const warnings: string[] = []
  const content = raw.toString('utf8')
  const rows = readRows(content, warnings)
  for (const [i, row] of rows.entries()) {
    check(
      integer(row?.seq) &&
        Number.isFinite(row.tMs) &&
        row.tMs >= 0 &&
        row.tMs <= Number.MAX_SAFE_INTEGER &&
        typeof row.type === 'string' &&
        row.data &&
        typeof row.data === 'object',
      '第 ' + (i + 1) + ' 行事件格式错误',
    )
  }
  if (rows.some((r, i) => i && r.seq < rows[i - 1].seq)) {
    rows.sort((a, b) => a.seq - b.seq)
    warnings.push('行乱序，已按 seq 排序')
  }
  const start = rows[0]?.data
  check(
    rows[0]?.seq === 0 && rows[0]?.type === 'session.start' && start.schema === 1,
    '需要 schema 1 的 session.start',
  )
  let text: string = start.text
  const take = initial(start.language, text, main(text, start))
  let prev = 0,
    lastMs = 0,
    corrections = 0,
    rounded = 0,
    estimated = 0,
    pairedCount = 0,
    multi = 0,
    consumed = 0,
    ended = false
  let pending:
    { e: Change; before: Point; version?: number; pair: boolean; time: number } | undefined
  const breaks = new Set<number>(),
    literal = new Set<number>(),
    signals: { at: number; n: number; row: Row }[] = []
  const markers: [number, string][] = []
  let boundary = false
  const last = (): Point => take.events.at(-1) ?? take.initial
  function stamp(t: number) {
    const r = Math.round(t),
      at = Math.max(r, prev + 1)
    if (t !== r) rounded++
    if (at !== r) corrections++
    check(integer(at), '时间超出范围')
    prev = at
    return at
  }
  function settle() {
    if (pending) estimated++
    pending = undefined
  }
  function observe(row: Row, final = false) {
    const d = row.data,
      p = main(text, d)
    if (pending) {
      const { e, before, version, pair } = pending
      if (final || same(e, p)) {
        // No selection event followed the last edit. Use the recorded end state
        // without inventing a cursor action at the instant recording stopped.
        Object.assign(e, p)
        pending = undefined
      } else if (
        pair &&
        row.tMs >= pending.time &&
        row.tMs - pending.time <= 100 &&
        (d.version === undefined || version === d.version) &&
        paired(before, e, d, p)
      ) {
        Object.assign(e, p)
        pairedCount++
        pending = undefined
      } else settle()
    }
    if (!same(p, last())) take.events.push({ at: stamp(row.tMs), kind: 'cursor', ...p })
  }
  for (const row of rows) {
    const { seq, tMs, type, data: d } = row
    if (seq !== consumed || ended || type === 'document.reset') {
      warnings.push(
        ended
          ? '结束后还有事件'
          : type === 'document.reset'
            ? '遇到同步重置，停止在重置前'
            : seq < consumed
              ? '重复 seq ' + seq
              : '缺失 seq ' + consumed + ' 至 ' + (seq - 1),
      )
      break
    }
    if (tMs < lastMs) warnings.push('时间倒退 seq ' + seq)
    lastMs = Math.max(lastMs, tMs)
    consumed++
    if (type === 'session.start') {
      check(seq === 0, '重复的开始事件')
      continue
    }
    if (type === 'edit') {
      settle()
      const before = last()
      const { after, offset, remove, insert, caret } = batch(text, d.changes, before)
      if (d.changes.length > 1) multi++
      text = after
      const kind = d.origin === 'undo' || d.origin === 'redo' ? d.origin : 'edit'
      const e: Change = {
        at: stamp(tMs),
        kind,
        offset,
        remove,
        insert,
        ...(d.ranges ? main(text, d) : point(text, collapsed(caret))),
      }
      if (boundary) breaks.add(e.at)
      if (d.changes.length > 1 || /paste|drop|complete/.test(d.origin ?? '')) literal.add(e.at)
      boundary = false
      take.events.push(e)
      if (!d.ranges)
        pending = { e, before, version: d.version, pair: !literal.has(e.at), time: tMs }
    } else if (type === 'selection') observe(row)
    else if (type === 'session.end') {
      ended = true
      if (d.ranges) observe(row, true)
      check(
        d.length === text.length && d.sha256 === createHash('sha256').update(text).digest('hex'),
        '末尾长度或 SHA-256 校验失败',
      )
      if (!d.verified) warnings.push('录制器未核实最终文本')
    } else if (type === 'scene') {
      if (scenes.includes(d.name) && tMs >= from && tMs <= to)
        markers.push([Math.round(tMs), d.name])
    } else if (type.startsWith('completion.') || type === 'extension.invoke') {
      signals.push({ at: Math.round(tMs), n: take.events.length, row })
    } else if (type !== 'viewport' && type !== 'key.up') {
      if (pending) pending.pair = false
      if (!['key.down', 'document.save', 'shortcut'].includes(type)) boundary = true
    }
  }
  const tailEstimated = !!pending
  settle()
  if (!ended) warnings.push('未读到 session.end，仅可预览片段')
  const sliced = from > 0 || to < Number.MAX_SAFE_INTEGER
  if (sliced) {
    let s = take.initial
    for (const e of take.events) {
      if (e.at >= from) break
      s = apply(s.text, e)
    }
    take.initial = s
    take.events = take.events.filter((e) => e.at >= from && e.at <= to)
    warnings.push('手动截取，保留原会话毫秒')
  }
  if (warnings.length) take.partial = true
  const capability =
    start.mode === 'practice' ? 'practice' : start.nativeSuggestions === true ? 'native' : 'off'
  const report = {
    complete: !take.partial,
    rawEvents: consumed,
    rawDurationMs: lastMs,
    sourceBytes: raw.length,
    suggestions: capability,
    lists: signals.filter((s) => s.row.type === 'completion.list').length,
    accepts: signals.filter((s) => s.row.type === 'completion.accept').length,
    rounded,
    corrections,
    estimated,
    tailEstimated,
    pairedCount,
    multi,
    warnings,
    ...(markers.length ? { markers } : {}),
  }
  return {
    take,
    report,
    breaks,
    literal,
    signals,
    eol: start.eol === 'CRLF' ? 'CRLF' : 'LF',
    sliced,
    legacy: content.trimStart().startsWith('{'),
  }
}

type Recording = ReturnType<typeof convert>
export function summary({ take: t, report, breaks, literal }: Recording) {
  let prev: Point = t.initial,
    last = 0,
    typing = false,
    replacements = 0,
    deletions = 0,
    backwardDeletes = 0,
    cursors = 0,
    undo = 0,
    redo = 0
  const samples: number[] = [],
    pauses: number[][] = []
  for (const e of t.events) {
    const gap = e.at - last
    if (last && gap >= 2000) pauses.push([last, gap])
    const isChar = !literal.has(e.at) && single(prev, e)
    if (isChar && typing && !breaks.has(e.at) && gap < 2000) samples.push(gap)
    typing = isChar
    if (e.kind === 'cursor') cursors++
    else if (e.kind === 'undo') undo++
    else if (e.kind === 'redo') redo++
    else if (e.remove) {
      if (e.insert) replacements++
      else {
        deletions++
        if (prev.anchor === prev.caret && prev.caret === e.offset + e.remove) backwardDeletes++
      }
    }
    prev = e
    last = e.at
  }
  samples.sort((a, b) => a - b)
  const q = (p: number) => samples[Math.ceil(samples.length * p) - 1] ?? null
  return {
    ...report,
    events: t.events.length,
    edits: t.events.length - cursors,
    activeSpanMs: last - (t.events[0]?.at ?? 0),
    asciiEditIntervalsMs: { samples: samples.length, p10: q(0.1), p50: q(0.5), p90: q(0.9) },
    pauses,
    replacements,
    deletions,
    backwardDeletes,
    cursors,
    undo,
    redo,
  }
}

// Signals are optional and kept out of the v1 action stream. n = count of preceding
// actions, so list/accept/edit order survives equal millisecond timestamps.
export function pack(r: Recording, withSignals = false, fullLegacyLists = false) {
  const c = compact(r.take, r.eol, r.breaks, r.literal)
  if (!withSignals) return c
  check(!r.sliced, '截取片段时请使用纯编辑简写，避免带出片段外的候选')
  const labels: string[] = [],
    lists: number[][] = [],
    events: unknown[][] = []
  const labelIds = new Map<string, number>(),
    listIds = new Map<string, number>()
  const label = (s: string) => {
    check(typeof s === 'string', '候选标签无效')
    if (/([A-Za-z]:[\\/]|[\\/]|file:)/.test(s)) s = '[路径已隐藏]'
    if (!labelIds.has(s)) {
      labelIds.set(s, labels.length)
      labels.push(s)
    }
    return labelIds.get(s)!
  }
  const menu = r.legacy && !fullLegacyLists ? new Menu() : undefined
  let active: { id: number; items: any[] } | undefined
  for (const {
    at,
    n,
    row: { type, data },
  } of r.signals) {
    const d = menu?.project(type, data) ?? data
    if (type === 'extension.invoke') {
      if (Object.values(actions).includes(d.command)) events.push([at, n, 'call', d.command])
      continue
    }
    if (d.items) {
      const ids = d.items.map((x: any) => label(x.label)),
        key = ids.join(',')
      if (!listIds.has(key)) {
        listIds.set(key, lists.length)
        lists.push(ids)
      }
      active = { id: d.listId, items: d.items }
      events.push([at, n, 'list', listIds.get(key), d.index])
    }
    if (type === 'completion.accept') {
      const i =
        active &&
        active.id === d.listId &&
        integer(d.index) &&
        active.items[d.index]?.label === d.label
          ? d.index
          : null
      events.push([at, n, 'accept', i, label(d.label)])
    } else if (active && active.id === d.listId) {
      if (type === 'completion.highlight') events.push([at, n, 'focus', d.index])
      if (type === 'completion.close') {
        events.push([at, n, 'close'])
        active = undefined
      }
    }
  }
  return { ...c, signals: { source: r.report.suggestions, labels, lists, events } }
}

export function split(t: Take) {
  const parts: { baseMs: number; take: Take }[] = []
  let s = t.initial,
    part = initial(t.language, s.text, s),
    baseMs = 0,
    inserted = 0
  const push = () => {
    if (parts.length || t.partial || part.events.length < t.events.length) part.partial = true
    replay(part)
    parts.push({ baseMs, take: part })
  }
  for (const e of t.events) {
    const len = e.kind === 'cursor' ? 0 : e.insert.length
    if (
      part.events.length >= maxEvents ||
      inserted + len > maxInserted ||
      e.at - baseMs > maxTime
    ) {
      const prev = part.events.at(-1)?.at ?? 0
      if (prev) push()
      baseMs = Math.max(baseMs + prev, e.at - maxTime)
      part = initial(t.language, s.text, s)
      inserted = 0
    }
    part.events.push({ ...e, at: e.at - baseMs })
    inserted += len
    s = apply(s.text, e)
  }
  if (baseMs) part.partial = true
  push()
  return parts
}
