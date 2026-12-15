# render-run

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/render-run`（包名 `@feng/render-run`）

执行条后端与进程内界面插件。后端按会话把 ACP/M5 更新折成执行条数据，界面在聊天时间线上折叠展示成员一轮里做了什么；排队等发归 `groups` 的群服务，附件随正文走，路径由宿主打开，都不在这里。

## 功能

出处：[docs/功能/render-run.json](../../功能/render-run.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 执行条与运行过程控制：折叠展示执行步骤、确定性标记与详略开关、排队插话、失败改步重跑、发附件与还原 | 中栏时间线执行条、输入框附件与排队条 | `m6-render-run.spec.ts`、`m6-s18-determinacy.spec.ts`、`m6-s19-execution.spec.ts`、`m6-s19b-ui.spec.ts`、`m6-s19c-ui.spec.ts`、`m6-s19d-ui.spec.ts`、`o2-main-chain.spec.ts` | 无 |

## 要点

- 事件整理：`projectUpdate` 把 `message`、`thought`、`tool_call`、`plan`、`config`、`usage`、`compaction` 七类更新折成稳定形状的条；`usage`、`compaction` 由专用事件补充或更新，避免同一件事画两根条。`groupedBars` 给出每类计数
- 引用识别：执行条正文里的 `[记忆:编号]`、可选 `#L行` / `#L起-止` 会被抽出；标题、范围、版本从 `memory:citations` 只读解析，坏标号原样保留
- 确定性与状态：`setDeterminacy` 产出 `certain` / `likely` / `uncertain`；`uncertain` 摘要只说事实、去掉「需要你确认」半句。等批准、等回答、停下时 `clearDeterminacy` 清标记，不把「在等」说成「拿不准」
- 恢复点与还原：`restore` 按方式分两路：文件交派活按这句话的恢复点退工作副本（撤回要批准，最多等 11 分钟），对话交帮手小组收起，不再交给驱动换标签；两路收齐记一条还原记录（哪句话、方式、文件结果、收起条数），等批准期间状态里报 `restoring`，界面据此不让再还原
- 命令接线：`render-run/command` 接 `state`、`editResend`、`restore`、`rerun`、`rerunAll`、`recordStep`、`determinacy`。按步重跑只调一次注入的执行函数并只改目标步；整轮重跑让成员新开一轮，不重写旧执行条
- 进程内界面：`client/ui/index.ts` 声明 `chat.header-actions` 的详略开关、`timeline.work` 的执行条、`timeline.user-actions` 的还原、改了重发和从这句分出新对话三个按钮（读屏名后面带这句的时间）、`timeline.rewound-notice` 在收起那行上面写退文件的结果，跟本插件开关装卸
- 执行条交互：折叠时一行看状态、成员、摘要、步数和用时；步骤按先后排，摘要「第 N 步」就是展开后数到的那一步。这一轮停在没成的那步上（最后一个没成的步骤之后再没有做成的，`blockingFailure`）才自动展开、证据自动打开，「改这一步再跑 / 整轮重跑」那排只挂在这一步下面；中途没成、后面自己绕过去的整轮算做成，只在那一步标「失败」。还在回话时先不判整轮没成。跑着的一轮做成了自动收成一行（`shouldCollapse`，「展开」档不收）。展开后看计划、每步动词/状态/耗时、命令、路径与原始输出；同一目录连读三步以上并成一组
- 长输出与重试：输出超过 12 行只显头 8 尾 3，点开最多看最后 2000 行，超过 200 行用虚拟滚动；失败步可换个位置、换个命令（跟审批卡「改一步」同名）、勾选文件后重跑，一个可勾的文件都没有时不让按「按这个再跑」，发不出去就地留着重试。成员只给终端编号的输出不显示编号，用原始输出顶上。失败说明写成员实际报的错：输出最后三行有字的（先打码，`failureReason`），认不出的错不再写「暂时无法识别」；连输出都没有才给通用的那句；「整轮重跑」等按钮不折字
- 摘要与状态词：做完收成一行「跑了 N 步，动了 K 个文件 · 用时」，一个文件没动就写「没动文件」，中途没成过的那轮不自动收起、免得藏住那一步，不写「成功」，不说「可撤回」（只有工作副本里的会话有恢复点、执行条分不出来）；提问那步摘要说「等你回答」「你没同意」，跟展开后的步骤标签同一个词；确定性标记确定的不标字（「确定」挨着摘要像确认按钮），只标可能、拿不准；计划项认不出的状态写「状态没取到」，不露英文
- 还原交互：用户消息下面那行（鼠标移上来才出现）的「回到这句之前」给三档还原：菜单一打开就问这句能不能退文件，文件两项照查到的写退回到几点的样子或退不了的原因，查到前和退不了时点不了；有成员在回话时三项都点不了，给「停下这一轮」。选中后就地确认，确认行写明不可撤回。退文件等批准、退成、没退成照实写在这句下面（都还原时写在收起那行上面）。确定性标记只在结果交回后出现，不用颜色、底色或边框表达
- 执行条每一步：还在做的走表，做完和没成的耗时到 10 秒以上才标时间，排队、等批准的不标（`showStepTime`、`LONG_STEP_MS`）；耗时优先用成员自己量的 `_meta.durationMs`（风程序模式的子调用跑完才报，首尾时刻是同一刻），没量过按首尾时刻算（`stepDuration`）；时长四舍五入到秒，不到 1 秒写「不到 1 秒」，十分钟以上写到分钟（`durationText`）。做成的计划项也不写「成功」。

## 计划开发

- 菜单打开时查这句能不能退文件：界面已经会问，服务端 `restoreOptions` 和派活按这句话找恢复点、经状态回话还没接上，接上前文件两项一直写「正在查」、退文件等满 11 分钟记派活没回话。
- 去掉驱动的假恢复点：`checkpoint/created`、`checkpoint/restored` 订阅和 `checkpoints`、`restoreMenu`、`buildRestoreMenu` 还在，界面已不读。
- 一句话发给几个成员时只问第一个成员能不能退文件；各成员各退各的工作副本还没做。
- 还原菜单还不说这句之后改了几个文件：恢复点不带改动清单，界面不编数字。
- 还原只记录本次结果，没有「撤销这次还原」或版本分叉线；编辑重发只把改后文本发回，不保留新旧版本并排切换。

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
| `rerunFailureText(what, failure)` | 函数 | 79 | 重跑没发出去的那句；下一步是紧跟着的「重试」按钮，句子里不再重复。 |
| `DetailSwitch()` | 函数 | 512 | 对话头右侧的全局详略开关：三段按钮，当前那段高亮，只动折叠默认值。 |
| `ExecutionBar({…})` | 函数 | 542 | 成员执行条：折叠时一行（状态点、谁、在干什么、第几步、用时、停止），展开后三层—— 计划、每一步、每一步的原始证据（默认收起，没成的那步自动打开）。「第几步」只在还在做或等批准时出现；做完、停下、没成的结果由摘要那句话说清。 |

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
| `StepRow` | 类型 | 27 | 展开区的一行：要么普通一步，要么连续读同一目录并成的一组。 |
| `groupSteps(steps)` | 函数 | 38 | 连着读同一个目录至少三步才并组；其它顺序照原样留着。 |
| `STEP_VERBS` | 常量 | 72 | 执行条每一步的动词：照规范只用短动词，协议里的字眼不上界面。 |
| `stepOf(item)` | 函数 | 141 |  |
| `PlanEntry` | 接口 | 169 |  |
| `planOf(item)` | 函数 | 174 |  |
| `Determinacy` | 类型 | 192 |  |
| `DETERMINACY_WORDS` | 常量 | 198 | 三档确定性标记只有字，不加颜色、底色、边框，也不做成按钮。确定的不标：结果本来就该是确定的，「确定」两个字挨着摘要像一颗确认按钮（走查第 67 条）。 |
| `summaryWithDeterminacy(view, level, backendSummary)` | 函数 | 205 | 拿不准时摘要只陈述后端给的事实；其余档位保留执行条自己算出的摘要。 |
| `planStateText(status, done)` | 函数 | 214 | 做完那一轮里没动的计划项写「没做」，不写「排队」；成员给了认不出的状态写「状态没取到」，不露英文。 |
| `LONG_STEP_MS` | 常量 | 222 | 一步耗时到这么长才标时间；短的不标，免得十几行「0 秒」（走查第 2 条）。 |
| `stepDuration(step, now, live)` | 函数 | 228 | 这一步用了多久：成员自己量过的（durationMs）最准；没量过按这一条首尾时刻算；还在做的从开始数到现在（live 是这一轮还在回话，停下了的不再往上走）。 |
| `showStepTime(step, now, live)` | 函数 | 242 | 这一步要不要标耗时：还在做的走表，做完和没成的只标耗时长的；排队、等批准的不标。 |
| `durationText(ms)` | 函数 | 260 | 时长写法：四舍五入到秒（不是截掉，0.9 秒不写成 0 秒），不到 1 秒写「不到 1 秒」；十分钟以上只写到分钟，一小时以上写到小时和分钟。 |
| `PLAN_STATE_WORDS` | 常量 | 284 | 做成的计划项前面已经有勾，不再写「成功」；ACP 规范只有前三个；有的成员会给失败、取消，照 4.7 的主态词说。 |
| `stepStateText(step)` | 函数 | 294 | 单个词的状态标签统一用 4.7 的六个主态词；整句摘要与提示仍说口语。 |
| `WorkStatus` | 类型 | 330 |  |
| `WorkView` | 接口 | 332 |  |
| `orderSteps(steps)` | 函数 | 352 | 步骤按发生先后排；摘要里的「第 N 步」就是展开后数到的第 N 步（走查第 67 条：失败排到最上面时对不上）。 |
| `blockingFailure(steps)` | 函数 | 360 | 这一轮是不是停在了没成的那步上：最后一个没成的步骤之后，再没有做成的步骤。中途没成、后面换个法子做成了的，整轮算做成，没成只标在那一步上（走查第 67 条）。 |
| `describeWork(block, live)` | 函数 | 374 | 执行条的一行摘要和状态；live 表示这个成员这一轮还在回话。 |
| `failureReason(step, maxLines)` | 函数 | 452 | 没成那一步实际报了什么：取输出里最后几行有字的（命令报错多在末尾），先打码再上界面；只用成员交回的真实输出，没输出就是空的，不编一句。 |
| `shouldCollapse(before, after, level, hadFailure)` | 函数 | 461 | 跑着的这一轮停下、做成了：收起来。没成、等批准的不收，中途没成过的也不收；「展开」档由人定。 |
| `hadFailure(steps)` | 函数 | 472 | 这一轮里有没有没成过的步骤（含后面自己绕过去的）：有就不自动收起，免得把它藏住。 |
| `failedStepSummary(step)` | 函数 | 477 | 交给管家的那段话：哪一步、命令和输出最后 20 行；先打码，令牌和密码不进对话。 |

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
