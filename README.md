# ACM Recorder

为算法竞赛模拟器采集带时间戳的本地 JSONL 数据。支持 VS Code 桌面版 1.96 及以上，在受信任的工作区中使用。每个窗口一次录制一个文件或一页草稿。

播放器：[ACMReplay](https://github.com/LOST-DLL/ACMReplay)。

## 0.3.0 导出与还原

按 F1 选择 **ACM Recorder · 导出录制文件**，选中已结束的历史录制，或停止后直接点 **导出录制文件**。第一个选项是无源码摘要。导出只写到你选择的本地位置，保留原始 JSONL。已有 schema 1 录制无需重录。已录候选只在专用窗口或练习页可用，普通窗口会显示 **未录候选**。

| 用途 | 格式 | 保留内容和限制 |
| --- | --- | --- |
| 本机复核 | `.jsonl` 或 `.jsonl.gz` | 全部原始事件。gzip 解压后逐字节相同，仍含敏感内容。只在选择导出时压缩，不删除原档 |
| 分享统计 | `.summary.json` | 不含源码、命令、候选标签、路径、ID、日期和扩展清单。保留能力、完整性、异常、计数、停顿和节奏 |
| 复用编辑动作 | `.compact.json` | 可展开为 v1。初始全文、毫秒、编辑、撤销、重做和主选区。无视口、其他光标、按键、终端、插件或候选 |
| 复用补全体验 | `.signals.json` | 在简写上附加真实有序候选标签、初始高亮、高亮变化、确认、关闭与已转发的目标命令。省略详情、类型、触发键、命令参数和返回结果 |
| 对接预览器 | `.take.json` | 单个 UTF-8 Ubian Take v1 对象，保留与纯编辑简写相同的动作。简写需先展开 |

**分享前检查**　除摘要外均含源码，可能包含粘贴、后来删除的文字和项目标识符。截取片段也含起点前的全文状态。候选标签中的斜杠、反斜杠或 file URI 会触发路径遮盖，可能同时遮盖运算符。无法保证源码或符号本身不含隐私。不要上传原档。

### 离线命令

在源码目录第一次运行 `npm run build`，也可在已安装扩展目录直接运行工具。输出路径必须是新文件。可用 `.jsonl.gz` 代替下方的 `old.jsonl`。大于 256 MiB 的解压结果请先在本机解压为 JSONL。转换在内存中完成。

```powershell
node tools/take.cjs old.jsonl
node tools/take.cjs old.jsonl summary stats.json
node tools/take.cjs old.jsonl shrink new.short.jsonl
node tools/take.cjs old.jsonl gzip archive.jsonl.gz
node tools/take.cjs old.jsonl compact edits.compact.json
node tools/take.cjs old.jsonl signals with-menus.signals.json
node tools/take.cjs old.jsonl v1 game.take.json
node tools/take.cjs old.jsonl compact excerpt.json 3854 4037
node tools/take.cjs old.jsonl split new-parts
node tools/take.cjs game.take.json pack from-take.compact.json
node tools/take.cjs edits.compact.json expand expanded.take.json
node tools/take.cjs edits.compact.json restore restored.cpp
node tools/verify.cjs archive.jsonl.gz
```

`compact` 和 `v1` 可按映射后的绝对毫秒截取，两端均包含。插件也支持 **截取精简动作**。`signals` 仅支持整段，展开时忽略附加轨。`restore` 接受 v1 或简写，原样写回最终文本。`split` 在动作边界重建全文及主选区，每段独立计时，`index.json` 记录各段 `baseMs`，加回即可定位原会话。单段最多 10000 个动作、24 小时、累计插入 524288 个 UTF-16 单元、8 MiB。任一时刻全文超过 65536 个单元时拒绝转换，分段也无法解决该限制。

### 数据口径

- 旧档按 `seq`、新档按行序重放。仅对保留动作计算 `max(round(tMs), prevAt + 1)`，从 1 ms 起。`rounded` 计小数取整，`corrections` 计取整后还需上调的事件。`rawEvents` 和 `rawDurationMs` 取读入的连续原档，`activeSpanMs` 为导出首尾动作之差。乱序、倒退、未核验、缺行、截断、重置或手动截取会提示并标记 `partial:true`。遇到断档或同步重置只取此前连续部分。越界或末尾校验失败拒绝输出。
- `offset/remove` 基于编辑前的原文，CRLF 占 2，emoji 可能占 2。`anchor/caret` 为编辑后的主选区，支持反向选择。多处修改按原录制器的降序坐标应用，再合并为覆盖所改范围的一次等价替换。保留单次替换的完整边界。显示层可用 `display` 同步转换 LF 文本和光标。
- 新练习页直接记录事务结束时的选区。原生记录增加文档版本和停止时可获得的选区。独立用户移动保持 `cursor`，重复自然落点省略。无事务信息时，仅在匹配成对插入或双换行缩进、落点结构、选区来源和可用版本，且第一条相关选区不晚于 100 ms 时折回编辑，`pairedCount` 计此类结构判断。非常快的同形移动仍可能有歧义。`estimated` 统计无法确认的编辑落点，`tailEstimated` 表示末尾仍靠推算。全文校验不验证光标归属。
- `asciiEditIntervalsMs` 统计连续可打印 ASCII 单字编辑之间小于 2000 ms 的间隔，报告样本量及最近秩 p10、p50、p90。`pauses` 为至少 2000 ms 的相邻动作间隔，存为 `[前一动作毫秒,时长毫秒]`。`backwardDeletes` 按折叠光标前方的删除范围统计。它们描述编辑结果，不能确定物理按键。录制中通过 **标记当前场景** 选择模板、声明、cin、算法骨架、边界推导或修错，摘要 `markers` 保存相对毫秒和场景，不影响动作轨。
- 简写为 `{v:1,lang,eol,text,sel?,ops,partial?}`，初始 `sel` 默认折叠在文末。`["run",首毫秒,字符串,相对首毫秒数组]` 仅合并连续在折叠光标处发生的可打印 ASCII 单字插入，时间数组从 0 开始，保留停顿。`["edit"或"undo"或"redo",毫秒,offset,remove,insert,anchor,caret]` 和 `["cursor",毫秒,anchor,caret]` 保持独立。视口变化不打断连打。已知粘贴不拆字，旧档无法区分单字符粘贴和同形的输入。
- `signals.source` 为 `native`、`practice` 或 `off`。`labels` 保存去重标签，`lists` 保存去重的有序标签下标数组。`events` 每项以 `[原始相对毫秒取整,此前已发生的动作数,类型,...]` 开头，动作数按展开后计，同毫秒按数组顺序。`list` 后接列表下标和当前高亮，`focus` 接高亮下标，`accept` 接列表内下标和标签下标，`close` 无参数，`call` 接 CPH 或 Code Runner 命令名。下标从 0 开始，无法核对的确认下标为 null。只记录已观察的候选，不根据替换猜测弹窗或确认键。现有网页预览器如需只看事实，可传 `readTake(data, false)`。

## 录制原生 IntelliSense 弹窗（Windows 实验功能）

1. 安装 0.4.1，关闭上次的专用窗口，在普通窗口重新加载扩展并打开已保存的本地源文件。
2. 按 F1 选择 **ACM Recorder · 打开原生补全录制窗口（实验）**。建议选择 **同时打开所在文件夹**，保留练习项目配置。也可以选择 **仅打开当前文件**。两个窗口指向同一个文件，请只在新窗口中编辑。专用窗口使用独立扩展目录，只放 ACM Recorder、C++、CPH、Code Runner 和它们声明的依赖，其他用户插件不会启动。
3. 如果显示 **ACM · 受限模式，检查信任**，点击后选择 **管理工作区信任**。确认当前目录或文件安全后，选择信任并切回练习文件。单文件窗口也可能受限。受限时仅提供诊断及信任入口，不自动授权。按 F1 运行 **ACM Recorder · 检查补全录制环境** 可查看录制器、微软 C/C++、CPH、Code Runner 的可用状态和版本。显示按需启动属于正常情况。
4. 点击 **ACM · 开始补全录制** 或按 F1 选择 **录制当前文件**，确认录制范围。看到状态栏 **当前文件录制中 · 原生补全** 后再开始输入。可同时使用 CPH 和 Code Runner 的录制快捷键。
5. 触发补全，使用方向键、Enter、Tab、鼠标或 Esc。点击状态栏停止并导出。历史数据在专用窗口的录制目录中。结束后关闭专用窗口，再从普通窗口为其他文件启动。

通过随包提供的独立辅助进程启动 VS Code。辅助进程仅使用新实例继承的 Chromium 调试管道及本机命名管道，不开放 TCP 调试端口，不修改 VS Code 安装文件。确认录制后，使用一次空装饰注册定位当前编辑器，按源文件 URI 绑定补全事件。准备完成前移除临时日志点并关闭调试器的断点功能。录制中只订阅此编辑器的补全事件，停止时解除订阅并断开管道会话。请勿同时使用其他调试工具干预该窗口。

**数据范围**　原生和练习页按实际排序最多保存 5 个标签及原总数。默认取前 5 项，移到更后面时保留前 4 项和高亮或确认的项，在本机档另记原始下标。原菜单可正常滚动。旧档导出的演出文件也限制为 5 项。不会主动请求尚未加载的文档。行内灰字、参数提示、悬浮文档与其他面板不在范围内。原生确认事件表示编辑器已进入插入流程，按 `edit` 还原最终文字。原生模式不提供逐键录制或可靠的确认按键来源。

**兼容性**　在 Windows VS Code 1.151.1 实测。内部实现可能随升级变化，定位失败会提示错误。准备阶段可能短暂停顿，请等状态栏显示录制中再输入。录制绑定开始时的编辑器实例，请在该标签页操作。若首次打开时插件未启用，请检查工作区信任和新窗口扩展状态。只保留一个专用窗口。此功能不支持远程工作区。

在 `examples/native-suggest.jsonl` 中，四次弹窗分别演示 Esc 取消、Enter 确认、Tab 确认和鼠标点选。测试使用真实原生编辑器和 128 个合成文档词，前 12 个出现在首屏。通过 `node tools/verify.cjs examples/native-suggest.jsonl` 检查回放。

## 录一场使用 CPH 和 Code Runner 的比赛

1. 在扩展视图的「…」菜单选择「从 VSIX 安装」，选中 `acm-recorder-0.4.1.vsix`。在同一 VS Code 配置中启用要使用的 CPH 和 Code Runner。
2. 打开选手的源文件，按 F1 搜索 **ACM Recorder**，选择 **录制当前文件**。选手同意后选择 **同时记录常用快捷键**。
3. 保持焦点在该文件内。使用下表的快捷键，或从编辑器标题栏的 **ACM 录制 · CPH / Code Runner** 菜单调用。第一次调用后状态栏会显示 CPH 和 Runner 各自的调用次数。
4. 需要终端命令时，按下一节操作。结束时点击状态栏的录制标记，选 **导出录制文件**。也可以从命令面板选择历史记录。

| 工具 | 默认按键 | 记录的命令 |
| --- | --- | --- |
| CPH 运行测试用例 | Ctrl+Alt+B | `cph.runTestCases` |
| CPH 打开评测器 | Ctrl+Alt+D | `cph.judgeView.focus` |
| CPH 仅编译 | ACM 菜单 | `cph.compileWithoutRunning` |
| CPH 提交到 Codeforces | Ctrl+Alt+S，转发前再次确认 | `cph.submitToCodeForces` |
| Code Runner 运行 | Ctrl+Alt+N | `code-runner.run` |
| Code Runner 停止 | Ctrl+Alt+M | `code-runner.stop` |
| Code Runner 自定义命令 | Ctrl+Alt+K | `code-runner.runCustomCommand` |
| Code Runner 选择语言 | Ctrl+Alt+J | `code-runner.runByLanguage` |

扩展只知道经它转发的调用。直接点击其他插件原有按钮、从命令面板运行原始命令、操作 CPH 内部测试面板均可能绕过记录。命令返回成功仅表示命令处理器正常返回，不能据此判定编译成功、通过测试或提交成功。取消 ACM 的提交确认时只有快捷键事件，没有调用事件。

原生录制也支持保存、触发补全、行注释、格式化、跳转定义和重命名的默认键位，分别为 Ctrl+S、Ctrl+Space、Ctrl+/、Shift+Alt+F、F12、F2。只在所选文件满足绑定条件时转发。若按键与用户设置冲突，先检查状态栏计数，再改用 ACM 菜单。源码的 `examples/keybindings.json` 提供录制期间的可选用户键位，可按需合入已有数组。自定义按键时，原生事件中的 `binding` 仍表示扩展声明的键位。选择 **录制编辑事件** 可关闭快捷键转发，保留 ACM 菜单。其他扩展可经 **调用并记录扩展命令** 选择无参数命令。

## 录制终端

0.4.1 起，每次打开专用窗口时会在其独立用户设置里启用 `code-runner.runInTerminal`，关闭 `code-runner.preserveFocus`。在练习文件中按 Ctrl+Alt+N 后，可直接在集成终端输入测试数据。普通窗口和项目文件保持不变。

专用窗口同步普通窗口用户级设置中当前语言的 `executorMap` 条目及显式配置的 `ignoreSelection`、`saveFileBeforeRun`、`fileDirectoryAsCwd`。未设置选区行为时默认运行整个文件。工作区设置仍可覆盖用户设置。如果仍显示 Output，用 **检查补全录制环境** 查看当前文件实际生效的运行方式。

程序可以接收标准输入。录制终端命令需要另行授权，不采集程序的标准输入。使用真实 C++20 程序测试时，在 PowerShell 中设置 `$env:ACM_TEST_CPP='1'`、`$env:ACM_TEST_FOLDER='1'`、`$env:ACM_TEST_RUNNER='1'` 后运行 `npm run test:suggest`。

- **开启专用录制终端** 创建独立终端，仅在确认后录制。
- **绑定 Code Runner 终端** 用于已开启 `code-runner.runInTerminal` 的场景。先用 Code Runner 运行一次以创建终端，核对并选择对应的 Code 终端。绑定前的命令无法补录。终端关闭后需要重新绑定。
- 两种方式均依赖 VS Code Shell 集成。只记录已报告的命令、可信度、执行编号与退出码。没有原始逐键输入、交互程序的标准输入或终端输出。Code Runner 的 Output 面板没有终端事件。手动输入和插件发送的命令都可能出现在同一终端，不能仅按时间认定来源。

## 录按键与补全

选择 **打开专用练习页**，复制当前代码或创建空白草稿，再点击 **开始录制**。支持 C++、C、Python、Java、Go、Rust、JavaScript 和 TypeScript。输入 `vec` 或在 C++ 中按 Ctrl+Space，试用方向键、Enter、Tab 和鼠标。点击 **停止录制** 后，可用 **导出代码** 在新编辑器中打开草稿并自行保存。关闭练习页会丢弃草稿，若直接关闭正在录制的页，结尾可能不完整。

练习页使用随包提供的 CodeMirror、内置语言补全、竞赛词表和文档词汇。候选是该页实际可选的有序列表，长列表可滚动，和原生 IntelliSense 候选可能不同。仅记录编辑区收到的按键，系统或 VS Code 拦截的按键、焦点移出后的松键可能缺失。输入法、粘贴与自动补括号都会影响文本，回放时以编辑增量为准。需要使用 CPH 或 Code Runner 时请保存草稿，再在原生文件上单独录制。

## 安全与存储

取得选手明确同意后再开启。扩展不自动上传录制数据。录制目录位于扩展的本机 `globalStorageUri/recordings`，使用 **打开录制目录** 查看。停止后解除终端绑定，不终止正在运行的程序。记录保留到手动删除。

JSONL 是明文，包含初始源码、后续修改和已删除内容。命令行可能带有路径和敏感参数，简单匹配到常见密钥标志时会隐藏整条命令，仍可能漏检。不要录制密码、私钥或无关个人内容。共享前检查文件。回放器仅应展示事件，切勿执行数据里的命令。

## 数据格式与游戏回放

从 0.4.0 开始，新录制默认写紧凑 JSONL v2。UTF-8 编码，每行一个数组。第一项是从录制开始起算的整数毫秒，第二项是单字母事件码。同毫秒按文件行序处理，无需逐行保存 `seq`。解码器 `require('./dist/take.js').readRows(rawString)` 兼容旧对象行和新数组行，返回统一事件对象，行号从 0 起算。建议使用解码器，避免在游戏端处理本机字段。

```jsonl
[575,"e",0,0,"#",2,0]
[576,"v",[[0,0]]]
[580,"s",1,1,2,1]
[2381,"l",1,0,["if","ifdef","ifndef","import","include"],8]
```

| 码 | 毫秒和事件码之后的字段，尾部可选项省略 |
| --- | --- |
| b | 2、开始元数据。旧格式的 schema 字段只在解码后补回 |
| e | from、to、插入文本、文档版本、来源、事务后选区对数组 |
| s / v | s 为 anchor、head、文档版本、来源。v 为可见行区间数组 |
| l / h | 列表更新或高亮。依次为列表编号、演出下标、标签数组、原总数、原下标、时间差。高亮未改变展示内容时省略快照 |
| a / c | a 为确认。列表编号、演出下标、标签、原下标、练习页触发方式、更新后的标签数组、原总数、时间差。c 为关闭，列表编号、时间差 |
| d / u / k | 练习页按下、松开、组合键。key、code、标志位、location、取整的 Unix 毫秒、来源。标志位从低到高为 ctrl、shift、alt、meta、repeat、composing |
| i / r / m | 扩展调用、返回、场景 |
| f / w / p / x | 编辑器焦点、窗口焦点、保存、全文同步 |
| O / I / S / E / C | 终端打开、Shell 集成、执行开始、执行结束、关闭 |
| z | 总行数、此前所有行按 LF 结尾的 SHA-256、结束元数据。结束元数据另含最终全文校验 |

多处编辑、多选区、原生快捷键及其他非固定结构直接跟一个数据对象。未定义的事件用 `?` 加原名和对象。编辑和选区的来源 0 至 5 分别对应 unknown、Keyboard、Mouse、Command、undo、redo，其余保留原字符串。候选下标从 0 开始，未知为 null。原生候选时间差为源时间减去会话开始时间和当前行毫秒，缺省为 0。候选快照的第 5 格变化时，先用快照更新菜单，再应用高亮或确认。物理确认键未知时不会补猜。

旧档使用 `node tools/take.cjs old.jsonl shrink new.short.jsonl` 转换，也可在导出菜单选「紧凑录制」。转换保留事件顺序、编辑和选区，舍去亚毫秒精度、非展示项和候选详情。原档仍可单独导出或无损 gzip。正常结束的 v2 可检测中间缺行及乱序。缺少结束行时仅能预览可读部分，无法保证内部完整。

下表为解码后的事件语义。

| 事件 | data 字段与处理 |
| --- | --- |
| `session.start` | `schema=1`、`id`、`mode`、UTC `startedAt`、`language`、`eol`、`text` 和选区。原生模式包括检测到的目标扩展版本 |
| `key.down` / `key.up` | `key`、位置码 `code`、修饰键、`repeat`、`composing`、`location` |
| `shortcut` | 练习页为观察到的组合键，原生为转发入口的默认绑定和目标命令 |
| `completion.list` | 每次候选列表更新分配新 `listId`，用 `items` 替换旧列表，`index` 为从 0 开始的高亮位置或 null |
| `completion.highlight` / `completion.accept` / `completion.close` | 用 `listId` 关联。确认事件含 `index`、`label`。练习页提供 `trigger`。原生事件提供 `source=vscode` 和 `eventTimeMs`，按标签无法核对索引时记为 null |
| `edit` | 按数组顺序应用 `changes`。每项用 `text` 替换半开区间 `[from,to)`，按偏移从大到小给出。以 UTF-16 代码单元计数，保留原文件换行 |
| `selection` / `viewport` | 选区用 `ranges[].anchor/head`。原生视口按从 0 开始的行号，练习页使用 CodeMirror 渲染范围的字符偏移 |
| `document.save` / `document.reset` | 保存标记，或在增量不一致时用完整 `text` 重新同步 |
| `window.focus` / `editor.focus` | `active` 为窗口焦点状态或目标编辑器活动状态 |
| `extension.invoke` / `extension.return` | 用 `invocationId` 关联 `extension`、`command`、`origin` 与返回状态 `ok`。目标插件调用附带源文件版本和选区 |
| `terminal.open` / `terminal.integration` / `terminal.close` | `terminalId` 对应本次记录中的终端 |
| `terminal.start` / `terminal.end` | 按 `terminalId` 和 `id` 关联。开始时含 `command`、`redacted`、`confidence`、`trusted`，结束时含 `exitCode` |
| `session.end` | `length`、最终文本 UTF-8 SHA-256、结束原因和 `verified`。缺少结束事件、出现 reset 或 verified 为 false 的录制应单独检查 |

源码提供三份自动化测试样本。练习页使用模拟打字速度，原生插件样本使用模拟插件接收真实 VS Code 快捷键，原生补全样本来自独立窗口。样本适合调试解析器，不代表真人选手的节奏。

```powershell
node tools/verify.cjs examples/native.jsonl
node tools/verify.cjs examples/practice.jsonl restored.cpp
```

校验工具不会覆盖已有输出文件。退出码 0 表示回放校验通过，1 表示解析或校验失败，2 表示有同步重置或未核实最终代码。

## 开发

一份 845 条事件的旧版 C++ 实录共 2,024,664 B。新版紧凑录制 28,200 B，再 gzip 为 8,980 B，带候选和目标扩展调用的演出文件 11,403 B。保留 298 次编辑、92 次候选更新和 10 次确认。

在下方 C++ 测试环境额外设置 `$env:ACM_TIMING='on'` 或 `'off'`，再运行 `npm run test:suggest`，可对照新进程首次输入 #i 到首屏候选的时间及最长帧间隔。测试在输入 # 后等待 160 ms 再输入 i。该指标包括输入间隔、编辑器与补全插件处理时间。

可用 `node tests/measure.cjs` 比较三份随包样例，输出 UTF-8 字节数并逐帧核对展开。传入本次 601 行 C++ 实录的路径时，另核对前 74 行截断样本。实测如下，原档为输入字节，其他 JSON 不含尾换行，gzip 使用等级 9。简写和 v1 是编辑投影，只有 gzip 保留原档全部数据。

| 样本 | JSONL | gzip | v1 | 简写 | 带候选与调用的简写 | 摘要 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| C++ 前 74 行，含片段标记 | 7636 | 1354 | 2229 | 291 | 353 | 470 |
| C++ 完整 601 行，未开候选 | 68787 | 9957 | 24111 | 4651 | 4713 | 451 |
| native-suggest，4 次 128 项 | 24888 | 1912 | 2423 | 2080 | 2505 | 430 |

运行 `npm run test:suggest` 检查单文件窗口从受限模式恢复录制和 128 项文档词补全。在 PowerShell 中设置 `$env:ACM_TEST_CPP='1'` 和 `$env:ACM_TEST_FOLDER='1'` 后运行同一命令，可用本机安装的 Microsoft C/C++、CPH 和 Code Runner 测试练习目录、真实结构体成员提示和扩展识别。测试只确认临时测试窗口或生成的练习目录的信任提示。专用窗口依赖 VS Code 内部结构，版本更新后需要复测。

安装 Node.js 22 或更高版本。在源码目录运行 `npm ci`、`npm test` 和 `npm run package`。使用 F5 启动扩展开发宿主。`npm run test:ui` 需要 Chrome，`npm run test:vscode` 需要 Windows、VS Code 和本机已安装的 CPH 与 Code Runner，后者仅使用它们声明的键位构建测试替身。第三方许可见安装包中的 `dist/NOTICE.txt`。
