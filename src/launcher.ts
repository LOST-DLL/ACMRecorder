import { spawn } from 'node:child_process'
import { createServer, Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { join, dirname } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { Pipe } from './cdp'
import { watchSuggestions } from './suggest'

// Only the instance created here inherits these anonymous Chromium pipes.
// The extension in that instance can start/stop collection, but cannot send debugger commands.
export function launch(
  executable: string,
  appRoot: string,
  profile: string,
  file: string,
  uri: string,
  extensionDir: string,
  onLaunch?: (pipe: Pipe, pid: number) => void,
  openFolder = false,
) {
  const id = randomBytes(20).toString('hex')
  const endpoint = '\\\\.\\pipe\\acm-recorder-' + id
  const source = join(appRoot, 'out/vs/workbench/workbench.desktop.main.js')
  let session: Socket | undefined
  let pipe: Pipe
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy())
    socket.setTimeout(6000, () => socket.destroy())
    socket.once('data', async (line) => {
      if (session || line.toString() !== 'start' || pipe.closed) return socket.destroy()
      socket.setTimeout(0)
      session = socket
      let stop: (() => Promise<void>) | undefined
      const write = (data: object) => {
        if (!socket.destroyed) socket.write(JSON.stringify(data) + '\n')
      }
      socket.once('close', async () => {
        await stop?.()
        if (session === socket) session = undefined
      })
      try {
        stop = await watchSuggestions(pipe, source, uri, write, () => socket.destroy())
        if (socket.destroyed) await stop()
        else write({ type: 'ready' })
      } catch (err) {
        write({ type: 'error', message: err instanceof Error ? err.message : '启动失败' })
        socket.end()
      }
    })
  })
  server.listen(endpoint, () => {
    const env: NodeJS.ProcessEnv = { ...process.env, ACM_SUGGEST_PIPE: id, ACM_SUGGEST_URI: uri }
    for (const key of Object.keys(env))
      if (/^(VSCODE_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$)/i.test(key)) delete env[key]
    const child = spawn(
      executable,
      [
        '--user-data-dir=' + profile,
        '--extensions-dir=' + extensionDir,
        '--new-window',
        '--remote-debugging-pipe',
        '--skip-welcome',
        '--skip-release-notes',
        ...(openFolder ? [dirname(file)] : []),
        file,
      ],
      { env, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
    )
    pipe = new Pipe(child.stdio[3] as Writable, child.stdio[4] as Readable)
    if (child.pid) onLaunch?.(pipe, child.pid)
    const end = () => {
      session?.destroy()
      server.close()
    }
    child.once('exit', end).once('error', end)
    pipe.onEnd = () => session?.destroy()
  })
}
if (require.main === module) {
  const [exe, root, profile, file, uri, extensions, mode] = process.argv.slice(2)
  launch(exe, root, profile, file, uri, extensions, undefined, mode === 'folder')
}
