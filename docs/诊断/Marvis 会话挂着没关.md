# 摸底：派活登记里 Marvis 挂着两个没关的会话

目的：派满风 12-05 每轮都报「Marvis：在跑 2，上限 2」，任务中心里又没有 Marvis 认领着的件，指定给 Marvis 的活一件也派不出去。查清这两个会话是哪两件、为什么没关、该在哪段代码关。

只读摸底，2026-12-05。没改代码、没启动风、没动浏览器。取数走派满风同一条路（`plugins/dispatch/mcp/server.mjs` 的 `connectPipeBridge` + `task-board/command` 的 `op:'state'`，回包里带 `dispatch/state`）。行号取当前工作副本（HEAD a8b04e0 + 工作区未提交改动）。

## 一、现状：runningSessions 三条，两条 Marvis

| 会话编号 | 成员 | status | 起始 | 最后一次动静 | 对应任务 | 任务现在 |
| --- | --- | --- | --- | --- | --- | --- |
| `m9-t525` | marvis | 无字段（= 还活着） | 12-04 13:58:16（任务中心日志 `static_loaded：会话 m9-t525`，第一条派活记录同一秒） | 派活侧 12-04 14:25:11（最后一条派活记录）；任务 14:42:49 收尾 | t525「查 Marvis 为什么不能操作风的界面、怎样放行」 | `accepted`（已完成），claim 为空，finishedAt 14:42:49 |
| `m9-t545` | marvis | 无字段（= 还活着） | 12-04 14:31:25（`static_loaded：会话 m9-t545`） | 派活侧 12-04 14:42:29（最后一条派活记录，超名额 `queued=true`）；任务 16:13:16 收尾 | t545「参考：对话产品怎么给会话自动起名、怎么显示谁在执行」 | `accepted`（已完成），claim 为空，finishedAt 16:13:16 |
| `m9-mcp-63832-1796372658887` | antigravity | 无字段 | 12-04 16:24:20（登记文件里的 startedAt） | — | 正常在跑 | — |

「没有 status 字段」本身就是线索：`plugins/dispatch/state.mjs:116-123`（`setRunningSessions`）和 `:124-141`（`upsertRunningSession`）只在 `closed`/`idle` 时才写 `status`，所以没 status = 这两行一直停在 running，本进程从没收到过它们的 closed 帧。

会话登记文件 `数据/设置/插件数据/dispatch/派活会话登记.json` 里只有一条：

```json
{ "taskId": "mcp-63832-1796372658887", "memberId": "antigravity", "sessionId": "m9-mcp-63832-1796372658887", "pid": 0, "startedAt": 1796372660034 }
```

**m9-t525、m9-t545 根本不在登记里。** 这是整件事的关键。

派满风受影响的地方：`派满风.cjs` 的 `marvisRound`（约 378-389 行）把「会话登记里 marvis 且 status 不是 closed 的条数」和「任务中心里 marvis 认领着的件数」取大者当在跑数，于是 `busy = max(2, 0) = 2`，上限 2，`free = 0`，一件也派不出去。

## 二、为什么没关上：四条该关的路，条条断

### 1. 派活侧没有「任务已收尾就关会话」这条路径

会主动发关闭的只有两处：右栏「停下」`stopTaskCommand`（`index.mjs:2583-2610`，软停 `cancel`、Marvis 硬停 `close`），和成员回的 closed 帧（`index.mjs:2932-2965` 收 `acp/state`，置 closed 后走 `noteSessionEnded` `:594-608`）。`syncCenterMirrors`（`:1023-1039`）只在一行已经 closed 时停续租，不反向去关。

t525、t545 在任务中心里 claim 是空的（没经调度领），是被主会话/指挥直接标成已完成的，从没点过「停下」→ 没有任何一处发过 close。

### 2. Marvis 侧也没发 closed 帧，会话还留在它自己的表里

`plugins/member-marvis/index.mjs` 只有 `cancel`（`:686-701`）和 `close`（`:702-723`）发 closed；`prompt` 只有「这一轮没有待审批的卡」才自动 `close`（`:678-681`）。`prompt` 的出错路径（驱动抛错，比如 Marvis 没开、连不上）没有收口，会话就停在 `status: 'running'`。

反证：插件卸载时 `:1019-1021` 会逐条 `emitState(id,'closed')` 再 `sessions.clear()`；派活侧那两行至今没被置 closed，说明 member-marvis 从这两条会话起之后没重载过——两条会话现在还挂在它的 `sessions` 表里，`activeCount` 数出来就是 2（`:533-543`）。审批队列是空的（`approvals/state` 的 queue 长度 0），所以不是卡在等审批，是那一轮 prompt 抛错后没收拾。

### 3. 登记对账只认登记里的条目，不认在跑表里的孤儿行

`plugins/dispatch/session-registry.mjs:136-170`（`reconcileSessionRegistry`）只遍历 `registry`，把「成员说会话不在了」或「任务中心说这件已终态」（`FINISHED_TASK_STATUSES` 含 `accepted`，`:17-31`）的登记收 closed，再顺手把 `state.runningSessions` 里同编号那行置 closed。这两条不在登记里 → 永远轮不到。

`plugins/dispatch/server/index.mjs:715-757`（`reconcileSessions`）更狠：`:736` 一句 `if (closedSessions.length === 0) return [];`，登记一条都没收的时候直接早退，连扫一眼在跑表都没有。它每 30 秒跑一次（`:2804-2813`）、每次收到任务中心状态也跑（`:2998`），跑得勤，就是收不到这两行。

### 4. 问活（判活）也只扫登记，孤儿行永远不会被问

`plugins/dispatch/session-registry.mjs:124-131`（`sessionsToProbe`）从登记里挑没 pid、没收口的；`plugins/dispatch/server/index.mjs:700-710`（`probeSilentSessions`）再过滤一遍发 `probe-alive`。Marvis 那类会话没有进程可查，全靠这一问：`plugins/member-marvis/index.mjs:758-772` 手上有这条就回一次 running 帧，没有就不出声，派活那边 20 秒（`session-registry.mjs` 的 `SESSION_PROBE_TIMEOUT_MS`）等不到就收口。**孤儿行不在登记里就永远不会被问**，所以「Marvis 还认不认这条会话」这件事没人核实过。

### 补：它们进登记那一步发生时，代码里还没有登记

登记写入是 `noteSessionStarted`（`index.mjs:380-410`），在 `startAndPrompt` 里调用（`:1902`）。这套登记是 12-04 18:22 的 51175d3「派活会话登记收口」才提交的，问活判活是 12-04 22:25 的 8b1fae4；这两条会话是 12-04 13:58 和 14:31 开的，开会话那一刻跑的还是旧代码，从没写进登记。登记文件 12-04 16:24:20 才第一次写下一条（那条 antigravity 的），也印证了这一点。

在跑表是纯内存（`state.mjs:51` 的 `runningSessions: []`），重启后只从登记认领（`reclaimLiveSessions`，`state.mjs:183-230`）。所以这两行**没有任何运行期路径能收掉**，只能等风重启。

## 三、改法

1. `plugins/dispatch/session-registry.mjs`（加在 `reconcileSessionRegistry` 之后，约 :170 后）新增导出 `closeOrphanRunningSessions({ state, registry, taskStatusOf })`：遍历 `state.runningSessions`，凡是不在登记里（或登记已 closed/idle）的行，按会话编号反推任务编号（`m9-<任务号>`，同 `派满风.cjs` 的 `sessionTaskId`），任务状态落在 `FINISHED_TASK_STATUSES`、或任务的 `claim.sessionId` 已经不是这条会话 → 置 `status: 'closed'`，返回编号列表。
2. `plugins/dispatch/server/index.mjs:715-757`（`reconcileSessions`）：在 `:730` 调完 `reconcileSessionRegistry` 后再调一次 `closeOrphanRunningSessions`，两批编号合并；`:736` 的早退改成「合并后为空才 return」。这样 `accepted` 的 t525、t545 下一拍（≤30 秒）就被收掉，派满风当场空出 2 个名额。
3. `plugins/dispatch/server/index.mjs:700-710`（`probeSilentSessions`）：候选补上「在跑表里有、登记里没有、没问过」的孤儿行，走同一套 `probe-alive`（`PROBE_ALIVE_MEMBERS` 已含 `marvis`，`:333`），20 秒没回话由 `:694` 的定时器触发 `reconcileSessions` 收口。管的是「任务还没终态、Marvis 却已经不认这条会话」。
4. `plugins/member-marvis/index.mjs:626-681`（`prompt`）：包 try/catch，驱动抛错时先把这条会话按失败收口（`emitState(id,'closed')` 并从 `sessions` 删掉），不留 `status: 'running'` 的哑会话占名额。dispose（`:1019-1021`）已经在发 closed，不用改。
5. 顺带（可选，做在 1-3 之后）：`packages/contracts/src/m9.ts:123-130` 的 `runningSessions` 行补 `taskId`、`startedAt`、`lastSeenAt`，界面和派满风不用再从会话编号抠任务号，也能直接显示「最后一次有动静」。要同步改 `state.mjs` 的 `setRunningSessions`/`upsertRunningSession` 和 `emitState`。

## 四、现在怎么恢复

重启风（后台 + 窗口）一次就干净：派活侧在跑表是内存态，重启后从登记重建，这两行不在登记里，不再算在跑；member-marvis 的 `sessions` 表也跟着重建，不再挡新会话。不改代码也能用这条。
