// Windows smoke test: fresh VS Code profile and inert plugin stand-ins using installed key declarations.
const { _electron: electron } = require('playwright-core')
const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const verify = require('../tools/verify.cjs')
const root = path.resolve(__dirname, '..')
const user = path.join(process.env.USERPROFILE, '.vscode', 'extensions')
fs.mkdirSync(path.join(root, '.cache'), { recursive: true })
const dir = fs.mkdtempSync(path.join(root, '.cache', 'vscode-'))
console.log(dir)
const profile = path.join(dir, 'profile')
const extDir = path.join(dir, 'extensions')
fs.mkdirSync(path.join(profile, 'User'), { recursive: true })
fs.writeFileSync(
  path.join(profile, 'User', 'settings.json'),
  JSON.stringify({
    'workbench.startupEditor': 'none',
    'security.workspace.trust.startupPrompt': 'always',
    'workbench.tips.enabled': false,
    'window.dialogStyle': 'custom',
    'update.mode': 'none',
    'extensions.autoCheckUpdates': false,
    'extensions.autoUpdate': false,
    'telemetry.telemetryLevel': 'off',
    'workbench.editor.enablePreview': false,
    'files.hotExit': 'off',
    'editor.quickSuggestions': false,
  }),
)
const file = path.join(dir, 'main.cpp')
fs.writeFileSync(file, 'int main(){}')
for (const id of ['divyanshuagrawal.competitive-programming-helper', 'formulahendry.code-runner']) {
  const folder = fs
    .readdirSync(user)
    .filter((name) => name.startsWith(id + '-'))
    .sort()
    .at(-1)
  const {
    name,
    publisher,
    version,
    contributes: { keybindings },
  } = JSON.parse(fs.readFileSync(path.join(user, folder, 'package.json'), 'utf8'))
  const d = path.join(extDir, folder)
  fs.mkdirSync(d, { recursive: true })
  const commands = keybindings.map(({ command }) => ({ command, title: command }))
  fs.writeFileSync(
    path.join(d, 'package.json'),
    JSON.stringify({
      name,
      publisher,
      version,
      engines: { vscode: '^1.96.0' },
      capabilities: { untrustedWorkspaces: { supported: true } },
      main: './stub.js',
      contributes: { keybindings, commands },
    }),
  )
  fs.writeFileSync(
    path.join(d, 'stub.js'),
    `exports.activate=()=>{for(const {command} of require('./package.json').contributes.commands)
    require('vscode').commands.registerCommand(command,()=>require('node:fs').appendFileSync(${JSON.stringify(path.join(dir, 'calls.txt'))},command+'\\n'))}`,
  )
}
async function test() {
  const installed = process.env.TEST_INSTALLED === '1'
  if (installed) {
    const manifest = require('../package.json')
    const copy = path.join(
      extDir,
      manifest.publisher + '.' + manifest.name + '-' + manifest.version,
    )
    fs.mkdirSync(copy)
    fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify(manifest))
    for (const folder of ['dist', 'media'])
      fs.cpSync(path.join(root, folder), path.join(copy, folder), { recursive: true })
  }
  const app = await electron.launch({
    executablePath:
      process.env.VSCODE_EXE ||
      path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
    args: [
      '--user-data-dir=' + profile,
      '--extensions-dir=' + extDir,
      ...(installed ? [] : ['--extensionDevelopmentPath=' + root]),
      '--disable-updates',
      '--skip-welcome',
      '--skip-release-notes',
      '--locale=en-US',
      file,
    ],
    timeout: 16000,
  })
  let page
  try {
    page = await app.firstWindow({ timeout: 12000 })
    page.setDefaultTimeout(8000)
    const input = page.locator('.quick-input-widget input').first()
    async function command(label) {
      await page.keyboard.press('F1')
      await input.fill('>ACM Recorder: ' + label)
      await page
        .locator('.quick-input-list .monaco-list-row')
        .filter({ hasText: label })
        .first()
        .waitFor()
      await page.keyboard.press('Enter')
    }
    const editor = page.locator('.editor-instance .monaco-editor .view-lines').first()
    await editor.waitFor()
    await page.waitForTimeout(1800)
    await editor.click()
    await command('录制当前文件')
    await page.locator('.monaco-dialog-box').waitFor()
    const manage = page.getByText('管理工作区信任', { exact: true }).first()
    if (await manage.isVisible()) {
      await manage.click()
      await page.getByText('Trust', { exact: true }).first().waitFor()
      assert.ok((await page.locator('body').innerText()).includes(path.basename(dir)))
      await page.getByText('Trust', { exact: true }).first().click()
      await page.waitForTimeout(1700)
      await page.keyboard.press('Control+w')
      await editor.click()
      await command('录制当前文件')
    }
    await page.getByText('同时记录常用快捷键', { exact: false }).first().click()
    await page.getByText('ACM · 当前文件录制中', { exact: false }).first().waitFor()
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' // test')
    await page.keyboard.press('Control+s')
    await page.waitForTimeout(350)
    for (const k of ['b', 'n', 'm']) {
      await page.keyboard.press('Control+Alt+Key' + k.toUpperCase())
      await page.waitForTimeout(550)
    }
    await command('停止录制')
    await page.waitForTimeout(600)
    const sessions = path.join(
      profile,
      'User',
      'globalStorage',
      'acm-local.acm-recorder',
      'recordings',
    )
    const raw = fs.readFileSync(path.join(sessions, fs.readdirSync(sessions)[0]), 'utf8')
    const summary = verify(raw)
    console.log(summary)
    const calls = fs.readFileSync(path.join(dir, 'calls.txt'), 'utf8').trim().split(/\r?\n/)
    console.log(calls)
    assert.deepEqual(calls, ['cph.runTestCases', 'code-runner.run', 'code-runner.stop'])
    assert.ok(summary.verified && summary.text.endsWith(' // test'))
    assert.equal(summary.counts['extension.invoke'], 3)
    assert.equal(summary.counts['shortcut'], 4)
    await command('打开专用练习页')
    await page
      .locator('.quick-input-list .monaco-list-row')
      .filter({ hasText: '复制当前代码' })
      .first()
      .click()
    const practice = page.frameLocator('iframe.webview').frameLocator('iframe#active-frame')
    await practice.getByRole('button', { name: '开始录制' }).click()
    await practice.getByRole('button', { name: '停止录制' }).waitFor()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('vec')
    await practice.locator('.cm-completionLabel').first().waitFor()
    await page.keyboard.press('Enter')
    await practice.getByRole('button', { name: '停止录制' }).click()
    await practice.getByRole('button', { name: '开始录制' }).waitFor()
    const last = fs.readdirSync(sessions).sort().at(-1)
    const result = verify(fs.readFileSync(path.join(sessions, last), 'utf8'))
    console.log(result)
    assert.equal(result.counts['completion.accept'], 1)
    assert.ok(result.verified && result.text.endsWith('vector'))
  } catch (error) {
    if (page) await page.screenshot({ path: path.join(dir, 'error.png') }).catch(() => {})
    throw error
  } finally {
    await app.close()
  }
}
test().catch((err) => {
  console.error(err.message)
  process.exitCode = 1
})
