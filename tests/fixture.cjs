const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const manifest = require('../package.json')
const { EventEmitter } = require('node:events')
const root = path.resolve(__dirname, '..')
const dist = path.join(root, 'dist', 'extension.js')
const cpp = 'DivyanshuAgrawal.competitive-programming-helper'
const runner = 'formulahendry.code-runner'
function fixture(dir, spawn) {
  const bus = new EventEmitter(),
    commands = new Map(),
    dispatched = [],
    errors = [],
    status = {},
    contexts = {}
  const doc = {
    version: 1,
    languageId: 'cpp',
    uri: { scheme: 'file' },
    fileName: 'solution.cpp',
    getText: () => doc.text,
    text: 'int main(){}\r\n',
    offsetAt: (p) => p,
  }
  const ed = { document: doc, selections: [{ anchor: 0, active: 0 }] }
  const events = (impl) =>
    new Proxy(impl, {
      get(target, key) {
        if (key.startsWith('onDid')) return (fn) => bus.on(key, fn)
        return target[key]
      },
    })
  const web = {
    cspSource: "'self'",
    asWebviewUri: pathToFileURL,
    onDidReceiveMessage(fn) {
      web.receive = fn
    },
  }
  const panel = {
    webview: web,
    onDidDispose(fn) {
      panel.close = fn
    },
    dispose() {
      panel.close()
    },
  }
  const window = events({
    activeTextEditor: ed,
    terminals: [],
    createStatusBarItem: () => ({ ...status, show() {}, hide() {} }),
    showWarningMessage: async (_msg, _opts, button) => (button === '提交' ? undefined : button),
    showInformationMessage: async () => undefined,
    showErrorMessage: (m) => errors.push(m),
    showQuickPick: async (items) => items[0],
    createWebviewPanel: () => panel,
  })
  const recorder = path.resolve(dir, 'acm-local.acm-recorder')
  if (spawn) {
    fs.mkdirSync(recorder)
    fs.writeFileSync(path.join(recorder, 'package.json'), JSON.stringify(manifest))
  }
  const context = {
    subscriptions: [],
    globalStorageUri: { fsPath: dir },
    extensionUri: root,
    extensionMode: 1,
    extensionPath: recorder,
    extension: { id: 'acm-local.acm-recorder', packageJSON: manifest, extensionPath: recorder },
  }
  const extensions = [cpp, runner].map((id) => ({ id, packageJSON: { version: 'test' } }))
  const api = {
    ExtensionMode: { Production: 1 },
    env: { remoteName: undefined },
    window,
    workspace: events({
      isTrusted: true,
      getConfiguration: () => ({ get: () => true, inspect: () => undefined }),
      fs: { writeFile: (uri, bytes) => fs.promises.writeFile(uri.fsPath, bytes, { flag: 'wx' }) },
    }),
    Uri: { joinPath: path.join, file: (fsPath) => ({ scheme: 'file', fsPath }) },
    ViewColumn: { Active: 1 },
    StatusBarAlignment: { Left: 1 },
    ThemeColor: class {},
    EndOfLine: { CRLF: 2 },
    TextDocumentChangeReason: { Undo: 1, Redo: 2 },
    extensions: events({
      getExtension: (id) => extensions.find((e) => e.id === id),
      all: extensions,
    }),
    commands: {
      registerCommand: (id, fn) => commands.set(id, fn),
      async executeCommand(id, ...args) {
        if (id === 'setContext') contexts[args[0]] = args[1]
        else dispatched.push(id)
      },
    },
  }
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', fs.readFileSync(dist, 'utf8'))(
    mod,
    mod.exports,
    (id) =>
      id === 'vscode' ? api : id === 'node:child_process' && spawn ? { spawn } : require(id),
  )
  mod.exports.activate(context)
  const run = (name) => commands.get('acmRecorder.' + name)()
  const read = () => {
    const folder = path.join(dir, 'recordings')
    const file = fs.readdirSync(folder).sort().at(-1)
    return fs.readFileSync(path.join(folder, file), 'utf8')
  }
  return {
    run,
    window,
    dispatched,
    errors,
    contexts,
    ed,
    doc,
    web,
    bus,
    read,
    workspace: api.workspace,
    extensions,
  }
}
module.exports = fixture
