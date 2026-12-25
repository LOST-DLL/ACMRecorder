// Exercise real VS Code IntelliSense against a synthetic document in an isolated user profile.
const path = require('node:path'),
  fs = require('node:fs'),
  { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const { launch } = require('../dist/launcher.js')
const verify = require('../tools/verify.cjs')
fs.mkdirSync('.cache', { recursive: true })
const dir = fs.mkdtempSync(path.resolve('.cache/probe-'))
const exe =
  process.env.VSCODE_EXE ||
  path.join(process.env.LOCALAPPDATA, 'Programs/Microsoft VS Code/Code.exe')
const root = path.dirname(exe)
const app = path.join(
  root,
  fs.readdirSync(root).find((f) => fs.existsSync(path.join(root, f, 'resources/app/package.json'))),
  'resources/app',
)
const runnerTest = process.env.ACM_TEST_RUNNER === '1'
const profile = path.join(dir, 'intellisense-profile')
const extensions = path.join(dir, 'extensions')
const cpp = process.env.ACM_TEST_CPP === '1'
const timing = process.env.ACM_TIMING
const folderMode = process.env.ACM_TEST_FOLDER === '1'
if (cpp) {
  const user = path.join(process.env.USERPROFILE, '.vscode', 'extensions')
  const folder = fs
    .readdirSync(user)
    .filter((n) => /^ms-vscode\.cpptools-\d/.test(n))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .at(-1)
  assert.ok(folder, '需要已安装的 Microsoft C/C++')
  console.log(folder)
  fs.mkdirSync(extensions)
  fs.symlinkSync(path.join(user, folder), path.join(extensions, folder), 'junction')
  for (const e of require(path.join(user, 'extensions.json')).filter((e) =>
    /^(divyanshuagrawal\.competitive-programming-helper|formulahendry\.code-runner)$/i.test(
      e.identifier.id,
    ),
  )) {
    fs.symlinkSync(
      path.join(user, e.relativeLocation),
      path.join(extensions, e.relativeLocation),
      'junction',
    )
  }
}
const doc = path.join(dir, 'exercise-' + path.basename(dir), 'training.cpp')
const uri = 'file:///' + doc[0].toLowerCase() + '%3A' + doc.slice(2).replaceAll('\\', '/')
fs.mkdirSync(path.dirname(doc))
fs.writeFileSync(
  doc,
  runnerTest
    ? '#include <iostream>\n#include <fstream>\nint main(){static_assert(__cplusplus>=202002L); int x; std::ofstream("ready.txt")<<"ready"; if(std::cin>>x){std::cout<<x*2<<std::endl; std::ofstream("result.txt")<<x*2;}}'
    : timing
      ? ''
      : cpp
        ? 'struct Player { int points; int penalty; };\nint main(){ Player contestant; contestant.'
        : '// ' +
          Array.from({ length: 128 }, (_, i) => 'sampleName' + i.toString().padStart(3, '0')).join(
            ' ',
          ) +
          '\nsampleNa',
)
fs.mkdirSync(path.join(profile, 'User'), { recursive: true })
fs.writeFileSync(
  path.join(profile, 'User/settings.json'),
  JSON.stringify({
    'workbench.startupEditor': 'none',
    'editor.quickSuggestions': !!timing,
    'editor.wordBasedSuggestions': cpp ? 'off' : 'currentDocument',
    'extensions.autoUpdate': false,
    'C_Cpp.intelliSenseEngine': 'default',
    'workbench.tips.enabled': false,
    'extensions.ignoreRecommendations': true,
    'C_Cpp.updateChannel': 'Default',
    'files.autoSave': 'afterDelay',
    'files.autoSaveDelay': 200,
    'window.dialogStyle': 'custom',
    'security.workspace.trust.startupPrompt': cpp ? 'always' : 'never',
    'editor.accessibilitySupport': 'on',
    'telemetry.telemetryLevel': 'off',
    'extensions.autoCheckUpdates': false,
    'update.mode': 'none',
  }),
)
fs.writeFileSync(
  path.join(profile, 'User/keybindings.json'),
  JSON.stringify([
    { key: 'f8', command: 'acmRecorder.native' },
    { key: 'f9', command: 'acmRecorder.stop' },
  ]),
)
const manifest = require('../package.json')
const copy = path.join(extensions, 'acm-local.acm-recorder-' + manifest.version)
fs.mkdirSync(copy, { recursive: true })
fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify(manifest))
fs.cpSync(path.resolve('dist'), path.join(copy, 'dist'), { recursive: true })
console.log(dir)
const wait = (t) => new Promise((r) => setTimeout(r, t))
async function probe(pipe, pid) {
  let read
  try {
    await wait(cpp && folderMode ? 2600 : 4800)
    const { targetInfos } = await pipe.call('Target.getTargets')
    const targetId = targetInfos.find(
      (t) => t.type === 'page' && t.url.includes('workbench.html'),
    ).targetId
    const { sessionId } = await pipe.call('Target.attachToTarget', { targetId, flatten: true })
    const run = (m, p) => pipe.call(m, p, sessionId)
    read = async (expression) =>
      (await run('Runtime.evaluate', { expression, returnByValue: true })).result.value
    const press = async (key, k, modifiers = 0, code = key) => {
      for (const type of ['rawKeyDown', 'keyUp'])
        await run('Input.dispatchKeyEvent', {
          type,
          key,
          windowsVirtualKeyCode: k,
          code,
          modifiers,
        })
      await wait(270)
    }
    if (cpp && folderMode) {
      let trusted = false
      for (let i = 0; i < 18 && !trusted; i++) {
        await wait(300)
        trusted = await read(
          `(()=>{const dialog=document.querySelector('.monaco-dialog-box');if(!dialog?.innerText.includes(${JSON.stringify(path.dirname(doc))}))return false;const b=[...dialog.querySelectorAll('.monaco-button')].find(b=>/Yes, I trust|是的，我信任|是，我信任/.test(b.innerText));if(!b)return false;b.click();return true})()`,
        )
      }
    }
    await wait(1700)
    if (
      !(await read('document.body.innerText')).includes('ACM · 开始补全录制') &&
      (await read('document.body.innerText')).includes('ACM · 受限模式')
    ) {
      await press('F8', 119)
      await wait(700)
      assert.ok((await read('document.body.innerText')).includes('管理工作区信任'))
      await press('Enter', 13)
      await wait(1400)
      // This new one-file window contains only our generated training.cpp.
      assert.ok((await read('document.body.innerText.slice(0,1300)')).includes(path.basename(dir)))
      assert.ok(
        await read(
          `(()=>{const b=[...document.querySelectorAll('.monaco-button')].find(e=>/^(Trust|信任)$/.test(e.innerText.trim()));if(!b)return false;b.click();return true})()`,
        ),
      )
      await wait(1800)
      await press('w', 87, 2, 'KeyW')
      await wait(1200)
    }
    if (cpp) await wait(6800)
    assert.ok((await read('document.body.innerText')).includes('ACM · 开始补全录制'))
    await press('End', 35, 2)
    if (timing !== 'off') {
      await press('F8', 119)
      await wait(600)
      assert.ok((await read('document.body.innerText')).includes('此专用窗口会通过调试管道'))
      await press('Enter', 13)
      await wait(1800)
      for (
        let j = 0;
        j < 50 && !(await read('document.body.innerText')).includes('当前文件录制中 · 原生补全');
        j++
      )
        await wait(150)
      assert.ok((await read('document.body.innerText')).includes('当前文件录制中 · 原生补全'))
    } else await wait(2940)
    if (runnerTest) {
      const ready = path.join(path.dirname(doc), 'ready.txt')
      const result = path.join(path.dirname(doc), 'result.txt')
      await press('n', 78, 3, 'KeyN')
      for (let j = 0; j < 100 && !fs.existsSync(ready); j++) await wait(200)
      assert.ok(fs.existsSync(ready), 'C++ 程序未进入读取阶段')
      assert.ok(await read("!!document.activeElement.closest('.xterm')"), '输入焦点没有进入终端')
      for (const digit of '21') {
        const key = {
          key: digit,
          code: 'Digit' + digit,
          windowsVirtualKeyCode: digit.charCodeAt(0),
        }
        await run('Input.dispatchKeyEvent', { type: 'keyDown', ...key, text: digit })
        await run('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
      }
      await press('Enter', 13)
      for (let j = 0; j < 30 && !fs.existsSync(result); j++) await wait(200)
      assert.equal(fs.readFileSync(result, 'utf8'), '42')
      await press('F9', 120)
      await wait(500)
      const folder = path.join(profile, 'User/globalStorage/acm-local.acm-recorder/recordings')
      const raw = fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]), 'utf8')
      const rows = require('../dist/take.js').readRows(raw)
      assert.ok(
        rows.some(
          (e) =>
            e.type === 'extension.invoke' &&
            e.data.command === 'code-runner.run' &&
            e.data.runInTerminal === true,
        ),
      )
      assert.ok(verify(raw).verified)
      console.log('Code Runner terminal focused, stdin 21 -> 42, C++20, runInTerminal=true')
      return
    }
    if (timing) {
      for (let trial = 0; trial < 3; trial++) {
        await read(`(()=>{
          const start=performance.now()
          let prev=start
          const m=window.bench={gap:0}
          const poll=()=>{
            let now=performance.now()
            m.gap=Math.max(m.gap,Math.round(now-prev));prev=now
            if (document.querySelector('.suggest-widget.visible .monaco-list-row')) m.popup=Math.round(now-start)
            else if(now-start<5000)requestAnimationFrame(poll)
          }
          requestAnimationFrame(poll)
        })()`)
        const t = performance.now()
        await run('Input.insertText', { text: '#' })
        const hash = Math.round(performance.now() - t)
        await wait(160)
        await run('Input.insertText', { text: 'i' })
        const both = Math.round(performance.now() - t)
        for (let j = 0; j < 100 && !(await read('window.bench.popup')); j++) await wait(50)
        const metrics = await read('window.bench')
        assert.ok(metrics.popup > 0)
        console.log({ timing, trial, hash, both, ...metrics })
        await press('Escape', 27)
        await press('a', 65, 2, 'KeyA')
        await press('Backspace', 8)
        await wait(600)
      }
      if (timing !== 'off') {
        await press('F9', 120)
        const folder = path.join(profile, 'User/globalStorage/acm-local.acm-recorder/recordings')
        const raw = fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]), 'utf8')
        const lists = require('../dist/take.js')
          .readRows(raw)
          .filter((e) => e.type === 'completion.list')
        assert.ok(lists.length >= 3 && lists.every((e) => e.data.items.length <= 5))
        assert.ok(lists.some((e) => e.data.items.some((x) => x.label === 'include')))
        assert.ok(verify(raw).verified)
      }
      return
    }
    await press('End', 35, 2)
    await press(' ', 32, 2, 'Space')
    if (cpp) {
      await wait(2000)
      const visible = await read(
        `[...document.querySelectorAll('.suggest-widget .monaco-list-row')].map(x=>x.innerText)`,
      )
      console.log(visible.slice(0, 5))
      assert.ok(visible.some((x) => x.includes('points')))
      await press('Enter', 13)
      await wait(500)
      await press('F9', 120)
      await wait(500)
      const folder = path.join(profile, 'User/globalStorage/acm-local.acm-recorder/recordings')
      const raw = fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]))
      const found = require('../dist/take.js').readRows(raw.toString())[0].data.extensions
      console.log(found)
      assert.ok(
        found['DivyanshuAgrawal.competitive-programming-helper'] &&
          found['formulahendry.code-runner'],
      )
      const { convert, pack, replay, expand } = require('../dist/take.js')
      const r = convert(raw),
        c = pack(r, true)
      assert.ok(r.report.complete)
      assert.ok(c.signals.labels.includes('points') && c.signals.labels.includes('penalty'))
      const accept = c.signals.events.find((x) => x[2] === 'accept')
      assert.ok(accept && accept[3] !== null)
      assert.ok(replay(expand(c)).text.endsWith('.' + c.signals.labels[accept[4]]))
      console.log(c.signals)
      return
    }
    await wait(500)
    const shown = await read(
      `[...document.querySelectorAll('.suggest-widget .monaco-list-row')].map(x=>x.innerText)`,
    )
    console.log('rendered', shown.length)
    assert.ok(shown.length > 0 && shown.length < 128)
    try {
      console.log(
        'UIA',
        execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            `Add-Type -AssemblyName UIAutomationClient; $w=[System.Windows.Automation.AutomationElement]::FromHandle((Get-Process -Id ${pid}).MainWindowHandle); $a=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition); ($a | Where-Object {$_.Current.Name -match '^sampleName\\d+'}).Count`,
          ],
          { timeout: 5000 },
        )
          .toString()
          .trim(),
      )
    } catch {}
    await press('ArrowDown', 40)
    await press('Escape', 27)
    await press(' ', 32, 2, 'Space')
    await press('ArrowDown', 40)
    await press('Enter', 13)
    await wait(500)
    for (const trigger of ['tab', 'click']) {
      await press('z', 90, 2, 'KeyZ')
      await press(' ', 32, 2, 'Space')
      await wait(400)
      if (trigger === 'tab') {
        await press('ArrowDown', 40)
        await press('Tab', 9)
      } else {
        const point = await read(
          `(()=>{const r=document.querySelectorAll('.suggest-widget .monaco-list-row')[6].getBoundingClientRect();return {x:r.x+20,y:r.y+r.height/2}})()`,
        )
        for (const type of ['mousePressed', 'mouseReleased'])
          await run('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
      }
      await wait(500)
    }
    await press('F9', 120)
    await wait(500)
    const folder = path.join(profile, 'User/globalStorage/acm-local.acm-recorder/recordings')
    const raw = fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]), 'utf8')
    const events = require('../dist/take.js').readRows(raw)
    const results = verify(raw)
    console.log(results.counts)
    const lists = events.filter((e) => e.type === 'completion.list')
    const chosen = events.filter((e) => e.type === 'completion.accept')
    assert.equal(lists.length, 4)
    assert.equal(lists[0].data.total, 128)
    assert.equal(lists[0].data.items.length, 5)
    assert.equal(lists[0].data.items.at(-1).label, 'sampleName004')
    assert.deepEqual(
      lists[0].data.items.slice(0, shown.length).map((i) => i.label),
      shown.slice(0, 5),
    )
    assert.equal(chosen.length, 3)
    assert.equal(chosen[0].data.listId, lists[1].data.listId)
    assert.equal(chosen[0].data.index, 1)
    assert.equal(chosen[0].data.label, 'sampleName001')
    assert.equal(results.counts['completion.close'], 4)
    assert.equal(chosen[2].data.index, 4)
    assert.equal(chosen[2].data.originalIndex, 6)
    assert.equal(chosen[2].data.label, 'sampleName006')
    assert.ok(results.verified && results.text.endsWith(chosen[2].data.label))
    assert.ok(results.counts['completion.highlight'] >= 3)
    fs.writeFileSync('.cache/native-suggest.jsonl', raw)
  } catch (e) {
    if (read) console.log((await read('document.body.innerText'))?.slice(0, 650))
    if (read && runnerTest)
      console.log(
        await read("document.querySelector('.xterm')?.innerText?.slice(-500)"),
        await read('document.activeElement.className'),
      )
    console.error(e)
    process.exitCode = 1
  } finally {
    await pipe.call('Browser.close').catch(() => {})
  }
}
async function start() {
  if (runnerTest) {
    assert.ok(cpp && folderMode)
    const f = require('./fixture.cjs')(dir, () => ({ on() {}, once() {}, unref() {} }))
    f.window.showInformationMessage = async () => '同时打开所在文件夹'
    const values = {
      executorMap: {
        cpp: 'cd $dir && g++ -std=c++20 $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt',
      },
      saveFileBeforeRun: true,
      ignoreSelection: true,
    }
    f.workspace.getConfiguration = () => ({ inspect: (k) => ({ globalValue: values[k] }) })
    await f.run('lab')
    assert.deepEqual(f.errors, [])
  }
  launch(exe, app, profile, doc, uri, extensions, probe, folderMode)
}
start().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
