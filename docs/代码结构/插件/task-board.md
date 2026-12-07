# task-board

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/task-board`（包名 `@feng/task-board`）

任务中心整页（左栏底「任务中心」或命令面板「打开任务中心」进）：所有任务在一处看，要你处理的、卡住的、谁在做、排队的、做完的都实时。

为什么这么做、怎么用：[README](../../../plugins/task-board/README.md)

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
| `STATUS、STATUS_LABELS、STATUS_ALIASES、statusKeyOf、LEASE_MS、SELF_LEASE_MS、HUNG_AFTER_MS、HUNG_RELEASE_MS、REAL_ACTIVITY_LOST_MS、SESSION_IDLE_STUCK_MS、VIDEO_SESSION_IDLE_STUCK_MS、MAX_CLAIM_MS、DEFAULT_DOING_TIMEOUT_MS、EXIT_TAIL_LIMIT、MAX_REJECTS、MAX_SESSION_FAILURES、SCHEDULER_AWAY_MS、TITLE_MAX、REVIEW_NUDGE_MS、AUTO_ACCEPT_SAMPLE` | 转出 | 从 ./center/constants.mjs |
| `normalizeScopePath、scopesOverlap、outOfScope` | 转出 | 从 ./center/scope.mjs |
| `createCenter、snapshotOf` | 转出 | 从 ./center/core.mjs |
| `publish、propose、approveProposal、edit、cancel、touchScheduler` | 转出 | 从 ./center/publish.mjs |
| `blockedDetail、blockedReason、followUpOf` | 转出 | 从 ./center/blocking.mjs |
| `claim、startBySelf、current、requeue、release、renew、heartbeat、attachWorktree` | 转出 | 从 ./center/claim.mjs |
| `machineEligible、submit` | 转出 | 从 ./center/submit.mjs |
| `stuck、accept、reject、mergeDone、reassign、reopen、sessionFailed、processExited、recordUsage、settleFrom` | 转出 | 从 ./center/settle.mjs |
| `sweep、nextWatchDeadline、setPaused、isFinishedTask、viewCenter、taskCard` | 转出 | 从 ./center/sweep.mjs |
| `COMMANDER_IDLE_MS` | 常量 | 在岗指挥多久没动静，别人就能接班：调度工具调用顺带刷新这个时间；5 分钟。 |
| `MERGE_RETRY_WAIT_MS` | 常量 | 改动没并回去时自动再并的间隔：一次比一次等得久，免得一直撞同一个冲突把派活占死。 |
| `MAX_MERGE_ATTEMPTS` | 常量 | 自动再并的次数上限；用完就停在「已完成、改动没并回去」，等人工出口。 |
| `NEEDS_USER_TYPE` | 常量 | 要本人出面的件：任务类型写「等本人」，老数据按标题前缀认；判据和右栏 center-view.ts 的 needsUser 同一套。 |
| `NEEDS_USER_PREFIX` | 常量 |  |
| `fail(error, extra)` | 函数 |  |
| `done(task, events, changed)` | 函数 |  |
| `event(taskId, actor, kind, text, now)` | 函数 |  |
| `checkRole(center, actor, allowed)` | 函数 | 只有调度能改任务；派活程序替辅助蜂群领、续、交、报失败。角色由 MCP 按会话定：任务中心派出去的会话只拿辅助蜂群工具，调度身份是群里的主脑，谁当主脑在建群时选。 |
| `commanderTake(center, actor, input, now)` | 函数 | 登记当指挥：空岗、或原指挥 5 分钟没动静才接得住；force:true 可强行接管。 who 是在岗者的名字，空的按调用方身份顶上；接岗时 since 和最后一次动静都从现在算。 |
| `commanderRelease(center, actor, input, now)` | 函数 | 交出指挥岗：没人在岗是空操作；给了 who 就只认这个人交，免得别人替你放。 |
| `commanderBeat(center, actor, input, now)` | 函数 | 在岗者调调度工具时顺带刷新动静：who 对得上当前在岗的人才刷；没给 who 就刷当前在岗的。不当指挥的人调工具不替别人续命，5 分钟后照样能被接班。 |
| `mergeAttemptsOf(task)` | 函数 | 并回失败过几次：老存档没这项按 0 算。 |
| `claimedBy(center, actor, input)` | 函数 | 找到正在做的那件。辅助蜂群不写编号时按它的会话找：一个会话手上只有一件。辅助蜂群只能动自己这个会话领的那件。 |
| `closeSegment(task, now)` | 函数 |  |
| `lostClaimOf(claim)` | 函数 | 标失联时留下原领取人和是否自做：claim 清掉后验收还认得出是谁做的。 |
| `markRealActivity(claim, now)` | 函数 | 记一次真动静。验收、放回、接着派这几个动作写完就把领取记录清掉了，写不上也留不下：那件已经不在做，下次领的人从自己领的那一刻重新算。 |
| `prepareWorkspace(center, actor, input, now)` | 函数 | 管道操作：登记改码件的工作副本位置，幂等。副本本身由派活在插件层建好后带进来。只读件、没仓库、没写范围的件不建副本，也不改任务；派活程序起的（dispatcher）和命令行自领的（scheduler）件都能调。已经登记过就返回原路径，不重复建、不覆盖上一任留下的位置。 |

### `center/blocking.mjs`

排队卡在哪、依赖做完没有、验收后接哪件：这些判定和解锁的判据都在这，从 center.mjs 拆出来的。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `settled(center, task)` | 函数 | 这件算不算彻底做完：通过了，改动也并回去了（没有工作副本的不用并）；上级要下级都做完。排在它后面的要等到这一步，免得从还没并进改动的旧代码上接着做。 |
| `unmetDependencies(center, task)` | 函数 | 只查依赖有没有做完：给 startBySelf 和 accept(selfHeld) 用。不套 blockedReason——暂停、进行中、有下级、写范围被占都挡不住主会话自己做的活，但前面的依赖确实没做完（或作废了）就是没做完，自接也得等。 |
| `blockedDetail(center, task, memberId, viewIndex)` | 函数 | 排队为什么还没开始，按种类给：kind 和 blockedReason 的拦截顺序一致， refs 是卡住它的那几件（依赖没做完的、作废的依赖、占着文件的那件）。不看 paused：暂停是整个任务中心的状态，不是某一件自己的原因，右栏另说。 viewIndex 是 viewCenter 一次建好的上级索引；别处单件调用不传，照旧现扫全表。 |
| `blockedReason(center, task, memberId, viewIndex)` | 函数 | 依赖都做完了、写范围没被占、没暂停、点名点的是它，才轮得到它领。 viewIndex 同 blockedDetail：viewCenter 传建好的索引，别处不传就现扫。 |
| `blockedReasonOf(center, task, memberId, viewIndex, manual)` | 函数 | blockedReason 的本体：manual 是点名领（用户或主助手按编号点名要它做，见 claim 的 manual）。等本人的件只留在右栏「等你处理」：自动派件的选件、列候选、成员自己领都挡，点名领的照样能领。 |
| `sortedOpen(center)` | 函数 |  |
| `followUpOf(center, taskId, memberId)` | 函数 | 刚验收完的这件之后，哪件接着在同一个会话里做：排在它后面（依赖它）、轮得到这个成员、调度没要新会话。「接着」（continue）一律接；「看情况」（auto）要同一个仓库、都只读或写同一批文件，上下文缓存才用得上。 |

### `center/claim.mjs`

认领、租约、心跳、放回和失联：谁领走这件、租多久、报平安、放回队里、失联后还能不能补交。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `claim(center, actor, input, now)` | 函数 | 领一件：派活程序替成员领。同一个会话手上有活就不能再领。入参带 manual:true 的是点名派（用户或主助手按编号点名要它做），暂停只挡自动派，不挡这一种。 |
| `startBySelf(center, actor, input, now)` | 函数 | 主会话（Claude、Antigravity 这类直接和用户对话的）自己接下一件：标成「进行中」并写明是谁，别的成员就领不到它，也领不到写范围撞上的活；再调一次就是报一声进展、续上。用户 2026-12-02：「以后所有AI做任务都要跟着任务中心来，并且要有及时跟进每个任务的状态，免得不同AI执行的时候产生冲突或造成误导。」暂停只挡成员自动领，不挡主会话自己做。做完用 accept 带 note 打勾，做不下去用 reassign 放回队里。 |
| `current(center, actor, input)` | 函数 | 辅助蜂群再看一遍手上这件的任务卡：上下文压缩过、记不清要改哪里时用。不改任何东西。 |
| `requeue(center, actor, input, now)` | 函数 | 派活把进行中的放回队里，不算谁失败：会话不在了（应用重启过、会话被关）、接着做没接上。退回次数照留，下一个领到的人从任务卡里看得到上次没过的原因。 |
| `release(center, actor, input, now)` | 函数 | 接着派：清掉「停下」留在件上的停住记号，重新照常排队等派。只给界面用户：停下是用户在右栏点的，放行也由用户点；调度和派活不从这里放行。 |
| `renew(center, actor, input, now)` | 函数 |  |
| `heartbeat(center, actor, input, now)` | 函数 | 报平安：会话里的计时器每 30 秒叫一次，顺手续租；doing / doingSince / doingTimeoutMs 把「活着但没进展」和「卡死」分开，pid 给派活核进程还在不在。之前标的疑似卡死在这里清掉，下一段还能再标。只刷心跳和租期，不刷真动静（lastRealAt）：一直报平安也救不了没有真进展的件；只有会话明说 activity（工具跑完这种真干过活的时刻）才刷，doing 报空就把长命令的窗口当场收掉。 |
| `attachWorktree(center, actor, input, now)` | 函数 | 补上工作副本的位置：领的时候还没建好，建好后由派活程序填。验收后领取记录清掉，位置还留在 workspace 里，合并时靠它找到副本；接着上一件做的没有自己的副本，baseCommit 记这一件从哪个提交开始，收改动只算这之后的。 |

### `center/constants.mjs`

任务中心的状态与时限常量：状态键、界面叫法、方案叫法，以及领活、心跳、失联、催验、自动通过这些判定的时限。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `STATUS` | 常量 | 状态：排队中、进行中、待验收、已完成、卡住、待重排、失联、已取消。 |
| `STATUS_LABELS` | 常量 |  |
| `STATUS_ALIASES` | 常量 | 方案里给这几个状态起了另一种叫法：和界面叫法（STATUS_LABELS）一样认，筛任务、查任务都从这里取，别处不另记一份，免得两边叫法走岔。 |
| `statusKeyOf(raw)` | 函数 | 英文键、界面叫法、方案叫法都认成英文状态键；认不出的原样回，调用方自己看得出筛不到。 |
| `LEASE_MS` | 常量 | 领到以后多久没续就算无响应：续租由辅助蜂群的任何一次调用、或派活看到会话还在跑时自动做。 |
| `SELF_LEASE_MS` | 常量 | 主会话自己接的活多久没报进展算无响应：它一轮常做一两个小时，比成员宽；到点没报，界面上看得出没人在管了。 |
| `HUNG_AFTER_MS` | 常量 | 会话每 30 秒报一声平安；连着 3 次没报（90 秒）标疑似卡死，文件先不放开，等派活收进程。 |
| `HUNG_RELEASE_MS` | 常量 | 报过平安的会话也可能是死了：连着 5 分钟一声没报就标无响应、放开文件，别让任务永远挂在进行中。 |
| `REAL_ACTIVITY_LOST_MS` | 常量 | 报平安只说明进程还在，不等于在干活：领活、报进展、交回这些真动静 5 分钟没有，照样判失联、放开文件。 |
| `SESSION_IDLE_STUCK_MS` | 常量 | 成员会话 3 分钟没有模型请求、思考或输出事件就判卡住；生成视频这类自带长耗时的模型放到 5 分钟。 |
| `VIDEO_SESSION_IDLE_STUCK_MS` | 常量 |  |
| `MAX_CLAIM_MS` | 常量 | 一件活从领走到现在挂了这么久（12 小时）还没交，准是会话死了没人收拾：照样标无响应、放开文件。 |
| `DEFAULT_DOING_TIMEOUT_MS` | 常量 | 报平安时没给这一步自带的超时就按 10 分钟算；长命令跑自己的超时。 |
| `EXIT_TAIL_LIMIT` | 常量 | 会话进程退出时，会话记录最后几行最多留这么多字。 |
| `MAX_REJECTS` | 常量 | 验收不过几次就不再退回原人，等调度换人或拆细（用户 2026-11-28 定的特殊情况表：两次）。 |
| `MAX_SESSION_FAILURES` | 常量 | 会话起不来、没登录、额度用完、中途崩这类失败，换人换模型重试几次后等调度重排。 |
| `SCHEDULER_AWAY_MS` | 常量 | 调度（群里的主脑）多久没动静就在界面上标「主脑不在」：进行中的照做，待验收的排着等它回来验。 |
| `TITLE_MAX` | 常量 | 标题是任务列表里一行的字，太长折成几行看不清；和界面 new-task.ts 同一个上限。 |
| `REVIEW_NUDGE_MS` | 常量 | 待验收太久没人验，发一次催验事件；不自动放开写范围，改动还在里面。 |
| `AUTO_ACCEPT_SAMPLE` | 常量 | 机器能核的件自动通过时每五件抽一件留给主会话：核得了的也不能全信机器，留一份人工看。 |

### `center/core.mjs`

任务中心的构造与快照：从存档建中心、存盘用的整份快照，连带老存档兜底和视图基础辅助函数。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SESSION_POLICIES` | 常量 |  |
| `isRecord(value)` | 函数 |  |
| `str(value)` | 函数 |  |
| `strings(value)` | 函数 |  |
| `clone(value)` | 函数 |  |
| `seqOfId(id)` | 函数 | 编号里的序号（t12 → 12）；不是这种写法的算 0。 |
| `normalizeProgress(value)` | 函数 | 存档里的「做到哪」：老任务没有这个字段，读成 null。 |
| `normalizeProposal(value)` | 函数 | 存档里的「成员递的方案」标记：老任务没有，读成 null；有就留 by／at。 |
| `normalizeCommander(value)` | 函数 | 存档里的在岗记录：老存档没有、或字段不对就当空岗；since 丢了按 lastBeatAt 顶上。 |
| `normalizeTask(task)` | 函数 | 老存档缺字段兜底：可选/新增的字段补默认值，缺了不崩、还照常能看能派。 |
| `createCenter(snapshot)` | 函数 | 从存档建任务中心。reservedIds：存档里读不出来的那几件的编号，新任务不许再用，免得盖掉它们。序号取存的序号和已有编号里最大的那个，存的序号丢了也不会撞号。 |
| `snapshotOf(center)` | 函数 | 存盘用的整份快照：任务、序号、暂停、调度最后一次露面。 |
| `childrenOf(center, id)` | 函数 |  |
| `isLeaf(center, task)` | 函数 |  |
| `indexForView(center)` | 函数 | 视图要用的两样东西一遍建好：按上级分好的下级（先后和存档里一致）和各状态的件数。每件都现扫全表的话，件数一多就是平方开销——10 秒一次的刷新会越跑越慢。 |
| `leafIn(center, task, viewIndex)` | 函数 | 这件是不是叶子：带了视图索引就用索引，别处单件调用照旧现扫全表。 |

### `center/graph.mjs`

依赖图判定：新依赖成不成环、顺着依赖能不能走到另一件，构造、发布、阻塞几处共用。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `makesCycle(center, taskId, dependsOn)` | 函数 | 依赖成不成环：从新依赖出发顺着依赖往下走，走回自己就是环。 |
| `dependsReaches(center, fromId, targetId)` | 函数 | 顺着 dependsOn 从 fromId 走，能不能到 targetId：直接依赖或隔几层都算。 |

### `center/publish.mjs`

发布、提案、改卡、取消和它们的校验：谁能发、卡上不许写什么、依赖和写范围有没有撞。从 center.mjs 拆出来的；报错、事件、改状态这些共用小件仍从那边拿。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FINAL` | 常量 |  |
| `HOLDING` | 常量 | 占着写范围的状态：进行中和待验收的都占着，验收过了或退回放开前别人不能改同一批文件。 |
| `publish(center, actor, input, now)` | 函数 |  |
| `propose(center, actor, input, now)` | 函数 | 成员（和主脑）递方案：登记成任务但挂着 proposal，主脑 approveProposal 点头前领不了。 |
| `approveProposal(center, actor, input, now)` | 函数 |  |
| `edit(center, actor, input, now)` | 函数 |  |
| `cancel(center, actor, input, now)` | 函数 |  |
| `touchScheduler(center, actor, now)` | 函数 | 主脑露面：只有调度角色算。只查不写的动作（列板、翻已结束的页、按编号查）也走这里，界面才不误标「主脑不在」。 |

### `center/scope.mjs`

写范围判定：路径归一、两份写范围判撞、改动文件判出范围，以及共享目录这类写范围校验。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `normalizeScopePath(path)` | 函数 | 路径统一成正斜杠、去掉开头的 ./ 和结尾的 /、Windows 上不分大小写；空串表示整个仓库。 |
| `sharedScopeHit(writeScope, repoPath)` | 函数 | 把写范围条目归成仓库相对路径并查是不是整段共享目录，是就返回那条原文。 |
| `within(path, scope)` | 函数 | 一条路径在不在一条写范围里：范围是空串或 * 表示整个仓库。 |
| `scopesOverlap(a, b)` | 函数 | 两份写范围有没有交集：同一个仓库里，一方是另一方本身或上级目录就算撞。 |
| `outOfScope(task, changedFiles)` | 函数 | 改了的文件里，哪些不在写范围内。 |

### `center/settle.mjs`

任务中心的收尾：验收、退回、并回改动、重派、重开、报卡住与会话失败。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `stuck(center, actor, input, now)` | 函数 |  |
| `settleFrom(center, parent, actor, now)` | 函数 | 上级任务的下级都通过了，上级跟着通过；标了「还有下一轮」的停住，也不再往上冒。 |
| `accept(center, actor, input, now)` | 函数 |  |
| `reject(center, actor, input, now)` | 函数 | 验收不过：退回原人原会话改，附没过的检查输出；退回满两次就等调度换人或拆细。 |
| `mergeDone(center, actor, input, now)` | 函数 | 并回去的结果，由派活记：并成了排在后面的才开工；没并成留在已完成里、标「改动没并回去」，冲突在工作副本里解决后，主脑再验收一次就再并一次。 |
| `reassign(center, actor, input, now)` | 函数 | 遇到问题、待重新安排、无响应的放回队里；调度可以点名换给谁，界面用户只放回队里。换人从头算退回次数，点名的人在这件上的失败记录清掉。 |
| `reopen(center, actor, input, now)` | 函数 | 重新打开：界面右栏把取消的件放回排队中，残留一次清干净（Z9）。 reassign 处理取消件的老路留着当别名，也转到这里。 |
| `sessionFailed(center, actor, input, now)` | 函数 | 会话出了毛病（起不来、没登录、额度用完、中途崩）：放开这件、记下谁在哪个模型上失败，派活下回换人换模型；失败满三次等调度重排。没登录、额度用完这两种同一个人再派也没用，记成不再派给他。 |
| `processExited(center, actor, input, now)` | 函数 | 会话进程退出：起进程的派活程序（或调度）知道了就当场记。还在做的标失联、放开文件；已经交了的不动。会话记录最后几行截到 600 字，跟着事件一起留档。 |
| `recordUsage(center, actor, input, now)` | 函数 | 成员上报的用量按会话记到任务上；没上报的字段保持未上报，不当成 0。 |

### `center/submit.mjs`

交回和机器校验：核交回里写的提交号、收交付产物和差异、判能不能机器自动通过、转待验收。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `commitsIn(texts)` | 函数 | 从几段文字里挑出提交号，重复的只留一个（大小写算同一个）；验收失联件时也用这一套认 note。 |
| `machineEligible(task, submission, check)` | 函数 | 交回能不能机器自动通过（纯判定，先不接入）：核真确实核过且通过、写范围和提交改动文件都不碰 apps/ui/ 和记忆仓库、提交里没有删除的文件，才返回 ok。记忆仓库路径从 task.memoryRepoPath 注入，不写死在这。 |
| `submit(center, actor, input, now)` | 函数 | 交：按旧版本交的、改了写范围以外文件的都当场退回，原人原会话接着改。退回时 ok 为 false、returned 为 true，error 里是给辅助蜂群看的退回原因。已经被看门狗判失联的件：同一个会话、同一个代际号的补交照样收，转待验收（lateDeliveryOf）。 |

### `center/sweep.mjs`

任务中心的清扫、看门狗唤醒、暂停、视图和任务卡：从 center.mjs 拆出，原样再导出，行为不变。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `sweep(center, now)` | 函数 | 报了平安的会话按心跳判：90 秒没报标疑似卡死（文件先不放）；心跳断了很久（HUNG_RELEASE_MS）、租约到期没人续、或者 5 分钟没有真动静（只报平安不算）都标无响应、放开文件，报过平安也会死；正在做的那一步超过它自己声明的时限（默认 10 分钟）时先看心跳：心跳还在 REAL_ACTIVITY_LOST_MS 内就把这一步的窗口和租期往后续（成员还在跑，不判失联）；心跳也断了才算会话死了，当场判失联；这一段挂了太久（MAX_CLAIM_MS）同样收；没报过平安的（主脑自己接的、还没升级的会话）照旧按续租判，到点标失联、放开文件。 |
| `nextWatchDeadline(center, now)` | 函数 | 下一次该唤醒看门狗的时刻：没有要等的活返回 null，有就取最早的那个到期时刻。和 sweep 判的是同一套点，到点唤醒就一定有事可做，空闲时一个定时器都不留：真动静 5 分钟没续、正在做的那一步超时、租约到期、待验收该催、改动该再并。传状态机（tasks 是 Map）或 viewCenter 的整份（tasks 是数组）都认，服务端不必拿到内部 Map。 |
| `setPaused(center, actor, paused, now)` | 函数 |  |
| `isFinishedTask(task)` | 函数 | 一件活算不算已结束：作废的算；验收通过但改动还没并回去（正在并、没并成）的，界面还要看，算没结束。和界面 TaskCenter 的 isFinished 同一套判断，状态只带未结束件时两端才对得上。 |
| `viewCenter(center, now)` | 函数 | 给界面和 MCP 看的整份：每件带上下级、能不能领、为什么领不了、续租还剩多久。 |
| `taskCard(task)` | 函数 | 给辅助蜂群的任务卡：最小那层写清改哪、每一步、怎么验、什么情况停下交回。 |

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `mount()` | 函数 | iframe 入口留空：任务中心和决策卡是进程内界面插件，在 client/ui/。 |

### `client/ui/capacity.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemberCapacity` | 接口 | 派活给的一位成员的名额：上限、在跑几件、空着的原因；没装派活插件时整份为空。 |
| `parseCapacity(value)` | 函数 |  |
| `idleParts(capacity, now)` | 函数 | 空着的原因和额度几点重置分开给：组尾要把名字夹在两截中间；不是额度用完、或没带重置时刻的 reset 为空串。 |
| `idleReason(capacity, now)` | 函数 | 空着的成员为什么空：额度用完、在休息、内存不够；没原因为空串，算真空着。额度用完且知道几点重置时接上：「额度用完 · 2 小时 13 分后重置」。 |
| `heldText(reason, reset, names)` | 函数 | 组尾的一截：「额度用完：Antigravity · 12 月 11 日 17:31 重置」，没有重置时刻就只到名字。 |
| `laneRoom(capacity, doing, now)` | 函数 | 组头「在做 N」后面接的一截：占满写「已满」，额度、休息、内存卡着写原因，知道上限写「空 M」，不知道上限不接。 |
| `laneRoomSpoken(capacity, doing, now)` | 函数 | 读屏念的那截：组头的「空 2」念成「还能接 2 件」，别的照组头。 |
| `blockedText(capacity, nameOf, now)` | 函数 | 进行中为 0 而排队有活时，按成员说破卡在哪：「Antigravity 额度用完、风在休息」；都没原因为空串。内存是整台电脑的事，不按成员一个个写，合成一句放在最前：「电脑内存不够，暂缓开新任务；Antigravity 额度用完」。 |

### `client/ui/center-actions.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CenterActionResult` | 类型 |  |
| `centerReplyOf(event, requestId)` | 函数 | 从 task-board/state 事件里认出这一条命令的回执；不是这一条回 null。 |
| `cancelTask(host, taskId)` | 函数 |  |
| `requeueTask(host, taskId)` | 函数 | 卡住的放回排队，不换人。 |
| `reopenTask(host, taskId)` | 函数 | 取消的重新打开，回到排队中。 |
| `releaseTask(host, taskId)` | 函数 | 点过停下、停在队里的接着做：清掉停住，照常排队等派。 |
| `setAutoDispatch(host, on)` | 函数 | 「自动派给成员」开关：on 为 true 打开（resume），false 关掉（pause）。带 requestId 等回执：后端拒了（不是没连上）也要把原因带回来，不能当成办成了。 |
| `stopTask(host, taskId, sessionId)` | 函数 | 在跑的停下：派活停掉这件的会话、放回排队，做了一半的改动留在原处。派活命令不带回执：这里只管发没发出去，停没停成看任务中心状态，派活另发一条通知说清。 |
| `FinishedPage` | 类型 |  |
| `fetchFinishedPage(host, page)` | 函数 | 已结束的第几页（从 1 数），新的在前。 |

### `client/ui/center-view.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PREVIEW_COUNT` | 常量 | 卡住、排队中先露几件，其余「还有 N 件」原地展开：两组同一个折叠阈值。 |
| `FINISHED_PAGE` | 常量 | 已结束一次取多少件。 |
| `UNDO_MS` | 常量 | 取消后能撤销多久：设计手册 08a 1.2 给 5–10 秒，长时间看屏有压力的人取长的那头。 |
| `STOPPED_TEXT` | 常量 | 停下后回到排队的那件，行里这么写；再被领走就换回平常的排队原因。 |
| `STOP_WAIT_MS` | 常量 | 点了「停下」等多久还没回到排队，就不再显示「正在停下」，按钮放开能再点。 |
| `SectionKey` | 类型 |  |
| `isFinishedTask(task)` | 函数 | 一件活算不算已结束：取消的算；验收通过但改动还在合或没合成的，界面还要看，算没结束。 |
| `needsUser(task)` | 函数 | 要本人出面的件：任务类型写「等本人」，老数据按标题前缀认。 |
| `displayTitle(task)` | 函数 | 列表里的标题：「等本人：」已经由所在的组说了，不再重复。 |
| `sectionOf(task)` | 函数 | 一件活归哪一组。只当分组的上级不单列。 |
| `spanText(ms)` | 函数 | 一段时长的说法：不到 1 分钟回空串，由调用方说「刚开始」这类话。 |
| `DispatchStall` | 接口 | 派活程序连着几轮派不出件时报的停摆：几点起、卡在哪。派得动了、老版本没带这项时为空。 |
| `stallText(stall, now)` | 函数 | 停摆那句：「没成员能接 · 停了 12 分钟」；不到 1 分钟只写原因，没停摆回空串。 |
| `padLatin(name, side)` | 函数 | 西文名字挨着汉字时空一格（「指定给 Marvis」「Claude 没能做完」），中文名字原样； side 说名字哪一边挨着汉字，挨着标点的那边不空。 |
| `doerName(memberId, labelOf)` | 函数 | 执行人：名单里有的写名字；主助手自己接的写主助手；领的时候报了名字的照写；真查不到写未知成员。 |
| `doerOf(task)` | 函数 | 这件现在在谁手里（在做的看领的人，别的看最后一个经手的）。 |
| `MetaLine` | 接口 |  |
| `runningMeta(task, now)` | 函数 | 进行中那一行：「做了 12 分钟 · 最新一句进展」。联系不上、很久没动静时整行换成警示（「5 分钟联系不上」「10 分钟没动静」）：272px 窄栏里警示放在后面会被省略号截掉。 |
| `stuckReason(task, name)` | 函数 | 卡在哪：合不进去、长时间没回音、没做成、成员自己报的原因。合不进去的原始报错多是 git 冲突原文，不放进行里，收在「详细要求和改动」。 |
| `stuckMeta(task, now, name)` | 函数 | 卡住那一行：卡了多久 · 卡在哪。 |
| `QueueContext` | 接口 |  |
| `queueReason(task, context)` | 函数 | 排队的为什么还没开始：按后端给的种类配短句；老后端没给种类时用它拼好的那句。 |
| `finishedOrder(a, b)` | 函数 | 已结束的件按结束时刻新的在前。 |
| `appendFinishedPage(shown, page)` | 函数 | 「再看 20 件」取回的一页接到已显示的后面：取之前刚有一件做完，整串往后挪一格，新一页第一件就是上一页最后一件，同一件只留一份（不然列表 key 重复）。 |
| `movedLabel(task, to, stopped)` | 函数 | 展开着的那件换了组时，原地标一句它现在怎样了，收起后再挪过去；stopped 是在这里点了「停下」的。 |
| `StopMark` | 接口 | 点「停下」时记下的：停的是哪个会话、那次领取几点开工（认出还是不是那一次）、几点点的。 |
| `stopStateOf(task, mark, now)` | 函数 | 点过「停下」的件现在算什么：排队的只认后端记的停住（held），点「接着做」清掉后就不算停下，本机记号还在也一样；还是那一次领取、没等太久是「正在停」；换了人领、做完、取消、等太久都回空串，调用方把记号丢掉，免得以后别的原因回到排队时又标成停下。 |
| `SummaryCounts` | 接口 | 页头那句概况要的几个数。 |
| `summaryText(counts)` | 函数 | 页头概况：「等你处理 N · 在做 N · 排队 N · 待验收 N」，为零的那截不写；全为零写「没有在办的事」。 |

### `client/ui/CenterDelivery.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `Delivery({…})` | 函数 | 交回的内容：程序核过的改动、新生成的文件、几份初稿；右栏太窄，初稿要并排比就开宽弹窗。 |
| `HandoffExport({…})` | 函数 | 单件任务资料包：任务卡、对话、交付清单、相关记忆和产物副本放进选的文件夹，导完打开它。 |

### `client/ui/CenterDetail.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CenterDetail({…})` | 函数 | 点开一件：先说现在怎样了，再给能做的事，再一句目标；步骤、文件、改动收在「详细要求和改动」里。 section 是这件现在真正的状态（展开时挪了组也按真状态给动作），rowText 是行里那句。「停下」点了就停、不弹确认，由上层发命令并记着「正在停」，收起再展开也还在。 |

### `client/ui/CenterFinished.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FinishedSection({…})` | 函数 | 已结束：默认收起；展开先露最近 20 件，「再看 20 件」按页取。新后端只发没结束的件、已结束的按页要；老后端整份都发，就在本地切页。 |

### `client/ui/CenterRows.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RowKit` | 接口 | 各组共用的行工具：现在几点、哪件展开着、点开收起、展开后画什么、挪了组的那件标什么。 |
| `SectionHead({…})` | 函数 |  |
| `TaskRow({…})` | 函数 | 任务中心里的一件：点一下原地展开，再点收起；一次只开一件。 |
| `PlainRow({…})` | 函数 | 不在任务中心里的一行（审批、计划、决策、旧派活记录、在回话的对话）：点了去它那里。 |
| `Preview({…})` | 函数 | 先露 PREVIEW_COUNT 件，其余「还有 N 件」原地展开。 keep 是必须露出来的那一件的位置（展开着的、刚发的），没有给 -1。 |

### `client/ui/CenterRunning.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RunningSection({…})` | 函数 | 进行中：一个成员一组，组头是印章、名字和「在做 N」，知道名额时接「空 M」「已满」或卡着的原因。没活的成员收成组尾一行，额度用完、在休息、内存不够的分开写；进行中为 0 而排队有活时，用一行说破为什么没开动。 |

### `client/ui/CenterSections.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `WaitingSection({…})` | 函数 | 等你处理：审批、计划、决策、要本人出面的件；只收真要本人出面的。 |
| `StuckSection({…})` | 函数 | 卡住：主助手处理，不进等你处理；先露 5 件。 |
| `QueueSection({…})` | 函数 | 排队中：按派活顺序先露 5 件，每件写为什么还没开始。 |
| `ReviewSection({…})` | 函数 | 待验收：默认收起，主助手会验收。 |
| `ReportPanel({…})` | 函数 | 工作统计与导出：收在最底；没统计到的用量和费用不写。 |
| `oldRunningText(task, now)` | 函数 | 旧派活记录里在做的一件：有步骤写第几步，没有写做了多久。 |

### `client/ui/CenterSwitches.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CenterSwitches({…})` | 函数 | 头部两个开关并排，各写一句管什么：「自动派给成员」只停新派；「全部暂停」停新派、在跑的也停。全部暂停和底栏那个是同一个开关，状态取自工作区，按下走派活命令，两处一起变。 |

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
### `client/ui/delivery-actions.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FAILED` | 常量 | 打开、在文件夹里显示、复制位置没成时各自的说法。 |
| `COPIED_MS` | 常量 | 「已复制位置」停多久再换回「复制位置」。 |
| `DeliveryState` | 接口 | 交回文件那几个按钮眼下的样子。 |
| `EMPTY_DELIVERY` | 常量 | 刚展开时：没在等回执、没出错、没复制过。 |
| `DeliveryEvent` | 类型 | 点了、回执回来、复制成没成、「已复制位置」到点。 |
| `deliveryActions(state, event)` | 函数 | 收一件事，回新状态；不该理的（等回执时又点）原样返回同一个对象。 |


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
| `default` | 默认导出 | 任务中心：一张整页，左栏底和命令面板进，跨所有群列出要你处理的、卡住的、在做的、排队的和做完的。 |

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
| `NewTaskComposer({…})` | 函数 | 新任务：在任务中心顶上就地展开，不开弹窗。第一屏只有一句标题，补充说明可选；步骤、验收、写范围由主助手补全。标题里回车、补充里 Ctrl+回车发出，发出后收起、由上层露出刚发的那件； Esc 或「收起」只收起，写了一半的留着，下次展开还在。 |

### `client/ui/OutputsSection.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `OUTPUTS_SHOWN` | 常量 | 右栏只列最近几份，全部的在任务中心各项任务的「详细要求和改动」里。 |
| `OutputRow` | 接口 |  |
| `outputRows(tasks)` | 函数 | 各件交上来的新生成文件，作废的不算；最近交的在前，同一件里照交付顺序。 |
| `OutputsSection()` | 函数 | 右栏第三组「生成文件」：成员交付时写明的新生成文件，点一下用系统默认程序打开。主会话自己生成的文件现在没有结构化记录，先不列。规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。 |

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
| `parseCenterTaskList(value)` | 函数 | 一串任务原样数据转成界面用的；翻已结束时回执里带的那一页也走这里。 |
| `parseTaskBoardState(value)` | 函数 |  |
| `TASK_BOARD_USAGE` | 常量 | 顶栏用量浮层经服务读同一份任务中心账，不 import 插件内部文件。 |
| `useTaskBoard()` | 函数 |  |
| `startTaskBoard(host)` | 函数 |  |

### `client/ui/TaskBoard.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useWaitingBadge()` | 函数 | 左栏底「任务中心」入口上的件数：等你处理那组有多少件。 |
| `TaskBoard()` | 函数 | 任务中心整页：工具条（概况、新任务、两个开关）下面，等你处理整宽置顶；再往下左列卡住、进行中（按成员成卡）、排队中，右列待验收、已结束、报告，窄了合成一列。展开着的那件换了组时原地标一句、收起后再挪，按钮不会在鼠标底下换成别的件。规格见记忆仓库 项目/风/调研/界面参考/任务中心页/任务中心页.md「规格草稿」。 |

### `client/ui/UndoToast.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `Undo` | 接口 | 刚取消的那件：撤销时按编号重新打开，条上写标题。 |
| `UndoToast({…})` | 函数 | 取消后的撤销条：停在页底 10 秒，鼠标停着不走，进度条显示还剩多久；过了期去已结束里「重新打开」。 |

### `report.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `buildDailyDiary(center, date)` | 函数 |  |
| `buildTaskReports(center, now)` | 函数 |  |

### `server/auto-verify.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `bindVerifyExec(exec)` | 函数 | 入口在 apply 时调：把基座的受控执行器绑进来，中心服务按请求取用。 |
| `VERIFY_TIMEOUT_MS` | 常量 | 一条验收命令最多跑这么久：到点结束进程，按没验过算。 |
| `VERIFY_ALLOWED` | 常量 | 只读检查的白名单：按命令加前几个参数认，后面接的文件和参数由卡上写。 |
| `commandsIn(verify, allowed)` | 函数 | 从验收文本里抽能重跑的命令：反引号里的整段、以及行首（去掉列表符号和小标题后）就以白名单前缀开头的，按文中出现顺序排。抽不到返回空，调用方按不跑处理。 |
| `runVerify(task, options)` | 函数 | 在工作副本里重跑卡上的验收命令：只认白名单里的只读检查，一次一件，10 分钟到点停。没有工作副本、或从验收里抽不到能跑的命令，都返回不跑（pass 为 false，output 写原因），绝不在主仓跑。 options 只给测试和以后调时限用：timeoutMs 换时限，allowed 换白名单，exec 覆盖注入的执行器。 |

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

### `state-payload.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ACTIVE_EVENT_LIMIT` | 常量 | 状态里只带最近多少条事件：响应的主要开销在事件表，心跳这类高频动作不把它撑大。 |
| `FINISHED_PAGE_SIZE` | 常量 | 已结束件一页多少条。 |
| `activeTasksOf(view)` | 函数 | 从整份视图里挑未结束的件。 |
| `finishedPageOf(view, page, pageSize)` | 函数 | 从整份视图里挑已结束的件，按结束时刻新的在前排好再按页切。返回 { page, pageSize, total, tasks }。 |
| `buildCenterState(view, extra)` | 函数 | 组装随 task-board/state 发出去的中心部分：tasks 只带未结束的件、events 只留最近一批。 |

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
