# 派活（dispatch）插件：用法与结构

> 从原 `plugins/dispatch/README.md` 搬来；功能、要点和计划在 [docs/功能/dispatch.json](../功能/dispatch.json)。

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
