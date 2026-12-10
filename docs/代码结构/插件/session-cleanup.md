# session-cleanup

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/session-cleanup`（包名 `@feng/plugin-session-cleanup`）

设置页里的「清理帮手对话」：每天自动把派活用过、已经不用的帮手对话清掉，也能自己挑几条马上清；只碰风和 Marvis 干活留下的对话，用户在群里跟风聊天留下的会话和别的对话不列也不碰。

为什么这么做、怎么用：[README](../../../plugins/session-cleanup/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 清理帮手对话 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `member-feng:service`、`member-antigravity:service`、`member-marvis:service` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `session-cleanup/state`（`server/index.mjs:202`）
- `session-cleanup/auto-cleaned`（`server/index.mjs:467`）

订阅的事件（`ctx.on`）：

- `session-cleanup/command`（`server/index.mjs:428`）
- `dispatch/session-record`（`server/index.mjs:431`）
- `groups/session-deleted`（`server/index.mjs:434`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | iframe 入口留空：辅助蜂群对话清理的界面是进程内界面插件，在 client/ui/。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 7 | 辅助蜂群对话清理：设置页里的一节，只列派活时风、Antigravity、Marvis 开的对话。 |

### `client/ui/session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CleanupSession` | 接口 | 15 |  |
| `CleanupDeleted` | 接口 | 27 | 清掉的一条：只记哪家，结果那行按程序说能不能还原。 |
| `CleanupKept` | 接口 | 33 | 选了却没清的一条：清理脚本按保护规则留下，原因只取第一句。 |
| `CleanupState` | 接口 | 39 |  |
| `cleanupFailureText(what, raw, next)` | 函数 | 99 | 清理没成的那句：what 是「没能读到帮手对话列表：」这类开头，next 是「。重启风再试」这类下一步；原因里已经说了再试、稍后、重启，就不再补 next。 |
| `useCleanup()` | 函数 | 160 |  |
| `startSessionCleanup(host)` | 函数 | 183 |  |
| `toggleSelected(id)` | 函数 | 242 | 只挑风、Antigravity、Marvis 的编号，一次命令只发这些；Claude 的对话永远不进参数。 |
| `setSelectedAll(selected)` | 函数 | 252 |  |
| `cleanSelected(ids, retry)` | 函数 | 261 | 后端一遍演示、一遍真删；点一次按钮就走完两步。retry 是出错时让人再点的那个按钮。 |
| `cleanCli(cli)` | 函数 | 280 | 汇总某一行的「全部删除」：只删这一家可清理的，走 cleanSome，和「清理选中的」一个做法。 |
| `cleanAll()` | 函数 | 287 | 「全部删除」：后端 cleanAll 先演示一遍、再带 confirm 真删，点一次按钮就走完两步，不弹确认框。 |

### `client/ui/SessionCleanup.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SessionCleanupPanel()` | 函数 | 57 | 设置页里的「清理帮手对话」（参考包第 2 节）：先按程序各一行汇总，每行一个「全部删除」只删这一家的，下面一个「全部删除（N 条）」删全部成员的，点一次就清干净；清完按程序说能不能还原，留下的按原因数条数。原来一条一行的表收进默认收起的「按条挑」。 Claude 和你自己跟风聊的对话根本不进这里。 |

### `client/ui/summary.ts`

清理帮手对话的汇总和归拢（参考包「清理帮手对话」第 2 节）：按程序各一行写条数和大小，清完按程序说清能不能还原，留下的按原因数条数，不逐条列。只认派活时风、Antigravity、Marvis 开的对话。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `isExecutionCli(cli)` | 函数 | 21 |  |
| `cliLabel(cli)` | 函数 | 26 | 界面上的程序名；认不得的照原样。 |
| `SummaryRow` | 接口 | 40 |  |
| `summarize(sessions)` | 函数 | 50 | 按风、Antigravity、Marvis 的顺序各一行，只列有对话的。 |
| `cleanableCount(sessions)` | 函数 | 67 | 「全部删除（N 条）」的 N：三家可清理的加起来。 |
| `cleanableIdsOf(sessions, cli)` | 函数 | 72 | 汇总那行「全部删除」带的会话号：这一家状态是「可清理」的，Claude 和别家的一个不带。 |
| `summaryText(row)` | 函数 | 93 | 汇总那行「1690 条 · 411 MB」；读不到大小（0）只写条数。 |
| `cleanedText(deleted)` | 函数 | 99 | 清完那一行：风的进回收站能还原，另两家由它们自己删、不能还原；只写实际清到的。 |
| `KeptGroup` | 接口 | 112 |  |
| `groupKept(kept)` | 函数 | 118 | 留下的按原因数条数：只算三家的，先出现的原因排前面；没写原因的归「没说原因」。 |
| `keptText(groups)` | 函数 | 131 | 「留下 4 条：在跑 2 条、待派队列里还要接着用 1 条」；没有留下的回空串。 |

### `exec.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CLEANUP_PROCESS_TIMEOUT_MS` | 常量 | 7 |  |
| `createProcessExecutor(exec)` | 函数 | 10 | 把基座的 exec.run 适配成清理命令用的执行器：程序、参数、超时不变。 |

### `scripts/清理辅助蜂群会话.cjs`

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_ID` | 常量 | 12 |  |
| `SESSION_CLEANUP_COMMAND_EVENT` | 常量 | 13 |  |
| `SESSION_CLEANUP_STATE_EVENT` | 常量 | 14 |  |
| `SESSION_CLEANUP_AUTO_CLEANED_EVENT` | 常量 | 15 |  |
| `DISPATCH_SESSION_RECORD_EVENT` | 常量 | 16 |  |
| `GROUPS_SESSION_DELETED_EVENT` | 常量 | 18 | 群会话彻底删掉的事件名，和 |
| `SCRIPT_NOT_SET_MESSAGE` | 常量 | 19 |  |
| `CLEANUP_TIMEOUT_MS` | 常量 | 20 |  |
| `AUTO_CLEANUP_FIRST_DELAY_MS` | 常量 | 21 |  |
| `AUTO_CLEANUP_INTERVAL_MS` | 常量 | 22 |  |
| `collectGroupSessionIds(ctx, groupSessionId)` | 函数 | 42 | 在清理清单里找这个群会话派出去的条目号；没登记的、坏行、别的群的、没写 groupSessionId 的都不收。 |
| `parseJsonLines(stdout)` | 函数 | 118 |  |
| `normalizeRow(row)` | 函数 | 133 |  |
| `buildCleanupArgs(op, sessionIds)` | 函数 | 150 |  |
| `readScriptPath(ctx, resources)` | 函数 | 169 |  |
| `handleSessionCleanupCommand(ctx, resources, payload, dependencies)` | 函数 | 266 | 演示只要计划；确认那遍拿计划按成员真删，仍在同一条串行队列里。 |
| `registerDispatchSession(ctx, resources, payload, dependencies)` | 函数 | 378 |  |
| `handleGroupSessionDeleted(ctx, resources, payload, dependencies)` | 函数 | 400 | 群会话彻底删掉：拿清单里属于它的条目号，走 cleanSome 的真删路径，和手工挑几条同一串行队列。 |
| `default(ctx, resources, dependencies)` | 函数 | 414 |  |
