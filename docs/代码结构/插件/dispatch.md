# dispatch

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/dispatch`（包名 `@feng/dispatch`）

把任务中心里能领的活替成员领出来、起会话做完再交回去：挑人、名额、出稿、停下、卡死收尾、停摆判定和给各角色的 MCP 工具都在这，是任务中心真正干活的发动机。

## 功能

出处：[docs/功能/dispatch.json](../../功能/dispatch.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 全局「全部暂停」与「全部继续」：一键停下所有在跑成员、保留排队任务并在恢复后继续 | 底部状态栏「全部暂停/全部继续」、命令面板「全部暂停」「全部继续」 | `m9-global-pause.spec.ts`、`m9-global-pause-shots.spec.ts`、`m9-dispatch.spec.ts` | 无 |
| 审计记录导出：导出文件删除等敏感操作的申请人、时间与批准人记录 | 派活审计导出接口与命令 | `m13-audit-export.spec.ts` | 无 |
| 风改自己（源码模式自动出新版）：派风改源码并验收合并后自动排队跑检查并出新版，在「关于与更新」和任务中心看进度与失败重出 | 设置页「关于与更新」自更新行、任务中心 | 无 | M-出包目录出测试版 |
| 主助手 MCP 派活、查任务与发群消息（dispatch_task、query_task、send_group_message） | feng MCP 工具（dispatch_task、query_task、send_group_message） | `m9-dispatch.spec.ts` | M-查已结束的件、M-任务中心调度常用工具 |

## 要点

- 派给成员：只派点过名的活（主助手 dispatch_task、换人、发布时 dispatchNow，或用户在任务中心点「派出」），有空位的成员就替成员领一件、备好工作目录、起会话；会话说完自动把改动交上去等验收。只经任务清单的「任务中心」服务读写，起会话、建工作副本、跑 git 都由插件注入（`center-dispatch.mjs`、`server/index.mjs`）
- 方案并行稿：命中方案规则的活，先由几家各出一份方案（只出方案不动手），稿齐了交给整合的那家合成一份，原稿跟着交付留着；没出成的那家写明原因照样整合，几家都没出成记失败换人（`center-dispatch.mjs` 出稿与整合话术、`concurrency.mjs` 双方案代价卡）
- 按规矩挑成员：代码、脚本、测试类的活只派给风；本机没登记或只给测试用的假成员不进候选；点了名的照点名派；这件失败过的成员本轮不挑。只算内存里的表，不碰插件、不读盘（`center-wiring.mjs` 在岗表、`member-fit.mjs`）
- 名额和停派原因：每个成员有并发上限，在休息的一个空位都不给，否则上限减去在跑的；名额满、在休息、没在岗都写清原因，界面里能顺着提示去改（`concurrency.mjs` 计数与提示、`center-wiring.mjs` 空位计算）
- 失败换人换模型：会话出错照原因认：起不来、没登录、额度用完、被人叫停、中途崩。记下原因、下回换人换模型，没登录和额度用完的不再派给同一个人（`center-dispatch.mjs`）
- 接着做与并回：通过了就并回去，看会话策略、依赖和写范围决定能不能在同一个会话接下一件；改代码的活在副本里做，通过后记合并结果，有冲突留给人定（`center-dispatch.mjs`、`center-wiring.mjs`）
- 交付收集：改了哪些文件由程序从 git 状态／起点差异收，本次新生成的文件单列，不靠模型自己报，弱模型也不会漏交、报错文件（`delivery.mjs`）
- 停下会话：右栏点停下：先清镜像、再软停（ACP 取消），等不到就硬停，最后放回排队，任务不被作废，做了一半的改动留在原处；找不到会话时只把任务放回排队（`server/index.mjs` 停下命令）
- 预警与受控停止：收到任务中心疑似卡死或看门狗预警时只通知上级并保留现场与工作目录，绝不擅自结束进程树或丢弃工作副本；只有收到上级下达的停会话决定或用户手动点停下时，才按进程创建时刻核对后结束进程树，编号被复用的不误杀（`server/sessions.mjs`、`server/index.mjs`）
- 停摆：连着三轮有件却一件没派出就算停摆，原因取这几轮跳过最多的那条；派出一件就解除；进出停摆补发一次状态（`center-dispatch.mjs` 停摆窗口、`server/index.mjs` 停摆补发）
- 会话登记与重启认领：会话按编号收口，结束、超时、出错、作废都落 closed，不再算在跑；重启后照登记认领还活着的会话，认不出进程的问成员插件判活（`session-registry.mjs`、`state.mjs`）
- 等交回：派完活调它等交回，按间隔查任务中心，交回、失败、久无动静、超时都回来；风没开、管道断了只当还没交回，下一拍重连再查；task_wait 一次最多等 25 分钟（赶在调用方客户端的空闲超时前回来），连续 3 分钟拿不到风的回话就带原因先回来，调用方给了进度号就每分钟推一条进度（`mcp/wait.mjs`、`mcp/core.mjs`）
- 派活送不到就当场报：管道写出去等不到回话就作废这条连接、换新连接带同一个请求号补发一次（派活按请求号认同一笔，不会起两条会话）；同一条连接上连带被拒的命令只重发带请求号的和查资料库的，群消息这类不带请求号的照实报「可能已经生效」、不重发（`shouldResend`），还不通 dispatch_task 当场报失败带原因；送到了就等回报最多 20 秒：任务已在任务中心排着（这次新发布的、或已点名要派的待领件）就回「已派出、排队中」（`queued`，带上还在等什么），不判失败，调用方照常 task_wait 等交回、别再派一次；发出后被领走、在做的回 `dispatched`；20 秒里哪儿都没有记录（没进任务中心、没排队、没起会话、没报失败）才报失败，先发布再带编号派、发出后一点没动过的老件和被作废的件也报失败；派活在进任务中心前挡下的（风正在关、标题是占位词）照样按任务号记失败、写日志（`mcp/server.mjs`、`mcp/core.mjs`、`server/run-commands.mjs`）
- 离线待写补写：风没开时，派活和改动作记进待写文件，风打开后按先后补写；查看走只读库；库不在、被占、读不出都退回记待写，不静默写坏（`mcp/offline.mjs`、`mcp/replay-journal-direct.mjs`、`mcp/direct.mjs`）
- MCP 工具：按角色发不同工具清单：主脑原有派活、查任务、发群消息；调度能发布、改、作废、验收、退回、换人、看全部、下达看门狗处置；辅助蜂群只看任务卡、报卡住、报进展、查知识库，看不到改任务的工具；谁都能查知识库，主会话还能把题交给 Gemini（`mcp/core.mjs`）
- 项目规则提醒：不会自己读 AGENTS.md 的成员（Marvis），派活卡开头提醒先读仓库根那份；风、Claude Code、Codex、Antigravity 自己会读，不重复加（`server/index.mjs`）
- 出新版：改 Feng 源码的活并回去后，排队出一次本机测试版（只跑受影响的检查、出差量包），跑腿程序用风自己带的 Node 起，记录里卡在哪一步用日常话说（`self-release.mjs`、`self-release/runner.mjs`）
- 口吻检查：任务卡口吻检查脚本，有问题逐行列出（`tone-check.mjs`）
- 事件驱动派活：不挂 30 秒主轮询：任务中心状态帧、会话起停、命令回执、交回收尾各推一拍（`tickCenter`），镜像续租在 ACP 回帧上按节流走，被挡下的待派件在队列变化和空位事件上重试；静默会话探测只还有会话在跑时按需挂一个单次定时器，会话全结束就清掉，空闲时零 `setInterval`（`server/index.mjs`）
- 当场推派活方：成员交回、任务中心报失联／卡住／没进展／疑似卡死、空位补位补上了活，都当场推给派活方那个对话（镜像收了就照派活记录里的 `requesterConversationId`），查不到派活方的发一条通知，不再等下一拍轮询；「做完了」那句只取交回正文的头一句，先去掉「状态：…」行、「说法提醒：…」段和思考段，验收备注也一样（`delivery.mjs` 的 `handoffBodyOf`、`server/center-followup.mjs`、`server/index.mjs`）
- 暂停与只读开关：两个全局开关和暂停事件；暂停时停下在干活的成员、排队的件不动（`state.mjs`）
- 派活开的对话看得到派了什么：没挂在群对话上的派活（定时任务、任务中心派出的）按任务标题开对话时，把派给成员的原话（不带派活卡和规则）记成用户这边的一句，紧挨着重发同一句不记两遍；之后成员的回答接在它下面（`server/plan-start.mjs` 的 `openRequesterConversation`、群聊插件 `appendDispatchPrompt`）
- 思考程度跟着派活走：派活、路由和设置给的都是八档（`auto`、`none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`），交给成员注册表按成员换成各自认的配置项和值，见成员注册表「思考程度按成员映射」；风自己读环境变量里的那档（`server/plan-start.mjs`）

## 计划开发

- 派活插件还没有界面：状态栏、命令面板入口和开关卡片留给前端阶段（`client/index.mjs` 里写明）。

用法与结构详见 [docs/模块/dispatch.md](../../../docs/模块/dispatch.md)。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 派活 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | `member-registry:registry`、`settings:service`、`worktrees:store` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `acp/state`（`center-wiring.mjs:999`）
- `task-board/command`（`server/index.mjs:599`）
- `acp/command`（`server/index.mjs:603`）
- `plugin/log`（`server/index.mjs:654`）
- `groups/command`（`server/index.mjs:1138`）：S28：接手提示先落进会话（在成员回话之前），界面照它画提示和提要；提要原文只有这里和任务清单有，不让界面自己再编一份摘要。

订阅的事件（`ctx.on`）：

- `dispatch/state`（`center-wiring.mjs:286`）
- `health/report`（`center-wiring.mjs:304`）
- `worktrees/state`（`center-wiring.mjs:807`）
- `shutdown/prepare`（`server/index.mjs:744`）
- `dispatch/command`（`server/index.mjs:749`）
- `groups/session-deleted`（`server/index.mjs:762`）
- `session/env`（`server/index.mjs:766`）：退回文件要按会话的工作目录找工作副本：acp-driver 一发 session/env 就记一份。
- `approvals/read-only-exited`（`server/index.mjs:769`）
- `approvals/state`（`server/index.mjs:788`）
- `acp/read-only`（`server/index.mjs:804`）
- `acp/pause`（`server/index.mjs:845`）
- `acp/state`（`server/index.mjs:876`）
- `groups/state`（`server/index.mjs:921`）
- `task-board/state`（`server/index.mjs:950`）
- `TASK_BOARD_HANDOFF_EVENT`（`server/index.mjs:1126`）
- `member/attention`（`server/index.mjs:1163`）：成员会话没起来：先按失败收口（标已关、记派活失败、中心那件放回队里），下面那条 attention 处理再看时镜像已经删了，不会把同一件事当会话中断再作废一遍。
- `member/update`（`server/index.mjs:1167`）
- `member/quota`（`server/index.mjs:1171`）

## 文件

### `available-memory.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `availableMemoryBytes({…})` | 函数 | 86 | 读一次可用内存（字节）。platform、runPowerShell、readFile、fallback、now 都可注入，测试不碰真系统。 |
| `clearAvailableMemoryCache()` | 函数 | 105 | 测试用：清掉缓存，换一份注入的读数。 |

### `cache-ttl.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `cacheTtlMs(memberId)` | 函数 | 11 | 这个成员的会话缓存能保多久（毫秒）。 |
| `cacheExpired(memberId, lastActiveAt, now)` | 函数 | 16 | 从 lastActiveAt 到 now 静置的时长超过缓存时长，就该开新会话。拿不到上次动静的时刻按还新鲜算。 |

### `center-dispatch.mjs`

任务中心派活：有能领的活、有空位的成员，就替成员领一件、给它备好工作目录、起会话；会话说完就把改动交上去等调度验收，出错就按原因记失败、下回换人换模型；通过了就并回去，再看后面那件能不能接着在同一个会话里做。命中方案规则的活（方案并行稿）：先由几家各出一份方案（只出方案不动手），稿齐了交给整合的那家合成一份，原稿跟着交付留着。只经任务清单的「任务中心」服务读写任务，不碰它的内部数据；起会话、建工作副本、跑 git 都由插件注入。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `classifyFailure(title, body)` | 函数 | 30 |  |
| `stuckReasonOf(reply)` | 函数 | 42 | 回复里单独一行写「卡住：原因」就当报卡住。弱模型常在前面加列表、引用、加粗记号，或写成「卡住了：」，都认；写「卡住：无」「卡住：没有」的是说没卡住。 |
| `emptyReturnDecision(reply, changedFiles, retriedVersion, taskVersion)` | 函数 | 59 | 空交回怎么处理（和派满风 emptyReturnPlan 一个规矩）：回复去掉空白是空的、也没有改动文件才算空交回；只读件没改动文件是常态，按回复是不是空的判；回复不空、只缺「状态：」行不算空交回。同一版本已经放回过一次就记卡住，否则放回重派一次（version 供调度器记「这版放回过」的记号）。 |
| `executorPrompt(card, continued)` | 函数 | 84 | 交给成员的整段话：任务卡加上规矩。思考能力弱的模型照着也能做。 continued：上一件通过了、这件接着在同一个会话里做，开头先说清上一件已经结束。 |
| `draftPrompt(card)` | 函数 | 105 | 交给出稿成员的话：几家各出一份，只出方案不动手。 |
| `integratePrompt(card, drafts)` | 函数 | 119 | 交给整合成员的话：几家的方案原样附上，先并排比各自的好处和代价，再取长补短合成一份。 drafts：[{ label, ok, text }]，没出成的那家写明原因，整合时知道少了谁。 |
| `mergeConflictReturnReason(conflictFiles)` | 函数 | 139 | 并回撞冲突退回原人的说明：写清在副本里怎么对齐，冲突文件逐个列出。 |
| `returnPrompt(reason, card)` | 函数 | 147 | 退回时连任务卡再给一遍：上下文压缩过的也知道原本要改什么。 |
| `clashPathOf(own, other)` | 函数 | 317 | 两份写范围里撞上的那条路径：整条相同或一头是另一头的上级都算，取占着那件写的那条原文。测过账本那两份不算撞（和任务中心 scopesOverlap 一个规矩），报出来的撞车文件不会是账本。 |
| `COMMIT_HOOK_FILES` | 常量 | 352 | 提交钩子用的文件：写范围碰到这些路径的件按独占派。它们是提交钩子（lint-staged、eslint、prettier、私密路径检查、密钥扫描）读着的文件，改到一半会把在跑几件的提交一起拦了（2026-12-05 踩过：一件改 config/lint-staged.config.mjs 到一半，同时在跑的三件提交全被钩子拦住），所以和重活一条规矩：在跑的都交回再起它，它在跑时不派新件。只认根下的 package.json：清单里写的就是根目录那一份，plugins/task-board/package.json 这类不命中。 |
| `touchesHookFile(task)` | 函数 | 364 | 任务写范围里有没有提交钩子用的文件：writeScope 逐项和清单比对（反斜杠先转正）。 |
| `pick(task, runningModes)` | 函数 | 387 |  |
| `waitMsSinceQueued(task, now)` | 函数 | 405 | 独占件回到队里到现在的等待毫秒数：按 updatedAt（最近一次回到队里的时刻）算，没写才退回 createdAt。时间缺失或不可信返回 0，不触发防饿死，免得误伤。 |
| `isSafeTask(task)` | 函数 | 415 | 这件活会不会和独占件抢：只读件、副本/副本写件（在副本里改）、不在 Feng 仓库里的件都不抢，和派满风的 isSafe 同一套判法；其余（在 Feng 里改源码的轻活）会抢。 |
| `drainDecision(drain, exclId, wantDrain, now)` | 函数 | 427 | 这一轮要不要为独占件停派轻活，纯函数（改 drain 进度）：等满 30 分钟才停；同一件连着停满 15 分钟还没起来，就歇 30 分钟照常派，歇完再停；换一件从头算。返回 { due, rest }：due 为真这一轮停派，rest 为真表示刚开始歇。 |
| `createCenterDispatcher(deps)` | 函数 | 451 |  |

### `center-wiring.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `statusEntries(output)` | 函数 | 138 | `git status --porcelain=v1 -z` 的输出：每条「两位状态 空格 路径」，用 NUL 隔开；改名、复制的后面再跟一条原来的路径，两条都收，原来那条标 old（文件已经不在那儿了）。 |
| `planDuty(configured, failed)` | 函数 | 156 | 任务中心挑成员时的在岗表：外壳交来的在岗表（休息中的已标成不在岗）打底，这件失败过的成员再标成不在岗。 |
| `planRequest(card, task, {…})` | 函数 | 164 | 交给派活规则的请求：任务卡全文只用来算字数；打标签只看任务自己写的标题、目标、步骤和补充，不看卡片模板里「步骤：」「怎么验：」这些每张卡都有的固定字样；步骤数照任务的步骤算。 |
| `availableMemberIdsOf(registry, env)` | 函数 | 184 | 本机可用成员名单：注册表里登记过、不是只给测试用的假成员（端到端换了假成员时照名单全收）。读不到名单给 null，调用方只按活的类型划候选，不因为读不到就把人全划掉。 |
| `freeMemoryBytes(env, fallback)` | 函数 | 218 | 默认的可读内存：端到端要能在内存紧张的本机上验派活，只认测试注入的这一条环境变量（名字带 E2E，用户设置里没有它，也不写进用户文档）；没设或不是正数就走系统真实可用内存。 Windows 用 GlobalMemoryStatusEx 的 ullAvailPhys，Linux 读 MemAvailable；读不到退回 os.freemem。 |
| `memorySlots(freeBytes)` | 函数 | 228 | 按可用内存还能起几个会话：留 1.5GB 给系统、每个会话按 0.6GB 算，不小于 0。 |
| `freeSlotsOf(memberId, {…})` | 函数 | 239 | 成员还剩几个空位：在休息的一个都不给，否则上限减去在跑的；可用内存不够再按内存闸门收（取二者小者），原因经 log 记一行（同一句 10 分钟内不重复）。可用内存默认取 os.freemem，可从外面注入函数或字节数，测试还可注入 log、now。 |
| `wireCenterDispatcher(deps)` | 函数 | 271 | deps：ctx、resources、startAndPrompt(config, prompt)、emitAcp(op, payload)、emitWorktree(op, payload)、promptCheckpoint({ taskId, memberId, worktreePath })、 dispatchRulesService()、runningCountsByMember()、limitOf(memberId)、duty()、resting(memberId)、paused()、log(text)、 freemem()（可用内存字节数，默认读 os.freemem，测试可注入函数或字节数）。 duty() 是外壳交来的在岗表（休息中的也标成不在岗），resting(memberId) 说它此刻在不在休息，labelOf(memberId) 给成员的名字。 |

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | M9 派活后端阶段不做界面；状态栏、命令面板入口与开关卡片留给前端阶段。 |

### `concurrency.mjs`

M12 派活纯函数：并发计数、提示文案、双方案代价卡，全部不碰进程和存储。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CONCURRENCY_KEYS` | 常量 | 3 | M12 派活纯函数：并发计数、提示文案、双方案代价卡，全部不碰进程和存储。 |
| `concurrencyLimit(settings, memberId, fallback)` | 函数 | 24 |  |
| `countRunningSessions(sessions, memberId)` | 函数 | 35 |  |
| `concurrencyMessage(label, limit)` | 函数 | 48 |  |
| `clockText(at, now)` | 函数 | 57 | 几点几分；不是今天的前面加上几月几号，免得看不出是哪天。 |
| `restMessage(label, until, now)` | 函数 | 69 | 成员在休息时挡下的提示：休到几点、到点自动接着派。 |
| `restBlockedMessage(label, until, now)` | 函数 | 74 | 时间线里的休息提示，去改休息走深链。 |
| `concurrencyBlockedMessage(label, limit)` | 函数 | 79 | S34：时间线里的挡活提示，去改上限走深链。 |
| `describeChanges(diff)` | 函数 | 84 | 把 M10 的 stat/files 投影成「改哪些文件，各增删几行」。 |
| `buildDualPlanOptions({…})` | 函数 | 109 | M9 决策门要求三个代价字段，并要求恰好一个推荐项；双方案默认首项推荐。 |

### `delivery.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `statusSummaryOf(text)` | 函数 | 88 | 成员最后一条回复里的交回摘要，和派满风一致：从后往前取最后一段带行首「状态：」的文字（全角半角冒号、列表／引用／加粗记号都认，代码块里的不算），段内句中又写了状态就从最后那处起截；没有行首状态行时认句中「状态：做完」「状态：没做完：原因」，从「状态」两字起截；都认不出才取最后一段正文前 500 字。超长裁中间并注明省了多少字。 |
| `handoffBodyOf(text)` | 函数 | 149 | 交回里给人看的正文：去掉成员按派活规矩写的交回格式——`<think>` 思考段、行首「状态：…」那行（列表／引用／加粗写法都认）、「说法提醒：…」那一段（到下一个空行为止）。代码块里的原样留。「做完了」通知、验收备注取摘要前先过这一遍，免得通知里只剩「状态：做完」或一段思考。和定时任务结果去格式的规矩一致（定时那边的同名规矩合进 main 后可合成一份）。 |
| `notDoneLineOf(text)` | 函数 | 192 | 成员交回里写明没做成（状态行是「状态：没做完：原因」「状态：卡住：……」）就回那一行，否则回空串。按会话结果收口时用：写着没做完的不能当做完验收（2026-12-15 风没有联网工具、写了「没做完」， mcp-3088-1797328580356 照样被记成已完成）。 |
| `collectDelivery({…})` | 函数 | 217 | changedFiles：程序从 git 状态／起点差异收来的相对路径。 addedFiles：其中本次新生成的文件；root：这件实际工作目录。 reply：成员最后一条助手回复，交回摘要从它抽（statusSummaryOf）。 |

### `heavy.mjs`

认重活：会拉起整套界面跑测试的件（端到端、playwright、verify:e2e 这些）和出测试版的件，跑起来时别的会话都得让路。判法照派满风的 e2eMode（t647、2026-12-05 对齐）：先把「不跑端到端」这类禁令去掉再认，只认 Feng 仓库的件；只认「要跑」的信号（步骤、验收、补充里有跑的命令，标题写明端到端，写范围碰到 tests/e2e/），只在补充或步骤里引用 .spec.ts 文件名、行号的不算重活。 '独占'：要改 tests/e2e/ 以外的代码再跑的这类件，轮到它得等在跑的都交回； '副本'：只读或验收类，一次也只跑一件；'副本写'：只改 tests/e2e/ 的改写件，一次也只跑一件但不独占（不挡轻活）；null：不是重活。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `inFengRepo(task)` | 函数 | 12 | 这件活是不是在 Feng 仓库里干：repoPath 没写按 Feng 算。 |
| `heavyModeOf(task)` | 函数 | 53 |  |

### `magpie-probe.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAGPIE_DEFAULT_ADDRESS` | 常量 | 11 | Magpie 默认听这个地址；风的家那份设置里有「模型.地址」时以设置为准。 |
| `MAGPIE_PROBE_TIMEOUT_MS` | 常量 | 13 | 连一下最多等这么久：本机半开连接也就几毫秒，2 秒还没连上就当没开。 |
| `MAGPIE_PROBE_CACHE_MS` | 常量 | 15 | 探测结果缓存多久：派活一秒可能好几件，30 秒内不重复连。 |
| `magpieAddressIn(text)` | 函数 | 27 | 风的设置正文里「模型」那一段的地址；没有这一段（风没接 Magpie）或读坏了给空串，调用方据此不探。 |
| `magpieEndpoint(address)` | 函数 | 41 | 地址里的主机和端口；没写端口按协议默认（http 80、https 443），地址写坏了给 null。 |
| `probeMagpie(address, options)` | 函数 | 73 | 连得上没有。同一地址 30 秒内只用一次连接的结果；地址写坏了算连不上，没配地址算不用探。 options.connect 换成假的连接、options.now 换成假时钟，单测用。 |
| `resetMagpieProbe()` | 函数 | 95 | 清掉记下的结果：插件关掉再打开时用，下次派活重新探一次。 |

### `mcp/batch-wait.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BATCH_STOP_STATUSES` | 常量 | 19 | 一拍的判定和单件那份一样：看到这些状态先回 pollTask，再由这一份决定要不要真退出。 |
| `BATCH_EXIT` | 常量 | 32 | 退出码：0 全交回，1 失败到最终或重派不了，2 到上限或等待中断，3 要本人拍板。 |
| `createBatchWatch(taskIds)` | 函数 | 48 | 这一批每件的记录：编号、最近一次看到的状态、提交号、改动落在哪个目录。 |
| `watchBatchReply(watch, reply)` | 函数 | 80 | 同一条回执里再读一遍：这一批每件到哪了、有没有未决决策门。 |
| `batchAttentionOf(watch)` | 函数 | 105 | 这一拍要不要把人叫醒：未决决策门（要本人拍板），或有件等着重排、失联、被停下放回（任务中心不自动派，没人点名就一直停着）。别的都不叫醒：派出、排队、进行中、待验收、卡住还没到最终，统统只记不退。 |
| `describeBatch(watch, verdict, waitedMs)` | 函数 | 161 | 这一批的清单：每件的状态、提交号、交回路径，加上为什么叫醒。 |
| `waitForBatch({…})` | 函数 | 223 | 一批一起等。sendCommand / pushes 由调用方给：一条管道、一条推送订阅共用给每件的 pollTask。回来的就是命令行要的 { code, output }：全交回 0，要拍板 3，失败到最终或重派不了 1，到上限 2。 |
| `runBatch({…})` | 函数 | 339 | 命令行这一批：一条管道、一条推送订阅，进程被杀或管道断了先说明白再退。 |

### `mcp/core.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SUPPORTED_PROTOCOL_VERSION` | 常量 | 22 |  |
| `DISPATCH_OFFLINE_ERROR` | 常量 | 25 | 派活只有风后台在跑才行：连不上时直接报这句，不静默写进任务库或待写文件。 |
| `DISPATCH_BACKEND_DOWN` | 常量 | 27 | 派活专用通道连不上后台时回这个哨兵，core 见到就报上面的错，不读回执。 |
| `LEGACY_TOOL_NAMES` | 常量 | 30 | 主助手原有的三件：派活、查任务、发群消息。 |
| `WAIT_TOOL_NAMES` | 常量 | 36 | 等交回和要紧动静：派完一件调 task_wait，派了一批用 task_wait_batch 一起等，挂着听交回、卡住、失联、换人、出错调 task_events；都不用另起等待命令。 |
| `WATCH_DECISIONS` | 常量 | 38 | 看门狗定夺：retry_request 只重问这一次（首包后断流、首包等太久），会话和已读内容都留着。 |
| `SCHEDULER_TOOL_NAMES` | 常量 | 49 | 任务中心里调度能做的：发布、改、取消、验收、退回、换人、看全部。任务中心不自动派：成员只在点名派（dispatch_task、task_reassign、发布时 dispatchNow）时开工，原来开关自动派的 task_pause / task_resume 没东西可开关，已删掉。 |
| `COMMANDER_TOOL_NAMES` | 常量 | 62 | 指挥岗：登记谁在当指挥、交出指挥岗；5 分钟没动静别人可接班。 |
| `KNOWLEDGE_TOOL_NAMES` | 常量 | 64 | 谁都能用的：在用户的知识库里搜笔记、读原文；只读设置里选的知识目录，返回前先打码。 |
| `EXECUTOR_TOOL_NAMES` | 常量 | 69 | 任务中心里辅助蜂群能做的：再看一遍任务卡、报卡住、报一声还在做，加上查知识库；看不到改任务的工具。领和交由派活替它做：说完一轮自动交、改了哪些文件由程序收，不靠模型自己报，弱模型也不会漏交、报错文件。 |
| `BUTLER_TOOL_NAMES` | 常量 | 89 |  |
| `TOOL_NAMES` | 常量 | 125 | 不给角色时（主助手）列出的全部工具。 |
| `TOOLS` | 常量 | 176 |  |
| `isWriteCenterTool(name)` | 函数 | 774 | 某个工具名是不是会改任务中心的写工具（单测和排障用，避免把名单抄第二份）。 |
| `checkToolArgs(name, args)` | 函数 | 1052 | 校验一次 tools/call 的参数：有问题的字段逐条写清该怎么写；全都对得上回空串。离线桥（offline.mjs）复用它，离线也先拦不合法参数。 |
| `toolNamesFor(role, options)` | 函数 | 1092 |  |
| `DISPATCH_QUEUED_TEXT` | 常量 | 1338 | 派活确认看到这件已在任务中心排着时回的那句：派活方据此知道已经派出去了，别再派一次（走查第 100 条）。只在这里定义，回执的 note 和单测都引用它。 |
| `createMcpServer(options)` | 函数 | 1571 |  |

### `mcp/direct.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createDirectBridge({…})` | 函数 | 175 | 把一次命令在任务库里跑完：成功回在线形状的包，任何问题（库不在、表不在、被占、读不出）都抛出，由调用方退回原来的 offline 记待写。每次开库跑完就关，不留长事务。 |

### `mcp/knowledge-direct.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createKnowledgeDirectBridge({…})` | 函数 | 183 | 造一个风没开时的资料库桥：sendCommand 的形状和在线管道一样，另有 search/read 两个直接入口。每次命令只读开一次设置库、读完就关，不留长读事务；库不在、表不在这时当没选资料文件夹，照原说法报错。 indexFile 是给单测换索引库用的，默认就是知识库应用那份库；内置模型已移除，没有加载模型入口。 |

### `mcp/offline.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `JOURNAL_ACTIONS` | 常量 | 89 | 离线时能记下、等风打开再补写的动作；查看走只读库，其余（领、交、报卡住）只有在跑的风能做。 |
| `readTaskCenter(settingsDir)` | 函数 | 119 | 只读读出任务中心：库不在、表不在都当空。 |
| `readJournal(settingsDir)` | 函数 | 143 | 还没补写进去的那几条（task_list 一起报，免得主会话以为没记上又记一遍）。 |
| `createOfflineBridge(dataDir, now)` | 函数 | 177 | 回执照风在线时的形状造（states['task-board/state'].state.center），core.mjs 不用分两套读。 now 可注入，测试用。 |

### `mcp/replay-journal-direct.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `replayJournalDirect({…})` | 函数 | 232 | 按待写文件里的先后补写，返回 { done, failed, left, plan }。 done 是删掉的行数（含读不出的坏行），failed 是挪进补不进的行数，left 是留在待写里的行数。 dryRun 不算 done/failed/left，只把每行「做什么、会怎样」放进 plan。 bridge / io / runId 只给单测用：换掉发命令的一头、模拟 Windows 上改名抖动、把一次重放算作哪一回。 |

### `mcp/server.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `commandTimeoutMs(command)` | 函数 | 28 | 按命令算该等多久：两处等回复的地方都用它，别各写一份。 |
| `formatWaitDuration(ms)` | 函数 | 35 | 把等了几毫秒写成给人看的话：不满一分钟按秒写，满一分钟才按分钟写（30 秒别报成 1 分钟）。 |
| `isWriteCenterCommand(command)` | 函数 | 54 | 这条管道命令是不是会写任务中心/派活的命令。 |
| `UNCERTAIN_TEXT` | 常量 | 67 | 前一条命令等不到回话、连接被作废时，同一条连接上还在等的命令收到的话：可能已经送到风。 |
| `shouldResend(error, command)` | 函数 | 75 | 管道断了要不要换新连接再发一次：连接是自己断的（风关了）照旧重发；等不到回话作废的（超时那条、连带被拒的）命令可能已经送到风，只有带请求号（风按它认同一笔）或只读的查资料库才重发，群消息这类不带请求号的不重发，免得执行两遍。 |
| `timeoutError(command, timeoutMs)` | 函数 | 86 | 超时的话把命令类型和等了多久写进去，别只丢一句「超时」。写命令命令已经送进基座排着、忙完照样执行：超时回包改说「可能已经生效」并带请求号，结构化标记让 MCP 那头认得出，回头按请求号查回执、别直接重发一遍。 |
| `knowledgeFallback(command, error, direct)` | 函数 | 114 | 管道查知识库失败后的兜底：风没开时先直查本地笔记，直查也失败才抛原来的错。没给数据文件夹时也没有直查桥。 |
| `defaultTaskMcpPipePath()` | 函数 | 222 | 连哪条管道：FENG_MCP_PIPE 最优先，其次照基座地址文件里记的实际管道，都没有才按数据文件夹算（兼容老版本）。没设 FENG_DATA_DIR 的外部脚本也能连上正在跑的风。 |
| `connectPipeBridge(path, onclose, token)` | 函数 | 236 |  |

### `mcp/wait.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `WAIT_STOP_STATUSES` | 常量 | 17 | task_wait 等交回时看到这些状态就回来：待验收、已通过、卡住（含没做成等重新安排的）、失联、已取消。 |
| `statusText(status)` | 函数 | 46 |  |
| `parseArgs(argv)` | 函数 | 79 | 命令行参数：<taskId> 加可选的超时、间隔（分钟、秒）；--batch 后面跟一批编号一起等。单件和一批的超时、间隔同一套，缺一个都不许。 |
| `taskFromReply(reply, taskId)` | 函数 | 125 | 派出去的活记在任务中心（dispatch/state 只记派活回执，没有交回正文）。 query_task 走的是任务中心的旧队列 tasks，这里直接读同一份 state 的 center.tasks。 |
| `lookupCommandOf(taskIds)` | 函数 | 149 | 取已结束的件用的一条命令：广播里只有未结束的件，回执按 requestId 认。 |
| `lookedUpTasks(reply, requestId)` | 函数 | 168 | lookup 的回执里按请求编号认这次的结果；没认到回 null，不拿别人的回执当自己的。 |
| `activeOnlyCenter(center)` | 函数 | 178 | 在线载荷只带未结束的件、另带 finishedTotal；直写和离线回的本就是全量，不用再补取。 |
| `activeOnlyPayload(reply)` | 函数 | 183 | 同一个判断，看整份回包。 |
| `lookUpTask(sendCommand, taskId)` | 函数 | 190 | 单独取一件的全量字段：查不到、连不上、回执丢了都回 null，绝不抛。 |
| `lastActivityOf(task, center, taskId)` | 函数 | 220 | 最近一次动静：进展（progress.at）、这件任务的最后一条事件、任务更新时间，取时间最晚那次。事件和进展都是查到什么报什么，不自己记轮次，所以离线/管道断了也不丢。 |
| `returnedToQueue(task, center, taskId)` | 函数 | 255 | 放回队里：做过的任务又回到排队中（open），才算交回来；刚发布还没人领的不算。 |
| `pollTask({…})` | 函数 | 324 | 按间隔查一件活，查到有结果就回来：交回/失败/久无动静/超时/编号编不出来。命令行和 MCP 的 task_wait 共用这一份；sendCommand 可注入（测试传假的），风没开、管道断了都只当还没交回，下一拍重连再查，绝不报错退出。 stopStatuses：看到这些状态就立刻回来（task_wait 用 WAIT_STOP_STATUSES，命令行只认交回/失败）。 pushes：订阅到的管道推送（{ next() }）；有推送就先醒，everyMs 那一拍只当兜底。 pushes 为 null、订阅不上或这条管道不支持推送时，行为和以前一样：照旧按 everyMs 查。 quietMs > 0 时，最近一次动静早于这么长时间就先回来报「可能卡住」；0 表示不查。排队中（open）的件带着 blocked 原因：从第一次看到这个原因起超过 quietMs 也先回来报「可能卡住」，文案里带原因；blocked 变了重新计时，不再被挡就清掉；quietMs 为 0 时不查。 missingIsError：编号在任务中心和派活那里都认不到时，直接回来报编号不存在。 shouldStop：给了就每拍问一次，说停就当场收手回 stopped——一批一起等的那种场景靠它撤掉还在等的件。 unreachableMs > 0 时，连续这么久一条回话都没拿到（风关着、管道不通、风卡住）就回 unreachable，带上最后一次的错，不再一声不吭等到超时；0 表示不查（命令行照旧一直等风开）。 onTick：每拍查完调一次 { waitedMs, status, reached, error }，task_wait 拿它定期回进度。 |
| `openPipePushStream({…})` | 函数 | 477 | 等交回时订阅管道推送：连不上、这条管道不支持推送（老版本的风）都回 null， pollTask 收到 null 就照旧按间隔查。 |
| `createStreamReporter()` | 函数 | 535 | 盯输出的记性：上次状态、看过哪些事件、10 秒内打过哪些、还没补的已结束件。 |
| `streamLineAt(reporter, taskId, kind, text, at)` | 函数 | 550 | 一行只写一件事；同一件同一类 10 秒内压掉，不重复刷屏。 |
| `streamLinesOfReply(reporter, reply, at)` | 函数 | 618 | 一拍回执里有哪些新动静：状态、新失败、中心事件、攒着的派活通知。 |
| `watchStream({…})` | 函数 | 719 | 一直盯任务中心：推送来了或每拍兜底查一次，有新动静就打一行，断线自动重连。 sendCommand / openStream / sleep / now / write 都能注入，测试不碰真管道。 |
| `openStreamWatch({…})` | 函数 | 790 | 订阅所有件的推送，顺手从订阅帧里捞 dispatch_notice 的正文（openTaskMcpPushStream 的 next() 只叫醒、不带载荷）。 |
| `describeWait(result)` | 函数 | 894 | pollTask 的结果排版成给模型看的一段话：交回正文、超时、久无动静、编号不存在都在这。 |
| `waitForTask({…})` | 函数 | 994 | 按间隔查一件派活的最终结果（命令行入口的判完成逻辑；task_wait 走 pollTask 更细的那份）。 sendCommand 可注入，便于用假管道或假回执测；风没开、管道断了都只当还没交回，接着按间隔重试，绝不报错退出。 quietMs 默认 10 分钟：排队件被挡这么久就先回来报「可能卡住」和挡着的原因；调用方传了的照用。 |
| `run(argv)` | 函数 | 1038 | 命令行入口；返回的就是进程退出码：0 交回，1 失败，2 超时或参数错。加 --batch 一批一起等，退出码见 batch-wait.mjs（0 全交回、1 失败到最终或重派不了、2 到上限、3 要拍板）。 |

### `member-fit.mjs`

挑成员之前先按活的类型和本机名单划一道人选：代码、脚本、测试类的活只派给风；本机没登记（或只给测试用的假成员）的不进候选。点了名的照旧，照点名派。只算内存里的表，不碰插件、不读盘。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CODE_TASK_MEMBER_ID` | 常量 | 8 | 代码、脚本、测试归风：Marvis 只接系统环境、真实浏览器、看图。 |
| `CODE_TASK_TYPES` | 常量 | 10 | 算代码活的类型：写代码、写脚本、跑测试。 |
| `isCodeTask(task)` | 函数 | 28 | 代码、脚本、测试类的活：类型对得上，或者要往仓库里写文件（只读的活不算）。 |
| `memberFitDuty(task, options)` | 函数 | 38 | 候选里要划掉谁：返回 { 成员编号: false }，交给派活规则当在岗表用（点名的成员一律照旧）。 available 给 null 表示本机名单读不到，这时只按活的类型划，不因为读不到就把人全划掉。 |

### `quota-account.mjs`

额度按账号记：从成员自己的本机登录信息里挑出「此刻登录的是谁」，算成一串 12 位摘要交给派活，记进 members[id].windows.*.account；换了账号以后新的额度重置时刻不会串到旧账号上。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `currentAccount(memberId, env)` | 函数 | 128 | 这个成员此刻登录的账号摘要；不认识这一家、文件不在、字段是空的都给 null。 env 传 { USERPROFILE, APPDATA }；不传就用本进程的。 |
| `currentAccountDisplay(memberId, env)` | 函数 | 139 | 给界面看的账号：邮箱留 @ 前两个字符加三个星号，@ 后照留；不是邮箱、读不到都给 null。原始账号只在这一个函数里过手，不返回、不写日志。 |

### `quota-windows.mjs`

成员额度窗口按账号落盘：一份 额度窗口.json 放在派活插件数据目录，成员编号 → 账号摘要（读不到账号就 unknown）→ 两档窗口和这个账号的显示名、换号疑点。写文件先落临时文件再改名，重启后照原样读回；原账号值不在这里出现，只有打码显示名。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `QUOTA_WINDOWS_FILE` | 常量 | 19 | 落盘文件名。 |
| `QUOTA_WINDOWS` | 常量 | 22 | 两档窗口的键。 |
| `loadQuotaWindows(dataDir)` | 函数 | 80 | 读整份额度窗口；没有文件、读坏了都当空的。 |
| `saveQuotaWindows(dataDir, data)` | 函数 | 93 | 写整份额度窗口：先写同目录的临时文件再改名，半截文件不会被下次启动读到。返回写没写成；写不进去只影响重启后记不记得，不影响这次派活。 |
| `mergeQuotaWindow(data, event)` | 函数 | 121 | 把一条观察并进整份数据，返回新对象（不改传进来的那份）。 event: { memberId, account, display, window, resetAt, source, usedPercent, remainingPercent, exhaustedAt, now } account 没给或读不到就落 unknown；usedPercent 转成 remainingPercent = 100 - usedPercent。同一档每看到一次都刷新 observedAt；人工填的来源不被更早的自动重置时刻盖掉。 |
| `markQuotaExhausted(data, event)` | 函数 | 193 | 与另一次观察合并时，把 exhaustedAt 记到那一档；没有窗口名就两档都记。 |
| `findWindow(data, memberId, account, window)` | 函数 | 215 | 找某成员某账号某档的窗口；找不到给 null。 |
| `quotaView(data, now)` | 函数 | 225 | 给状态接口看的视图：成员 → 账号 → display / suspectSwitched / 两档（含 exhausted）。 exhausted = 记了耗尽时刻，而且现在还没到重置时刻；到点自动清。 |
| `quotaExhaustedOf(view, memberId, account)` | 函数 | 255 | 当前账号在这份视图里记着的耗尽状态：认得出账号就只看它那行，认不出（unknown）看 unknown 那行。返回 { exhausted, resetAt }：任一一档 exhausted 为真就算用完； resetAt 是用完的那几档里最早的重置时刻，没用完就没有。 |
| `createQuotaWindows(dataDir)` | 函数 | 273 | 把一份数据交给派活插件：load/save/merge 都在同一个实例上，关闭前 save 一次。 |

### `self-release.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RUNNER` | 常量 | 13 | 出新版的跑腿程序，经受控执行用风自己带的 Node 起。 |
| `RELEASE_TIMEOUT_MS` | 常量 | 15 | 测试版只跑受影响的检查再打包，一般几分钟；三个小时还没完就发预警请上级定夺，不强杀。 |
| `STATE_FILE` | 常量 | 17 | 插件数据目录里存这一份状态的文件。 |
| `LOG_DIR` | 常量 | 19 | 插件数据目录里放每次记录的文件夹。 |
| `isFengSourceManifest(text)` | 函数 | 30 | 是不是 Feng 的源码：package.json 叫 feng，而且有出发布那条命令。 |
| `failedStepOf(log)` | 函数 | 77 | 从记录里找卡在哪一步，用日常话说：哪个阶段（整轮检查里再细到哪一项）没过；端到端没过的再带上最多三条用例名。找不到就说「没跑起来」。 |
| `logFileName(now)` | 函数 | 113 | 记录文件名：出新版-年月日-时分秒.txt，按时间排得开。 |
| `createSelfRelease(deps)` | 函数 | 138 | deps： - run(repoPath, logFile) → Promise<{ code, timedOut }>：起跑腿程序，等它跑完； - isFengSource(repoPath) → Promise<boolean>； - readRelease(repoPath) → Promise<{ version, builtAt }>：源码「发布」里更新清单写的版本和打包时间； - readText(path)、writeState(text)、readState() → 记录和状态文件的读写，读不到给空串； - logFile(now) → 这次记录写在哪； - emitNotice(kind, message, details)、note(taskIds, text)、changed()、now()； - onTimeoutAlert?({ taskIds, elapsedMs, tailOutput })：到 3 小时只报警不杀进程；setTimeout/clearTimeout 可注入给测试。 |

### `self-release/runner.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `releaseEnv(env)` | 函数 | 24 | 交给出发布的环境：照抄本进程的，去掉风自己的那些。 |
| `releaseCommand(platform, comspec)` | 函数 | 34 | 出发布的命令：Windows 上 npx 是个 .cmd，要经 cmd 起；整条命令加引号原样交给 cmd，中文脚本名不走样。 |

### `server/center-followup.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createCenterFollowup(shared)` | 函数 | 13 | 建中心提交跟踪这块：成员一轮的结果照镜像落到任务中心（交回等验收、验收、作废换人），会话没起来时当场按失败收口并把中心那件放回队里重派。 shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMBERS_READ_PROJECT_RULES、cardWithRules、recycleIndexLockCommand、shouldRecycleIndexLock、withProjectRulesCard` | 转出 | 62 | 从 ./rules-card.mjs |
| `taskMcpRoleOf(payload)` | 函数 | 125 | 这台会话在任务中心认什么角色：执行件照派活交来的 mcpRole 认，只拿执行工具；主会话和管家群里的风（照现有的管家群主会话判定）是指挥，拿完整的调度工具。 |
| `default(ctx, resources)` | 函数 | 133 |  |

### `server/member-quota.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `quotaExhaustionOf(text, now)` | 函数 | 39 | 认一句成员回复是不是额度用完，并算恢复时刻。返回 { exhausted:true, resetAt?:number }；认不出回 { exhausted:false }。 resetAt 由 contracts 的 parseQuotaReset 算（Resets in 49h11m18s / resets 3:45pm / 结构化字段）。 |
| `quotaFailureText(memberLabel, resetAt, now)` | 函数 | 70 | 失败原因写成人话：算得出恢复时刻就写「约 … 恢复」，算不出写「额度恢复前」。 |

### `server/members-health.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `quotaView(now)` | 函数 | 58 | 给状态接口看的两档额度：每档带 exhausted，账号行带打码显示名和换号疑点。 |
| `createMembersHealth(shared)` | 函数 | 67 | 建成员、Magpie、额度、健康这一块：成员叫法、在跑数与名额快照、Magpie 探活、额度窗口记账、体检报出的额度问题。 shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。 |

### `server/mirror.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createMirror(shared)` | 函数 | 12 | 建任务中心镜像这块：会话编号到中心那件（shared.centerMirror）的对照，建镜像、标成在做、续租与回收，还有镜像对应的派活方会话查找和通知，都在里面。经 dispatch_task 派出的活同时记进任务中心（旧任务队列那件照发）；任务中心只有调度能改任务，所以这几笔用调度身份记：发布、标成在做、做完验收、失败作废。 shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。 |

### `server/notices.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createNotices(shared)` | 函数 | 10 | 建通知与推送这块：发 dispatch/notice 事件、任务中心报的失联卡住没进展疑似卡死推给派活方对话、成员失败每多一条推一条、空位补位补上了活说一句，都在里面。 shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。 |

### `server/plan-start.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createPlanStart(shared)` | 函数 | 57 | 建派活计划与启动这一块：调度名额、额度闸门、起会话和派活规则服务都在里面。 shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。 |

### `server/rules-card.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMBERS_READ_PROJECT_RULES` | 常量 | 8 | 成员会不会自己读项目规则文件（AGENTS.md）：风、Claude Code、Codex、Antigravity 开会话时自己带； Marvis 不会，派活卡要在开头提醒它先读仓库根的那份。 |
| `withProjectRulesCard(prompt, memberId, cwd, exists)` | 函数 | 21 | 拼卡片正文：不会自己读项目规则的成员（Marvis），仓库根有 AGENTS.md 时在卡开头加一句提醒。风、Claude Code、Codex、Antigravity 自己会读，不加；卡里已经写过 AGENTS.md 的不重复加。 exists(path) 由调用方注入：插件里走 ctx.fs，测试里换成假的。 |
| `shouldRecycleIndexLock({…})` | 函数 | 44 | .git/index.lock 该不该清：没有任何 git 进程在跑，锁文件修改时间又超过 2 分钟，就是死掉的 git 留下的死锁，清掉再提交；有 git 进程在跑说明有人在正常提交，只能等。 gitProcessCount：本机在跑的 git 进程数；lockMtimeMs：锁文件修改时间；nowMs：现在（都是毫秒）。数不清有没有 git 进程时（传 undefined 或非数字）当作还在跑，不清锁。 |
| `recycleIndexLockCommand(lockPath)` | 函数 | 54 | 清死锁那条命令：把 .git/index.lock 送回收站，不用 rm / del / Remove-Item 直接删。只给成员照着跑，风自己不执行；跑之前先按 shouldRecycleIndexLock 判定确实是死锁。 |
| `cardWithRules(memberId, card, task)` | 函数 | 146 | 拼卡首规矩（口径照派满风 cardOf，对照表见 docs/诊断/内置派活收编派满风缺口.md「卡开头加的规矩」行）：所有成员的卡开头都加统一规矩：交回第一行写「状态：做完」或「状态：没做完：原因」、做完写提交号；有写范围（task.writeScope 非空且 task.readOnly 不是 true）的再加提交规矩——只用 git commit -m "<说明>" -- <文件> 提交、不 git add；碰到 .git/index.lock 被占，先看有没有 git 进程在跑，没有 git 进程且锁文件修改时间超过 2 分钟（死掉的 git 留下的死锁）就把锁送回收站再提交，有 git 进程在跑才照旧每 15 秒重试、最多等 10 分钟、不删锁；不启动、不操作浏览器（Marvis 换成「可以开 Edge…」那句）；删文件一律送回收站（附 Windows 自带 FileSystem + SendToRecycleBin 的写法，不写本机脚本路径），只有测试代码自己建的临时目录由测试收尾时自己删；单测只跑改动碰到的文件，不跑整个 tests/unit，不跑全量端到端。只读件（writeScope 空或 readOnly）不加提交那句，改带只读件规矩和判错前对规格那两句；有写范围的件加「有意行为先别改、停下交回」和「跑受影响单测」那两句；挂在任务中心上的件（center 为真）由任务中心验收后自己提交并回，卡首不加提交那句，受影响单测那句写成「交回前」；经 dispatch_task 直派、没挂中心的照旧加提交那句。所有件都带临时脚本清理和不放后台跑那句。Marvis 另加「先读 AGENTS.md」（现有那句）。 task：{ cwd?, exists?, writeScope?, readOnly?, center? }；cwd/exists 给 Marvis 那句用，缺了就不加。 |

### `server/run-commands.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createRunCommands(shared)` | 函数 | 118 | 建派活执行与命令这一块：派活、双方案、群消息、停下、命令分发都在里面。 shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。 |

### `server/sessions.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createSessions(shared)` | 函数 | 28 | 建会话登记这块：登记表、进程判活、对账、失联收口都在里面。 shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。 |

### `server/shutdown-orphans.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createShutdownOrphans(shared)` | 函数 | 10 | 建关机准备与孤儿任务重排这块：基座关停前广播收手，回在跑会话数给基座；风重启后第一次拿到任务中心状态，把对不上现有会话的在做任务放回队里重派。 shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。 |

### `server/state-emit.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createStateEmit(shared)` | 函数 | 11 | 建状态发射与节流这块：emitState 把派活状态发成 dispatch/state，停摆只在进出时补发（没变就不发）， tickCenter 跑一轮中心派活、跑完看停摆进没进出没出。 shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。 |

### `server/util.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `isRecord(value)` | 函数 | 2 | M9 派活插件：全文件通用的小工具：对象判定和取字符串。 |
| `str(value, fallback)` | 函数 | 6 |  |

### `server/watch-alert-text.mjs`

看门狗预警的给人看的话：按预警种类和领取记录上的结构化字段拼两行自然中文，第一行说发生了什么，第二行说已经怎么处理、要不要人来管。正文不写毫秒数、内部事件名和成员内部编号；原文留在任务中心领取记录的 watchAlert.detail 和任务事件里，后台排查看那边。已经自动处理好的（模型迟迟不开口、还在自动重问次数内这类）只记进任务事件，不弹提示条、不推群聊：quiet 为 true 时调用方不必再报。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `spanText(ms)` | 函数 | 35 | 静了多久说成人话：不到 1 分钟按 1 分钟，满 1 小时说几小时几分钟。 |
| `watchAlertNotice(input)` | 函数 | 130 | 拼一条预警的通知正文。 input.title 任务标题（没有就用任务号）；input.kind 预警种类（watch_alert 用领取记录上的 kind，hung 事件就是 hung）； input.alert 领取记录上的 watchAlert（可缺）；input.at 事件发生时刻，用来算静了多久；input.raw 原文，原样带回给后台排查。返回 { text, quiet, raw }：text 两行用 \n 分隔；quiet 为 true 表示已自动处理好，不弹提示条、不推群聊。 |
| `watchAlertQuiet(kind)` | 函数 | 145 | 这一种预警是不是已经自动处理好、不必打扰人。 |

### `server/worktrees.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createWorktrees(shared)` | 函数 | 20 | 建工作副本这块：按编号找工作副本路径、发话前钉恢复点、「回到这句之前」退文件都在里面。 shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。 |

### `session-registry.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SESSION_REGISTRY_FILE` | 常量 | 11 | 插件数据目录里存会话登记的文件：后台重拉后照它认领还活着的成员会话。 |
| `SESSION_PROBE_TIMEOUT_MS` | 常量 | 33 | 问成员插件「这个会话还在吗」，等这么久没回话就按失联收口（Marvis 那类没有 pid 的会话）。 |
| `normalizeSessionEntry(entry)` | 函数 | 36 | 登记里的一条：会话编号是键；pid 认不出记 0，重启时问成员插件判活，不直接判死。 |
| `upsertSessionRegistry(registry, entry)` | 函数 | 53 |  |
| `closeSessionRegistry(registry, sessionId)` | 函数 | 72 | 会话结束/超时/出错/作废：登记留一条 closed，别从盘上消失，重启也不能再认领。 |
| `removeSessionRegistry(registry, sessionId)` | 函数 | 81 |  |
| `parseSessionRegistry(text)` | 函数 | 96 |  |
| `serializeSessionRegistry(registry)` | 函数 | 125 |  |
| `sessionsToProbe(registry)` | 函数 | 133 | 登记里还没收口、又认不出 pid 的会话：这些只能靠成员插件说还活着。 |
| `isFinishedTaskStatus(status)` | 函数 | 146 | 任务中心这些状态代表已交回、作废：登记对账和在跑表的孤儿行都照它收口。 |
| `taskIdOfSession(sessionId)` | 函数 | 154 | 会话编号按 `m9-<任务号>` 起（index.mjs 的 startAndPrompt），这里反推回任务号去问任务中心。认不出任务号的不动：宁可多算一条在跑，也不误关一条正干着的会话。 |
| `closeOrphanRunningSessions(options)` | 函数 | 165 | 在跑表里的孤儿行：不在登记里（这一行是本程序在跑表自己记的，成员那边没有它的档案）、还没收口、对应任务在任务中心已经收口（taskFinished 回 true，查不到这件也算），一并置 closed，不再一直占着名额。返回被关的会话编号。 taskFinished 由调用方注入：任务中心怎么查、哪些状态算结束由它定，这里不另开接口。 |
| `isReleasedTaskStatus(status)` | 函数 | 211 | 这件在任务中心是不是已经离手（交回、通过、作废、卡住）。放回队里另按状态加领取记录判。 |
| `releaseFinishedDirectSessions(options)` | 函数 | 222 | 直派会话（dispatch_task 起的 m9-<任务号>）在任务离手以后要让出成员名额。会话进程交回一轮以后还活着，在跑表里一直记着 running：名额满了以后派给同一成员的活只能排进待派队列，队里又没人取，任务中心就一直记着在跑（t2105 就是这样卡住的）。只动派活自己登记的直派会话，任务中心派的会话由派活按离手关掉，这里不碰。返回让出的会话，调用方据此关进程、补派排着的活。 |
| `sessionStartAnswer(options)` | 函数 | 265 | 这条会话起没起来：在跑表里记着它、又没收口，就算起来了；派活已经记了失败就带着原因回。失败记录只认这次派活之后写下的（sinceMs）：同一个任务编号重派过，上一次的失败记录还留在表里，只按任务编号找会一上来就命中旧记录，真没起来也不放回队里（12-11 t2116）。 |
| `waitSessionStartConfirm(options)` | 函数 | 293 | 等会话真的起来：派出去了不算数，会话报到在跑（首条已经交出去）才算。 probe 每次回 { started: true } / { failed: true, reason } / 其它都当还没起来。到点还没起来回 ok:false 带原因，调用方据此把件放回队里，不再把任务挂在「在做」里干等看门狗。 |
| `reconcileSessionRegistry(options)` | 函数 | 325 |  |

### `state.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMBER_COOLDOWNS_FILE` | 常量 | 34 | 插件数据目录里存成员冷却的文件：风重启后照它恢复，过恢复时刻的读回时丢掉。 |
| `createDispatchState(options)` | 函数 | 44 |  |
| `viewState(state)` | 函数 | 84 |  |
| `setToneScript(state, scriptPath)` | 函数 | 121 |  |
| `setRunningSessions(state, sessions)` | 函数 | 127 |  |
| `setMemberCooldown(state, memberId, reason, until, now)` | 函数 | 136 | acp/state 是单会话事件；按 sessionId 合并，不能把同家其他会话冲掉。 |
| `memberCooldownOf(state, memberId, now)` | 函数 | 152 | 成员是不是还在额度冷却里：带 until 的到点自动过期，没 until 的写「额度恢复前」，得由外部清掉。 |
| `memberCooldownIds(state, now)` | 函数 | 167 | 当前挂着冷却的成员编号：过期条目顺手清掉；派活挑人时按它逐个问 memberCooldownOf。 |
| `upsertRunningSession(state, session)` | 函数 | 176 |  |
| `sessionExitInfo(payload, fallbackReason)` | 函数 | 206 | 会话退出时从状态事件里取退出原因和最后几行输出，给任务中心记「会话进程退出」。 |
| `reclaimLiveSessions(state, registry, isPidAlive)` | 函数 | 242 | 重启对账：pid 还活着的接回 runningSessions，认不出 pid 的留着等成员插件回答，死了的从登记里去掉，交回调用方照旧重排。 |
| `setQueuedTasks(state, tasks)` | 函数 | 286 |  |
| `beginPause(state, now)` | 函数 | 292 |  |
| `endPause(state, now, options)` | 函数 | 311 |  |
| `setReadOnly(state, value)` | 函数 | 341 |  |
| `serializeMemberCooldowns(state, now)` | 函数 | 348 | 冷却写盘：过恢复时刻的当场丢掉，不在盘上攒过期条目。 |
| `parseMemberCooldowns(text, now)` | 函数 | 362 | 读回冷却：过恢复时刻的丢掉；只认带原因的条目，坏数据不整盘拖垮。 |
| `recordOperation(state, payload)` | 函数 | 385 |  |
| `recordDispatchPlan(state, payload)` | 函数 | 400 | 派活记录：留下这次派给谁、用哪个模型、为什么这么派，供界面以后显示理由。 |
| `recordDispatchFailure(state, payload)` | 函数 | 421 |  |
| `recordDecisionRejection(state, message)` | 函数 | 441 |  |
| `setMcpServers(state, servers)` | 函数 | 447 |  |

### `tone-check.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `configuredScriptPath(options)` | 函数 | 22 |  |
| `runScriptCheck(scriptPath, text, deps)` | 函数 | 35 | 真脚本用法见脚本头：node 任务卡口吻检查.cjs <任务卡文件>，有问题逐行列出并以 1 退出。临时任务卡的读写与脚本执行都走调用方从基座拿到的受控能力（ctx.fs / resources.exec），本模块不直接导入 node:fs / node:child_process。 |
| `checkToneCard(text, options)` | 函数 | 273 |  |
