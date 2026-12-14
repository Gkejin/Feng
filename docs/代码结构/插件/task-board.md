# task-board

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/task-board`（包名 `@feng/task-board`）

任务中心整页（左栏底「任务中心」或命令面板「打开任务中心」进）：所有任务在一处看，要你处理的、卡住的、谁在做、排队的、做完的都实时。改任务只有主助手能做，成员只能看任务卡、报卡住、报还在做，主助手和成员都能搜用户的笔记、读原文；用户能发新任务、开关自动派给成员。旧派活技能包已停用，现行派活走这里的任务中心与项目级 MCP。

## 功能

出处：[docs/功能/task-board.json](../../功能/task-board.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 任务中心整页：跨群按六组查看任务进度、就地展开「新任务」一句话发活、开关自动派与并排对比方案并行初稿 | 左栏必备组「任务中心」、命令面板「打开任务中心」 | `task-center.spec.ts`、`m9-task-board.spec.ts`、`u13b-rail-badge.spec.ts`、`u47a4-drawer-narrow-shots.spec.ts` | M-任务中心总览 |
| 任务决策卡：成员阻塞待拍板时在时间线和任务中心出不预选决策卡，点选确认后继续推进 | 中栏时间线决策卡、任务中心「等你处理」 | `m9-decision.spec.ts`、`m9-decision-timeline.spec.ts`、`m9-dispatch.spec.ts` | 无 |
| 任务详情看门狗预警条：任务或命令疑似卡死时弹出预警，可直接停掉当前命令或继续等待 | 任务中心任务详情预警条 | `watch-alert.spec.ts` | 无 |
| 任务报告、任务日记与单件任务资料包导出：在任务中心查看导出汇总报告、配置任务日记并导出单件任务资料包 | 任务中心「报告」分区与任务详情「导出资料包」、设置页「任务日记」一节 | `task-report-export.spec.ts` | 无 |
| 任务中心 MCP 调度全流程工具：发布拆卡、自领、改版、取消、验收合并、退回、换人、按条件翻页查列表、开关自动派、看门狗处置与点头方案 | feng MCP 工具（task_publish、task_start、task_edit、task_cancel、task_accept、task_reject、task_reassign、task_list、task_pause、task_resume、task_watch_decision、task_approve） | 无 | M-查已结束的件、M-任务中心调度常用工具 |
| 任务中心 MCP 等待与事件订阅工具：单件等交回、一批一起等全交回或决策门、挂起听任务中心要紧动静 | feng MCP 工具（task_wait、task_wait_batch、task_events） | 无 | 无 |
| 任务中心 MCP 指挥岗登记与交接：登记在岗指挥、超时或强制接班与主动交出指挥岗 | feng MCP 工具（commander_take、commander_release） | 无 | 无 |
| 辅助蜂群 MCP 执行期工具：重看任务卡、报卡住、续期报进展、定时心跳报平安、报会话进程退出与递交方案 | feng MCP 执行角色工具（task_card、task_stuck、task_renew、task_heartbeat、task_process_exited、task_propose） | 无 | 无 |
| 任务中心离线待写队列：风未启动时外部 AI 仍可只读查任务，发布/改/验收等写操作暂存「任务中心待写.jsonl」待风打开自动补写 | feng MCP 工具离线模式与数据文件夹「设置/任务中心待写.jsonl」 | 无 | 无 |

## 要点

- | 功能           | 现状与为什么                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
- | 任务中心状态机 | `center.mjs` 纯逻辑管理待接手、进行中、待验收、已完成、遇到问题、待重新安排、无响应、已取消八态；动作按调度、执行、派活、用户、程序分角色判权，返回改了哪些任务和事件                                                                                                                                                                                                                                                                                                                                                                                                           |
- | 发布闸口       | 缺标题、要做成什么、步骤、怎么验、改哪些文件（只读活写作只读）就不让发；有下级的上级只是分组，不要求写全；下级都通过了上级跟着通过                                                                                                                                                                                                                                                                                                                                                                                                                                              |
- | 写范围与版本   | 同仓库内一方是另一方本身或上级目录就算撞，撞了排队；主助手改任务要写改了什么并给版本加一，按旧版本交的当场退回原会话；越界或只读活改了文件也退回                                                                                                                                                                                                                                                                                                                                                                                                                                  |
- | 租约与失败     | 30 分钟没续租、报平安断 90 秒或 5 分钟、领活后 5 分钟无真动静、或正在做的那一步超过声明超时（默认 10 分钟），一律只写看门狗预警并通知上级，不擅自标无响应或放开文件；只有操作系统确认进程真实退出时才标无响应并保留工作现场；会话失败记成员和模型，没登录、额度用完不再派给同一个人，失败满三次标待重新安排；退回两次也标待重新安排                                                                                                                                                                                                                                                                                                                                                                                                                         |
- | 事件驱动与看门狗 | 空闲时零周期轮询：没有 60 秒扫描、没有 10 秒重读；队列里有活才按最近一个到期时刻（真动静 5 分钟、那一步的超时、租约到期、待验收该催、改动该再并）挂一个 `setTimeout`，到点重读库、扫一遍、发状态，再按下一个到期时刻重挂，活都结了当场清掉定时器；外部直写的领取和改动由每次命令前、看门狗到点时重读接住，不再靠定时轮询 |
- | 方案并行稿     | 派活规则命中方案规则时，派活程序先让几家主力各出一份方案（出稿会话按成员登记的出稿模式起：Claude 只出方案、风只看不改），稿齐了起整合那家的会话合成一份交上来；没出成的那家写明原因照样整合，几家都没出成记成失败换人做。交付里带着几份原稿：任务详情「本次交付」里每份收短列着，点「并排看」开宽弹窗，整合后的和几家原稿一栏一份并排对照                                                                                                                                                                                                                                       |
- | 接着做与合并   | 通过后看会话策略、依赖、同仓库和写范围决定能否在同一会话接下一件；改代码的活在副本里做，通过后记合并结果，没并回去就卡在已完成态等主助手重试                                                                                                                                                                                                                                                                                                                                                                                                                                      |
- | 用量与存档     | 用量按会话记到任务上，未上报字段保持未上报；迁移 `013-task-center.sql` 用任务一行 JSON、事件一行一条、另一行记序号/暂停/主助手最后露面；整份读坏时拒收改动，坏几行就跳过并留编号                                                                                                                                                                                                                                                                                                                                                                                                  |
- | 服务与命令     | `center-service.mjs` 每次动作后写盘并发状态，服务名 `task-board:center`；`task-board/command` 接 `state`、`center` 以及旧内存队列的 `queue`、`decision`、`resolve`、`accept`、`finish`、上下文化、交接、按群用量；结果带 `requestId` 回传                                                                                                                                                                                                                                                                                                                                       |
- | 主助手与成员工具 | 调度角色经 MCP 拿：`task_publish`、`task_start`（主会话自己接一件，标进行中、写明是谁，再调一次报进展）、`task_edit`、`task_cancel`、`task_accept`、`task_reject`、`task_reassign`、`task_list`、`task_pause`、`task_resume`、`task_approve`、`task_watch_decision`（收到看门狗预警后下令继续等、停当前命令或停整个会话）；执行角色（任务中心起的会话）拿：`task_card`、`task_stuck`、`task_renew`、`task_heartbeat`、`task_propose`、`knowledge_search`（搜索笔记，按字面和按意思一起找）、`knowledge_read`（读原文，一次最多 300 行），这两件 knowledge 工具调度角色也有；执行角色的领活和交由派活程序代办，不占 MCP 工具；原有派活、查任务、发群消息工具和管家群里的 6 个管家工具不在这两组清单里，task_submit 是派活内部动作、不是 MCP 工具；knowledge 工具只读设置里的资料文件夹，经本机管道由外壳答，原文先打码；问 Gemini 只走独立连接器，任务中心 MCP 不自带 Gemini 工具 |
- | 任务中心界面   | 一张独立整页，和对话容量、文件这些右栏内容分开：顶上一句概况、「新任务」和两个开关；等你处理（方案、审批、决策和等本人的件，带「去处理」）整宽置顶，有件时成卡、左栏入口带件数；下面左列卡住、进行中（一个成员一张卡并排，写做了多久和成员报的进展，联系不上、没动静标出来，没在做的成员列一行）、排队中（写为什么还没开工），右列待验收（收起）、已结束（收起，含审批记录），窄了合成一列；跳去对话看时整页自己收起；每组先露 5 件；点开一行先看现在怎样和能做的动作，再看要做成什么，步骤、文件、交付、最近 5 条动静和资料包导出收在「详细要求和改动」里；点开着的那件挪了组原地标一句、不跳走；窗口回到前台时重读 |
- | 用户能做的     | 发新任务（写一句标题就能发，主助手补步骤和验收）；头部两个开关并排、各写一句管什么：自动派给成员（只停新派，写谁几点关的）和全部暂停（停新派、在跑的也停，和底栏那个是同一个开关）；进行中的件点开有「停下」：点了就停、不弹确认，派活停掉它的会话、放回排队，按钮在停的这阵写「正在停下…」，回到排队后行里写「已停下 · 做了一半的改动留在原处」；界面发来的命令在主进程被重拼为用户身份，冒充调度会被挡下 |
- | 报告与日记     | 统计与交接区可导出全部任务汇总、完工改动清单和今日日记；每件任务的详情里能导出这件的任务资料包：任务卡、会话、交付清单、相关记忆和产物副本放进你选的文件夹，导完打开它；`taskCenter.autoDiary` 开启时按小时写 `风-日记-YYYY-MM-DD.md`，目录必须是绝对路径且不能是符号链接，写失败发通知                                                                                                                                                                                                                                                                                         |

## 计划开发

- 界面上取消排队中和卡住的件（取消后 10 秒内能撤销）、把卡住的放回排队、重新打开已取消的：界面和外壳已接好，等状态机放行用户身份。
- 已结束的件按页取、状态只带未结束的件：界面已按页取写好，等后端出分页。
- 工作副本撤销还没并进统一撤回面板；只有任务通过后的合并结果记录，尚无在界面里一键撤销并回的通路。

用法与结构详见 [docs/模块/task-board.md](../../../docs/模块/task-board.md)。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 任务中心 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `center` |
| 要用的服务 | `task-center:store`、`settings:service` |
| 权限 | `host:taskHandoffFolder`、`host:taskHandoffWrite`、`host:taskHandoffSession`、`host:taskDeliveryFile` |
| 插槽 | 无 |
| 派活命令 | `resolveDecision`、`pause`、`resume`、`stopTask`、`state` |

## 事件

发出的事件（`ctx.emit`）：

- `plugin/log`（`server/index.mjs:94`）
- `dispatch/notice`（`server/index.mjs:353`）
- `task-board/state`（`server/index.mjs:477`）
- `task-board/log`（`server/index.mjs:519`）
- `TASK_BOARD_HANDOFF_EVENT`（`server/index.mjs:869`）

订阅的事件（`ctx.on`）：

- `task-board/command`（`server/index.mjs:826`）
- `usage/updated`（`server/index.mjs:896`）
- `groups/session-deleted`（`server/index.mjs:925`）：会话被彻底删掉（不是进「最近删除」）：它手上在做的那件照失联处理，记一笔失败放回队里，别一直挂在「在做」。

## 文件

### `center-service.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RECENT_EVENT_LIMIT` | 常量 | 53 | 界面上看最近多少条事件；存档里全都留着。 |
| `createCenterService({…})` | 函数 | 188 | store：任务中心存档（task-center:store），没有就只在内存里（单测和存档坏了时）。 onChange(view, result)：每次动作后调用，插件拿它发状态事件。 |

### `center.mjs`

任务中心的状态机：纯函数，不碰文件、不起进程。插件层负责存盘、发事件、接派活和工作副本。调度拆活、辅助蜂群一次领一件、交了验收过才算完；只有调度能改任务，辅助蜂群只能领、续、交、报遇到问题；同一批文件同时只有一件在做。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STATUS、STATUS_LABELS、STATUS_ALIASES、statusKeyOf、LEASE_MS、SELF_LEASE_MS、HUNG_AFTER_MS、HUNG_RELEASE_MS、REAL_ACTIVITY_LOST_MS、SESSION_IDLE_STUCK_MS、VIDEO_SESSION_IDLE_STUCK_MS、MAX_CLAIM_MS、DEFAULT_DOING_TIMEOUT_MS、EXIT_TAIL_LIMIT、MAX_REJECTS、MAX_SESSION_FAILURES、SCHEDULER_AWAY_MS、TITLE_MAX、REVIEW_NUDGE_MS、AUTO_ACCEPT_SAMPLE、WATCH_ALERT_REPEAT_MS、DEFAULT_WATCH_EXTEND_MS` | 转出 | 11 | 从 ./center/constants.mjs |
| `normalizeScopePath、scopesOverlap、outOfScope` | 转出 | 36 | 从 ./center/scope.mjs |
| `createCenter、snapshotOf` | 转出 | 37 | 从 ./center/core.mjs |
| `publish、propose、approveProposal、edit、cancel、touchScheduler` | 转出 | 38 | 从 ./center/publish.mjs |
| `blockedDetail、blockedReason、followUpOf` | 转出 | 46 | 从 ./center/blocking.mjs |
| `claim、startBySelf、current、requeue、release、renew、heartbeat、watchAlert、attachWorktree` | 转出 | 47 | 从 ./center/claim.mjs |
| `commitChecked、machineEligible` | 转出 | 58 | 从 ./center/submit.mjs |
| `stuck、accept、reject、mergeDone、reassign、reopen、sessionFailed、processExited、recordUsage、watchDecision、settleFrom` | 转出 | 59 | 从 ./center/settle.mjs |
| `sweep、nextWatchDeadline、watchActive、setPaused、isFinishedTask、viewCenter、taskCard` | 转出 | 73 | 从 ./center/sweep.mjs |
| `COMMANDER_IDLE_MS` | 常量 | 84 | 在岗指挥多久没动静，别人就能接班：调度工具调用顺带刷新这个时间；5 分钟。 |
| `MERGE_RETRY_WAIT_MS` | 常量 | 86 | 改动没并回去时自动再并的间隔：一次比一次等得久，免得一直撞同一个冲突把派活占死。 |
| `MAX_MERGE_ATTEMPTS` | 常量 | 88 | 自动再并的次数上限；用完就停在「已完成、改动没并回去」，等人工出口。 |
| `NEEDS_USER_TYPE` | 常量 | 90 | 要本人出面的件：任务类型写「等本人」，老数据按标题前缀认；判据和右栏 center-view.ts 的 needsUser 同一套。 |
| `NEEDS_USER_PREFIX` | 常量 | 91 |  |
| `fail(error, extra)` | 函数 | 93 |  |
| `done(task, events, changed)` | 函数 | 97 |  |
| `event(taskId, actor, kind, text, now)` | 函数 | 107 |  |
| `checkRole(center, actor, allowed)` | 函数 | 133 | 只有调度能改任务；派活程序替辅助蜂群领、续、交、报失败。角色由 MCP 按会话定：任务中心派出去的会话只拿辅助蜂群工具，调度身份是群里的主脑，谁当主脑在建群时选。 |
| `commanderTake(center, actor, input, now)` | 函数 | 155 | 登记当指挥：空岗、或原指挥 5 分钟没动静才接得住；force:true 可强行接管。 who 是在岗者的名字，空的按调用方身份顶上；接岗时 since 和最后一次动静都从现在算。 |
| `commanderRelease(center, actor, input, now)` | 函数 | 183 | 交出指挥岗：没人在岗是空操作；给了 who 就只认这个人交，免得别人替你放。 |
| `commanderBeat(center, actor, input, now)` | 函数 | 212 | 在岗者调调度工具时顺带刷新动静：who 对得上当前在岗的人才刷；没给 who 就刷当前在岗的。不当指挥的人调工具不替别人续命，5 分钟后照样能被接班。 |
| `mergeAttemptsOf(task)` | 函数 | 231 | 并回失败过几次：老存档没这项按 0 算。 |
| `claimedBy(center, actor, input)` | 函数 | 239 | 找到正在做的那件。辅助蜂群不写编号时按它的会话找：一个会话手上只有一件。辅助蜂群只能动自己这个会话领的那件。 |
| `closeSegment(task, now)` | 函数 | 281 |  |
| `lostClaimOf(claim)` | 函数 | 289 | 标失联时留下原领取人和是否自做：claim 清掉后验收还认得出是谁做的。 |
| `markRealActivity(claim, now)` | 函数 | 302 | 记一次真动静。验收、放回、接着派这几个动作写完就把领取记录清掉了，写不上也留不下：那件已经不在做，下次领的人从自己领的那一刻重新算。 |
| `clearWatchAlert(task, now)` | 函数 | 307 | 正常有新进展或交回时清掉旧预警；没消费的 watchCommand 留着，等心跳带 ackCommandSeq 来清。 |
| `submit(center, actor, input, now)` | 函数 | 315 | 交回也是真进展：预警留在 claim 上没意义，交回前先清；旧指令不动。 |
| `prepareWorkspace(center, actor, input, now)` | 函数 | 329 | 管道操作：登记改码件的工作副本位置，幂等。副本本身由派活在插件层建好后带进来。只读件、没仓库、没写范围的件不建副本，也不改任务；派活程序起的（dispatcher）和命令行自领的（scheduler）件都能调。已经登记过就返回原路径，不重复建、不覆盖上一任留下的位置。 |

### `center/blocking.mjs`

排队卡在哪、依赖做完没有、验收后接哪件：这些判定和解锁的判据都在这，从 center.mjs 拆出来的。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `settled(center, task, viewIndex)` | 函数 | 20 | 这件算不算彻底做完：通过了，改动也并回去了（没有工作副本的不用并）；上级要下级都做完。排在它后面的要等到这一步，免得从还没并进改动的旧代码上接着做。 viewIndex 是 viewCenter 一次建好的索引：下级查表、结论按件记下，同一次视图里一件只算一次；别处单件调用不传，照旧现扫全表。 |
| `unmetDependencies(center, task)` | 函数 | 62 | 只查依赖有没有做完：给 startBySelf 和 accept(selfHeld) 用。不套 blockedReason——暂停、进行中、有下级、写范围被占都挡不住主会话自己做的活，但前面的依赖确实没做完（或作废了）就是没做完，自接也得等。 |
| `blockedDetail(center, task, memberId, viewIndex)` | 函数 | 72 | 排队为什么还没开始，按种类给：kind 和 blockedReason 的拦截顺序一致， refs 是卡住它的那几件（依赖没做完的、作废的依赖、占着文件的那件）。不看 paused：暂停是整个任务中心的状态，不是某一件自己的原因，右栏另说。 viewIndex 是 viewCenter 一次建好的上级索引；别处单件调用不传，照旧现扫全表。 |
| `blockedReason(center, task, memberId, viewIndex)` | 函数 | 97 | 依赖都做完了、写范围没被占、没暂停、点名点的是它，才轮得到它领。 viewIndex 同 blockedDetail：viewCenter 传建好的索引，别处不传就现扫。 |
| `blockedReasonOf(center, task, memberId, viewIndex, manual)` | 函数 | 110 | blockedReason 的本体：manual 是点名领（用户或主助手按编号点名要它做，见 claim 的 manual）。等本人的件只留在右栏「等你处理」：自动派件的选件、列候选、成员自己领都挡，点名领的照样能领。 |
| `sortedOpen(center)` | 函数 | 131 |  |
| `followUpOf(center, taskId, memberId)` | 函数 | 141 | 刚验收完的这件之后，哪件接着在同一个会话里做：排在它后面（依赖它）、轮得到这个成员、调度没要新会话。「接着」（continue）一律接；「看情况」（auto）要同一个仓库、都只读或写同一批文件，上下文缓存才用得上。 |

### `center/claim.mjs`

认领、租约、心跳、放回和失联：谁领走这件、租多久、报平安、放回队里、失联后还能不能补交。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `claim(center, actor, input, now)` | 函数 | 29 | 领一件：派活程序替成员领。同一个会话手上有活就不能再领。入参带 manual:true 的是点名派（用户或主助手按编号点名要它做），暂停只挡自动派，不挡这一种。 |
| `startBySelf(center, actor, input, now)` | 函数 | 111 | 主会话（Claude、Antigravity 这类直接和用户对话的）自己接下一件：标成「进行中」并写明是谁，别的成员就领不到它，也领不到写范围撞上的活；再调一次就是报一声进展、续上。所有 AI 执行任务均需经任务中心同步更新状态，防止多会话并发冲突或信息不同步。暂停只挡成员自动领，不挡主会话自己做。做完用 accept 带 note 打勾，做不下去用 reassign 放回队里。 |
| `current(center, actor, input)` | 函数 | 199 | 辅助蜂群再看一遍手上这件的任务卡：上下文压缩过、记不清要改哪里时用。不改任何东西。 |
| `requeue(center, actor, input, now)` | 函数 | 211 | 派活把进行中的放回队里，不算谁失败：会话不在了（应用重启过、会话被关）、接着做没接上。退回次数照留，下一个领到的人从任务卡里看得到上次没过的原因。 |
| `release(center, actor, input, now)` | 函数 | 237 | 接着派：清掉「停下」留在件上的停住记号，重新照常排队等派。只给界面用户：停下是用户在右栏点的，放行也由用户点；调度和派活不从这里放行。 |
| `renew(center, actor, input, now)` | 函数 | 250 |  |
| `heartbeat(center, actor, input, now)` | 函数 | 277 | 报平安：会话里的计时器每 30 秒叫一次，顺手续租；doing / doingSince / doingTimeoutMs 把「活着但没进展」和「卡死」分开，pid 给派活核进程还在不在。之前标的疑似卡死在这里清掉，下一段还能再标。只刷心跳和租期，不刷真动静（lastRealAt）：一直报平安也救不了没有真进展的件；只有会话明说 activity（工具跑完这种真干过活的时刻）才刷，doing 报空就把长命令的窗口当场收掉。 |
| `attachWorktree(center, actor, input, now)` | 函数 | 343 | 补上工作副本的位置：领的时候还没建好，建好后由派活程序填。验收后领取记录清掉，位置还留在 workspace 里，合并时靠它找到副本；接着上一件做的没有自己的副本，baseCommit 记这一件从哪个提交开始，收改动只算这之后的。 |
| `watchAlert(center, actor, input, now)` | 函数 | 361 | 外部看门狗（验收超时这类）只写结构化预警并发 watch_alert 事件：不改状态、不清领取记录、不放开写范围，也不强杀进程。 |

### `center/constants.mjs`

任务中心的状态与时限常量：状态键、界面叫法、方案叫法，以及领活、心跳、看门狗预警、催验、自动通过这些判定的时限；超时只报警，不擅自判失联或卡住、不放开写范围。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STATUS` | 常量 | 4 | 状态：排队中、进行中、待验收、已完成、卡住、待重排、失联、已取消。 |
| `HOLDING` | 常量 | 16 | 占着写范围的状态：进行中和待验收的都占着，验收过了或退回放开前别人不能改同一批文件。 |
| `STATUS_LABELS` | 常量 | 18 |  |
| `STATUS_ALIASES` | 常量 | 33 | 方案里给这几个状态起了另一种叫法：和界面叫法（STATUS_LABELS）一样认，筛任务、查任务都从这里取，别处不另记一份，免得两边叫法走岔。 |
| `statusKeyOf(raw)` | 函数 | 43 | 英文键、界面叫法、方案叫法都认成英文状态键；认不出的原样回，调用方自己看得出筛不到。 |
| `LEASE_MS` | 常量 | 55 | 领到以后多久没续就算无响应：续租由辅助蜂群的任何一次调用、或派活看到会话还在跑时自动做。 |
| `SELF_LEASE_MS` | 常量 | 57 | 主会话自己接的活多久没报进展算无响应：它一轮常做一两个小时，比成员宽；到点没报，界面上看得出没人在管了。 |
| `HUNG_AFTER_MS` | 常量 | 59 | 会话每 30 秒报一声平安；连着 3 次没报（90 秒）只报警、界面标疑似卡死，不改状态、不放开写范围，由上级定夺。 |
| `HUNG_RELEASE_MS` | 常量 | 61 | 报过平安的会话连着 5 分钟没报：只发看门狗预警，不标无响应、不放开文件；真进程退出另由 processExited 收。 |
| `REAL_ACTIVITY_LOST_MS` | 常量 | 63 | 报平安只说明进程还在，不等于在干活：领活、报进展、交回这些真动静 5 分钟没有只报警，不判失联、不放开文件。 |
| `SESSION_IDLE_STUCK_MS` | 常量 | 65 | 成员会话 3 分钟没有模型请求、思考或输出事件只报警；生成视频这类自带长耗时的模型放到 5 分钟。 |
| `VIDEO_SESSION_IDLE_STUCK_MS` | 常量 | 66 |  |
| `MAX_CLAIM_MS` | 常量 | 69 | 一件活从领走到现在挂了这么久（12 小时）还没交：只报警，不擅自标无响应、不放开文件。 |
| `WATCH_ALERT_REPEAT_MS` | 常量 | 71 | 同一类看门狗预警多久没新进展再提醒一次；顺延期内的重复报警一律压住。 |
| `DEFAULT_WATCH_EXTEND_MS` | 常量 | 73 | 上级选择「继续」时默认顺延多久，只压住重复报警，不改任务状态、不替成员续租。 |
| `DEFAULT_DOING_TIMEOUT_MS` | 常量 | 75 | 报平安时没给这一步自带的超时就按 10 分钟算；长命令跑自己的超时。 |
| `EXIT_TAIL_LIMIT` | 常量 | 78 | 会话进程退出时，会话记录最后几行最多留这么多字。 |
| `MAX_REJECTS` | 常量 | 80 | 验收不过达到上限（两次）后不再退回原人，等调度换人或拆细。 |
| `MAX_SESSION_FAILURES` | 常量 | 82 | 会话起不来、没登录、额度用完、中途崩这类失败，换人换模型重试几次后等调度重排。 |
| `SCHEDULER_AWAY_MS` | 常量 | 84 | 调度（群里的主脑）多久没动静就在界面上标「主脑不在」：进行中的照做，待验收的排着等它回来验。 |
| `TITLE_MAX` | 常量 | 87 | 标题是任务列表里一行的字，太长折成几行看不清；和界面 new-task.ts 同一个上限。 |
| `REVIEW_NUDGE_MS` | 常量 | 89 | 待验收太久没人验，发一次催验事件；不自动放开写范围，改动还在里面。 |
| `AUTO_ACCEPT_SAMPLE` | 常量 | 91 | 机器能核的件自动通过时每五件抽一件留给主会话：核得了的也不能全信机器，留一份人工看。 |

### `center/core.mjs`

任务中心的构造与快照：从存档建中心、存盘用的整份快照，连带老存档兜底和视图基础辅助函数。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SESSION_POLICIES` | 常量 | 8 |  |
| `isRecord(value)` | 函数 | 10 |  |
| `str(value)` | 函数 | 14 |  |
| `strings(value)` | 函数 | 18 |  |
| `clone(value)` | 函数 | 26 |  |
| `contentFingerprint(task)` | 函数 | 47 | 领取时记下的内容指纹：标题、目标、补充、什么情况停下、步骤、怎么验、写范围、只读、仓库，键顺序固定、数组原样。补充和停下条件写进卡里会改成员的做法，所以一样算进指纹。交回时任务版本变了（改过又改回去）但指纹和领取时一样，就照当前版本收下，不让成员白做一次。 |
| `seqOfId(id)` | 函数 | 63 | 编号里的序号（t12 → 12）；不是这种写法的算 0。 |
| `normalizeProgress(value)` | 函数 | 69 | 存档里的「做到哪」：老任务没有这个字段，读成 null。 |
| `normalizeProposal(value)` | 函数 | 75 | 存档里的「成员递的方案」标记：老任务没有，读成 null；有就留 by／at。 |
| `normalizeCommander(value)` | 函数 | 81 | 存档里的在岗记录：老存档没有、或字段不对就当空岗；since 丢了按 lastBeatAt 顶上。 |
| `normalizeTask(task)` | 函数 | 92 | 老存档缺字段兜底：可选/新增的字段补默认值，缺了不崩、还照常能看能派。 |
| `createCenter(snapshot)` | 函数 | 183 | 从存档建任务中心。reservedIds：存档里读不出来的那几件的编号，新任务不许再用，免得盖掉它们。序号取存的序号和已有编号里最大的那个，存的序号丢了也不会撞号。 |
| `snapshotOf(center)` | 函数 | 227 | 存盘用的整份快照：任务、序号、暂停、调度最后一次露面。 |
| `childrenOf(center, id)` | 函数 | 240 |  |
| `isLeaf(center, task)` | 函数 | 244 |  |
| `indexForView(center)` | 函数 | 254 | 视图要用的东西一遍建好：按上级分好的下级（先后和存档里一致）、各状态的件数、占着写范围的活跃件（进行中、待验收），外加两张按件记的备忘（做完没有、排队卡在哪）。每件都现扫全表的话，件数一多就是平方开销——10 秒一次的刷新会越跑越慢。备忘只在这一次视图里有效：索引每次视图现建，库一变就是新的一份，不会拿旧结论。 |
| `leafIn(center, task, viewIndex)` | 函数 | 270 | 这件是不是叶子：带了视图索引就用索引，别处单件调用照旧现扫全表。 |

### `center/graph.mjs`

依赖图判定：新依赖成不成环、顺着依赖能不能走到另一件，构造、发布、阻塞几处共用。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `makesCycle(center, taskId, dependsOn)` | 函数 | 4 | 依赖成不成环：从新依赖出发顺着依赖往下走，走回自己就是环。 |
| `dependsReaches(center, fromId, targetId)` | 函数 | 18 | 顺着 dependsOn 从 fromId 走，能不能到 targetId：直接依赖或隔几层都算。 |

### `center/publish.mjs`

发布、提案、改卡、取消和它们的校验：谁能发、卡上不许写什么、依赖和写范围有没有撞。从 center.mjs 拆出来的；报错、事件、改状态这些共用小件仍从那边拿。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FINAL` | 常量 | 39 |  |
| `publish(center, actor, input, now)` | 函数 | 547 |  |
| `propose(center, actor, input, now)` | 函数 | 553 | 成员（和主脑）递方案：登记成任务但挂着 proposal，主脑 approveProposal 点头前领不了。 |
| `approveProposal(center, actor, input, now)` | 函数 | 557 |  |
| `edit(center, actor, input, now)` | 函数 | 576 |  |
| `cancel(center, actor, input, now)` | 函数 | 705 |  |
| `touchScheduler(center, actor, now)` | 函数 | 755 | 主脑露面：只有调度角色算。只查不写的动作（列板、翻已结束的页、按编号查）也走这里，界面才不误标「主脑不在」。 |

### `center/scope.mjs`

写范围判定：路径归一、两份写范围判撞、改动文件判出范围，以及共享目录这类写范围校验。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `normalizeScopePath(path)` | 函数 | 4 | 路径统一成正斜杠、去掉开头的 ./ 和结尾的 /、Windows 上不分大小写；空串表示整个仓库。 |
| `sharedScopeHit(writeScope, repoPath)` | 函数 | 35 | 把写范围条目归成仓库相对路径并查是不是整段共享目录，是就返回那条原文。 |
| `within(path, scope)` | 函数 | 44 | 一条路径在不在一条写范围里：范围是空串或 * 表示整个仓库。 |
| `scopesOverlap(a, b)` | 函数 | 49 | 两份写范围有没有交集：同一个仓库里，一方是另一方本身或上级目录就算撞。 |
| `outOfScope(task, changedFiles)` | 函数 | 65 | 改了的文件里，哪些不在写范围内。 |

### `center/settle.mjs`

任务中心的收尾：验收、退回、并回改动、重派、重开、报卡住与会话失败。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `stuck(center, actor, input, now)` | 函数 | 37 |  |
| `settleFrom(center, parent, actor, now)` | 函数 | 54 | 上级任务的下级都通过了，上级跟着通过；标了「还有下一轮」的停住，也不再往上冒。 |
| `accept(center, actor, input, now)` | 函数 | 82 |  |
| `reject(center, actor, input, now)` | 函数 | 197 | 验收不过：退回原人原会话改，附没过的检查输出；退回满两次就等调度换人或拆细。 |
| `mergeDone(center, actor, input, now)` | 函数 | 238 | 并回去的结果，由派活记：并成了排在后面的才开工；没并成留在已完成里、标「改动没并回去」，冲突在工作副本里解决后，主脑再验收一次就再并一次。 |
| `reassign(center, actor, input, now)` | 函数 | 323 | 遇到问题、待重新安排、无响应的放回队里；调度可以点名换给谁，界面用户只放回队里。换人从头算退回次数，点名的人在这件上的失败记录清掉。 |
| `reopen(center, actor, input, now)` | 函数 | 373 | 重新打开：界面右栏把取消的件放回排队中，残留一次清干净（Z9）。 reassign 处理取消件的老路留着当别名，也转到这里。 |
| `sessionFailed(center, actor, input, now)` | 函数 | 418 | 会话出了毛病（起不来、没登录、额度用完、中途崩）：放开这件、记下谁在哪个模型上失败，派活下回换人换模型；失败满三次等调度重排。没登录、额度用完这两种同一个人再派也没用，记成不再派给他。 |
| `processExited(center, actor, input, now)` | 函数 | 465 | 会话进程退出：起进程的派活程序（或调度）知道了就当场记。还在做的标失联、放开文件；已经交了的不动。会话记录最后几行截到 600 字，跟着事件一起留档。 |
| `recordUsage(center, actor, input, now)` | 函数 | 487 | 成员上报的用量按会话记到任务上；没上报的字段保持未上报，不当成 0。 |
| `watchDecision(center, actor, input, now)` | 函数 | 531 | 看门狗处置：调度和派活经 MCP 下，界面用户点预警卡上的「继续等/停命令/停会话」也照办。 |

### `center/submit.mjs`

交回和机器校验：核交回里写的提交号、收交付产物和差异、判能不能机器自动通过、转待验收。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `commitsIn(texts)` | 函数 | 119 | 从几段文字里挑出提交号，重复的只留一个（大小写算同一个）；验收失联件时也用这一套认 note。 |
| `machineEligible(task, submission, check)` | 函数 | 142 | 交回能不能机器自动通过（纯判定，先不接入）：核真确实核过且通过、写范围和提交改动文件都不碰 apps/ui/ 和记忆仓库、提交里没有删除的文件，才返回 ok。记忆仓库路径从 task.memoryRepoPath 注入，不写死在这。 |
| `submit(center, actor, input, now)` | 函数 | 176 | 交：按旧版本交的、改了写范围以外文件的都当场退回，原人原会话接着改。退回时 ok 为 false、returned 为 true，error 里是给辅助蜂群看的退回原因。已经被看门狗判失联的件：同一个会话、同一个代际号的补交照样收，转待验收（lateDeliveryOf）。 |
| `commitChecked(center, actor, input, now)` | 函数 | 324 | 异步核提交号的回调：服务层用基座执行器核完后调这里，把结果挂在交回的 check 上。核出问题不回到在做：命令行是一次性会话，退回原会话没人接；留在待验收，由验收人照原因定。核过或核不了都清掉待核标记，核过的结果（含 files）存进交回，machineEligible 按这份判自动通过。 |

### `center/sweep.mjs`

任务中心的清扫、看门狗唤醒、暂停、视图和任务卡：从 center.mjs 拆出，原样再导出，行为不变。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `sweep(center, now)` | 函数 | 99 | 报了平安的会话按心跳判：90 秒没报只发预警、界面标疑似卡死（文件先不放）；心跳断了很久（HUNG_RELEASE_MS）、租约到期没人续、或者 5 分钟没有真动静（只报平安不算）都只发 watch_alert 预警，不标无响应、不放开文件；报过平安也会死的由上级定夺。正在做的那一步超过它自己声明的时限（默认 10 分钟）也只预警；是否继续、停命令、停会话由上级用 watchDecision 下指令，看门狗不替它续租、不替它收进程。这一段挂了太久（MAX_CLAIM_MS）同样只预警；没报过平安的（主脑自己接的、还没升级的会话）照旧按续租时刻预警，不回收。唯一仍按失联收的是「进行中却没有领取记录」的坏数据，以及真会话进程退出（processExited）。 |
| `watchActive(task)` | 函数 | 341 | 看门狗要盯的活跃件：进行中、待验收、改动没并回去（合并卡住）的。其余的（排队、已结束、卡住等人改）到点也没事可判，算下一次唤醒时刻时直接跳过。 |
| `nextWatchDeadline(center, now)` | 函数 | 352 | 下一次该唤醒看门狗的时刻：没有要等的活返回 null，有就取最早的那个到期时刻。和 sweep 判的是同一套点，到点唤醒就一定有事可做，空闲时一个定时器都不留：真动静 5 分钟没续、正在做的那一步超时、租约到期、待验收该催、改动该再并。传状态机（tasks 是 Map）或 viewCenter 的整份（tasks 是数组）都认，服务端不必拿到内部 Map。 |
| `setPaused(center, actor, paused, now)` | 函数 | 426 |  |
| `isFinishedTask(task)` | 函数 | 458 | 一件活算不算已结束：作废的算；验收通过但改动还没并回去（正在并、没并成）的，界面还要看，算没结束。和界面 TaskCenter 的 isFinished 同一套判断，状态只带未结束件时两端才对得上。 |
| `viewCenter(center, now, options)` | 函数 | 469 | 给界面和 MCP 看的整份：每件带上下级、能不能领、为什么领不了、续租还剩多久。已结束的件是终态、不会再改，默认浅拷贝就够（几千件时省掉整表 JSON 深拷贝）；未结束的件照旧深拷贝，派活拿去判能不能派、租约、写范围一个不少。字段和值跟深拷贝时一样，界面和工具看到的不变；确要逐件深拷贝传 { deepFinished: true }。 |
| `taskCard(task)` | 函数 | 531 | 给辅助蜂群的任务卡：最小那层写清改哪、每一步、怎么验、什么情况停下交回。 |

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | iframe 入口留空：任务中心和决策卡是进程内界面插件，在 client/ui/。 |

### `client/ui/approval-history.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HISTORY_PAGE` | 常量 | 8 | 一页几张：先列这么多，「再看更早的」每次再多这么多。 |
| `historyTitle(card)` | 函数 | 21 | 行标题：「已批准：删除旧的构建目录」。 |
| `decidedByText(decidedBy)` | 函数 | 29 | 谁批的：界面点的记成「用户」或「你」，都写「你」；管家代批写「管家」，只读自动放行写「自动放行」，别的批准人照记下的写。撤回、失效的卡和加这一项之前的旧卡没有记，不写。 |
| `historyMeta(card, nameOf, now)` | 函数 | 36 | 行尾那行小字：提出人 · 时间 · 谁批的 · 理由，空的不写。 |
| `historyPage(cards, shown)` | 函数 | 55 | 这一屏列哪些、还有没有更早的：传进来的是按新到旧多取一张的卡（要列 shown 张就取 shown + 1 张），多出来那张只用来判断有没有更早的。 |

### `client/ui/approval-target.ts`

任务中心「等你处理」里的审批卡点了去哪：有对话号的跳到那段对话、时间线里定位那一步；守卫、撤回这类卡没有对话号，时间线里也没有那一步，就在这一行下面就地展开签条，再点收起。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CardTarget` | 类型 | 10 |  |
| `cardTarget(card)` | 函数 | 12 |  |
| `toggleOpen(current, approvalId)` | 函数 | 17 | 就地展开的是哪一张：点同一张收起，点另一张换成那一张（同一时刻只展开一张）。 |

### `client/ui/capacity.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemberCapacity` | 接口 | 6 | 派活给的一位成员的名额：上限、在跑几件、空着的原因；没装派活插件时整份为空。 |
| `parseCapacity(value)` | 函数 | 23 |  |
| `idleParts(capacity, now)` | 函数 | 43 | 空着的原因和额度几点重置分开给：组尾要把名字夹在两截中间；不是额度用完、或没带重置时刻的 reset 为空串。 |
| `idleReason(capacity, now)` | 函数 | 60 | 空着的成员为什么空：额度用完、在休息、内存不够；没原因为空串，算真空着。额度用完且知道几点重置时接上：「额度用完 · 2 小时 13 分后重置」。 |
| `heldText(reason, reset, names)` | 函数 | 66 | 组尾的一截：「额度用完：Antigravity · 12 月 11 日 17:31 重置」，没有重置时刻就只到名字。 |
| `laneRoom(capacity, doing, now)` | 函数 | 74 | 组头「在做 N」后面接的一截：占满写「已满」，额度、休息、内存卡着写原因，知道上限写「空 M」，不知道上限不接。 |
| `laneRoomSpoken(capacity, doing, now)` | 函数 | 88 | 读屏念的那截：组头的「空 2」念成「还能接 2 件」，别的照组头。 |
| `blockedText(capacity, nameOf, now)` | 函数 | 102 | 进行中为 0 而排队有活时，按成员说破卡在哪：「Antigravity 额度用完、风在休息」；都没原因为空串。内存是整台电脑的事，不按成员一个个写，合成一句放在最前：「电脑内存不够，暂缓开新任务；Antigravity 额度用完」。 |

### `client/ui/center-actions.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CenterActionResult` | 类型 | 12 |  |
| `centerReplyOf(event, requestId)` | 函数 | 40 | 从 task-board/state 事件里认出这一条命令的回执；不是这一条回 null。先按编号查 results：几条命令前后脚回来时，lastResult 可能已经换成别人的。 |
| `sendFailureReason(error)` | 函数 | 56 | 命令发不出去时界面写的原因：外壳拒了、后端报了原因的照原文写（只留第一行，去掉 Electron 包的前缀），什么话都没带的才算真没连上。 |
| `withNextStep(head, reason, next)` | 函数 | 71 | 报错写成「没能做成什么：原因。下一步」：原因里已经说了怎么办（再试、再点、稍后、重新、去哪里）就不再补，只补用户真能做的那一步，不加空话。 |
| `reportMemberName(name, labelOf)` | 函数 | 80 | 工作统计按成员那几行的名字：「主助手自做」「未派」原样，别的和执行人同一套认法换成名字；都认不出写原编号，两个认不出的成员各占一行、各写各的编号，不并成两行同名。 |
| `cancelTask(host, taskId)` | 函数 | 120 |  |
| `requeueTask(host, taskId)` | 函数 | 125 | 卡住的放回排队，不换人。 |
| `reopenTask(host, taskId)` | 函数 | 130 | 取消的重新打开，回到排队中。 |
| `setAutoDispatch(host, on)` | 函数 | 138 | 「自动派给成员」开关：on 为 true 打开（resume），false 关掉（pause）。带 requestId 等回执：后端拒了（不是没连上）也要把原因带回来，不能当成办成了。 |
| `decideWatch(host, taskId, decision)` | 函数 | 146 | 看门狗预警的处置：继续等（顺延按后台默认，不传时长）、停掉这条命令、停掉会话。外壳只放 taskId、decision、requeue 三样，身份按本人收。 |
| `releaseTask(host, taskId)` | 函数 | 155 | 点过停下、停在队里的接着做：清掉停住，照常排队等派。 |
| `stopTask(host, taskId, sessionId)` | 函数 | 163 | 在跑的停下：派活停掉这件的会话、放回排队，做了一半的改动留在原处。派活命令不带回执：这里只管发没发出去，停没停成看任务中心状态，派活另发一条通知说清。 |
| `FinishedPage` | 类型 | 177 |  |
| `fetchFinishedPage(host, page)` | 函数 | 182 | 已结束的第几页（从 1 数），新的在前。 |
| `LookedUp` | 类型 | 194 |  |
| `lookupTasks(host, taskIds)` | 函数 | 199 | 按编号取这几件（含已结束的）的全量字段；任务中心里没有的不在回执里。一个编号都没给时不发。 |
| `ReportKind` | 类型 | 207 | 「工作统计与导出」的三份全文：全部任务汇总、改动清单、今日工作记录。 |
| `REPORT_KINDS` | 常量 | 210 | 三个导出按钮的先后。 |
| `REPORT_INFO` | 常量 | 213 | 按钮上和原因里叫什么、存成什么文件；日报的文件名以回执里带的为准（按日期起名）。 |
| `ReportFile` | 类型 | 221 |  |
| `reportFileOf(kind, report)` | 函数 | 226 | 回执里的全文：汇总和改动清单是一段文字，日报带文件名和正文；形状不对算没拿到。 |
| `fetchReport(host, kind)` | 函数 | 245 | 点了才向任务中心要这一份全文：状态广播里只有统计，三份全文不再随状态发。 |
| `reportProblemText(kind, reason)` | 函数 | 252 | 没导出成的那句：原因里已经说了怎么办就不再补，没说就请人再点一次同一个按钮。 |
| `exportReport(host, kind, save)` | 函数 | 261 | 导出一份：拿到全文交给 save 存成文件，回空串；拿不到不存，回写在按钮旁的那句原因。 |

### `client/ui/center-view.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PREVIEW_COUNT` | 常量 | 9 | 卡住、排队中先露几件，其余「还有 N 件」原地展开：两组同一个折叠阈值。 |
| `FINISHED_PAGE` | 常量 | 11 | 已结束一次取多少件。 |
| `UNDO_MS` | 常量 | 13 | 取消后能撤销多久：设计手册 08a 1.2 给 5–10 秒，长时间看屏有压力的人取长的那头。 |
| `STOPPED_TEXT` | 常量 | 15 | 停下后回到排队的那件，行里这么写；再被领走就换回平常的排队原因。 |
| `STOP_WAIT_MS` | 常量 | 17 | 点了「停下」等多久还没回到排队，就不再显示「正在停下」，按钮放开能再点。 |
| `SectionKey` | 类型 | 26 |  |
| `isFinishedTask(task)` | 函数 | 29 | 一件活算不算已结束：取消的算；验收通过但改动还在合或没合成的，界面还要看，算没结束。 |
| `needsUser(task)` | 函数 | 37 | 要本人出面的件：任务类型写「等本人」，老数据按标题前缀认。 |
| `displayTitle(task)` | 函数 | 42 | 列表里的标题：「等本人：」已经由所在的组说了，不再重复。 |
| `sectionOf(task)` | 函数 | 47 | 一件活归哪一组。只当分组的上级不单列。 |
| `spanText(ms)` | 函数 | 60 | 一段时长的说法：不到 1 分钟回空串，由调用方说「刚开始」这类话。 |
| `DispatchStall` | 接口 | 71 | 派活程序连着几轮派不出件时报的停摆：几点起、卡在哪。派得动了、老版本没带这项时为空。 |
| `stallText(stall, now)` | 函数 | 77 | 停摆那句：「没成员能接 · 停了 12 分钟」；不到 1 分钟只写原因，没停摆回空串。 |
| `padLatin(name, side)` | 函数 | 91 | 西文名字挨着汉字时空一格（「指定给 Marvis」「Claude 没能做完」），中文名字原样； side 说名字哪一边挨着汉字，挨着标点的那边不空。 |
| `knownMemberName(memberId, labelOf)` | 函数 | 101 | 成员编号认成名字的那一套，执行人和工作统计共用：名单里有的写名字，主助手自己接的写主助手；都认不出回空串，由调用方决定写什么。 |
| `doerName(memberId, labelOf)` | 函数 | 111 | 执行人：认得的写名字；领的时候报了名字的照写；全是小写编号、真查不到的写未知成员。 |
| `doerOf(task)` | 函数 | 120 | 这件现在在谁手里（在做的看领的人，别的看最后一个经手的）。 |
| `MetaLine` | 接口 | 124 |  |
| `runningMeta(task, now)` | 函数 | 144 | 进行中那一行：「做了 12 分钟 · 最新一句进展」。联系不上、很久没动静时整行换成警示（「5 分钟联系不上」「10 分钟没动静」）：272px 窄栏里警示放在后面会被省略号截掉。 |
| `stuckReason(task, name)` | 函数 | 168 | 卡在哪：合不进去、长时间没回音、没做成、成员自己报的原因。合不进去的原始报错多是 git 冲突原文，不放进行里，收在「详细要求和改动」。 |
| `stuckMeta(task, now, name)` | 函数 | 176 | 卡住那一行：卡了多久 · 卡在哪。 |
| `QueueContext` | 接口 | 181 |  |
| `queueReason(task, context)` | 函数 | 190 | 排队的为什么还没开始：按后端给的种类配短句；老后端没给种类时用它拼好的那句。 |
| `appendFinishedPage(shown, page)` | 函数 | 224 | 「再看 20 件」取回的一页接到已显示的后面：取之前刚有一件做完，整串往后挪一格，新一页第一件就是上一页最后一件，同一件只留一份（不然列表 key 重复）。 |
| `withLocated(tasks, located)` | 函数 | 236 | 叫过来定位的那件已结束的（广播里没有，按编号取回来的）：放在「已结束」最上面；已经在列的不重复，没结束的照旧在自己那组，这里不放。 |
| `finishedOrder(a, b)` | 函数 | 246 | 已结束的件按结束时刻新的在前。 |
| `movedLabel(task, to, stopped)` | 函数 | 251 | 展开着的那件换了组时，原地标一句它现在怎样了，收起后再挪过去；stopped 是在这里点了「停下」的。 |
| `StopMark` | 接口 | 261 | 点「停下」时记下的：停的是哪个会话、那次领取几点开工（认出还是不是那一次）、几点点的。 |
| `stopStateOf(task, mark, now)` | 函数 | 272 | 点过「停下」的件现在算什么：排队的只认后端记的停住（held），点「接着做」清掉后就不算停下，本机记号还在也一样；还是那一次领取、没等太久是「正在停」；换了人领、做完、取消、等太久都回空串，调用方把记号丢掉，免得以后别的原因回到排队时又标成停下。 |
| `SummaryCounts` | 接口 | 286 | 页头那句概况要的几个数。 |
| `summaryText(counts)` | 函数 | 294 | 页头概况：「等你处理 N · 在做 N · 排队 N · 待验收 N」，为零的那截不写；全为零写「没有在办的事」。 |
| `changedCountText(task)` | 函数 | 309 | 待验收行和已完成展开第一句接的那一截：改了几个文件，不点开就看得出。报了改动写「改了 N 个文件」（多也写全数）；一个没改时只读件写「没改文件」，不是只读的写「没报改了什么」，不写「改了 0 个文件」；已取消的不写，回空串。 |

### `client/ui/CenterDelivery.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Delivery({…})` | 函数 | 10 | 交回的内容：程序核过的改动、新生成的文件、几份初稿；右栏太窄，初稿要并排比就开宽弹窗。 |
| `HandoffExport({…})` | 函数 | 200 | 单件任务资料包：任务卡、对话、交付清单、相关记忆和产物副本放进选的文件夹，导完打开它。 |

### `client/ui/CenterDetail.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CenterDetail({…})` | 函数 | 93 | 点开一件：先说现在怎样了，再给能做的事，再一句目标；步骤、文件、改动收在「详细要求和改动」里。 section 是这件现在真正的状态（展开时挪了组也按真状态给动作），rowText 是行里那句。「停下」点了就停、不弹确认，由上层发命令并记着「正在停」，收起再展开也还在。 |

### `client/ui/CenterFinished.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FinishedSection({…})` | 函数 | 37 | 已结束：默认收起；展开先露最近 20 件，「再看 20 件」按页取。新后端只发没结束的件、已结束的按页要；老后端整份都发，就在本地切页。审批记录自己从审批服务取：先列 20 张，「再看更早的」每次多 20 张；decided 只用来判断整组出不出。别处叫过来定位的那件已结束的（located）：整组自己展开，那件放在最上面。 |

### `client/ui/CenterRows.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RowKit` | 接口 | 6 | 各组共用的行工具：现在几点、哪件展开着、点开收起、展开后画什么、挪了组的那件标什么。 |
| `SectionHead({…})` | 函数 | 15 |  |
| `TaskRow({…})` | 函数 | 37 | 任务中心里的一件：点一下原地展开，再点收起；一次只开一件。 |
| `PlainRow({…})` | 函数 | 79 | 不在任务中心里的一行（审批、计划、决策、旧派活记录、在回话的对话）：点了去它那里。 |
| `Preview({…})` | 函数 | 107 | 先露 PREVIEW_COUNT 件，其余「还有 N 件」原地展开。 keep 是必须露出来的那一件的位置（展开着的、刚发的），没有给 -1。 |

### `client/ui/CenterRunning.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RunningSection({…})` | 函数 | 19 | 进行中：一个成员一组，组头是印章、名字和「在做 N」，知道名额时接「空 M」「已满」或卡着的原因。没活的成员收成组尾一行，额度用完、在休息、内存不够的分开写；进行中为 0 而排队有活时，用一行说破为什么没开动。 |

### `client/ui/CenterSections.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `WaitingSection({…})` | 函数 | 23 | 等你处理：审批、计划、决策、要本人出面的件；只收真要本人出面的。 |
| `StuckSection({…})` | 函数 | 144 | 卡住：主助手处理，不进等你处理；先露 5 件。 |
| `QueueSection({…})` | 函数 | 188 | 排队中：按派活顺序先露 5 件，每件写为什么还没开始。 |
| `ReviewSection({…})` | 函数 | 235 | 待验收：默认收起，主助手会验收。 |
| `ReportPanel({…})` | 函数 | 312 | 工作统计与导出：收在最底；没统计到的用量和费用不写。三份全文点了导出才向任务中心要：等回执时那个按钮写「正在准备…」点不了，拿不到在按钮下面写原因。 |
| `oldRunningText(task, now)` | 函数 | 375 | 旧派活记录里在做的一件：有步骤写第几步，没有写做了多久。 |

### `client/ui/CenterSwitches.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CenterSwitches({…})` | 函数 | 9 | 头部两个开关并排，各写一句管什么：「自动派给成员」只停新派；「全部暂停」停新派、在跑的也停。全部暂停和底栏那个是同一个开关，状态取自工作区，按下走派活命令，两处一起变。 |

### `client/ui/decision-command.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `submitDecision(payload, send)` | 函数 | 11 | task-board 自己的提交：只挑两个业务字段，op 写死，不接受调用方覆盖。 |
| `resolveTaskBoardDecision(payload, host)` | 函数 | 22 | 测试钩子由宿主在测试模式经插件接口递进；线上命令走本插件声明过的能力。 |

### `client/ui/decision-order.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DecisionOrderItem` | 类型 | 3 |  |
| `selectSessionDecisions(decisions, inSession)` | 函数 | 12 | 当前对话的时间线决策行：未定按提出先后逐张出，已定只取最近一条放最前。同刻按 resolvedSeq 定先后，不能用数组位置代替后定下的那条。 |

### `client/ui/DecisionCard.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `selectSessionDecisions` | 转出 | 18 | 从 ./decision-order |
| `DecisionOrderItem` | 转出 | 19 | 从 ./decision-order |
| `DecisionCard({…})` | 函数 | 48 | S27b 任务级决策门卡：选项三排 + 不预选；可撤项回车直出，不可撤项回车只聚焦按钮。 |
| `DecisionSlot()` | 函数 | 222 | 时间线末尾：当前对话挂着的决策门。未定逐张按提出先后出；已定只取该对话最近一条，放在未定之前。对话挂不上时只走右栏对话框，这里不按群兜底。 |

### `client/ui/delivery-actions.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FAILED` | 常量 | 16 |  |
| `COPIED_MS` | 常量 | 23 | 「已复制位置」停多久再换回「复制位置」。 |
| `DeliveryState` | 接口 | 26 | 交回文件那几个按钮眼下的样子。 |
| `EMPTY_DELIVERY` | 常量 | 36 | 刚展开时：没在等回执、没出错、没复制过。 |
| `DeliveryEvent` | 类型 | 39 | 点了、回执回来、复制成没成、「已复制位置」到点。 |
| `deliveryActions(state, event)` | 函数 | 53 | 收一件事，回新状态；不该理的（等回执时又点）原样返回同一个对象。 |

### `client/ui/handoff.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HandoffResult` | 类型 | 7 |  |
| `DeliveryFileAction` | 类型 | 16 |  |
| `handoffReplyOf(event, requestId)` | 函数 | 32 | 从 task-board/state 事件里认出某个 requestId 的回执；不是这一条返回 null。 |
| `exportResultOf(reply)` | 函数 | 40 | 后端回执换成界面用的结果：copied 后端给的是文件清单，界面只要个数。 |
| `exportHandoff(host, taskId)` | 函数 | 90 |  |
| `deliveryFile(host, taskId, relative, action)` | 函数 | 94 |  |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 15 | 任务中心：一张整页，左栏底和命令面板进，跨所有群列出要你处理的、卡住的、在做的、排队的和做完的。 |

### `client/ui/new-task.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NewTaskResult` | 类型 | 7 |  |
| `TITLE_MAX` | 常量 | 13 | 标题是任务列表里一行的字，太长折成几行看不清；再长的放进补充说明。 |
| `titleProblem(title)` | 函数 | 20 | 标题去掉首尾空白后为空就不能发：只打空格也算没写。 |
| `publishReplyOf(event, requestId)` | 函数 | 28 | 从 task-board/state 事件里认出这次发布的回执；不是这一条返回 null。 |
| `publishTask(host, title, goal)` | 函数 | 45 |  |

### `client/ui/NewTaskComposer.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NewTaskComposer({…})` | 函数 | 10 | 新任务：在任务中心顶上就地展开，不开弹窗。第一屏只有一句标题，补充说明可选；步骤、验收、写范围由主助手补全。标题里回车、补充里 Ctrl+回车发出，发出后收起、由上层露出刚发的那件； Esc 或「收起」只收起，写了一半的留着，下次展开还在。 |

### `client/ui/open-approval.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CENTER_APPROVAL_FOCUS` | 常量 | 14 | 任务中心整页接的焦点前缀：后面跟审批卡编号。 |
| `APPROVAL_GONE` | 常量 | 17 | 叫过来的那张卡在待批里找不到时，「等你处理」上方写的话。 |
| `OpenPlan` | 类型 | 24 |  |
| `openApprovalPlan(pending, approvalId)` | 函数 | 29 |  |
| `OpenDeps` | 接口 | 38 |  |
| `runOpenApproval(deps, pending, approvalId)` | 函数 | 47 | 口子的实现：有对话号的直接跳，别的开整页交给「等你处理」展开或写「已经处理过了」。 |

### `client/ui/open-task.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CENTER_TASK_FOCUS` | 常量 | 17 | 任务中心整页接的焦点前缀：后面跟任务编号；群聊状态条和这个口子共用。 |
| `taskFocusOf(taskId)` | 函数 | 19 |  |
| `TASK_GONE` | 常量 | 24 | 叫过来的那件按编号也找不到时，整页上写的话。 |
| `OpenTaskService` | 接口 | 26 |  |
| `TASK_BOARD_OPEN_TASK` | 常量 | 31 |  |
| `provideOpenTask(host)` | 函数 | 34 | 装上时提供口子；卸下时撤掉。 |

### `client/ui/OutputsSection.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `OUTPUTS_SHOWN` | 常量 | 8 | 右栏只列最近几份，全部的在任务中心各项任务的「详细要求和改动」里。 |
| `OutputRow` | 接口 | 10 |  |
| `outputRows(tasks)` | 函数 | 22 | 各件交上来的新生成文件，作废的不算；最近交的在前，同一件里照交付顺序。 |
| `outputsGroupShown(rows)` | 函数 | 40 | 这一组要不要露出来：一份生成文件都没有就整组不画，空着只占地方。 |
| `OutputsSection()` | 函数 | 49 | 右栏第三组「生成文件」：成员交付时写明的新生成文件，点一下用系统默认程序打开。主会话自己生成的文件现在没有结构化记录，先不列。规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。 |

### `client/ui/progress-changes.ts`

群聊状态条里哪些件刚变成「已交回」：时间线没停在底部时，只这一个节点出「有新内容」胶囊。跟上一次看到的比：上次在这段对话里见过、那时还不是已交回、这次是了，才算。切对话后第一次拿到的、刚出现就已交回的都不算，免得一打开对话就冒胶囊。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `StatusSnapshot` | 接口 | 12 |  |
| `snapshotOf(session, tasks)` | 函数 | 19 |  |
| `newlyDelivered(before, session, tasks)` | 函数 | 23 |  |

### `client/ui/session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TaskItem` | 接口 | 23 |  |
| `DecisionOptionItem` | 接口 | 44 |  |
| `DecisionItem` | 接口 | 54 |  |
| `UsageByGroupItem` | 接口 | 66 |  |
| `CenterTaskItem` | 接口 | 80 | 任务中心的一件任务：界面只读，改任务只有调度能做。 |
| `CenterDraftItem` | 接口 | 168 | 方案并行稿的一份原稿：谁出的、出没出成、原文。 |
| `CenterArtifactItem` | 接口 | 174 |  |
| `CenterEventItem` | 接口 | 181 |  |
| `CenterData` | 接口 | 189 |  |
| `TaskBoardData` | 接口 | 229 |  |
| `parseCenterTaskList(value)` | 函数 | 474 | 一串任务原样数据转成界面用的；翻已结束时回执里带的那一页也走这里。 |
| `parseTaskBoardState(value)` | 函数 | 529 |  |
| `TASK_BOARD_USAGE` | 常量 | 550 | 顶栏用量浮层经服务读同一份任务中心账，不 import 插件内部文件。 |
| `TASK_BOARD_OPEN_APPROVAL` | 常量 | 553 | 对外口子：叫任务中心定位某张审批卡；回 false 是任务中心整页开不了。 |
| `useTaskBoard()` | 函数 | 557 |  |
| `startTaskBoard(host)` | 函数 | 561 |  |

### `client/ui/TaskBoard.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useWaitingBadge()` | 函数 | 58 | 左栏底「任务中心」入口上的件数：等你处理那组有多少件。 |
| `TaskBoard()` | 函数 | 94 | 任务中心整页：工具条（概况、新任务、两个开关）下面，等你处理整宽置顶；再往下左列卡住、进行中（按成员成卡）、排队中，右列待验收、已结束、报告，窄了合成一列。展开着的那件换了组时原地标一句、收起后再挪，按钮不会在鼠标底下换成别的件。规格见记忆仓库 项目/风/调研/界面参考/任务中心页/任务中心页.md「规格草稿」。 |

### `client/ui/TaskProgress.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PROGRESS_PREVIEW` | 常量 | 38 | 一条对话里先露几条，其余「还有 N 件」原地展开。 |
| `sessionTasks(tasks, sessionId)` | 函数 | 41 | 本段对话交代的、要出条的件：已取消的不出，只当分组的上级本身不出。 |
| `shownTasks(previous, live, events)` | 函数 | 58 | 这一刻要出条的件：载荷里本段对话的件，加上先前出过、现在从载荷里消失但事件里报了通过的（已结束的件不在载荷里；通过的留到切走对话）。事件里报了取消或没报的不留。 |
| `ProgressText` | 接口 | 79 |  |
| `rowText(task, now, nameOf)` | 函数 | 90 | 一件一行的字：沿用任务中心的说法，不另造词。 |
| `groupText(title, tasks)` | 函数 | 144 | 组条那一行：「《上级标题》3 件：1 在做、1 已交回、1 排队中」。 |
| `ProgressItem` | 接口 | 153 |  |
| `progressItems(shown, all)` | 函数 | 165 | 按交代先后排成一条条：同一上级下有两件以上的合成组条（排在最早那件的位置），只剩一件的照单件出。组条标题用上级标题，上级不在载荷里时写「一组任务」。 |
| `focusTargetOf(taskId)` | 函数 | 197 | 点状态条发的焦点：任务中心接「task:」开头的，打开整页、展开那一件。 |
| `ProgressNews` | 接口 | 298 | 状态条里有件刚变成「已交回」时记一笔：对话插件的时间线读这份，没停在底部就出「有新内容」胶囊。 seq 每有一回交回加一，sessionId 是哪段对话；只经宿主的服务口子给出去，不碰时间线内部。 |
| `PROGRESS_NEWS` | 常量 | 303 |  |
| `TaskProgressSlot()` | 函数 | 328 | 挂在时间线末尾（跟「等你定」卡同槽，排在它前面）：先看进度，再看等你定。 |

### `client/ui/UndoToast.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Undo` | 接口 | 5 | 刚取消的那件：撤销时按编号重新打开，条上写标题。 |
| `UndoToast({…})` | 函数 | 11 | 取消后的撤销条：停在页底 10 秒，鼠标停着不走，进度条显示还剩多久；过了期去已结束里「重新打开」。 |

### `client/ui/watch-alert.ts`

看门狗预警：后台在在做的那件的领取记录上写 claim.watchAlert（命令久没输出、很久没动静这类），只预警、不改状态；处置由本人在任务详情里点「继续等」「只重问这一次」「停掉这条命令」「停下」。这里只管认字段、拼给人看的话、判这条该不该露出来；按钮和样子在 WatchAlertBar.tsx。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `WATCH_ALERT_REPEAT_MS` | 常量 | 8 | 后台给新预警的重复提醒间隔，和 plugins/task-board/center/constants.mjs 的 WATCH_ALERT_REPEAT_MS 一致。 |
| `TAIL_LINES` | 常量 | 11 | 展开里的最后几行输出最多留几行：再多就是刷屏，看全文去对话里。 |
| `WatchDecision` | 类型 | 14 | retry_request：中止卡住的那次模型请求原样重发，会话和已读的内容都留着。 |
| `WatchAlert` | 接口 | 16 |  |
| `parseWatchAlert(claim)` | 函数 | 42 | 从领取记录里认预警；没有、或者形状不对回 null。 |
| `watchAlertShown(alert)` | 函数 | 65 | 这条预警要不要露出来。后台新报的预警顺延 5 分钟；本人点了「继续等」，后台按默认顺延 10 分钟、预警留在原处。所以顺延比新报的长，就是本人说过继续等：收起来，等后台过了顺延再报一次才重新露出。 |
| `quietMinutes(alert, now)` | 函数 | 72 | 已经静了多久：后台量好的优先，没有按起始时刻现算；不到 1 分钟按 1 分钟说。 |
| `watchAlertHeadline(alert, now)` | 函数 | 85 | 条上第一句：说现象，不说「请上级定夺」这类给调度看的话。 |
| `WATCH_ALERT_HINT` | 常量 | 104 | 第二句：都一样，告诉人这不一定是坏了。 |
| `WATCH_RETRY_HINT` | 常量 | 107 | 「只重问这一次」旁那句：什么时候点、点了会怎样。 |
| `watchAlertRowText(alert, now)` | 函数 | 111 | 进行中那一行的小字：「3 分钟没动静」。 |
| `tailLines(output)` | 函数 | 117 | 展开里的最后几行输出：只留末尾 TAIL_LINES 行。 |

### `client/ui/WatchAlertBar.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `WatchPending` | 类型 | 12 | 正在发的处置；没在发为空串。 |
| `WatchAlertBar({…})` | 函数 | 26 | 任务详情里的看门狗预警条：一句现象、一句判断、收起的命令和最后几行输出，再给「继续等」「只重问这一次」「停掉这条命令」和挪进来的「停下」。一屏只有这一个「停下」。处置都能挽回，不弹确认；发出去前按钮写「正在…」并禁用，没成在条里写原因。 |

### `report.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `buildDailyDiary(center, date)` | 函数 | 61 |  |
| `buildReportStats(center, now)` | 函数 | 89 | 只要统计：状态广播按心跳发，三份全文另按 kind 现算，这里只留轻量的成员/类型统计。 |
| `createReportStatsCache()` | 函数 | 115 | 统计按库版本缓存：同一版本只算一次，版本一变或给不出版本（-1）就重算。心跳连发、看门狗空转时库没变，就不再每次把全部件过一遍。 |
| `buildTaskReports(center, now)` | 函数 | 133 |  |

### `server/auto-verify.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `bindVerifyExec(exec)` | 函数 | 11 | 入口在 apply 时调：把基座的受控执行器绑进来，中心服务按请求取用。 |
| `VERIFY_TIMEOUT_MS` | 常量 | 16 | 一条验收命令最多跑这么久：到点结束进程，按没验过算。 |
| `VERIFY_ALLOWED` | 常量 | 19 | 只读检查的白名单：按命令加前几个参数认，后面接的文件和参数由卡上写。 |
| `commandsIn(verify, allowed)` | 函数 | 109 | 从验收文本里抽能重跑的命令：反引号里的整段、以及行首（去掉列表符号和小标题后）就以白名单前缀开头的，按文中出现顺序排。抽不到返回空，调用方按不跑处理。 |
| `runVerify(task, options)` | 函数 | 249 | 在工作副本里重跑卡上的验收命令：只认白名单里的只读检查，一次一件，10 分钟到点停。没有工作副本、或从验收里抽不到能跑的命令，都返回不跑（pass 为 false，output 写原因），绝不在主仓跑。 options 只给测试和以后调时限用：timeoutMs 换时限，allowed 换白名单，exec 覆盖注入的执行器。 |

### `server/commit-check.mjs`

任务中心：核提交号的异步核对（经基座执行器跑 git）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `COMMIT_CHECK_TIMEOUT_MS` | 常量 | 10 | 用基座注入的执行器跑 git 的参数：exec.run('git', ['-C', dir, ...args], { timeoutMs: 5000 })。核提交号的几条命令都是很快的只读命令，5 秒到点算核不了。 |
| `runGitWith(exec)` | 函数 | 16 | 起进程能力由基座注入，本模块不直接引 child_process。 exec 为空、起不来、超时都返回 null，调用方按核不了放行，不当成提交号不存在。 |
| `decodeGitPath(raw)` | 函数 | 37 | git 在 core.quotepath 默认开着时，会把非 ASCII 文件名写成 "docs/\350\257\264..."。退回原因和 files 要给人看，按 C 风格转义还原成 UTF-8 原路径。 |
| `checkCommits(task, hashes, summary, runGit)` | 函数 | 86 | 交回核真：提交号得在任务仓库里真实存在，提交改的文件也得在这件的写范围里（12-06 t1180 交回贴了个不存在的 a3f9c21、目录也不存在，任务中心照收成待验收）。写范围判定和交回时同一套（center/scope.mjs 的 outOfScope），git 改由参数 runGit(dir, args) 异步跑。返回 { reason, verified, files }：reason 是退回原因，verified 表示确实核过，files 是提交改动文件及 A/M/D 状态。核不了时 reason 空、verified 假，照旧放行（仓库位置不是能读的工作副本时）。 |

### `server/handoff.mjs`

单件任务资料包：选一件任务，把任务卡、会话、交付清单、相关记忆和产物副本放进一个文件夹，交给下一个人接着做。这里只拼内容、按清单拷文件；文件读写和选文件夹由外壳注入，单测用假的。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `handoffFolderName(task)` | 函数 | 22 | 文件夹名：交接-任务编号-标题，Windows 不认的字符换成短横，太长的截掉。 |
| `taskCardMarkdown(task, now)` | 函数 | 36 | 任务卡：要做成什么、怎么做、怎么验、谁做的、交回了什么、验收怎么说。 |
| `deliveryMarkdown(task, files)` | 函数 | 79 | 交付清单：改了哪些、新产物有哪些、哪些拷进了这个包、哪些没拷成和为什么。 |
| `relatedMemoryMarkdown(related)` | 函数 | 98 | 相关记忆：按任务标题和要做成什么，去知识目录里找的几段原文，带出处；原文先打码，交出去不带密钥。 |
| `sessionMarkdown(run, title, now)` | 函数 | 120 | 会话：执行条插件给的这一路会话排成 Markdown，排版和群聊导出同一份；什么都没留下就是 null。 |
| `deliveryManifestOf(task)` | 函数 | 129 | 从任务的 submission.changedFiles 和 artifacts 拼出交付清单：每个文件带上相对路径和（能推出来时）绝对位置；工作目录取 workspace.path 或 repoPath。 |
| `handoffPlan(task, files, related, run, now)` | 函数 | 155 | 把四份说明、待拷清单和缺失项一次算好（不读写文件）。外壳拿到结果后再建目录、写文件、拷文件。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `usageSessionId(record)` | 函数 | 72 | 用量归群只认派活时登记的 sessionId；conversationId 只是兼容备用键。 |
| `publishInputOf(record)` | 函数 | 80 | 发布这件活时把派活方对话号交给中心：命令外层带了就用它，没带就沿用 input 里的。中心据此记 sourceConversationId，再随状态载荷发给界面。 |
| `default(ctx, resources)` | 函数 | 264 |  |

### `state-payload.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ACTIVE_EVENT_LIMIT` | 常量 | 8 | 状态里只带最近多少条事件：响应的主要开销在事件表，心跳这类高频动作不把它撑大。 |
| `FINISHED_PAGE_SIZE` | 常量 | 10 | 已结束件一页多少条。 |
| `activeTasksOf(view)` | 函数 | 13 | 从整份视图里挑未结束的件。 |
| `finishedPageOf(view, page, pageSize)` | 函数 | 18 | 从整份视图里挑已结束的件，按结束时刻新的在前排好再按页切。返回 { page, pageSize, total, tasks }。 |
| `buildCenterState(view, extra)` | 函数 | 33 | 组装随 task-board/state 发出去的中心部分：tasks 只带未结束的件、events 只留最近一批。 |

### `state.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TASK_BOARD_HANDOFF_EVENT` | 常量 | 4 |  |
| `createTaskBoardState()` | 函数 | 34 |  |
| `viewState(state)` | 函数 | 89 |  |
| `queueTask(state, payload)` | 函数 | 100 |  |
| `validateDecision(payload)` | 函数 | 133 | 决策门选项缺「改哪些文件 / 多久 / 能不能撤」任一项都不给出可提交状态。 |
| `createDecision(state, payload)` | 函数 | 176 |  |
| `resolveDecision(state, payload)` | 函数 | 207 |  |
| `acceptTask(state, payload)` | 函数 | 235 | 接手：任务从排队进入执行中，记下谁在做、做到第几步。 |
| `finishTask(state, payload)` | 函数 | 257 | 收工：任务从执行中进入已完成；带失败原因时落到「没做成」。 |
| `loadStaticContext(state, payload)` | 函数 | 283 |  |
| `loadDynamicContext(state, payload)` | 函数 | 299 |  |
| `buildRecap(state, payload)` | 函数 | 310 |  |
| `recordUsageForGroup(state, payload)` | 函数 | 343 |  |
