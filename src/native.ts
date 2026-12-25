import * as v from 'vscode'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import type { Data } from './session'
import { prepareRunner } from './runner'

export const lab = !!process.env.ACM_SUGGEST_PIPE

const recorderId = 'acm-local.acm-recorder'
const cphId = 'DivyanshuAgrawal.competitive-programming-helper'
const runnerId = 'formulahendry.code-runner'
const cppIds = ['ms-vscode.cpptools', 'llvm-vs-code-extensions.vscode-clangd']

function extensionId(extension: any) {
  return extension?.packageJSON?.publisher + '.' + extension?.packageJSON?.name
}

function stageExtensions(ctx: v.ExtensionContext, profile: string) {
  const available = new Map(
    v.extensions.all.map((extension) => [extensionId(extension).toLowerCase(), extension]),
  )
  available.set(recorderId, ctx.extension)
  const wanted = new Set([recorderId, cphId.toLowerCase(), runnerId, ...cppIds])
  const queue = [...wanted]
  const paths: string[] = []
  while (queue.length) {
    const id = queue.pop()!
    const extension = available.get(id)
    if (!extension || !fs.existsSync(path.join(extension.extensionPath, 'package.json'))) continue
    const manifest = extension.packageJSON
    for (const entry of manifest.extensionDependencies ?? []) {
      const dependency = entry.toLowerCase()
      if (!wanted.has(dependency)) {
        wanted.add(dependency)
        queue.push(dependency)
      }
    }
    paths.push(extension.extensionPath)
  }
  // Reuse the extension registry on subsequent launches. Keep existing
  // profiles intact, including any manually installed extensions.
  const key = createHash('sha256').update(JSON.stringify(paths.sort())).digest('hex').slice(0, 16)
  const stage = path.join(profile, 'extensions-' + key)
  fs.mkdirSync(stage, { recursive: true, mode: 0o700 })
  for (const source of paths) {
    const destination = path.join(stage, path.basename(source))
    if (fs.existsSync(destination)) {
      if (fs.realpathSync(destination) !== fs.realpathSync(source))
        throw Error('专用扩展目录存在同名冲突')
      continue
    }
    fs.symlinkSync(source, destination, 'junction')
  }
  return { stage }
}
export async function openLab(ctx: v.ExtensionContext) {
  if (lab) throw Error('当前已经是专用窗口，请直接选择「录制当前文件」。')
  const doc = v.window.activeTextEditor?.document
  if (process.platform !== 'win32' || !doc || doc.uri.scheme !== 'file' || v.env.remoteName)
    throw Error('增强录制需要 Windows 本地 VS Code 和一个已保存的本地文件。')
  if (doc.isDirty) throw Error('请先保存当前文件，防止两个窗口的版本不一致。')
  if (ctx.extensionMode !== v.ExtensionMode.Production)
    throw Error('请安装 VSIX 后从普通窗口启动增强录制。')
  const ok = await v.window.showInformationMessage(
    '在独立 VS Code 窗口打开 ' + path.basename(doc.fileName) + '？',
    {
      modal: true,
      detail:
        '专用窗口仅加载录制器、C++、CPH、Code Runner 及其依赖。Code Runner 将在集成终端运行并聚焦输入，同步当前语言的用户级执行命令及保存、选区、工作目录设置。请核实后信任自己的练习目录。点击 ACM 并确认后才录制。请勿同时修改同一文件，结束后关闭专用窗口。',
    },
    '同时打开所在文件夹',
    '仅打开当前文件',
  )
  if (!ok || doc.isClosed || doc.isDirty || doc !== v.window.activeTextEditor?.document) return
  const profile = path.join(ctx.globalStorageUri.fsPath, 'intellisense-profile')
  const staged = stageExtensions(ctx, profile)
  if (v.extensions.getExtension(runnerId)) {
    const config = v.workspace.getConfiguration('code-runner', doc.uri)
    prepareRunner(profile, doc.languageId, (key) => config.inspect(key)?.globalValue)
  }
  const helper = spawn(
    process.execPath,
    [
      path.join(ctx.extensionPath, 'dist/launcher.js'),
      process.execPath,
      v.env.appRoot,
      profile,
      doc.uri.fsPath,
      doc.uri.toString(),
      staged.stage,
      ok === '同时打开所在文件夹' ? 'folder' : 'file',
    ],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'ignore',
      windowsHide: true,
      detached: true,
    },
  )
  helper.on('error', (err) => void v.window.showErrorMessage(err.message))
  helper.once('exit', (code) => {
    if (code) void v.window.showErrorMessage('专用窗口启动失败，请检查 VS Code 安装。')
  })
  helper.unref()
}

export function connectLab(
  uri: string,
  emit: (type: string, data: Data, at?: number) => void,
  disconnected: () => void,
  warming: () => void,
) {
  if (uri !== process.env.ACM_SUGGEST_URI) throw Error('请在专用窗口录制启动时指定的那个文件。')
  const id = process.env.ACM_SUGGEST_PIPE
  if (!id || !/^[a-f0-9]{40}$/.test(id)) throw Error('专用窗口连接无效')
  const socket = createConnection('\\\\.\\pipe\\acm-recorder-' + id)
  const lines = createInterface({ input: socket })
  let disposed = false,
    ready = false,
    listId = 0,
    total = 0,
    items: { label: string }[] = []
  const dispose = () => {
    disposed = true
    lines.close()
    socket.destroy()
  }
  const connected = new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => {
      if (disposed) return
      dispose()
      if (ready) disconnected()
      else reject(error)
    }
    socket.once('connect', () => socket.write('start'))
    socket.once('error', fail)
    socket.once('close', () => fail(Error('专用窗口已断开，请关闭后重新启动。')))
    socket.setTimeout(15000, () => fail(Error('连接原生补全录制超时')))
    lines.on('line', (str) => {
      if (disposed) return
      try {
        const p = JSON.parse(str)
        if (p.type === 'error') return fail(Error(p.message))
        if (p.type === 'warming') return warming()
        if (p.type === 'ready') {
          socket.setTimeout(0)
          ready = true
          resolve()
          return
        }
        if (!ready || !Number.isFinite(p.at)) return
        const meta = { source: 'vscode', eventTimeMs: p.at }
        if (p.type === 'list' && Array.isArray(p.items) && p.items.length) {
          total = p.total
          items = p.items
          emit(
            'completion.list',
            { ...meta, listId: ++listId, index: p.index, total, extra: p.extra, items },
            p.at,
          )
        } else if (items.length) {
          if (p.type === 'highlight' && !p.paused)
            emit('completion.highlight', { ...meta, listId, index: p.index, extra: p.extra }, p.at)
          if (p.type === 'accept') {
            const index =
              items[p.index]?.label === p.label ||
              (Number.isInteger(p.index) && p.index >= 5 && p.index < total)
                ? p.index
                : null
            emit('completion.accept', { ...meta, listId, index, label: p.label }, p.at)
          }
          if (p.type === 'close') {
            emit('completion.close', { ...meta, listId }, p.at)
            items = []
          }
        }
      } catch {
        fail(Error('补全事件解析失败'))
      }
    })
  })
  return { connected, dispose }
}
