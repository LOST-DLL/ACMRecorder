import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'

// Only copy user-level values. A task or executor from one workspace must
// never become a permanent setting for other practice folders.
export function prepareRunner(
  profile: string,
  language: string,
  userValue: (key: string) => unknown,
) {
  const dir = path.join(profile, 'User')
  const file = path.join(dir, 'settings.json')
  fs.mkdirSync(dir, { recursive: true })
  const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : ''
  let text = original.slice(bom.length)
  const errors: ParseError[] = []
  const existing = parse(text, errors, { allowTrailingComma: true, allowEmptyContent: true })
  if (
    errors.length ||
    existing === null ||
    Array.isArray(existing) ||
    (existing !== undefined && typeof existing !== 'object')
  )
    throw Error('专用窗口的 settings.json 格式有误，未修改设置。请先修复 ' + file)
  if (existing === undefined) text += '\n{}'
  const set = (key: string, value: string | boolean, subkey?: string) => {
    const full = 'code-runner.' + key
    const current = subkey ? existing?.[full]?.[subkey] : existing?.[full]
    if (current === value) return
    const edits = modify(text, subkey ? [full, subkey] : [full], value, {
      formattingOptions: { insertSpaces: true, tabSize: 4, eol: '\r\n' },
    })
    text = applyEdits(text, edits)
  }
  set('runInTerminal', true)
  set('preserveFocus', false)
  for (const key of ['ignoreSelection', 'saveFileBeforeRun', 'fileDirectoryAsCwd']) {
    const value = userValue(key)
    if (typeof value === 'boolean') set(key, value)
    else if (key === 'ignoreSelection' && existing?.['code-runner.ignoreSelection'] === undefined)
      set(key, true)
  }
  const executors = userValue('executorMap')
  if (
    language &&
    executors &&
    typeof executors === 'object' &&
    Object.hasOwn(executors, language)
  ) {
    const command = (executors as Record<string, unknown>)[language]
    if (typeof command === 'string') set('executorMap', command, language)
  }
  if (bom + text === original) return
  const tmp = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(tmp, bom + text, { flag: 'wx', mode: 0o600 })
  try {
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}
