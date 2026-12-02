# task-board

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/task-board`（包名 `@feng/task-board`）

右栏任务清单和它顶上的「任务中心」：所有任务在一处看，排队、谁在做、做到哪、改哪些文件都实时。

为什么这么做、怎么用：[README](../../../plugins/task-board/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 任务板后端 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `center` |
| 要用的服务 | `task-center:store`、`settings:service` |
| 权限 | `host:taskHandoffFolder`、`host:taskHandoffWrite`、`host:taskHandoffSession`、`host:taskDeliveryFile` |
| 插槽 | 无 |
| 派活命令 | `resolveDecision` |

## 文件

### `center-service.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RECENT_EVENT_LIMIT` | 常量 | 界面上看最近多少条事件；存档里全都留着。 |
| `createCenterService({…})` | 函数 | store：任务中心存档（task-center:store），没有就只在内存里（单测和存档坏了时）。 onChange(view, result)：每次动作后调用，插件拿它发状态事件。 |

### `center.mjs`

任务中心的状态机：纯函数，不碰文件、不起进程。插件层负责存盘、发事件、接派活和工作副本。调度拆活、辅助蜂群一次领一件、交了验收过才算完；只有调度能改任务，辅助蜂群只能领、续、交、报遇到问题；同一批文件同时只有一件在做。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `STATUS` | 常量 | 状态：待接手、进行中、待验收、已完成、遇到问题、待重新安排、无响应、已取消。 |
| `STATUS_LABELS` | 常量 |  |
| `LEASE_MS` | 常量 | 领到以后多久没续就算无响应：续租由辅助蜂群的任何一次调用、或派活看到会话还在跑时自动做。 |
| `SELF_LEASE_MS` | 常量 | 主会话自己接的活多久没报进展算无响应：它一轮常做一两个小时，比成员宽；到点没报，界面上看得出没人在管了。 |
| `HUNG_AFTER_MS` | 常量 | 会话每 30 秒报一声平安；连着 3 次没报（90 秒）标疑似卡死，文件先不放开，等派活收进程。 |
| `DEFAULT_DOING_TIMEOUT_MS` | 常量 | 报平安时没给这一步自带的超时就按 10 分钟算；长命令跑自己的超时。 |
| `EXIT_TAIL_LIMIT` | 常量 | 会话进程退出时，会话记录最后几行最多留这么多字。 |
| `MAX_REJECTS` | 常量 | 验收不过几次就不再退回原人，等调度换人或拆细（用户 2026-11-28 定的特殊情况表：两次）。 |
| `MAX_SESSION_FAILURES` | 常量 | 会话起不来、没登录、额度用完、中途崩这类失败，换人换模型重试几次后等调度重排。 |
| `SCHEDULER_AWAY_MS` | 常量 | 调度（群里的主脑）多久没动静就在界面上标「主脑不在」：进行中的照做，待验收的排着等它回来验。 |
| `normalizeScopePath(path)` | 函数 | 路径统一成正斜杠、去掉开头的 ./ 和结尾的 /、Windows 上不分大小写；空串表示整个仓库。 |
| `scopesOverlap(a, b)` | 函数 | 两份写范围有没有交集：同一个仓库里，一方是另一方本身或上级目录就算撞。 |
| `outOfScope(task, changedFiles)` | 函数 | 改了的文件里，哪些不在写范围内。 |
| `createCenter(snapshot)` | 函数 | 从存档建任务中心。reservedIds：存档里读不出来的那几件的编号，新任务不许再用，免得盖掉它们。序号取存的序号和已有编号里最大的那个，存的序号丢了也不会撞号。 |
| `snapshotOf(center)` | 函数 | 存盘用的整份快照：任务、序号、暂停、调度最后一次露面。 |
| `publish(center, actor, input, now)` | 函数 |  |
| `propose(center, actor, input, now)` | 函数 | 成员（和主脑）递方案：登记成任务但挂着 proposal，主脑 approveProposal 点头前领不了。 |
| `approveProposal(center, actor, input, now)` | 函数 |  |
| `edit(center, actor, input, now)` | 函数 |  |
| `cancel(center, actor, input, now)` | 函数 |  |
| `blockedReason(center, task, memberId)` | 函数 | 依赖都做完了、写范围没被占、没暂停、点名点的是它，才轮得到它领。 |
| `followUpOf(center, taskId, memberId)` | 函数 | 刚验收完的这件之后，哪件接着在同一个会话里做：排在它后面（依赖它）、轮得到这个成员、调度没要新会话。「接着」（continue）一律接；「看情况」（auto）要同一个仓库、都只读或写同一批文件，上下文缓存才用得上。 |
| `claim(center, actor, input, now)` | 函数 | 领一件：派活程序替成员领。同一个会话手上有活就不能再领。 |
| `startBySelf(center, actor, input, now)` | 函数 | 主会话（Claude、Antigravity 这类直接和用户对话的）自己接下一件：标成「进行中」并写明是谁，别的成员就领不到它，也领不到写范围撞上的活；再调一次就是报一声进展、续上。用户 2026-12-02：「以后所有AI做任务都要跟着任务中心来，并且要有及时跟进每个任务的状态，免得不同AI执行的时候产生冲突或造成误导。」暂停只挡成员自动领，不挡主会话自己做。做完用 accept 带 note 打勾，做不下去用 reassign 放回队里。 |
| `current(center, actor, input)` | 函数 | 辅助蜂群再看一遍手上这件的任务卡：上下文压缩过、记不清要改哪里时用。不改任何东西。 |
| `requeue(center, actor, input, now)` | 函数 | 派活把进行中的放回队里，不算谁失败：会话不在了（应用重启过、会话被关）、接着做没接上。退回次数照留，下一个领到的人从任务卡里看得到上次没过的原因。 |
| `renew(center, actor, input, now)` | 函数 |  |
| `heartbeat(center, actor, input, now)` | 函数 | 报平安：会话里的计时器每 30 秒叫一次，顺手续租；doing / doingSince / doingTimeoutMs 把「活着但没进展」和「卡死」分开，pid 给派活核进程还在不在。之前标的疑似卡死在这里清掉，下一段还能再标。 |
| `attachWorktree(center, actor, input, now)` | 函数 | 补上工作副本的位置：领的时候还没建好，建好后由派活程序填。验收后领取记录清掉，位置还留在 workspace 里，合并时靠它找到副本；接着上一件做的没有自己的副本，baseCommit 记这一件从哪个提交开始，收改动只算这之后的。 |
| `submit(center, actor, input, now)` | 函数 | 交：按旧版本交的、改了写范围以外文件的都当场退回，原人原会话接着改。退回时 ok 为 false、returned 为 true，error 里是给辅助蜂群看的退回原因。 |
| `stuck(center, actor, input, now)` | 函数 |  |
| `accept(center, actor, input, now)` | 函数 |  |
| `reject(center, actor, input, now)` | 函数 | 验收不过：退回原人原会话改，附没过的检查输出；退回满两次就等调度换人或拆细。 |
| `mergeDone(center, actor, input, now)` | 函数 | 并回去的结果，由派活记：并成了排在后面的才开工；没并成留在已完成里、标「改动没并回去」，冲突在工作副本里解决后，主脑再验收一次就再并一次。 |
| `reassign(center, actor, input, now)` | 函数 | 遇到问题、待重新安排、无响应的放回队里，可以点名换给谁；换人从头算退回次数，点名的人在这件上的失败记录清掉。 |
| `sessionFailed(center, actor, input, now)` | 函数 | 会话出了毛病（起不来、没登录、额度用完、中途崩）：放开这件、记下谁在哪个模型上失败，派活下回换人换模型；失败满三次等调度重排。没登录、额度用完这两种同一个人再派也没用，记成不再派给他。 |
| `processExited(center, actor, input, now)` | 函数 | 会话进程退出：起进程的派活程序（或调度）知道了就当场记。还在做的标失联、放开文件；已经交了的不动。会话记录最后几行截到 600 字，跟着事件一起留档。 |
| `recordUsage(center, actor, input, now)` | 函数 | 成员上报的用量按会话记到任务上；没上报的字段保持未上报，不当成 0。 |
| `sweep(center, now)` | 函数 | 报了平安的会话按心跳判：90 秒没报标疑似卡死（文件先不放），报着平安但很久没进展只提醒一次；没报过平安的（主脑自己接的、还没升级的会话）照旧按续租判，到点标失联、放开文件。 |
| `setPaused(center, actor, paused, now)` | 函数 |  |
| `viewCenter(center, now)` | 函数 | 给界面和 MCP 看的整份：每件带上下级、能不能领、为什么领不了、续租还剩多久。 |
| `taskCard(task)` | 函数 | 给辅助蜂群的任务卡：最小那层写清改哪、每一步、怎么验、什么情况停下交回。 |

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `mount()` | 函数 | M9 任务清单后端阶段不做界面；任务清单与决策门卡留给前端阶段。 |

### `client/ui/decision-command.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `submitDecision(payload, send)` | 函数 | task-board 自己的提交：只挑两个业务字段，op 写死，不接受调用方覆盖。 |
| `resolveTaskBoardDecision(payload, host)` | 函数 | 测试钩子由宿主在测试模式经插件接口递进；线上命令走本插件声明过的能力。 |

### `client/ui/decision-order.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DecisionOrderItem` | 类型 |  |
| `selectSessionDecisions(decisions, inSession)` | 函数 | 当前对话的时间线决策行：未定按提出先后逐张出，已定只取最近一条放最前。同刻按 resolvedSeq 定先后，不能用数组位置代替后定下的那条。 |

### `client/ui/DecisionCard.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `selectSessionDecisions` | 转出 | 从 ./decision-order |
| `DecisionOrderItem` | 转出 | 从 ./decision-order |
| `DecisionCard({…})` | 函数 | S27b 任务级决策门卡：选项三排 + 不预选；可撤项回车直出，不可撤项回车只聚焦按钮。 |
| `DecisionSlot()` | 函数 | 时间线末尾：当前对话挂着的决策门。未定逐张按提出先后出；已定只取该对话最近一条，放在未定之前。对话挂不上时只走右栏对话框，这里不按群兜底。 |

### `client/ui/handoff.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HandoffResult` | 类型 |  |
| `DeliveryFileAction` | 类型 |  |
| `handoffReplyOf(event, requestId)` | 函数 | 从 task-board/state 事件里认出某个 requestId 的回执；不是这一条返回 null。 |
| `exportResultOf(reply)` | 函数 | 后端回执换成界面用的结果：copied 后端给的是文件清单，界面只要个数。 |
| `exportHandoff(host, taskId)` | 函数 |  |
| `deliveryFile(host, taskId, relative, action)` | 函数 |  |

### `client/ui/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 | 任务清单：右栏四组，跨所有群列出要你处理的、在做的、排队的和做完的。 |

### `client/ui/new-task.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `NewTaskResult` | 类型 |  |
| `TITLE_MAX` | 常量 | 标题是任务列表里一行的字，太长折成几行看不清；再长的放进补充说明。 |
| `titleProblem(title)` | 函数 | 标题去掉首尾空白后为空就不能发：只打空格也算没写。 |
| `publishReplyOf(event, requestId)` | 函数 | 从 task-board/state 事件里认出这次发布的回执；不是这一条返回 null。 |
| `publishTask(host, title, goal)` | 函数 |  |

### `client/ui/NewTaskComposer.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `NewTaskComposer({…})` | 函数 | 新任务：在任务中心顶上就地展开，不开弹窗。第一屏只有一句标题，补充说明可选；步骤、验收、写范围由主助手补全。回车发出，发完清空、留在原处好接着写下一件； Esc 或「收起」只收起，写了一半的留着，下次展开还在。 |

### `client/ui/OutputsSection.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `OUTPUTS_SHOWN` | 常量 | 右栏只列最近几份，全部的在任务中心各件的「本次交付」里。 |
| `OutputRow` | 接口 |  |
| `outputRows(tasks)` | 函数 | 各件交上来的新生成文件，作废的不算；最近交的在前，同一件里照交付顺序。 |
| `OutputsSection()` | 函数 | 右栏第三组「生成文件」：成员交付时写明的新生成文件，点一下用系统默认程序打开。主会话自己生成的文件现在没有结构化记录，先不列。规格见记忆仓库 项目/风/调研/界面参考/右侧面板.md「定下的做法」。 |

### `client/ui/session.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `TaskItem` | 接口 |  |
| `DecisionOptionItem` | 接口 |  |
| `DecisionItem` | 接口 |  |
| `UsageByGroupItem` | 接口 |  |
| `CenterTaskItem` | 接口 | 任务中心的一件任务：界面只读，改任务只有调度能做。 |
| `CenterDraftItem` | 接口 | 方案并行稿的一份原稿：谁出的、出没出成、原文。 |
| `CenterArtifactItem` | 接口 |  |
| `CenterEventItem` | 接口 |  |
| `CenterData` | 接口 |  |
| `TaskBoardData` | 接口 |  |
| `parseTaskBoardState(value)` | 函数 |  |
| `TASK_BOARD_USAGE` | 常量 | 顶栏用量浮层经服务读同一份任务清单账，不 import 插件内部文件。 |
| `useTaskBoard()` | 函数 |  |
| `startTaskBoard(host)` | 函数 |  |

### `client/ui/TaskBoard.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useWaitingBadge()` | 函数 | 抽屉条上的件数：等你处理那组有多少件。 |
| `TaskBoard()` | 函数 | 右栏总任务清单：等你处理、执行中、排队、已完成四组。 |

### `client/ui/TaskCenter.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `TaskCenter()` | 函数 | 任务中心：你和各个 AI 在同一处看所有任务——排队、谁在做、做到哪、改哪些文件。改任务只有调度能做；这里能发新任务（写一句就行，主助手补全）和开关「自动派给成员」。 |

### `report.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `buildDailyDiary(center, date)` | 函数 |  |
| `buildTaskReports(center, now)` | 函数 |  |

### `server/handoff.mjs`

单件任务资料包：选一件任务，把任务卡、会话、交付清单、相关记忆和产物副本放进一个文件夹，交给下一个人接着做。这里只拼内容、按清单拷文件；文件读写和选文件夹由外壳注入，单测用假的。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `handoffFolderName(task)` | 函数 | 文件夹名：交接-任务编号-标题，Windows 不认的字符换成短横，太长的截掉。 |
| `taskCardMarkdown(task, now)` | 函数 | 任务卡：要做成什么、怎么做、怎么验、谁做的、交回了什么、验收怎么说。 |
| `deliveryMarkdown(task, files)` | 函数 | 交付清单：改了哪些、新产物有哪些、哪些拷进了这个包、哪些没拷成和为什么。 |
| `relatedMemoryMarkdown(related)` | 函数 | 相关记忆：按任务标题和要做成什么，去知识目录里找的几段原文，带出处；原文先打码，交出去不带密钥。 |
| `sessionMarkdown(run, title, now)` | 函数 | 会话：执行条插件给的这一路会话排成 Markdown，排版和群聊导出同一份；什么都没留下就是 null。 |
| `deliveryManifestOf(task)` | 函数 | 从任务的 submission.changedFiles 和 artifacts 拼出交付清单：每个文件带上相对路径和（能推出来时）绝对位置；工作目录取 workspace.path 或 repoPath。 |
| `handoffPlan(task, files, related, run, now)` | 函数 | 把四份说明、待拷清单和缺失项一次算好（不读写文件）。外壳拿到结果后再建目录、写文件、拷文件。 |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `usageSessionId(record)` | 函数 | 用量归群只认派活时登记的 sessionId；conversationId 只是兼容备用键。 |
| `default(ctx, resources)` | 函数 |  |

### `state.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `TASK_BOARD_HANDOFF_EVENT` | 常量 |  |
| `createTaskBoardState()` | 函数 |  |
| `viewState(state)` | 函数 |  |
| `queueTask(state, payload)` | 函数 |  |
| `validateDecision(payload)` | 函数 | 决策门选项缺「改哪些文件 / 多久 / 能不能撤」任一项都不给出可提交状态。 |
| `createDecision(state, payload)` | 函数 |  |
| `resolveDecision(state, payload)` | 函数 |  |
| `acceptTask(state, payload)` | 函数 | 接手：任务从排队进入执行中，记下谁在做、做到第几步。 |
| `finishTask(state, payload)` | 函数 | 收工：任务从执行中进入已完成；带失败原因时落到「没做成」。 |
| `loadStaticContext(state, payload)` | 函数 |  |
| `loadDynamicContext(state, payload)` | 函数 |  |
| `buildRecap(state, payload)` | 函数 |  |
| `recordUsageForGroup(state, payload)` | 函数 |  |
