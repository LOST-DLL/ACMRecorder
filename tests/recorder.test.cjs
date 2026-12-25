const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fixture = require('./fixture.cjs')
const verify = require('../tools/verify.cjs')
const actions = require('../src/actions.json')
const manifest = require('../package.json')
function create() {
  fs.mkdirSync('.cache', { recursive: true })
  return fixture(fs.mkdtempSync('.cache/test-'))
}
test('restricted workspace offers diagnostics only until trust is granted', async () => {
  const f = create()
  f.workspace.isTrusted = false
  const messages = []
  f.window.showInformationMessage = async (m) => {
    messages.push(m)
  }
  for (const command of ['lab', 'native', 'practice', 'terminal', 'action.run', 'invoke'])
    await f.run(command)
  assert.equal(messages.length, 6)
  assert.ok(messages.every((m) => m.includes('受限模式')))
  assert.equal(f.contexts['acmRecorder.recording'], undefined)
  assert.deepEqual(f.dispatched, [])
  f.workspace.isTrusted = true
  f.bus.emit('onDidGrantWorkspaceTrust')
  await f.run('native')
  assert.ok(f.contexts['acmRecorder.recording'])
  await f.run('stop')
  assert.deepEqual(f.errors, [])
})
test('export picker writes local summaries, clips, takes, compact and gzip from the same session', async () => {
  fs.mkdirSync('.cache', { recursive: true })
  const dir = fs.mkdtempSync('.cache/export-')
  const f = fixture(dir)
  await f.run('native')
  await f.run('scene')
  f.doc.text = 'abc' + f.doc.text
  f.bus.emit('onDidChangeTextDocument', {
    document: f.doc,
    contentChanges: [{ rangeOffset: 0, rangeLength: 0, text: 'abc' }],
  })
  f.ed.selections = [{ anchor: 3, active: 3 }]
  await f.run('stop')
  const raw = f.read()
  for (const mode of ['summary', 'v1', 'compact', 'clip', 'signals', 'gzip', 'raw', 'shrink']) {
    const file = dir + '/' + mode
    f.window.showQuickPick = async (items) =>
      typeof items[0] === 'string' ? items[0] : items.find((x) => x.id === mode)
    f.window.showInputBox = async () => '0-5000'
    f.window.showSaveDialog = async () => ({ scheme: 'file', fsPath: file })
    await f.run('export')
    assert.deepEqual(f.errors, [])
    const b = fs.readFileSync(file)
    if (mode === 'raw' || mode === 'shrink') assert.equal(b.toString(), raw)
    else if (mode === 'gzip') assert.equal(require('node:zlib').gunzipSync(b).toString(), raw)
    else if (mode === 'summary') {
      assert.ok(!b.includes('abc'))
      assert.equal(JSON.parse(b).markers[0][1], '模板')
    } else {
      const m = require('../dist/take.js'),
        data = JSON.parse(b)
      const t = mode === 'v1' ? data : m.expand(data)
      assert.equal(m.replay(t).text, f.doc.text)
      assert.equal(!!t.partial, mode === 'clip')
    }
  }
  assert.equal(f.read(), raw)
})
test('native editor scopes edits and records multi-change, UTF-16 and CRLF', async () => {
  const f = create()
  await f.run('native')
  assert.ok(f.contexts['acmRecorder.recording'])
  const changes = [
    { rangeOffset: 0, rangeLength: 3, text: 'long' },
    { rangeOffset: 11, rangeLength: 0, text: '/*你好😀*/' },
  ]
  f.bus.emit('onDidChangeTextDocument', { document: {}, contentChanges: changes })
  f.doc.text = 'long main(){/*你好😀*/}\r\n'
  f.bus.emit('onDidChangeTextDocument', { document: f.doc, contentChanges: changes })
  f.bus.emit('onDidSaveTextDocument', f.doc)
  await f.run('stop')
  const raw = f.read()
  f.bus.emit('onDidChangeTextDocument', { document: f.doc, contentChanges: changes })
  assert.equal(f.read(), raw)
  const r = verify(raw)
  assert.equal(r.text, f.doc.text)
  assert.equal(r.counts.edit, 1)
  assert.equal(r.counts['document.save'], 1)
  assert.ok(r.verified)
  assert.equal(r.resets, 0)
  assert.throws(() => verify(raw.replace('你好', '再见')))
  assert.deepEqual(f.errors, [])
})
test('CPH and Code Runner dispatch exactly once from recorder shortcuts, respect cancel and editor scope', async () => {
  const f = create()
  await f.run('native')
  const bindings = manifest.contributes.keybindings.filter(
    (b) => actions[b.command.split('.').at(-1)],
  )
  assert.equal(bindings.length, 7)
  for (const b of bindings) await f.run(b.command.slice('acmRecorder.'.length))
  await f.run('action.cphCompile')
  f.window.activeTextEditor = undefined
  f.bus.emit('onDidChangeActiveTextEditor', undefined)
  assert.equal(f.contexts['acmRecorder.activeFile'], false)
  await f.run('key.run')
  await f.run('stop')
  assert.deepEqual(f.dispatched, [
    'cph.runTestCases',
    'cph.judgeView.focus',
    'code-runner.run',
    'code-runner.stop',
    'code-runner.runCustomCommand',
    'code-runner.runByLanguage',
    'cph.compileWithoutRunning',
  ])
  const raw = f.read(),
    r = verify(raw)
  assert.equal(r.counts.shortcut, 7)
  assert.equal(r.counts['extension.invoke'], 7)
  assert.equal(r.counts['extension.return'], 7)
  assert.ok(raw.includes('formulahendry.code-runner'))
  assert.deepEqual(f.errors, [])
})
test('only selected Code terminal is logged, redact common secrets', async () => {
  const f = create()
  const terminal = { name: 'Code', shellIntegration: {} }
  f.window.terminals = [terminal]
  await f.run('native')
  await f.run('bindRunner')
  for (const [t, value] of [
    [{}, 'outside'],
    [terminal, 'g++ a.cpp'],
    [terminal, 'example --token topsecret'],
  ]) {
    const event = {
      terminal: t,
      execution: { commandLine: { value, confidence: 2, isTrusted: true } },
    }
    f.bus.emit('onDidStartTerminalShellExecution', event)
    f.bus.emit('onDidEndTerminalShellExecution', { ...event, exitCode: 0 })
  }
  await f.run('stop')
  const raw = f.read(),
    r = verify(raw)
  assert.equal(r.counts['terminal.start'], 2)
  assert.equal(r.counts['terminal.end'], 2)
  assert.ok(!raw.includes('topsecret') && !raw.includes('outside') && raw.includes('g++ a.cpp'))
  assert.deepEqual(f.errors, [])
})

test(
  '专用窗口复用扩展目录，只挂载名单内的插件与依赖，不删除旧目录',
  { skip: process.platform !== 'win32' },
  async () => {
    const path = require('node:path')
    const dir = fs.mkdtempSync(path.resolve('.cache/stage-'))
    const stages = []
    const f = fixture(dir, (_, args) => {
      stages.push(args[6])
      return { on() {}, once() {}, unref() {} }
    })
    f.window.showInformationMessage = async () => '仅打开当前文件'
    f.extensions.length = 0
    for (const id of [
      'divyanshuagrawal.competitive-programming-helper',
      'formulahendry.code-runner',
      'ms-vscode.cpptools',
      'dep.shared',
      'other.plugin',
    ]) {
      const [publisher, name] = id.split('.')
      const extensionPath = path.join(dir, id)
      fs.mkdirSync(extensionPath)
      fs.writeFileSync(path.join(extensionPath, 'package.json'), '{}')
      f.extensions.push({
        extensionPath,
        packageJSON: {
          publisher,
          name,
          extensionDependencies: name === 'cpptools' ? ['Dep.Shared'] : [],
        },
      })
    }
    const original = path.join(dir, 'intellisense-profile', 'extensions')
    fs.mkdirSync(original, { recursive: true })
    fs.writeFileSync(path.join(original, 'keep.txt'), 'keep')
    await f.run('lab')
    await f.run('lab')
    assert.deepEqual(f.errors, [])
    assert.equal(stages.length, 2)
    assert.equal(stages[0], stages[1])
    assert.equal(fs.readFileSync(path.join(original, 'keep.txt'), 'utf8'), 'keep')
    assert.deepEqual(
      fs.readdirSync(stages[0]).sort(),
      [
        'acm-local.acm-recorder',
        ...f.extensions.slice(0, 4).map((e) => path.basename(e.extensionPath)),
      ].sort(),
    )
  },
)

test(
  '专用窗口迁移 Code Runner 设置，保留其他 JSONC 配置且不传播工作区命令',
  { skip: process.platform !== 'win32' },
  async () => {
    const path = require('node:path')
    const dir = fs.mkdtempSync(path.resolve('.cache/runner-'))
    const f = fixture(dir, () => ({ on() {}, once() {}, unref() {} }))
    f.window.showInformationMessage = async () => '仅打开当前文件'
    const values = {
      executorMap: { cpp: 'g++ -std=c++20', python: 'unrelated' },
      saveFileBeforeRun: true,
      ignoreSelection: true,
    }
    f.workspace.getConfiguration = () => ({
      inspect: (k) => ({ globalValue: values[k], workspaceValue: { cpp: 'workspace command' } }),
    })
    const user = path.join(dir, 'intellisense-profile', 'User')
    fs.mkdirSync(user, { recursive: true })
    const file = path.join(user, 'settings.json')
    fs.writeFileSync(
      file,
      '{\n// keep this comment\n"other": 3, "code-runner.runInTerminal":false, "code-runner.executorMap":{"python":"existing"},\n}',
    )
    await f.run('lab')
    assert.deepEqual(f.errors, [])
    const first = fs.readFileSync(file, 'utf8')
    assert.ok(first.includes('keep this comment'))
    const c = require('jsonc-parser').parse(first)
    assert.equal(c.other, 3)
    assert.equal(c['code-runner.runInTerminal'], true)
    assert.equal(c['code-runner.preserveFocus'], false)
    assert.equal(c['code-runner.saveFileBeforeRun'], true)
    assert.equal(c['code-runner.ignoreSelection'], true)
    assert.deepEqual(c['code-runner.executorMap'], { python: 'existing', cpp: 'g++ -std=c++20' })
    await f.run('lab')
    assert.equal(fs.readFileSync(file, 'utf8'), first)
    fs.writeFileSync(file, '{invalid')
    await f.run('lab')
    assert.match(f.errors[0], /settings.json/)
    assert.equal(fs.readFileSync(file, 'utf8'), '{invalid')
  },
)
