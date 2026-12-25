import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import { Pipe } from './cdp'

// Serialized into the dedicated workbench only for the confirmed editor.
// No providers, editor methods or keybindings are replaced.
function subscribe(binding: any, uri: string) {
  let disposed = false
  const subscriptions: any[] = []
  binding.dispose = () => {
    disposed = true
    for (const sub of subscriptions.splice(0)) sub.dispose()
    delete binding.install
    delete binding.dispose
  }
  binding.install = (editor: any) => {
    if (disposed || editor?.getModel?.()?.uri.toString() !== uri) return
    delete binding.install
    const send = (data: any) => binding(JSON.stringify({ at: Date.now(), ...data }))
    try {
      const controller = editor.getContribution('editor.contrib.suggestController')
      const widget = controller.widget.value,
        list = widget._list
      if (!list?.element || !list?.getFocus) throw Error()
      const target = () => !disposed && editor.getModel()?.uri.toString() === uri
      let active = false,
        generation = 0
      const close = () => {
        generation++
        if (active && !disposed) send({ type: 'close' })
        active = false
      }
      const focus = () => {
        const index = list.getFocus()[0] ?? null
        return { index, extra: index >= 5 ? { label: list.element(index).textLabel } : undefined }
      }
      const listen = (event: any, fn: (e: any) => void) =>
        subscriptions.push(
          event((e: any) => {
            try {
              if (target()) fn(e)
            } catch {
              send({ type: 'fault' })
            }
          }),
        )
      // The controller's listener updates the sorted widget before this listener.
      listen(controller.model.onDidSuggest, (e) => {
        if (e.triggerOptions.shy || controller.model.state === 0) return
        if (!widget._completionModel || !list.length) return close()
        if (e.isFrozen && active) return
        generation++
        active = true
        const items = []
        for (let i = 0; i < Math.min(5, list.length); i++)
          items.push({ label: list.element(i).textLabel })
        send({ type: 'list', ...focus(), total: list.length, items })
      })
      listen(widget.onDidFocus, () => {
        if (!active) return
        // Initial focus fires synchronously inside showSuggestions. A new
        // list already contains its focus, so suppress just that duplicate.
        const before = generation,
          packet = { type: 'highlight', at: Date.now(), ...focus() }
        queueMicrotask(() => {
          if (before === generation && target()) send(packet)
        })
      })
      listen(controller.onWillInsertSuggestItem, ({ item }) => {
        if (!active) return
        const index = widget._completionModel?.items.indexOf(item) ?? -1
        send({ type: 'accept', index: index >= 0 ? index : null, label: item.textLabel })
      })
      listen(widget.onDidHide, close)
      subscriptions.push(editor.onDidChangeModel(close))
      subscriptions.push(
        editor.onDidDispose(() => {
          if (!disposed) send({ type: 'fault' })
        }),
      )
      send({ type: 'installed' })
    } catch {
      send({ type: 'fault' })
    }
  }
}

export async function watchSuggestions(
  pipe: Pipe,
  sourcePath: string,
  uri: string,
  send: (packet: any) => void,
  closed: () => void,
) {
  const source = fs.readFileSync(sourcePath, 'utf8')
  const anchor = 'this._codeEditorService.registerDecorationType(`exthost-api-'
  const pos = source.indexOf(anchor)
  if (pos < 0 || pos !== source.lastIndexOf(anchor))
    throw Error('当前版本的 IntelliSense 结构尚未适配')
  const before = source.slice(0, pos)
  const { targetInfos } = await pipe.call('Target.getTargets')
  const pages = targetInfos.filter(
    (t: any) =>
      t.type === 'page' &&
      /^vscode-file:\/\/vscode-app\/.*\/workbench(?:-dev)?\.html(?:[?#]|$)/.test(t.url),
  )
  if (pages.length !== 1)
    throw Error('请只打开一个 ACM 专用窗口。检测到 ' + pages.length + ' 个工作台')
  const { sessionId } = await pipe.call('Target.attachToTarget', {
    targetId: pages[0].targetId,
    flatten: true,
  })
  const name = 'acmSuggest' + randomBytes(16).toString('hex')
  let scriptId = '',
    context = 0,
    ended = false,
    ready = false
  const run = (method: string, params = {}) => pipe.call(method, params, sessionId)
  let installed: (ok: boolean) => void = () => {}
  const evaluate = (expression: string) =>
    run('Runtime.evaluate', { expression, contextId: context })
  const stop = async () => {
    if (ended) return
    ended = true
    pipe.onEvent = undefined
    if (context) {
      await evaluate('globalThis.' + name + '?.dispose?.()').catch(() => {})
      await run('Runtime.removeBinding', { name }).catch(() => {})
    }
    await pipe.call('Target.detachFromTarget', { sessionId }).catch(() => {})
  }
  pipe.onEvent = (method, p, sid) => {
    if (method === 'Target.detachedFromTarget' && p.sessionId === sessionId) {
      if (!ended) closed()
      return
    }
    if (sid !== sessionId) return
    if (method === 'Debugger.scriptParsed' && p.url.endsWith('/workbench.desktop.main.js')) {
      scriptId = p.scriptId
      context = p.executionContextId
    }
    if (method === 'Runtime.bindingCalled' && p.name === name && p.executionContextId === context) {
      try {
        const packet = JSON.parse(p.payload)
        if (packet.type === 'installed') installed(true)
        else if (packet.type === 'fault') {
          if (ready) closed()
          else installed(false)
        } else if (ready) send(packet)
      } catch {
        closed()
      }
    }
  }
  try {
    await run('Debugger.enable')
    if (!scriptId) throw Error('无法定位 VS Code 编辑器脚本')
    await run('Runtime.addBinding', { name, executionContextId: context })
    const result = await evaluate(
      '(' + subscribe.toString() + ')(globalThis.' + name + ',' + JSON.stringify(uri) + ')',
    )
    if (result.exceptionDetails) throw Error('无法初始化补全事件订阅')
    // One inert decoration registration gives access to the active editor.
    // Remove this logpoint and disable the debugger before the first keystroke.
    const location = {
      scriptId,
      lineNumber: before.split('\n').length - 1,
      columnNumber: pos - before.lastIndexOf('\n') - 1,
    }
    const condition =
      '(globalThis.' + name + '.install?.(this._editorService.activeTextEditorControl),false)'
    const { breakpointId, actualLocation: l } = await run('Debugger.setBreakpoint', {
      location,
      condition,
    })
    if (
      l.lineNumber !== location.lineNumber ||
      Math.abs(l.columnNumber - location.columnNumber) > 50
    )
      throw Error('无法定位当前编辑器')
    const warmed = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 5500)
      installed = (ok) => {
        clearTimeout(timer)
        resolve(ok)
      }
    })
    send({ type: 'warming' })
    if (!(await warmed)) throw Error('当前编辑器无法订阅补全事件，请确认目标文件在前台')
    await run('Debugger.removeBreakpoint', { breakpointId })
    await run('Debugger.disable')
    ready = true
    return stop
  } catch (err) {
    await stop()
    throw err
  }
}
