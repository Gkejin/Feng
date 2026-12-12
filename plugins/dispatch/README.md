# 派活（dispatch）插件

把任务中心里能领的活替成员领出来、起会话做完再交回去：挑人、名额、出稿、停下、卡死收尾、停摆判定和给各角色的 MCP 工具都在这，是任务中心真正干活的发动机。

## 已实现

| 功能 | 现状与为什么 |
| --- | --- |
| 派给成员 | 有能领的活、有空位的成员，就替成员领一件、备好工作目录、起会话；会话说完自动把改动交上去等验收。只经任务清单的「任务中心」服务读写，起会话、建工作副本、跑 git 都由插件注入（`center-dispatch.mjs`、`server/index.mjs`） |
| 方案并行稿 | 命中方案规则的活，先由几家各出一份方案（只出方案不动手），稿齐了交给整合的那家合成一份，原稿跟着交付留着；没出成的那家写明原因照样整合，几家都没出成记失败换人（`center-dispatch.mjs` 出稿与整合话术、`concurrency.mjs` 双方案代价卡） |
| 按规矩挑成员 | 代码、脚本、测试类的活只派给风；本机没登记或只给测试用的假成员不进候选；点了名的照点名派；这件失败过的成员本轮不挑。只算内存里的表，不碰插件、不读盘（`center-wiring.mjs` 在岗表、`member-fit.mjs`） |
| 名额和停派原因 | 每个成员有并发上限，在休息的一个空位都不给，否则上限减去在跑的；名额满、在休息、没在岗都写清原因，界面里能顺着提示去改（`concurrency.mjs` 计数与提示、`center-wiring.mjs` 空位计算） |
| 失败换人换模型 | 会话出错照原因认：起不来、没登录、额度用完、被人叫停、中途崩。记下原因、下回换人换模型，没登录和额度用完的不再派给同一个人（`center-dispatch.mjs`） |
| 接着做与并回 | 通过了就并回去，看会话策略、依赖和写范围决定能不能在同一个会话接下一件；改代码的活在副本里做，通过后记合并结果，有冲突留给人定（`center-dispatch.mjs`、`center-wiring.mjs`） |
| 交付收集 | 改了哪些文件由程序从 git 状态／起点差异收，本次新生成的文件单列，不靠模型自己报，弱模型也不会漏交、报错文件（`delivery.mjs`） |
| 停下会话 | 右栏点停下：先清镜像、再软停（ACP 取消），等不到就硬停，最后放回排队，任务不被作废，做了一半的改动留在原处；找不到会话时只把任务放回排队（`server/index.mjs` 停下命令） |
| 预警与受控停止 | 收到任务中心疑似卡死或看门狗预警时只通知上级并保留现场与工作目录，绝不擅自结束进程树或丢弃工作副本；只有收到上级下达的停会话决定或用户手动点停下时，才按进程创建时刻核对后结束进程树，编号被复用的不误杀（`server/sessions.mjs`、`server/index.mjs`） |
| 停摆 | 连着三轮有件却一件没派出就算停摆，原因取这几轮跳过最多的那条；派出一件就解除；进出停摆补发一次状态（`center-dispatch.mjs` 停摆窗口、`server/index.mjs` 停摆补发） |
| 会话登记与重启认领 | 会话按编号收口，结束、超时、出错、作废都落 closed，不再算在跑；重启后照登记认领还活着的会话，认不出进程的问成员插件判活（`session-registry.mjs`、`state.mjs`） |
| 等交回 | 派完活调它等交回，按间隔查任务中心，交回、失败、久无动静、超时都回来；风没开、管道断了只当还没交回，下一拍重连再查，绝不报错退出（`mcp/wait.mjs`） |
| 离线待写补写 | 风没开时，派活和改动作记进待写文件，风打开后按先后补写；查看走只读库；库不在、被占、读不出都退回记待写，不静默写坏（`mcp/offline.mjs`、`mcp/replay-journal-direct.mjs`、`mcp/direct.mjs`） |
| MCP 工具 | 按角色发不同工具清单：主脑原有派活、查任务、发群消息；调度能发布、改、作废、验收、退回、换人、看全部、暂停领活、接着领活、下达看门狗处置；辅助蜂群只看任务卡、报卡住、报进展、查知识库，看不到改任务的工具；谁都能查知识库，主会话还能把题交给 Gemini（`mcp/core.mjs`） |
| 项目规则提醒 | 不会自己读 AGENTS.md 的成员（Marvis），派活卡开头提醒先读仓库根那份；风、Claude Code、Codex、Antigravity 自己会读，不重复加（`server/index.mjs`） |
| 出新版 | 改 Feng 源码的活并回去后，排队出一次本机测试版（只跑受影响的检查、出差量包），跑腿程序用风自己带的 Node 起，记录里卡在哪一步用日常话说（`self-release.mjs`、`self-release/runner.mjs`） |
| 口吻检查 | 任务卡口吻检查脚本，有问题逐行列出（`tone-check.mjs`） |
| 事件驱动派活 | 不挂 30 秒主轮询：任务中心状态帧、会话起停、命令回执、交回收尾各推一拍（`tickCenter`），镜像续租在 ACP 回帧上按节流走，被挡下的待派件在队列变化和空位事件上重试；静默会话探测只还有会话在跑时按需挂一个单次定时器，会话全结束就清掉，空闲时零 `setInterval`（`server/index.mjs`） |
| 当场推派活方 | 成员交回、任务中心报失联／卡住／没进展／疑似卡死、空位补位补上了活，都当场推给派活方那个对话（镜像收了就照派活记录里的 `requesterConversationId`），查不到派活方的发一条通知，不再等下一拍轮询（`server/index.mjs`） |
| 暂停与只读开关 | 两个全局开关和暂停事件；暂停时停下在干活的成员、排队的件不动（`state.mjs`） |

## 结构

- `center-dispatch.mjs`：派活主循环，领活、起会话、交回、方案并行稿、停摆判定。
- `center-wiring.mjs`：把任务中心服务、派活规则、成员会话、工作副本和 git 拼成派活要的那几样。
- `concurrency.mjs`：并发计数、提示文案、双方案代价卡，纯函数不碰进程和存储。
- `member-fit.mjs`：挑成员前按活的类型和本机名单划人选。
- `delivery.mjs`：交付收集，git 给改动、受控读文件补本次新文件。
- `session-registry.mjs`、`state.mjs`：会话登记、重启认领、暂停与开关状态。
- `mcp/`：MCP 工具（`core.mjs`）、等交回（`wait.mjs`）、离线待写与补写（`offline.mjs`、`replay-journal-direct.mjs`、`direct.mjs`）、知识库直查（`knowledge-direct.mjs`）、管道连接（`server.mjs`）。
- `self-release.mjs`、`self-release/runner.mjs`：出新版的跑腿和记录。
- `server/index.mjs`：插件后端接线，MCP 工具后端、停下与卡死收尾、暂停/只读开关、项目规则提醒。
- `server/util.mjs`：通用小工具，规则卡和 `.git/index.lock` 死锁判定的共用取数。
- `server/rules-card.mjs`：规则卡和 `.git/index.lock` 死锁判定。
- `server/sessions.mjs`：会话登记、进程判活、对账与失联收口，按下面「服务端怎么拆块」的写法挂在 `shared.sessions` 上。
- `server/mirror.mjs`：任务中心镜像与同步。
- `server/notices.mjs`：通知与推送。
- `server/center-followup.mjs`：中心提交跟踪、换人重派与启动失败兜底。
- `server/members-health.mjs`：成员、Magpie、额度与健康。
- `server/state-emit.mjs`：状态发射与节流。
- `server/shutdown-orphans.mjs`：关机准备与孤儿任务重排。
- `server/worktrees.mjs`：工作副本、检查点与退回文件。
- `server/plan-start.mjs`：派活计划、成员容量、额度闸门与启动链。
- `server/run-commands.mjs`：派活执行、双派、群消息与命令。
- `client/index.mjs`：界面入口，这一阶段还没做界面。

## 服务端怎么拆块

`server/index.mjs` 是插件入口，只管接线和还给基座要的东西；一块功能拆进 `server/<块>.mjs`，导出 `create<块>(shared)` 工厂，`apply` 开头建一次、挂在 `shared.<块>` 上。

`shared` 是各块共用的那一份东西，在 `apply` 开头建好：

- `ctx`、`resources`：插件上下文和基座给的资源，原样放进来。
- `state`：派活状态（`state.mjs` 的 `createDispatchState()`），在跑的会话、待派队列都在里面。
- `pluginDataDir`：插件数据目录，会话登记这类要落盘的东西写在它下面。
- `SCHEDULER_ACTOR` / `DISPATCHER_ACTOR`：调度、派活两个身份，只读对象，所有块共用一份。
- `centerDispatcher`、`centerMirror`：中心调度器和「会话编号 → 任务中心镜像行」的表。跟着块走的可变数据先挂在这里，块和本体共用同一份，不各自复制。
- 还没拆成块的公共动作和常量（`durationFromResources`、`fileFor`、`emitState`、`emitNotice`、`centerOf`、`tryDispatch`、`ACP_COMMAND_EVENT`）：先挂在 `shared` 上，块要用就经 `shared` 取，不另抄一份；等它们各自的块拆出去，再挪进 `shared.<块>`。
- `shared.<块>`：各块工厂返回的函数表，例如 `shared.sessions` 就是 `server/sessions.mjs` 的 `createSessions(shared)`。

三条规矩：

- 块之间、块和还留在 `index.mjs` 里的代码之间，一律在**调用时**经 `shared.<块>.<函数>()` 取，不在建工厂时取一份存着——块按顺序建，先建的块不能抓着后建的块不放。
- 闭包里可变的局部变量搬进工厂内部，或者放到 `shared` 上；同一个东西只有一份，不复制成两份。
- 新块照这个写法接：`server/<块>.mjs` 导出 `create<块>(shared)`，返回要对外用的函数表；`index.mjs` 里写 `shared.<块> = create<块>(shared)`，再把原来那些调用点改成 `shared.<块>.<函数>()`。已经拆出去的块：`server/util.mjs`、`server/rules-card.mjs`、`server/sessions.mjs`、`server/mirror.mjs`、`server/notices.mjs`、`server/center-followup.mjs`、`server/members-health.mjs`、`server/state-emit.mjs`、`server/shutdown-orphans.mjs`、`server/worktrees.mjs`、`server/plan-start.mjs`、`server/run-commands.mjs`。

`shared.sessions` 这张表：`restore`（起来读回登记、认领还活着的会话）、`noteSessionStarted` / `noteSessionEnded` / `noteSessionAlive` / `forgetSessionAlive` / `noteSessionError`（会话起停与判活）、`forgetSession` / `forgetDeletedSession` / `forgetUnexpectedExits` / `unexpectedExitSnapshot`（收口清理）、`rememberCenterSession` / `takeStartupRedispatch`（调度器的会话表）、`reportProcessExited` / `handleHungEvents` / `isSessionAlive` / `anyAlive` / `entryAliveNow` / `registryEntryOf` / `entries` / `asksMemberAlive` / `suppressExit`（进程与登记）、`waitSessionStopped` / `settleStopWaiters` / `stopTimeouts`（等会话停下）、`probeSilentSessions` / `reconcileSessions`（问活与对账）、`dispose`（卸载清理）。

## 计划开发

- 派活插件还没有界面：状态栏、命令面板入口和开关卡片留给前端阶段（`client/index.mjs` 里写明）。
