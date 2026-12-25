import { EditorState, Transaction } from '@codemirror/state'
import {
  EditorView,
  ViewUpdate,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
} from '@codemirror/view'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  insertTab,
  redo,
} from '@codemirror/commands'
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeAnyWord,
  completeFromList,
  currentCompletions,
  selectedCompletionIndex,
  pickedCompletion,
  acceptCompletion,
  Completion,
} from '@codemirror/autocomplete'
import {
  bracketMatching,
  indentUnit,
  indentOnInput,
  syntaxHighlighting,
  HighlightStyle,
} from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { cpp } from '@codemirror/lang-cpp'
import { python } from '@codemirror/lang-python'
import { java } from '@codemirror/lang-java'
import { javascript } from '@codemirror/lang-javascript'
import { rust } from '@codemirror/lang-rust'
import { go } from '@codemirror/lang-go'

declare function acquireVsCodeApi(): { postMessage(message: unknown): void }
const host = acquireVsCodeApi()
const send = (kind: string, data = {}) => host.postMessage({ kind, ...data })
const el = (id: string) => document.getElementById(id)!
const toggle = el('toggle') as HTMLButtonElement
const terminal = el('terminal')
const time = document.querySelector('time')!
const main = document.querySelector('main')!
const languages = {
  cpp,
  c: cpp,
  python,
  java,
  go,
  rust,
  javascript,
  typescript: () => javascript({ typescript: true }),
}
const words: Record<string, string> = {
  cpp: 'int main long double bool string char auto const void if else while for break continue return sizeof struct class template using namespace std cin cout cerr endl ios vector pair map set array unordered_map unordered_set priority_queue queue stack deque sort stable_sort reverse push_back emplace_back lower_bound upper_bound max min swap memset gcd accumulate size begin end printf scanf',
  c: 'int main long double char float void if else while for break continue return sizeof struct typedef const printf scanf puts malloc free memset strlen',
  python:
    'def class import from while for if else elif return in range print input int float str list tuple set dict enumerate zip map sorted sum min max len append collections heapq bisect sys',
  java: 'public static void main class int long double boolean if else return for while import new String System List ArrayList HashMap HashSet Arrays Scanner BufferedReader PriorityQueue',
  rust: 'fn main let mut pub struct use std io Vec String HashMap usize i32 i64 match loop if else return for while println',
  go: 'package main import func fmt make map range int int64 string if else for return bufio sort',
  javascript:
    'function let const if else for of while return Array Map Set Math console log sort push length',
  typescript:
    'function let const if else for of while return Array Map Set Math console log sort push length number string boolean interface type',
}
const colors = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.controlKeyword], color: 'var(--kw)' },
  { tag: [tags.number, tags.bool, tags.literal], color: 'var(--num)' },
  { tag: tags.string, color: 'var(--str)' },
  { tag: tags.comment, color: 'var(--comment)', fontStyle: 'italic' },
  { tag: [tags.typeName, tags.className], color: 'var(--type)' },
  { tag: tags.function(tags.variableName), color: 'var(--func)' },
])
let view: EditorView
let id: string | undefined
let start = 0,
  count = 0,
  listId = 0
let options: readonly Completion[] = []
let highlight: number | null = null
let inputEvent: KeyboardEvent | MouseEvent | undefined
function ranges(sel = view.state.selection) {
  const rest = sel.ranges.filter((_, i) => i !== sel.mainIndex)
  return [sel.main, ...rest].map((r) => ({ anchor: r.anchor, head: r.head }))
}

function emit(type: string, data: object = {}, stamp = performance.now()) {
  if (!id) return
  send('event', { id, type, data, at: performance.timeOrigin + stamp })
  el('count').textContent = ++count + ' 事件'
}
function recordKey(e: KeyboardEvent) {
  if (!id || !e.isTrusted) return
  inputEvent = e
  const data = {
    key: e.key,
    code: e.code,
    ctrl: e.ctrlKey,
    shift: e.shiftKey,
    alt: e.altKey,
    meta: e.metaKey,
    eventTimeMs: performance.timeOrigin + e.timeStamp,
    repeat: e.repeat,
    location: e.location,
    composing: e.isComposing,
  }
  emit(e.type === 'keydown' ? 'key.down' : 'key.up', data, e.timeStamp)
  if (
    e.type === 'keydown' &&
    !['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(e.key) &&
    (e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key))
  ) {
    emit('shortcut', { ...data, origin: 'keyCombination' }, e.timeStamp)
  }
}
function updatePopup() {
  const next = currentCompletions(view.state)
  const index = selectedCompletionIndex(view.state)
  if (
    next.length &&
    (next.length !== options.length || next.some((item, i) => item !== options[i]))
  ) {
    emit('completion.list', {
      listId: ++listId,
      index,
      total: next.length,
      extra: index !== null && index >= 5 ? { label: next[index].label } : undefined,
      items: next.slice(0, 5).map((c) => ({ label: c.label })),
    })
  } else if (next.length && index !== highlight) {
    emit('completion.highlight', {
      listId,
      index,
      extra: index !== null && index >= 5 ? { label: next[index].label } : undefined,
    })
  } else if (!next.length && options.length) emit('completion.close', { listId })
  options = next
  highlight = index
}

function update(u: ViewUpdate) {
  if (!view) return
  if (u.selectionSet || u.docChanged) position()
  if (!id) return
  for (const tr of u.transactions) {
    const choice = tr.annotation(pickedCompletion)
    if (choice) {
      const items = currentCompletions(tr.startState)
      const index = items.indexOf(choice)
      const trigger =
        inputEvent && inputEvent.eventPhase !== Event.NONE
          ? inputEvent instanceof KeyboardEvent
            ? inputEvent.key
            : 'mouse'
          : 'unknown'
      emit('completion.accept', {
        listId,
        index: index < 0 ? null : index,
        label: choice.label,
        trigger,
      })
    }
    if (tr.docChanged) {
      const changes: { from: number; to: number; text: string }[] = []
      tr.changes.iterChanges((from, to, _a, _b, text) =>
        changes.push({ from, to, text: text.toString() }),
      )
      emit('edit', {
        changes: changes.reverse(),
        ranges: ranges(tr.newSelection),
        origin: tr.annotation(Transaction.userEvent) ?? 'unknown',
      })
    }
  }
  if (u.selectionSet || u.docChanged) emit('selection', { ranges: ranges() })
  if (u.viewportChanged) emit('viewport', { from: view.viewport.from, to: view.viewport.to })
  if (u.focusChanged) emit('editor.focus', { active: view.hasFocus })
  updatePopup()
}
function position() {
  const cursor = view.state.selection.main.head
  const line = view.state.doc.lineAt(cursor)
  el('pos').textContent = '行 ' + line.number + ' · 列 ' + (cursor - line.from + 1)
}
function createEditor(language: keyof typeof languages, doc: string) {
  const lang = languages[language]()
  const dictionary = completeFromList(
    words[language].split(' ').map((label) => ({ label, type: 'keyword' })),
  )
  view = new EditorView({
    doc,
    parent: main,
    extensions: [
      lang,
      lang.language.data.of({ autocomplete: dictionary }),
      lang.language.data.of({ autocomplete: completeAnyWord }),
      lineNumbers(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      history(),
      indentOnInput(),
      EditorState.tabSize.of(4),
      indentUnit.of('    '),
      syntaxHighlighting(colors),
      bracketMatching(),
      closeBrackets(),
      autocompletion({ interactionDelay: 0, activateOnTypingDelay: 90 }),
      keymap.of([
        ...closeBracketsKeymap,
        { key: 'Tab', run: acceptCompletion },
        { key: 'Mod-Shift-z', run: redo },
        ...defaultKeymap,
        ...historyKeymap,
        { key: 'Tab', run: insertTab, shift: indentWithTab.shift },
      ]),
      EditorView.updateListener.of(update),
    ],
  })
  view.contentDOM.addEventListener('keydown', recordKey, true)
  view.contentDOM.addEventListener('keyup', recordKey, true)
  view.dom.addEventListener(
    'mousedown',
    (e) => {
      if (
        id &&
        e.isTrusted &&
        e.target instanceof Element &&
        e.target.closest('.cm-tooltip-autocomplete')
      )
        inputEvent = e
    },
    true,
  )
  position()
  toggle.disabled = false
  el('state').textContent = '待录制'
  view.focus()
}
function stop() {
  if (!id) return
  send('stop', { id, text: view.state.doc.toString(), ranges: ranges() })
  id = undefined
  toggle.disabled = true
  terminal.hidden = true
}
toggle.onclick = () => {
  if (id) return stop()
  toggle.disabled = true
  main.inert = true
  send('start', { text: view.state.doc.toString(), ranges: ranges() })
}
terminal.onclick = () => {
  if (id) send('terminal', { id })
}
el('export').onclick = () => {
  if (view) send('code', { text: view.state.doc.toString() })
}
window.addEventListener('message', ({ data: m }) => {
  if (m.kind === 'init' && !view) {
    el('language').textContent = m.label
    createEditor(m.language, m.initial)
  } else if (m.kind === 'record') {
    main.inert = false
    id = m.id
    count = listId = 0
    options = []
    highlight = null
    start = performance.now()
    time.textContent = '00:00'
    el('count').textContent = '0 事件'
    toggle.textContent = '停止录制'
    toggle.disabled = false
    terminal.hidden = false
    document.body.classList.add('recording')
    el('state').textContent = '录制中'
    el('hint').textContent = 'Ctrl + Space 补全 · Tab 接受 · 关闭前请导出代码'
    view.focus()
    updatePopup()
  } else if (m.kind === 'stop') stop()
  else if (m.kind === 'idle') {
    id = undefined
    inputEvent = undefined
    main.inert = false
    terminal.hidden = true
    toggle.textContent = '开始录制'
    toggle.disabled = false
    document.body.classList.remove('recording')
    el('state').textContent = '未录制'
    el('hint').textContent = '草稿不会自动保存。点击“导出代码”后，在新文件中保存。'
  }
})
setInterval(() => {
  if (!id) return
  const seconds = Math.floor((performance.now() - start) / 1000)
  time.textContent = [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}, 500)
send('ready')
