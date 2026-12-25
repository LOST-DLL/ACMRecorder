import { Encoder } from './journal'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'

export interface Edit {
  from: number
  to: number
  text: string
}
export type Data = Record<string, unknown>
export type Mode = 'practice' | 'native'

export function applyEdits(text: string, changes: Edit[]) {
  let limit = text.length
  for (const { from, to, text: insert } of changes) {
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < 0 ||
      to > limit ||
      to < from ||
      typeof insert !== 'string'
    )
      throw Error('无效的编辑范围')
    text = text.slice(0, from) + insert + text.slice(to)
    limit = from
  }
  return text
}

export function terminalLine(value: string) {
  const sensitive =
    /password|passwd|passphrase|secret|token|api[-_]?key|authorization|private[-_]?key|bearer\s|:\/\/[^/\s]+:[^/\s]+@|(?:^|\s)(?:-p|-u|--user)\S*|\b(?:login|set-cookie|cookie)\b|\b(?:gh[pousr]_|sk-|AKIA)[\w-]+/i
  const redacted = sensitive.test(value)
  return { command: redacted ? null : value, redacted }
}

export class Session {
  readonly id = randomUUID()
  readonly file: string
  private fd: number | undefined
  private readonly encoder = new Encoder()
  private elapsed = 0
  private readonly clock = performance.now()
  private text: string
  constructor(
    dir: string,
    readonly mode: Mode,
    initial: string,
    metadata: Data,
    readonly startMs = Date.now(),
  ) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.text = initial
    this.file = path.join(
      dir,
      new Date(startMs).toISOString().replace(/[:.]/g, '-') + '-' + this.id + '.jsonl',
    )
    this.fd = fs.openSync(this.file, 'wx', 0o600)
    try {
      this.write(
        'session.start',
        {
          ...metadata,
          schema: 1,
          id: this.id,
          mode,
          startedAt: new Date(startMs).toISOString(),
          text: initial,
        },
        startMs,
      )
    } catch (error) {
      this.close()
      throw error
    }
  }
  write(type: string, data: Data = {}, sourceMs?: number) {
    if (this.fd === undefined) throw Error('录制文件已关闭')
    if (type === 'edit') this.text = applyEdits(this.text, data.changes as Edit[])
    if (type === 'document.reset') this.text = data.text as string
    const t = sourceMs === undefined ? performance.now() - this.clock : sourceMs - this.startMs
    this.elapsed = Math.max(this.elapsed, Math.round(t))
    const line = this.encoder.line(this.elapsed, type, data)
    fs.writeFileSync(this.fd, line)
  }
  matches(text: string) {
    return this.text === text
  }
  finish(reason: string, actual?: string, ranges?: unknown) {
    try {
      const verified = actual !== undefined && this.matches(actual)
      if (actual !== undefined && !verified)
        this.write('document.reset', { text: actual, reason: 'finalSync' })
      this.write('session.end', {
        ranges,
        reason,
        verified,
        length: this.text.length,
        sha256: createHash('sha256').update(this.text).digest('hex'),
      })
    } finally {
      this.close()
    }
  }
  close() {
    if (this.fd !== undefined) {
      const fd = this.fd
      this.fd = undefined
      fs.closeSync(fd)
    }
  }
}
