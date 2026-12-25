import * as v from 'vscode'
import * as fs from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { Session, Data, terminalLine } from './session'
import bindings from './shortcuts.json'
import actions from './actions.json'
import { lab, connectLab, openLab } from './native'
import { convert, pack, replay, summary, rawBytes, scenes, shrink } from './take'
import { gzip } from 'node:zlib'
import { promisify } from 'node:util'

const cphId = 'DivyanshuAgrawal.competitive-programming-helper'
const runnerId = 'formulahendry.code-runner'
const targets = [
  ['C/C++', 'ms-vscode.cpptools'],
  ['CPH', cphId],
  ['Code Runner', runnerId],
] as const

const languages: Record<string, string> = {
  cpp: 'C++',
  python: 'Python',
  java: 'Java',
  c: 'C',
  rust: 'Rust',
  go: 'Go',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
}
const prefix = 'acmRecorder.'
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const contextKey = (key: string, value: boolean) =>
  v.commands.executeCommand('setContext', prefix + key, value)
const selection = (ed: v.TextEditor) =>
  ed.selections.map((s) => ({
    anchor: ed.document.offsetAt(s.anchor),
    head: ed.document.offsetAt(s.active),
  }))

class Recorder implements v.Disposable {
  private session?: Session
  private suggestions?: ReturnType<typeof connectLab>
  private doc?: v.TextDocument
  private shortcuts = false
  private panel?: v.WebviewPanel
  private terminal?: v.Terminal
  private boundRunner?: v.Terminal
  private terminals = new Map<v.Terminal, number>()
  private terminalId = 0
  private executionId = 0
  private invocationId = 0
  private cphCalls = 0
  private runnerCalls = 0
  private lists = 0
  private accepts = 0
  private executions = new Map<v.TerminalShellExecution, number>()
  private statusTimer?: NodeJS.Timeout
  private stopTimer?: NodeJS.Timeout
  private readonly status = v.window.createStatusBarItem(v.StatusBarAlignment.Left, 110)
  private readonly dir: string

  constructor(private ctx: v.ExtensionContext) {
    this.dir = path.join(ctx.globalStorageUri.fsPath, 'recordings')
    const command = (name: string, fn: () => unknown) =>
      v.commands.registerCommand(prefix + name, async () => {
        try {
          if (!v.workspace.isTrusted && name !== 'diagnose') return await this.diagnose()
          return await fn()
        } catch (err) {
          void v.window.showErrorMessage('ACM Recorder · ' + message(err))
        }
      })
    ctx.subscriptions.push(
      this,
      this.status,
      command('diagnose', () => this.diagnose()),
      v.workspace.onDidGrantWorkspaceTrust(() => this.idleStatus()),
      v.extensions.onDidChange(() => this.idleStatus()),
      command('native', () => this.native()),
      command('lab', () => {
        this.available()
        return openLab(ctx)
      }),
      command('practice', () => this.practice()),
      command('stop', () => this.stop()),
      command('scene', async () => {
        const s = this.session
        if (!s) return
        const name = await v.window.showQuickPick(scenes, {
          title: '标记当前场景 · 仅写入原档和摘要',
        })
        if (name && this.session === s) this.log('scene', { name })
      }),
      command('terminal', () => this.openTerminal()),
      command('invoke', () => this.invoke()),
      command('export', () => this.export()),
      command('bindRunner', () => this.bindRunner()),
      ...Object.entries(actions).flatMap(([id, target]) => [
        command('action.' + id, () => this.tool(target)),
        command('key.' + id, () => this.tool(target, id)),
      ]),
      command('folder', async () => {
        fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
        if (!(await v.env.openExternal(v.Uri.file(this.dir)))) throw Error(this.dir)
      }),
      ...Object.entries(bindings).map(([id, target]) =>
        command('key.' + id, () => {
          if (this.shortcuts && this.doc && v.window.activeTextEditor?.document === this.doc) {
            const binding = ctx.extension.packageJSON.contributes.keybindings.find(
              (b: any) => b.command === prefix + 'key.' + id,
            )
            this.log('shortcut', {
              binding: (process.platform === 'darwin' && binding.mac) || binding.key,
              command: target,
            })
          }
          return v.commands.executeCommand(target)
        }),
      ),
      v.workspace.onDidChangeTextDocument((e) => {
        if (e.document !== this.doc || !e.contentChanges.length) return
        const changes = e.contentChanges
          .map((c) => ({ from: c.rangeOffset, to: c.rangeOffset + c.rangeLength, text: c.text }))
          .sort((a, b) => b.from - a.from)
        this.log('edit', {
          changes,
          version: e.document.version,
          origin:
            e.reason === v.TextDocumentChangeReason.Undo
              ? 'undo'
              : e.reason === v.TextDocumentChangeReason.Redo
                ? 'redo'
                : 'unknown',
        })
        if (this.session && !this.session.matches(e.document.getText()))
          this.log('document.reset', { text: e.document.getText(), reason: 'sync' })
      }),
      v.workspace.onDidSaveTextDocument((doc) => {
        if (doc === this.doc) this.log('document.save')
      }),
      v.workspace.onDidCloseTextDocument((doc) => {
        if (doc === this.doc) this.finish('documentClosed', doc.getText())
      }),
      v.window.onDidChangeActiveTextEditor((ed) => {
        if (!this.doc) return this.idleStatus()
        const active = ed?.document === this.doc
        void contextKey('activeFile', active)
        void contextKey('shortcuts', active && this.shortcuts)
        this.log('editor.focus', { active })
      }),
      v.window.onDidChangeTextEditorSelection((e) => {
        if (this.doc === e.textEditor.document)
          this.log('selection', {
            ranges: selection(e.textEditor),
            version: e.textEditor.document.version,
            origin: e.kind ? v.TextEditorSelectionChangeKind[e.kind] : 'unknown',
          })
      }),
      v.window.onDidChangeTextEditorVisibleRanges((e) => {
        if (this.doc === e.textEditor.document)
          this.log('viewport', { lines: e.visibleRanges.map((r) => [r.start.line, r.end.line]) })
      }),
      v.window.onDidChangeWindowState((e) => {
        if (this.session) this.log('window.focus', { active: e.focused })
      }),
      v.window.onDidChangeTerminalShellIntegration((e) => {
        if (this.terminals.has(e.terminal))
          this.log('terminal.integration', { terminalId: this.terminals.get(e.terminal) })
      }),
      v.window.onDidStartTerminalShellExecution((e) => {
        const terminalId = this.terminals.get(e.terminal)
        if (terminalId === undefined) return
        const id = ++this.executionId
        this.executions.set(e.execution, id)
        const line = e.execution.commandLine
        this.log('terminal.start', {
          terminalId,
          id,
          ...terminalLine(line.value),
          confidence: line.confidence,
          trusted: line.isTrusted,
        })
      }),
      v.window.onDidEndTerminalShellExecution((e) => {
        const id = this.executions.get(e.execution)
        const terminalId = this.terminals.get(e.terminal)
        if (terminalId === undefined || id === undefined) return
        this.executions.delete(e.execution)
        this.log('terminal.end', { terminalId, id, exitCode: e.exitCode ?? null })
      }),
      v.window.onDidCloseTerminal((t) => {
        if (!this.terminals.has(t)) return
        if (t === this.terminal) this.terminal = undefined
        if (t === this.boundRunner) this.boundRunner = undefined
        this.log('terminal.close', { terminalId: this.terminals.get(t) })
        this.terminals.delete(t)
      }),
    )
    this.idleStatus()
    if (lab && !v.workspace.isTrusted) {
      void v.window
        .showWarningMessage(
          'ACM 补全窗口处于受限模式，录制已停用。请先确认练习文件或目录安全。',
          '管理工作区信任',
        )
        .then((choice) => {
          if (choice && !v.workspace.isTrusted)
            void v.commands.executeCommand('workbench.trust.manage')
        })
    }
  }

  private extensionStatus() {
    return targets.map(([name, id]) => {
      const ext = v.extensions.getExtension(id)
      const runnerMode =
        ext && id === runnerId
          ? v.workspace
              .getConfiguration('code-runner', v.window.activeTextEditor?.document.uri)
              .get('runInTerminal')
            ? ' · 集成终端'
            : ' · Output（无法输入，请检查工作区的 code-runner.runInTerminal）'
          : ''
      return (
        name +
        ' · ' +
        (ext
          ? ext.packageJSON.version + (ext.isActive ? ' 已启动' : ' 可用，按需启动')
          : ' 当前不可用') +
        runnerMode
      )
    })
  }
  private idleStatus() {
    if (this.session || !lab) return
    const trusted = v.workspace.isTrusted
    const match = v.window.activeTextEditor?.document.uri.toString() === process.env.ACM_SUGGEST_URI
    const ready = trusted && match
    const cpp = v.window.activeTextEditor?.document.languageId === 'cpp'
    const missingCpp =
      cpp &&
      !v.extensions.getExtension('ms-vscode.cpptools') &&
      !v.extensions.getExtension('llvm-vs-code-extensions.vscode-clangd')
    this.status.text = !trusted
      ? '$(shield) ACM · 受限模式，检查信任'
      : !match
        ? '$(info) ACM · 请切回练习文件'
        : '$(record) ACM · 开始补全录制' + (missingCpp ? ' · C++ 扩展不可用' : '')
    this.status.tooltip = [
      ready ? '点击后确认录制当前文件' : '点击检查补全录制环境',
      ...this.extensionStatus(),
    ].join('\n')
    this.status.command = prefix + (ready ? 'native' : 'diagnose')
    this.status.backgroundColor =
      ready && !missingCpp ? undefined : new v.ThemeColor('statusBarItem.warningBackground')
    this.status.show()
  }
  private async diagnose() {
    const trusted = v.workspace.isTrusted
    const choice = await v.window.showInformationMessage(
      trusted ? 'ACM Recorder · 扩展检查' : 'ACM Recorder · 工作区处于受限模式',
      {
        modal: true,
        detail: [
          lab ? '原生补全专用窗口' : '普通窗口，录制原生候选请打开专用窗口。',
          trusted
            ? '工作区已信任。'
            : '录制和部分扩展已停用。点击「管理工作区信任」，只在确认练习目录或文件安全时授予信任，然后切回源文件。',
          ...(lab &&
          v.window.activeTextEditor?.document.uri.toString() !== process.env.ACM_SUGGEST_URI
            ? ['请切回启动时指定的文件。']
            : []),
          ...this.extensionStatus(),
          'ACM Recorder ' + this.ctx.extension.packageJSON.version + ' 已加载',
        ].join('\n'),
      },
      ...(!trusted ? ['管理工作区信任'] : []),
      '查看已安装扩展',
    )
    if (choice === '管理工作区信任') await v.commands.executeCommand('workbench.trust.manage')
    if (choice === '查看已安装扩展')
      await v.commands.executeCommand('workbench.extensions.search', '@installed')
  }
  private log(type: string, data: Data = {}, sourceMs?: number) {
    try {
      this.session?.write(type, data, sourceMs)
      if (type === 'completion.list' || type === 'completion.accept') {
        if (type === 'completion.list') this.lists++
        else this.accepts++
        this.statusTimer ??= setTimeout(() => {
          this.statusTimer = undefined
          this.updateStatus()
        }, 200)
      }
    } catch (error) {
      this.clear()
      void v.window.showErrorMessage('写入失败，已停止录制。' + message(error))
    }
  }
  private begin(session: Session) {
    this.session = session
    this.lists = this.accepts = 0
    this.cphCalls = this.runnerCalls = this.invocationId = 0
    void contextKey('recording', true)
    this.status.command = prefix + 'stop'
    this.updateStatus()
    this.status.tooltip = '点击停止并保存 JSONL。候选计数为列表更新次数及确认次数。'
    this.status.backgroundColor = new v.ThemeColor('statusBarItem.warningBackground')
    this.status.show()
  }
  private updateStatus() {
    const calls = this.cphCalls + this.runnerCalls
    this.status.text =
      '$(record) ACM · ' +
      (this.doc ? '当前文件' : '练习页') +
      '录制中' +
      (this.suggestions ? ' · 原生补全' : this.doc ? ' · 未录候选' : '') +
      (this.suggestions || !this.doc ? ' · 列表 ' + this.lists + ' / 确认 ' + this.accepts : '') +
      (calls ? ' · CPH ' + this.cphCalls + ' / Runner ' + this.runnerCalls : '')
  }
  private clear() {
    this.suggestions?.dispose()
    this.suggestions = undefined
    clearTimeout(this.statusTimer)
    this.statusTimer = undefined
    clearTimeout(this.stopTimer)
    this.stopTimer = undefined
    const s = this.session
    this.session = undefined
    this.doc = undefined
    this.shortcuts = false
    this.terminal = undefined
    this.boundRunner = undefined
    this.terminals.clear()
    this.executions.clear()
    this.status.hide()
    this.idleStatus()
    void contextKey('recording', false)
    void contextKey('shortcuts', false)
    void contextKey('activeFile', false)
    if (s?.mode === 'practice') void this.panel?.webview.postMessage({ kind: 'idle' })
    s?.close()
  }
  private finish(reason: string, text?: string, notify = true, ranges?: unknown) {
    const s = this.session
    if (!s) return
    try {
      const ed = v.window.activeTextEditor
      s.finish(
        reason,
        text,
        ranges ??
          (ed && ed.document === this.doc && !ed.document.isClosed ? selection(ed) : undefined),
      )
      if (notify) {
        const info =
          text === undefined
            ? '录制已中断，已保留收到的事件，末尾可能不完整。'
            : '录制已保存到本机。'
        const counts =
          this.suggestions || !this.doc
            ? ' 候选列表 ' + this.lists + ' 次，确认 ' + this.accepts + ' 次。'
            : ' 本次未录候选。'
        void v.window
          .showInformationMessage(info + counts, '导出录制文件', '打开目录')
          .then((choice) => {
            if (choice === '导出录制文件')
              void this.export(s.file).catch((err) => v.window.showErrorMessage(message(err)))
            if (choice === '打开目录') void v.commands.executeCommand(prefix + 'folder')
          })
      }
    } catch (err) {
      void v.window.showErrorMessage('录制未能完整保存。' + message(err))
    } finally {
      this.clear()
    }
  }
  private stop() {
    if (!this.session || this.stopTimer) return
    if (this.doc) return this.finish('stop', this.doc.getText())
    void this.panel?.webview.postMessage({ kind: 'stop' })
    this.stopTimer = setTimeout(() => this.finish('timeout'), 2500)
  }
  private available() {
    if (this.session) throw Error('请先停止当前录制。')
  }

  private async native() {
    this.available()
    const ed = v.window.activeTextEditor
    if (!ed || !['file', 'untitled', 'vscode-remote'].includes(ed.document.uri.scheme))
      throw Error('请先打开要录制的源文件。')
    const doc = ed.document
    const choice = await v.window.showWarningMessage(
      '录制 ' + path.basename(doc.fileName) + '？',
      {
        modal: true,
        detail:
          (lab
            ? '此专用窗口会通过调试管道记录原生补全候选（每次最多 5 项）、高亮与选择。'
            : '普通窗口不记录候选列表。需要列表请先打开原生补全录制窗口。') +
          '包括粘贴和之后删除的内容。' +
          '将完整代码、修改和光标位置保存到本机。请确认选手知情同意。可转发 CPH、Code Runner 和 6 个编辑快捷键，可能影响自定义键位。也可用编辑器标题栏的 ACM 菜单记录插件操作。',
      },
      '同时记录常用快捷键',
      '录制编辑事件',
      ...(!lab && process.platform === 'win32' && doc.uri.scheme === 'file' && !v.env.remoteName
        ? ['打开原生补全录制窗口']
        : []),
    )
    if (!choice || doc.isClosed || ed !== v.window.activeTextEditor) return
    if (choice === '打开原生补全录制窗口') return openLab(this.ctx)
    this.available()
    const shortcuts = choice === '同时记录常用快捷键'
    const cph = v.extensions.getExtension(cphId)
    const runner = v.extensions.getExtension(runnerId)
    let capture: ReturnType<typeof connectLab> | undefined
    try {
      if (lab) {
        capture = connectLab(
          doc.uri.toString(),
          (type, data, at) => {
            if (this.suggestions === capture) this.log(type, data, at)
          },
          () => {
            if (this.suggestions === capture) {
              this.finish('suggestionsDisconnected', doc.getText())
              void v.window.showErrorMessage('补全连接已断开，已停止录制。')
            }
          },
          () => {
            this.status.text = '$(loading~spin) ACM · 正在准备补全录制'
            v.window.createTextEditorDecorationType({}).dispose()
          },
        )
        await capture.connected
        this.available()
        if (doc.isClosed || ed !== v.window.activeTextEditor)
          throw Error('当前文件已切换，请重新开始录制。')
      }
      const s = new Session(this.dir, 'native', doc.getText(), {
        nativeSuggestions: !!capture,
        editorVersion: v.version,
        language: doc.languageId,
        extensions: { [cphId]: cph?.packageJSON.version, [runnerId]: runner?.packageJSON.version },
        eol: doc.eol === v.EndOfLine.CRLF ? 'CRLF' : 'LF',
        shortcuts,
        ranges: selection(ed),
      })
      this.doc = doc
      this.suggestions = capture
      this.shortcuts = shortcuts
      this.begin(s)
      void contextKey('activeFile', true)
      void contextKey('cph', !!cph)
      void contextKey('runner', !!runner)
      void contextKey('shortcuts', shortcuts)
    } catch (err) {
      capture?.dispose()
      this.idleStatus()
      throw err
    }
  }

  private async practice() {
    if (this.panel) return this.panel.reveal()
    this.available()
    const doc = v.window.activeTextEditor?.document
    const items = Object.keys(languages).map((language) => ({
      label: languages[language],
      language,
      copy: false,
    }))
    if (doc && Object.hasOwn(languages, doc.languageId))
      items.unshift({
        label: '复制当前代码 · ' + languages[doc.languageId],
        language: doc.languageId,
        copy: true,
      })
    const pick = await v.window.showQuickPick(items, {
      title: '练习页 · 选择起始代码',
      placeHolder: '独立草稿，关闭前请导出代码',
    })
    if (!pick || this.panel) return
    this.available()
    const initial = pick.copy ? doc!.getText() : ''
    const panel = (this.panel = v.window.createWebviewPanel(
      'acmPractice',
      'ACM 练习页',
      v.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: ['dist', 'media'].map((d) => v.Uri.joinPath(this.ctx.extensionUri, d)),
      },
    ))
    const web = panel.webview
    const send = (kind: string, data = {}) => web.postMessage({ kind, ...data })
    panel.onDidDispose(() => {
      this.panel = undefined
      if (this.session?.mode === 'practice') this.finish('panelClosed')
    })
    web.onDidReceiveMessage(async (m) => {
      if (panel !== this.panel) return
      try {
        if (m.kind === 'ready') {
          if (this.session?.mode === 'practice') this.finish('reload')
          return send('init', { initial, language: pick.language, label: languages[pick.language] })
        }
        if (m.kind === 'code' && typeof m.text === 'string') {
          const draft = await v.workspace.openTextDocument({
            content: m.text,
            language: pick.language,
          })
          return v.window.showTextDocument(draft, {
            viewColumn: v.ViewColumn.Beside,
            preview: false,
          })
        }
        if (m.kind === 'start' && typeof m.text === 'string') {
          this.available()
          const s = new Session(this.dir, 'practice', m.text, {
            language: pick.language,
            eol: 'LF',
            ranges: m.ranges,
          })
          this.begin(s)
          return send('record', { id: s.id })
        }
        if (!this.session || this.session.mode !== 'practice' || this.session.id !== m.id) return
        if (m.kind === 'stop') return this.finish('stop', m.text, true, m.ranges)
        if (m.kind === 'terminal') return await this.openTerminal()
        if (
          m.kind === 'event' &&
          Number.isFinite(m.at) &&
          /^(key\.(down|up)|shortcut|edit|selection|viewport|editor\.focus|completion\.(list|highlight|accept|close))$/.test(
            m.type,
          )
        )
          this.log(m.type, m.data, m.at)
      } catch (err) {
        if (m.kind === 'start') void send('idle')
        void v.window.showErrorMessage(message(err))
      }
    })
    const resource = (file: string) => web.asWebviewUri(v.Uri.joinPath(this.ctx.extensionUri, file))
    const nonce = randomBytes(18).toString('base64')
    web.html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${web.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="${resource('media/style.css')}"></head><body>
      <header><strong>ACM <span>练习页</span></strong><span id="language"></span>
      <div id="state" role="status">准备中</div><time>00:00</time>
      <button id="terminal" hidden>录制终端</button>
      <button id="export">导出代码</button><button id="toggle" disabled>开始录制</button></header>
      <main></main><footer><span id="hint">仅在开始后记录本页按键、补全与代码。请先取得选手同意。</span>
      <span id="count"></span><span id="pos"></span></footer>
      <script nonce="${nonce}" src="${resource('dist/practice.js')}"></script></body></html>`
  }

  private async openTerminal() {
    const s = this.session
    if (!s) return
    if (this.terminal) return this.terminal.show()
    const ok = await v.window.showWarningMessage(
      '开启专用录制终端？',
      {
        modal: true,
        detail:
          'Shell 集成报告的命令行和参数会保存到本机，简单脱敏可能遗漏敏感信息。不要输入密钥。不会录制程序标准输入或输出。',
      },
      '开启',
    )
    if (!ok || this.session !== s || this.terminal) return
    const t = (this.terminal = v.window.createTerminal({
      name: 'ACM · 专用终端 #' + ++this.terminalId,
    }))
    this.terminals.set(t, this.terminalId)
    this.log('terminal.open', { terminalId: this.terminalId, source: 'dedicated' })
    t.show()
    setTimeout(() => {
      if (this.terminal === t && !t.shellIntegration)
        void v.window.showWarningMessage('当前终端未检测到 Shell 集成，无法获取执行的命令。')
    }, 6000)
  }
  private async bindRunner() {
    const s = this.session
    if (!s) return
    if (this.boundRunner) return this.boundRunner.show()
    const options = v.window.terminals
      .filter((t) => t.name === 'Code' || t.creationOptions.name === 'Code')
      .map((terminal, i) => ({
        terminal,
        label: terminal.name,
        description: '#' + (i + 1) + (v.window.activeTerminal === terminal ? ' · 当前终端' : ''),
      }))
    if (!options.length)
      throw Error('未找到 Code 终端。请将 Code Runner 设置为 Run In Terminal，并先运行一次代码。')
    const item = await v.window.showQuickPick(options, {
      title: '按名称筛选，请核实并选择 Code Runner 的终端',
    })
    if (!item) return
    const ok = await v.window.showWarningMessage(
      '录制所选终端后续执行的所有命令？',
      {
        modal: true,
        detail:
          '包括手动执行的命令及其参数，可能包含路径或敏感信息。名称不能证明命令来自 Code Runner。停止录制时自动解绑。',
      },
      '绑定并录制',
    )
    if (!ok || s !== this.session || this.boundRunner || item.terminal.exitStatus) return
    this.boundRunner = item.terminal
    this.terminals.set(item.terminal, ++this.terminalId)
    this.log('terminal.open', { terminalId: this.terminalId, source: 'userSelectedCodeTerminal' })
    if (!item.terminal.shellIntegration)
      void v.window.showWarningMessage('该终端尚未启用 Shell 集成，可能无法获取命令。')
  }
  private async tool(target: string, keyId?: string) {
    const s = this.session
    const ed = v.window.activeTextEditor
    if (!s || !ed || ed.document !== this.doc || (keyId && !this.shortcuts)) return
    const extension = target.startsWith('cph.') ? cphId : runnerId
    if (!v.extensions.getExtension(extension)) throw Error('未安装或未启用 ' + extension)
    if (keyId) {
      const binding = this.ctx.extension.packageJSON.contributes.keybindings.find(
        (b: any) => b.command === prefix + 'key.' + keyId,
      )
      this.log('shortcut', { binding: binding.key, command: target, extension })
    }
    if (target === 'cph.submitToCodeForces') {
      const ok = await v.window.showWarningMessage(
        '确认调用 CPH 提交当前代码到 Codeforces？',
        { modal: true },
        '提交',
      )
      if (!ok || s !== this.session || ed !== v.window.activeTextEditor) return
    }
    const runInTerminal =
      extension === runnerId
        ? v.workspace.getConfiguration('code-runner', ed.document.uri).get('runInTerminal')
        : undefined
    await this.execute(extension, target, {
      origin: keyId ? 'keybinding' : 'action',
      runInTerminal,
      version: ed.document.version,
      ranges: selection(ed),
    })
  }
  private async invoke() {
    const s = this.session
    if (!s) return
    const list: Array<v.QuickPickItem & { extension: string; command: string }> = []
    const focused = [cphId, runnerId].map((id) => id.toLowerCase())
    for (const ext of v.extensions.all) {
      if (ext.id === this.ctx.extension.id) continue
      for (const item of ext.packageJSON.contributes?.commands ?? []) {
        if (typeof item.command !== 'string') continue
        list.push({
          extension: ext.id,
          command: item.command,
          label: item.title?.value || item.title || item.command,
          description: ext.id,
          detail: item.command,
        })
      }
    }
    list.sort(
      (a, b) =>
        Number(focused.includes(b.extension.toLowerCase())) -
        Number(focused.includes(a.extension.toLowerCase())),
    )
    const item = await v.window.showQuickPick(list, {
      title: '执行所选扩展命令并记录 · 仅支持无参数调用',
      matchOnDescription: true,
      matchOnDetail: true,
    })
    if (!item || s !== this.session) return
    if (focused.includes(item.extension.toLowerCase())) {
      if (!this.doc || v.window.activeTextEditor?.document !== this.doc)
        throw Error('CPH 和 Code Runner 需要在原生录制的源文件中运行。')
      return this.tool(item.command)
    }
    return this.execute(item.extension, item.command, { origin: 'picker' })
  }
  private async execute(extension: string, command: string, meta: Data) {
    const s = this.session
    const data = { invocationId: ++this.invocationId, extension, command, ...meta }
    if (extension === cphId) this.cphCalls++
    if (extension === runnerId) this.runnerCalls++
    this.updateStatus()
    this.log('extension.invoke', data)
    try {
      await v.commands.executeCommand(command)
      if (s === this.session) this.log('extension.return', { ...data, ok: true })
    } catch (error) {
      if (s === this.session) this.log('extension.return', { ...data, ok: false })
      throw error
    }
  }
  private async export(file?: string) {
    if (!file) {
      const files = (fs.existsSync(this.dir) ? fs.readdirSync(this.dir) : [])
        .filter((f) => /\.jsonl(\.gz)?$/.test(f) && path.join(this.dir, f) !== this.session?.file)
        .sort()
        .reverse()
      if (!files.length) throw Error('暂无录制文件，请先结束一次录制。')
      const picked = await v.window.showQuickPick(files, {
        title: '选择要导出的录制文件 · UTC 时间',
      })
      if (!picked) return
      file = path.join(this.dir, picked)
    }
    const source = await fs.promises.readFile(file)
    const items = [
      { label: '摘要 · 不含源码', id: 'summary', suffix: 'summary.json' },
      { label: '精简动作 · 编辑与主选区', id: 'compact', suffix: 'compact.json' },
      { label: '截取精简动作 · 按会话毫秒', id: 'clip', suffix: 'compact.json' },
      {
        label: '精简动作 + 已录候选和 CPH / Code Runner 调用',
        id: 'signals',
        suffix: 'signals.json',
      },
      { label: 'Ubian Take v1 · 编辑与主选区', id: 'v1', suffix: 'take.json' },
      { label: '本机原档 · gzip 无损压缩', id: 'gzip', suffix: 'jsonl.gz' },
      {
        label: '紧凑录制 · 整数毫秒，最多 5 个候选，保留本机信息',
        id: 'shrink',
        suffix: 'short.jsonl',
      },
      { label: '本机原档 · JSONL', id: 'raw', suffix: 'jsonl' },
    ]
    const pick = await v.window.showQuickPick(items, {
      title: '选择导出格式 · 除摘要外都可能包含已删源码，原档还含本机信息',
    })
    if (!pick) return
    let bytes: Buffer,
      partial = false
    if (pick.id === 'shrink') bytes = Buffer.from(shrink(rawBytes(source).toString('utf8')))
    else if (pick.id === 'raw' || pick.id === 'gzip') {
      const raw = file.endsWith('.gz') ? rawBytes(source) : source
      bytes = pick.id === 'raw' ? raw : await promisify(gzip)(raw, { level: 9 })
    } else {
      let range: number[] = []
      if (pick.id === 'clip') {
        const value = await v.window.showInputBox({
          title: '截取起止毫秒 · 包含起点前的全文状态',
          placeHolder: '3854-4037',
          validateInput: (s) =>
            /^\d+\s*-\s*\d+$/.test(s) ? undefined : '请按 3854-4037 填写起止毫秒',
        })
        if (!value) return
        range = value.split('-').map(Number)
      }
      const r = convert(source, range[0], range[1])
      partial = !!r.take.partial
      const stats = summary(r)
      if (pick.id !== 'summary') {
        replay(r.take)
        const detail = [
          ...stats.warnings,
          '编辑 ' +
            stats.edits +
            ' 次，光标 ' +
            stats.cursors +
            ' 次，推算落点 ' +
            stats.estimated +
            ' 次，时间修正 ' +
            stats.corrections +
            ' 次。',
          stats.suggestions === 'off'
            ? '本次未开启候选录制。'
            : '候选列表 ' + stats.lists + ' 次，确认 ' + stats.accepts + ' 次。',
          '包含原文、粘贴及后来删除的文本，分享前请复核。',
        ].join('\n')
        if (
          !(await v.window.showWarningMessage(
            partial ? '仅导出预览片段？' : '导出本地动作数据？',
            { modal: true, detail },
            '导出',
          ))
        )
          return
      }
      bytes = Buffer.from(
        JSON.stringify(
          pick.id === 'summary'
            ? stats
            : pick.id === 'v1'
              ? r.take
              : pack(r, pick.id === 'signals'),
        ),
      )
    }
    const filename =
      (['raw', 'gzip'].includes(pick.id)
        ? path.basename(file).split('.jsonl')[0]
        : 'acm' + (partial ? '.partial' : '')) +
      '.' +
      pick.suffix
    const target = await v.window.showSaveDialog({
      title: '导出录制数据 · ' + bytes.length + ' B',
      filters: { [pick.suffix]: [pick.suffix.split('.').at(-1)!] },
      defaultUri: v.Uri.file(path.join(homedir(), filename)),
    })
    if (!target) return
    if (target.scheme !== 'file' || path.relative(this.dir, path.dirname(target.fsPath)) === '')
      throw Error('请导出到录制目录之外。')
    await v.workspace.fs.writeFile(target, bytes)
  }
  dispose() {
    this.finish('deactivate', this.doc?.getText(), false)
    this.panel?.dispose()
  }
}
export function activate(ctx: v.ExtensionContext) {
  new Recorder(ctx)
}
