import { Readable, Writable } from 'node:stream'

type Reply = { resolve: (data: any) => void; reject: (e: Error) => void }
export class Pipe {
  private id = 0
  private waiting = new Map<number, Reply>()
  private pending = ''
  onEvent?: (method: string, params: any, sessionId: string) => void
  onEnd?: () => void
  closed = false
  constructor(
    private input: Writable,
    output: Readable,
  ) {
    output.setEncoding('utf8')
    output.on('data', (text: string) => {
      const messages = (this.pending + text).split('\0')
      this.pending = messages.pop()!
      for (const raw of messages) {
        if (!raw) continue
        const m = JSON.parse(raw)
        if (!m.id) {
          this.onEvent?.(m.method, m.params, m.sessionId)
          continue
        }
        const row = this.waiting.get(m.id)
        this.waiting.delete(m.id)
        if (m.error) row?.reject(Error(m.error.message))
        else row?.resolve(m.result)
      }
    })
    const end = () => {
      if (this.closed) return
      this.closed = true
      for (const { reject } of this.waiting.values()) reject(Error('录制窗口连接中断'))
      this.waiting.clear()
      this.onEnd?.()
    }
    output.on('end', end).on('error', end).on('close', end)
    input.on('error', end)
  }
  call(method: string, params: object = {}, sessionId?: string) {
    return new Promise<any>((resolve, reject) => {
      if (this.closed) return reject(Error('录制窗口已关闭'))
      const id = ++this.id
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(Error(method + ' 超时'))
      }, 8500)
      this.waiting.set(id, {
        resolve: (data) => {
          clearTimeout(timer)
          resolve(data)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
      })
      this.input.write(JSON.stringify({ id, method, params, sessionId }) + '\0')
    })
  }
}
