const { chromium } = require('playwright-core')
const fixture = require('./fixture.cjs')
const verify = require('../tools/verify.cjs')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

async function main() {
  fs.mkdirSync('.cache', { recursive: true })
  const dir = fs.mkdtempSync('.cache/browser-')
  const f = fixture(dir)
  f.doc.text = '#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n    \n}\n'
  await f.run('practice')
  const file = path.resolve(dir, 'practice.html')
  fs.writeFileSync(file, f.web.html.replace("style-src 'self'", 'style-src file:'))
  const browser = await chromium.launch({
    channel: process.env.TEST_BROWSER || 'chrome',
    headless: true,
  })
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } })
    page.setDefaultTimeout(4500)
    const errors = [],
      messages = []
    page.on('pageerror', (err) => {
      errors.push(err.message)
      console.error(err)
    })
    page.on('console', (m) => {
      if (m.type() === 'error') console.error(m.text())
    })
    f.web.postMessage = async (data) => page.evaluate((m) => window.postMessage(m, '*'), data)
    await page.exposeFunction('bridge', (m) => {
      messages.push(m)
      return f.web.receive(m)
    })
    await page.addInitScript(() => {
      window.acquireVsCodeApi = () => ({
        postMessage: (m) => {
          window.bridge(m)
        },
      })
    })
    await page.goto(pathToFileURL(file).href)
    await page.locator('.cm-content').waitFor()
    await page.locator('#toggle').click()
    await page.locator('.recording').waitFor()
    await page.keyboard.press('Control+Home')
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('End')
    await page.keyboard.type('vec')
    const first = page.locator('.cm-tooltip-autocomplete li').first()
    await first.waitFor()
    await page.keyboard.press('Enter')
    await page.keyboard.press('End')
    await page.keyboard.type('<int> a;')
    await page.keyboard.press('Enter')
    await page.keyboard.type('sor')
    await page
      .locator('.cm-completionLabel')
      .filter({ hasText: /^sort$/ })
      .first()
      .click()
    await page.keyboard.press('End')
    await page.keyboard.type('(a.begin(), a.end());')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+Shift+KeyZ')
    await page.keyboard.press('Enter')
    await page.keyboard.type('// ma')
    await first.waitFor()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Tab')
    await page.keyboard.insertText(' 中文😀')
    await page.screenshot({ path: dir + '/practice.png' })
    await f.run('stop')
    await page.locator('.recording').waitFor({ state: 'detached' })
    const raw = f.read()
    await page.locator('.cm-content').click()
    await page.keyboard.type('not-recorded')
    await page.waitForTimeout(130)
    assert.equal(f.read(), raw)
    const r = verify(raw)
    console.log(r, dir)
    assert.ok(r.verified && r.resets === 0)
    assert.ok(
      require('../dist/take.js')
        .readRows(raw)
        .some((e) => e.data.origin === 'redo'),
    )
    assert.ok(r.counts['completion.accept'] >= 3 && r.counts['completion.highlight'] >= 1)
    assert.deepEqual(
      messages.filter((m) => m.type === 'completion.accept').map((m) => m.data.trigger),
      ['Enter', 'mouse', 'Tab'],
    )
    assert.ok(r.text.includes('vector') && r.text.includes('sort') && r.text.includes('中文😀'))
    assert.ok(r.counts['key.down'] > 10 && r.counts['key.up'] > 10 && r.counts.shortcut >= 2)
    assert.deepEqual(errors, [])
    assert.deepEqual(f.errors, [])
    assert.equal(messages.filter((m) => m.kind === 'event').length, r.events - 2)
    fs.writeFileSync('.cache/practice-demo.jsonl', raw)
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
