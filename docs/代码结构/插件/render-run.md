# render-run

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/render-run`（包名 `@feng/render-run`）

执行条的数据：把成员的 ACP 事件整理成一步步的执行记录，带还原、编辑重发、按步重跑

为什么这么做、怎么用：[README](../../../plugins/render-run/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 执行条 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `render-run/state`（`server/index.mjs:138`）
- `acp/command`（`server/index.mjs:165`）
- `groups/command`（`server/index.mjs:239`）
- `dispatch/command`（`server/index.mjs:270`）

订阅的事件（`ctx.on`）：

- `event`（`server/index.mjs:202`）
- `member/update`（`server/index.mjs:380`）
- `usage/updated`（`server/index.mjs:406`）
- `context/compacted`（`server/index.mjs:424`）
- `member/attention`（`server/index.mjs:440`）
- `acp/state`（`server/index.mjs:454`）：驱动把轮次、对话放在事件的 state 里；以前读顶层，两项永远是 0 和空
- `groups/session-deleted`（`server/index.mjs:467`）：群里彻底删会话：快照、等回帧的定时器和这个会话的编号一起清掉。
- `render-run/command`（`server/index.mjs:484`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | iframe 入口留空：执行条是进程内界面插件，在 client/ui/。 |

### `client/ui/ExecutionBar.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `rerunFailureText(what, failure)` | 函数 | 70 | 重跑没发出去的那句；下一步是紧跟着的「重试」按钮，句子里不再重复。 |
| `DetailSwitch()` | 函数 | 491 | 对话头右侧的全局详略开关：三段按钮，当前那段高亮，只动折叠默认值。 |
| `ExecutionBar({…})` | 函数 | 521 | 成员执行条：折叠时一行（状态点、谁、在干什么、第几步、用时、停止），展开后三层—— 计划、每一步、每一步的原始证据（默认收起，没成的那步自动打开）。「第几步」只在还在做或等批准时出现；做完、停下、没成的结果由摘要那句话说清。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 8 | 执行条：成员一轮里的工具调用和计划折成一行，展开看每一步和证据。跟着基座的 render-run 插件开关。 |

### `client/ui/rerun-sender.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RerunSender` | 接口 | 8 |  |
| `rerunSender(command)` | 函数 | 18 |  |

### `client/ui/restore-gate.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `restoreGate()` | 函数 | 5 | 「回到这句之前」确认按钮背后的一道闸：还原会收起对话、退回文件，上一次还没回话时再点不发，免得连点退两次；回话了（成或不成）才放开。 |

### `client/ui/S19.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FileState` | 类型 | 19 | 文件那项的状况：正在查、能退（恢复点的时间）、退不了（后果行就是原因）。 |
| `restoreFailureText(failure, action)` | 函数 | 55 | 「回到这句之前」没成的那句：原因里已经说了怎么办就不再补，没说就请人再点一次同一个按钮。 |
| `fileStateOf(option, askedAt, memberId, askError)` | 函数 | 66 | 菜单打开时问回来的结果写成文件那项的后果（规格 01 第 82 行）：还没问到这一次的结果算正在查；没等到回应写「没能查到恢复点」并说下一步，别的原因后面接「文件退不了」。 |
| `choicesFor(file, count)` | 函数 | 106 | 三项的后果按查到的恢复点照实写；count 是从这句起要收起的条数（含这句）。 |
| `fileNote(state, messageId, modes)` | 函数 | 152 | 退文件那一行：等批准时说在等，退完照结果说；退文件的方式不在 modes 里就不说。退成的时间用这句话的时间：恢复点就钉在这句话上。 |
| `RewoundNotice({…})` | 函数 | 176 | 收起那一行上面：文件和对话都还原时，退文件在等批准、退成了还是没退成。 |
| `UserActions({…})` | 函数 | 192 | 你说的话右上角：回到这句之前、改了重发、从这句分出新对话。还原菜单选中后要给一次明确确认。每句话都有这三个同名按钮，读屏名后面带上这句的时间分清是哪句；悬停提示不带。菜单一打开就问这句能不能退文件，问到之前文件两项不能点；有成员在回话时三项都不能点。 |

### `client/ui/session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DeterminacyData` | 接口 | 18 |  |
| `EMPTY_DETERMINACY` | 常量 | 24 |  |
| `BySession` | 类型 | 27 | 按会话号分开存的一份：键是帧里的 sessionId（确定性那份是「群对话~成员」）。 |
| `DETERMINACY` | 常量 | 29 |  |
| `FileResult` | 接口 | 34 | 退文件那一路的结果：没退成时 reason 是派活回的原话（「没能退回文件：…」）。 |
| `RestoreItem` | 接口 | 40 | 还原过的一次：从哪句话起、按什么方式；只收起对话时 file 为空。 |
| `RestoringItem` | 接口 | 48 | 正在还原的那次：退文件要等批准，等的时候界面照实说在等。 |
| `RestoreOption` | 接口 | 54 | 菜单打开时问回来的：这句能不能退文件。retry 是没等到回应，关掉菜单再问一次。 |
| `S19Data` | 接口 | 62 |  |
| `EMPTY_S19` | 常量 | 69 |  |
| `RunState` | 接口 | 76 | 两份按会话存的状态：一帧只换它自己那个会话的那一格。 |
| `EMPTY_RUN` | 常量 | 81 |  |
| `determinacyFor(all, sessionId)` | 函数 | 99 | 这个会话的确定性标记；没来过帧的会话取空的。 |
| `s19For(all, sessionId)` | 函数 | 107 | 这个会话的还原状态；没来过帧的会话取空的。 |
| `s19ForMessage(all, messageId)` | 函数 | 112 | 收起那一行只知道从哪句起：取在等退这句、或记着退过这句的那个会话。 |
| `useDeterminacy(sessionId)` | 函数 | 125 | 按会话号取：别的会话来帧时取到的还是同一个对象，界面不跟着重画。 |
| `useS19(sessionId)` | 函数 | 129 |  |
| `useS19ForMessage(messageId)` | 函数 | 133 |  |
| `applyFrame(state, record)` | 函数 | 228 | 一帧放进帧里写的那个会话：别的会话那格原样留着，不再被整份换掉。 |
| `DetailLevel` | 类型 | 241 | 全局详略开关：只改折叠默认值，不改信息本身；默认「标准」。 |
| `DETAIL_LABELS` | 常量 | 242 |  |
| `DETAIL_HINTS` | 常量 | 248 | 鼠标停上去看的说明：三个词本身说不清管的是什么（挑刺 2026-12-01 第 11 条）。 |
| `DETAIL_ORDER` | 常量 | 253 |  |
| `useDetail()` | 函数 | 256 |  |
| `setDetail(level)` | 函数 | 260 |  |
| `startRenderRun(host)` | 函数 | 265 | 装上：建仓库、接状态事件、向后端要一次快照，提供窄服务。卸下就丢掉。 |

### `client/ui/work.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `StepStatus` | 类型 | 5 |  |
| `StepApproval` | 类型 | 6 |  |
| `StepView` | 接口 | 9 |  |
| `StepRow` | 类型 | 25 | 展开区的一行：要么普通一步，要么连续读同一目录并成的一组。 |
| `groupSteps(steps)` | 函数 | 36 | 连着读同一个目录至少三步才并组；其它顺序照原样留着。 |
| `STEP_VERBS` | 常量 | 70 | 执行条每一步的动词：照规范只用短动词，协议里的字眼不上界面。 |
| `stepOf(item)` | 函数 | 139 |  |
| `PlanEntry` | 接口 | 164 |  |
| `planOf(item)` | 函数 | 169 |  |
| `Determinacy` | 类型 | 187 |  |
| `DETERMINACY_WORDS` | 常量 | 190 | 三档确定性标记只有字，不加颜色、底色、边框，也不做成按钮。 |
| `summaryWithDeterminacy(view, level, backendSummary)` | 函数 | 197 | 拿不准时摘要只陈述后端给的事实；其余档位保留执行条自己算出的摘要。 |
| `planStateText(status, done)` | 函数 | 206 | 做完那一轮里没动的计划项写「没做」，不写「排队」；成员给了认不出的状态写「状态没取到」，不露英文。 |
| `PLAN_STATE_WORDS` | 常量 | 214 | ACP 规范只有前三个；有的成员会给失败、取消，照 4.7 的主态词说。 |
| `stepStateText(step)` | 函数 | 224 | 单个词的状态标签统一用 4.7 的六个主态词；整句摘要与提示仍说口语。 |
| `WorkStatus` | 类型 | 259 |  |
| `WorkView` | 接口 | 261 |  |
| `orderSteps(steps)` | 函数 | 279 | 失败的那一步排到最上面，其余保持原先后；失败永不折叠，先让人看见。 |
| `describeWork(block, live)` | 函数 | 288 | 执行条的一行摘要和状态；live 表示这个成员这一轮还在回话。 |
| `failedStepSummary(step)` | 函数 | 363 | 交给管家的那段话：哪一步、命令和输出最后 20 行；先打码，令牌和密码不进对话。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 75 |  |

### `state.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `UPDATE_KINDS` | 常量 | 10 |  |
| `DETERMINACY_LEVELS` | 常量 | 20 |  |
| `RESTORE_MODES` | 常量 | 22 |  |
| `BAR_LIMIT` | 常量 | 25 | 单会话执行条上限：超了丢最旧的，前面留一条收起说明。 |
| `createRunState()` | 函数 | 52 | 执行条数据：新建一份空运行状态。 |
| `extractCitations(text, options)` | 函数 | 63 | M19：只认 `[记忆:块编号]`、可选 `#L行` / `#L起-止`；坏标号原样留在正文里。 |
| `projectUpdate(state, update, options)` | 函数 | 125 | 七类事件到执行条数据的整理。每类产出一条形状稳定的 bar： { kind, title, body, raw, collapsed, determinacy }。 |
| `capBars(bars)` | 函数 | 249 | 条数封顶：留最新 BAR_LIMIT 条，更旧的丢掉，最前留一条收起说明。已有说明条时把它的旧计数并进来，重复调用不会累积出多条说明。 |
| `groupedBars(state)` | 函数 | 278 | 七类整理后每类都能在状态里找到对应 bar（验收用）。 |
| `setDeterminacy(state, level, summary)` | 函数 | 287 | 三档确定性标记 + 摘要口径：「拿不准」只说事实，不写界面上没有的确认动作。 |
| `clearDeterminacy(state)` | 函数 | 302 | 等批准、等回答、停下了：这一轮还没有交回结果，标记清掉，不把「在等」说成「拿不准」。 |
| `editResend(state, stepId, newText)` | 函数 | 309 | 编辑重发：记录一条“改后重发”，把原文与改文都留在步骤里。 |
| `recordStep(state, step)` | 函数 | 324 | 记录一个执行步骤（含失败步），供按步重跑定位。 |
| `rerunStep(state, stepId, patch, executor)` | 函数 | 340 | 按步重跑：只对目标步调用一次注入的 executor（假成员），不动整轮。返回调用次数，测试断言失败步改参数后只多一次该步调用。 |
