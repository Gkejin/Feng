# 摸底：经风后台派给 Antigravity 的件不起会话、不报错，租期却一直被续

只查没改，2026-12-05。没启动风、没关风、没碰 agy 进程、没发派活、没动浏览器。行号取当前工作副本（12-04 13:44 测试版）；内存里的派活状态读不到，凡涉及运行态的写「未核实」。

## 现象

12-05 02:15 主助手用 `dispatch_task`（不带 taskId，memberId=antigravity）回执 `status:sent`。任务中心建了 `mcp-63832-1796408126050`，标 antigravity 在做（`claim.bySelf=true`、`activeMs=0`）。一小时里没有文件写出、进展没动，`leaseUntil` 却从 `1796412450223` 续到 `1796413470527`（约 17 分钟，对得上每 60 秒续一次、每次把租期往后推 60 秒）。本机两个 agy acp 进程（12-04 16:24 起）的 `%USERPROFILE%/.gemini/antigravity-cli/log/acp-server-20261204_162423-43872.log` 在 12-04 16:54 之后只有每 6 分钟的 `fetchAvailableModels`/`loadCodeAssist`，没有任何 `session/new` 或会话轮次，日志目录里也没有 02:15 前后新起的 acp-server 文件——**这次派活没有真正拉起一条 agy acp 会话**（日志为证；派活侧内存态未核实）。

## 一、派给 antigravity 走哪条路（文件:行号）

1. `plugins/dispatch/mcp/core.mjs:796-817 commandFor` 把 `dispatch_task` 转成 `dispatch/command`：`{op:'dispatch', memberIds:['antigravity'], …}`；没带 taskId 时由 `core.mjs:1510-1512` 补 `mcp-{pid}-{Date.now()}`（pid 63832 → `mcp-63832-1796408126050`）。`core.mjs:1515` 经 `sendDispatch` 发出，`core.mjs:1519` 用 `dispatchOutcome(reply, taskId)` 出回执。
2. `plugins/dispatch/server/index.mjs:2683-2684` `op==='dispatch'` → `dispatchTask`（`:2106`）。
3. `dispatchTask` 在 `:2231` 调 `publishToCenter` 把中心那件建出来（pinnedMember=antigravity、`fromDispatch:true`、镜像 `source:'publish'`、`doing:false`），`:2232` 调 `markCenterDoing` 立刻标「在做」。
4. `markCenterDoing`（`:1009-1020`）调 `center['startBySelf']`：`plugins/task-board/center.mjs:963-1010` 把任务置 `claimed`、`claim.bySelf=true`、`leaseUntil=now+SELF_LEASE_MS`（4 小时，`center.mjs:33`）；`index.mjs:1020` 据此把 `mirror.doing=true`。**这一步在成员会话起没起来之前就做了。**
5. `dispatchTask` 在 `:2285` 调 `tryDispatch(config, prompt)`。`tryDispatch`（`:1697-1760`）依次查在岗、休息、额度、并发、Magpie 探活；都过就在 `:1758` 调 `startAndPrompt(config, prompt)`，**返回 true 就完事，不等会话真的起来**。
6. `startAndPrompt`（`:1863-1903`）：`:1883` `noteSessionStarted` 先在内存登记里造一条「会话在跑」；`:1884` `emitAcp('start')` 发 `acp/command`（`emitAcp` 见 `:1540-1547`），`:1896` `emitAcp('prompt')` 发话题。这两发都是 `ctx.emit`，发完即忘。
7. `plugins/acp-driver/server/index.mjs:22,41` 把 driver 挂到 `acp/command`；真正在 `plugins/acp-driver/driver.mjs:2049-2087 apply` 里 `void handle(record).catch(...)` 收命令。`handle`（`:2042-2053`）排队后进 `start`/`prompt`。`start`（`:1543-1790`）按 `member-registry` 的 `resolveLaunchWithOverrides` 取 agy 启动参数、`resources.job.spawn`（`:1666`）、`initialize` → `session/load|resume|new`（`:1705-1735`）。Antigravity 的启动配置在 `plugins/member-registry/registry.mjs:214-227`（`antigravity` 与 `antigravity-claude` 共用一条 agy acp）。成员插件 `plugins/member-antigravity/server/index.mjs:1-7` 自己不起进程，只做会话删除后的记录清理。

一句话：**MCP 回执 → 派活先标「在做」→ 发 acp 事件就返回，全程没有一条「会话真的建起来了」的握手把结果回传给派活和回执。**

## 二、为什么没起会话也没报失败

1. **回执 `sent` 只是「事件投递成功」，不是「派成了」。** `dispatchOutcome`（`core.mjs:948-968`）从中心回执快照里按 taskId 找 `dispatchFailures`（`:955`）、`deferredTaskIds`（`:958`）、`dispatchRecords`（`:959`）；三样都没有就回 `status:'sent', isError:false`（`:963-967`）。`dispatchRecords` 只有在 `rulePlan!==null` 时才由 `recordDispatchPlan`（`index.mjs:2262-2270`）落；派活规则服务不可用、`planOf` 回 null（`index.mjs:2059-2101`）就不落 record → 一定报 sent。也就是说 `sent` 既不证明会话起了，也不证明没起。
2. **派活侧是发完即忘。** `emitAcp`（`index.mjs:1540-1547`）只 `ctx.emit`，`startAndPrompt`（`:1883-1896`）发完 start/prompt 就返回；`tryDispatch`（`:1758`）不等结果。派活侧无从知道 acp-driver 那边成没成。
3. **acp-driver 起不来只发一条 attention，不写派活失败。** `driver.mjs:2069-2087` 的 `void handle(record).catch`：除了 `cwdNotified`/`sessionUnavailable` 静默跳过（`:2072-2077`），别的失败只 `emit(MEMBER_ATTENTION_EVENT, {reason:'aborted', title:'ACP 命令失败'})`（`:2078-2087`）。这条事件不写 `dispatchFailures`、不回 `dispatch_task` 回执、也不动任务中心状态。因此 `dispatchOutcome` 永远看不到失败 → 不报错。
4. **即便 `start` 卡在半路，也没有超时把「在做」收掉。** `start`（`driver.mjs:1543-1790`）里 `initialize`/`session/new` 走 `createRpc.request` 的超时（`driver.mjs:305-313`）；这次究竟卡在哪一步真值未核实（日志里 02:15 前后没有新起的 acp-server 文件，倾向于没走到 `spawn`，或 `spawn` 前被 `canMove`（`:1103-1108`，暂停时 `queueWhilePaused` 静默排队、`:1263-1268`）挡下）。但无论哪种，`startBySelf` 已经把中心件标成「在做」、`sent` 已经发出，没有任何路径回退这两件事。
5. **antigravity 不在问活名单里。** `index.mjs:333 PROBE_ALIVE_MEMBERS = new Set(['marvis'])`，只有 marvis 会发 `probe-alive` 帧回 `acp/state`；`probeSilentSessions`（`:700-709`）对 antigravity 不探活，`memberAliveSessions`（`:626-631`）也收不到它的回帧。这条本该发现「会话不在了」的通道对 antigravity 是关着的。

## 三、谁在续这件中心件的租期

**是派活插件自己，按 60 秒一次续的，不是 Antigravity 会话。**

- `plugins/dispatch/server/index.mjs:2811-2815` 每 30 秒一拍，拍里调 `syncCenterMirrors()`。
- `syncCenterMirrors`（`:1023-1042`）遍历 `centerMirror`：`mirror.doing===true`（第一步 `markCenterDoing` 已置）且会话在 `state.runningSessions` 里状态不是 `closed`（`:1031-1033`）时，每 `MIRROR_RENEW_EVERY_MS=60_000`（`:868`）调一次 `center['renew']`（`:1037`）。**判断「会话还活着」只看 runningSessions 里有没有被标 closed，不看有没有真实会话、有没有进展、有没有心跳。**
- `runningSessions` 那条「在跑」是 `noteSessionStarted`（`:380-405`）在发 acp 事件时**当场**造的，早于会话真正建立；由 `:1883` 调用。真正会把它标 closed 的只有 `reconcileSessionRegistry`（`plugins/dispatch/session-registry.mjs:136-170`，经 `index.mjs:2814 reconcileSessions → :710-747`）：靠 `sessionAlive`（即 `entryAliveNow`，`index.mjs:611-625`）或任务到终态。`entryAliveNow` 对「有 pid 且进程还活着」判真（`:615-620`）——本机那两个 16:24 起、仍在跑的 agy 进程正好会让这条判真；antigravity 又不在问活名单（上节 5），拿不到「会话不在了」的回帧。于是既没进程退出事件、也没问活结果来收口，runningSessions 一直不 closed。
- `renew`（`plugins/task-board/center.mjs:1121-1136`）只做一件事：`found.task.claim.leaseUntil = now + LEASE_MS`（30 分钟，`center.mjs:31`）；它不校验会话、不校验心跳。`activeMs=0` 也对得上——`activeMs` 只在 `heartbeatAt` 分支累加（`center.mjs:1076`），这次没有任何心跳。
- 中心自己的兜底也管不着：`sweep`（`center.mjs:1773,1855-1908`）对 `bySelf=true` 的件用 `SELF_LEASE_MS`（4 小时，`:1857`）判心跳断、用 `leaseUntil` 判过期（`:1906-1908`），而 `renew` 每 60 秒把 `leaseUntil` 顶到未来 30 分钟，永远到不了期；心跳字段 `heartbeatAt` 压根没写，走 `:1906` 那条又被续租挡掉。

即：**派活插件把「自己记着的一条在跑会话」当成活的，按时续中心那件的租；会话从未建起来，也没有任何机制把「没建起来」回写，于是租期一直被续。**

## 四、改法对比（各自代价）

| # | 改法 | 动哪里 | 效果 | 代价 |
| --- | --- | --- | --- | --- |
| A | **起不来当场报失败**：`start`/`prompt` 失败回写派活与 MCP 回执 | driver 失败时 `emit` 一条派活失败事件（`driver.mjs:2078-2087`），派活侧收到 → `recordDispatchFailure`（`index.mjs:2133`）+ 中心那件标失败/作废，`dispatchOutcome` 因此报 failed 带原因（`core.mjs:955`） | 主助手当场知道没派成、能重派；不再「sent 了却没影」 | 要新增 driver→dispatch 的失败事件与契约（`packages/contracts`），`start` 每步失败要带 taskId/sessionId；改变 MCP 回执语义，调用方要能接 failed；`cwdNotified`/`sessionUnavailable` 两种静默（`driver.mjs:2072-2077`）要定是否也报 |
| B | **会话没动静就不续租**：`syncCenterMirrors` 续租前要求会话真的活跃 | `index.mjs:1023-1042` 续租条件加上「有 `acp/state` 回帧 / `memberAliveSessions.has(sessionId)`（`:626`）/ 会话有轮次进展」，把 antigravity 也纳入 `PROBE_ALIVE_MEMBERS`（`:333`）让它回 `probe-alive`；没回帧超过 `probeTimeoutMs` 就 `continue`、不续 | 中心件不再被空续；租期到期由中心 sweep 标失联、放开文件（`center.mjs:1906-1908`），不再假装在跑 | 要给真 acp 会话补「报仍在跑」的回帧通道（现只有 marvis，`index.mjs:333`）；antigravity 的 acp 是否支持探测帧未核实，可能改用进程 pid 存活判（`entryAliveNow:615` 已有，但两个残留进程会误判真）；续租频率/宽限期要调，避免真长任务被误判失联 |
| C | **超时放回**：派出去 N 分钟没有任何交回/进展就自动放回队里重派 | 在 `syncCenterMirrors`（`:1023-1042`）或中心 sweep 里给 `source:'publish'` 的镜像加「派出 `startedAt` 起 N 分钟 `activeMs===0` 且无会话回帧」→ `center['reassign']`（放回 open）+ 关掉该 runningSessions 条目 | 死件不会一直挂着，能自动重派给别人 | 要定 N 与「真正慢活」的界限，误放会造成同一件两个会话同时做（写范围撞车）；放回要连 `centerMirror`（`index.mjs:1027`）、`deferredDispatches` 一起收口，跨派活/中心两处状态，一致性要测 |

推荐 **A + B**：A 让「起不来」当场可见（治「不报错」），B 让「没会话就不续租」（治「假活在跑」）；C 作为兜底，但先把 A、B 的回帧与失败通道补齐，再用更长的超时兜底，避免误放回。三处都只落在派活/acp-driver/task-board 三个插件内，不动基座。

## 五、要补的单测

1. `plugins/dispatch/mcp/core.mjs`：中心回执快照里对某 taskId 既无 `dispatchFailures`、又不在 `deferredTaskIds`、也无 `dispatchRecords` 时，`dispatchOutcome` 回 `status:'sent', isError:false`；有 `dispatchFailures` 时回 failed 带原因（锁住「sent 不代表派成」这条语义）。
2. `plugins/dispatch/server/index.mjs`：mock `startAndPrompt` 抛错/返回未起会话时，是否写 `recordDispatchFailure`、是否把 `centerMirror[sessionId].doing` 置回 false、中心那件是否被标失败（改法 A 的验收）。
3. `syncCenterMirrors`（`index.mjs:1023-1042`）：会话不在 `memberAliveSessions`、又无进展时，跑够窗口后 `center['renew']` 不再被调用；有回帧时照常续（改法 B 的核心断言）。
4. `PROBE_ALIVE_MEMBERS`（`:333`）与 `probeSilentSessions`（`:700-709`）：antigravity 加入后确实发 `probe-alive`、超时无 `acp/state` 回帧会把登记收 closed（改法 B 的探活验收）。
5. `plugins/task-board/center.mjs`：`renew` 对 `bySelf=true` 的件只改 `leaseUntil`、不写 `heartbeatAt`、`activeMs` 仍为 0（复现本报告现象，防回归误判）；补 `sweep` 在「`leaseUntil` 被反复续、`heartbeatAt` 缺席」时的行为断言。
6. `plugins/acp-driver/driver.mjs`：`start` 在 `initialize`/`session/new` 抛错时，`void handle(record).catch` 发的 attention 带 taskId/sessionId、`reason:'aborted'`（改法 A 要回写派活，先锁住现有事件内容再改）。
