import { createHash } from 'node:crypto'

export type Row = { seq: number; tMs: number; type: string; data: any }
const types: Record<string, string> = {
  b: 'session.start',
  z: 'session.end',
  e: 'edit',
  s: 'selection',
  v: 'viewport',
  l: 'completion.list',
  h: 'completion.highlight',
  a: 'completion.accept',
  c: 'completion.close',
  d: 'key.down',
  u: 'key.up',
  k: 'shortcut',
  f: 'editor.focus',
  w: 'window.focus',
  i: 'extension.invoke',
  r: 'extension.return',
  m: 'scene',
  p: 'document.save',
  x: 'document.reset',
  O: 'terminal.open',
  I: 'terminal.integration',
  S: 'terminal.start',
  E: 'terminal.end',
  C: 'terminal.close',
}
const codes = new Map(Object.entries(types).map(([k, v]) => [v, k]))

// Keep the first four entries stable when the player navigates beyond the fifth.
// An updated snapshot rides on the highlight/accept event, never a fabricated edit.
export class Menu {
  private items: any[] = []
  private fifth = 4
  private id?: number
  private total = 0
  project(type: string, d: any) {
    if (type === 'completion.close') {
      this.items = []
      return d
    }
    const list = type === 'completion.list'
    if (list) {
      this.items = d.items
      this.id = d.listId
      this.fifth = 4
      this.total = d.total ?? this.items.length
    } else if (
      !['completion.highlight', 'completion.accept'].includes(type) ||
      d.listId !== this.id ||
      !this.items.length
    )
      return d
    const { extra, ...result } = d
    const index = d.index
    const outside = Number.isInteger(index) && index >= 5
    const item = extra ?? this.items[index]
    const selected = type === 'completion.accept' ? d.label : item?.label
    const rank = outside && index < this.total && typeof selected === 'string' ? index : 4
    if (outside) {
      result.originalIndex = index
      result.index = rank === 4 ? null : 4
    }
    if (list || rank !== this.fifth) {
      result.total = this.total
      result.items = this.items.slice(0, 5).map(({ label }) => ({ label }))
      if (rank !== 4) result.items[4] = { label: selected }
      this.fifth = rank
    }
    return result
  }
}

const origins = ['unknown', 'Keyboard', 'Mouse', 'Command', 'undo', 'redo']
const origin = (s: string) => (origins.includes(s) ? origins.indexOf(s) : s)
const decodeOrigin = (n: any) => (typeof n === 'number' ? origins[n] : n)
const flags = ['ctrl', 'shift', 'alt', 'meta', 'repeat', 'composing']
const plain = (d: any, keys: string[]) => Object.keys(d).every((k) => keys.includes(k))
function fields(code: string, d: any, base?: number): any[] {
  if (
    code === 'e' &&
    d.changes.length === 1 &&
    plain(d, ['changes', 'version', 'origin', 'ranges'])
  ) {
    const { from, to, text } = d.changes[0]
    return [
      from,
      to,
      text,
      d.version,
      origin(d.origin),
      d.ranges?.map((r: any) => [r.anchor, r.head]),
    ]
  }
  if (code === 's' && d.ranges.length === 1 && plain(d, ['ranges', 'version', 'origin'])) {
    const { anchor, head } = d.ranges[0]
    return [anchor, head, d.version, origin(d.origin)]
  }
  if (code === 'v' && d.lines && plain(d, ['lines'])) return [d.lines]
  if (
    ['d', 'u', 'k'].includes(code) &&
    flags.every((f) => typeof d[f] === 'boolean') &&
    plain(d, [...flags, 'key', 'code', 'location', 'eventTimeMs', 'origin'])
  )
    return [
      d.key,
      d.code,
      flags.reduce((n, f, i) => n + (d[f] ? 1 << i : 0), 0),
      d.location,
      Math.round(d.eventTimeMs),
      d.origin,
    ]
  if (
    ['l', 'h', 'a', 'c'].includes(code) &&
    plain(d, [
      'listId',
      'index',
      'items',
      'label',
      'total',
      'originalIndex',
      'trigger',
      'source',
      'eventTimeMs',
    ]) &&
    (!d.source || d.source === 'vscode') &&
    (base !== undefined) === (d.source === 'vscode') &&
    (base !== undefined) === (d.eventTimeMs !== undefined)
  ) {
    const dt = base === undefined ? undefined : Math.round(d.eventTimeMs) - base || undefined
    const labels = d.items?.map((x: any) => x.label)
    if (code === 'c') return [d.listId, dt]
    if (code === 'a')
      return [d.listId, d.index, d.label, d.originalIndex, d.trigger, labels, d.total, dt]
    return [d.listId, d.index, labels, d.total, d.originalIndex, dt]
  }
  return [d]
}
function unpack(code: string, a: any[], base?: number) {
  if (a[0] && typeof a[0] === 'object' && !Array.isArray(a[0])) return a[0]
  const [x, y, z, v, o, r] = a
  const data: any = {}
  if (code === 'e')
    Object.assign(data, {
      changes: [{ from: x, to: y, text: z }],
      version: v,
      origin: decodeOrigin(o),
      ranges: r?.map(([anchor, head]: number[]) => ({ anchor, head })),
    })
  else if (code === 's')
    Object.assign(data, { ranges: [{ anchor: x, head: y }], version: z, origin: decodeOrigin(v) })
  else if (code === 'v') data.lines = x
  else if (['d', 'u', 'k'].includes(code)) {
    Object.assign(data, { key: x, code: y, location: v, eventTimeMs: o, origin: r })
    flags.forEach((f, i) => (data[f] = !!(z & (1 << i))))
  } else if (['l', 'h', 'a', 'c'].includes(code)) {
    data.listId = x
    if (code === 'a')
      Object.assign(data, {
        label: z,
        originalIndex: v,
        trigger: o,
        items: r?.map((label: string) => ({ label })),
        total: a[6],
      })
    else if (code !== 'c')
      Object.assign(data, {
        items: z?.map((label: string) => ({ label })),
        total: v,
        originalIndex: o,
      })
    const dt = code === 'a' ? a[7] : code === 'c' ? y : r
    if (base !== undefined) Object.assign(data, { source: 'vscode', eventTimeMs: base + (dt ?? 0) })
  } else throw Error('未知字段')
  for (const k in data) if (data[k] == null) delete data[k]
  if (['l', 'h', 'a'].includes(code)) data.index = y ?? null
  return data
}

export class Encoder {
  private menu = new Menu()
  private hash = createHash('sha256')
  private count = 0
  private start?: number
  line(tMs: number, type: string, data: any) {
    const code = codes.get(type) ?? '?'
    const d = this.menu.project(type, data)
    if (code === 'b' && d.nativeSuggestions && Number.isFinite(Date.parse(d.startedAt)))
      this.start = Date.parse(d.startedAt)
    const args =
      code === 'b'
        ? [2, { ...d, schema: undefined }]
        : code === 'z'
          ? [this.count + 1, this.hash.digest('hex'), d]
          : code === '?'
            ? [type, d]
            : fields(code, d, this.start === undefined ? undefined : this.start + Math.round(tMs))
    while (args.length && args.at(-1) === undefined) args.pop()
    const line = JSON.stringify([Math.round(tMs), code, ...args]) + '\n'
    if (code !== 'z') this.hash.update(line)
    this.count++
    return line
  }
}

export function readRows(raw: string, warnings?: string[]): Row[] {
  const rows: Row[] = []
  const hash = createHash('sha256')
  let short = false,
    start: number | undefined
  for (const [seq, line] of raw.trimEnd().split(/\r?\n/).entries()) {
    let a
    try {
      a = JSON.parse(line)
    } catch {
      const error = '第 ' + (seq + 1) + ' 行 JSON 损坏或截断，仅保留此前的连续片段'
      if (!warnings) throw Error(error)
      warnings.push(error)
      break
    }
    if (!seq) short = Array.isArray(a)
    if (short !== Array.isArray(a)) throw Error('不能混用新旧录制格式')
    if (!short) {
      rows.push(a)
      continue
    }
    const [tMs, k, ...args] = a
    if (
      !Number.isSafeInteger(tMs) ||
      tMs < 0 ||
      typeof k !== 'string' ||
      (!seq && (k !== 'b' || args[0] !== 2))
    )
      throw Error('不支持的录制头或时间')
    const type = k === '?' ? args[0] : Object.hasOwn(types, k) ? types[k] : undefined
    if (!type) throw Error('未知事件码')
    if (k === 'z') {
      if (args[0] !== seq + 1 || args[1] !== hash.digest('hex'))
        throw Error('录制缺行、乱序或校验失败')
    } else hash.update(line + '\n')
    const data =
      k === 'b' || k === '?'
        ? args[1]
        : k === 'z'
          ? args[2]
          : unpack(k, args, start === undefined ? undefined : start + tMs)
    if (k === 'b') {
      data.schema = 1 // normalize the journal to the original in-memory model
      if (data.nativeSuggestions && Number.isFinite(Date.parse(data.startedAt)))
        start = Date.parse(data.startedAt)
    }
    rows.push({ seq, tMs, type, data })
  }
  return rows
}

export function shrink(raw: string) {
  const rows = readRows(raw)
  if (!rows.length || rows[0]?.type !== 'session.start' || rows[0].data.schema !== 1)
    throw Error('缺少录制头')
  if (raw.trimStart().startsWith('[')) return raw
  const encoder = new Encoder()
  return rows
    .map(({ seq, tMs, type, data }, i) => {
      if (
        seq !== i ||
        !Number.isFinite(tMs) ||
        tMs < 0 ||
        (i && tMs < rows[i - 1].tMs) ||
        (type === 'session.end' && i !== rows.length - 1)
      )
        throw Error('旧档缺行、乱序或时间异常，请先检查摘要')
      return encoder.line(tMs, type, data)
    })
    .join('')
}
