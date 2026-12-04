# session-cleanup

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/session-cleanup`（包名 `@feng/plugin-session-cleanup`）

设置页里的「清理帮手对话」：每天自动把派活用过、已经不用的帮手对话清掉，也能自己挑几条马上清；只碰风和 Marvis 干活留下的对话，别的对话不列也不碰，清掉的进回收站。

为什么这么做、怎么用：[README](../../../plugins/session-cleanup/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 辅助蜂群会话清理后端 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `mount()` | 函数 | iframe 入口留空：辅助蜂群对话清理的界面是进程内界面插件，在 client/ui/。 |

### `client/ui/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 | 辅助蜂群对话清理：设置页里的一节，只列风和 Marvis 的辅助蜂群对话。 |

### `client/ui/session.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CleanupSession` | 接口 |  |
| `CleanupKept` | 接口 | 选了却没清的一条：清理脚本按保护规则留下，原因只取第一句。 |
| `CleanupState` | 接口 |  |
| `useCleanup()` | 函数 |  |
| `startSessionCleanup(host)` | 函数 |  |
| `toggleSelected(id)` | 函数 | 只挑风和 Marvis 的编号，一次命令只发这些；Claude 的对话永远不进参数。 |
| `setSelectedAll(selected)` | 函数 |  |
| `cleanSelected(ids)` | 函数 | 后端一遍演示、一遍真删；点一次按钮就走完两步。 |

### `client/ui/SessionCleanup.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SessionCleanupPanel()` | 函数 | 设置页里的辅助蜂群对话组：单选、全选、一键清理，Claude 等对话根本不进这张表。 |

### `exec.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CLEANUP_PROCESS_TIMEOUT_MS` | 常量 |  |
| `createProcessExecutor(exec)` | 函数 | 把基座的 exec.run 适配成清理命令用的执行器：程序、参数、超时不变。 |

### `scripts/清理辅助蜂群会话.cjs`

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PLUGIN_ID` | 常量 |  |
| `SESSION_CLEANUP_COMMAND_EVENT` | 常量 |  |
| `SESSION_CLEANUP_STATE_EVENT` | 常量 |  |
| `SCRIPT_NOT_SET_MESSAGE` | 常量 |  |
| `CLEANUP_TIMEOUT_MS` | 常量 |  |
| `AUTO_CLEANUP_FIRST_DELAY_MS` | 常量 |  |
| `AUTO_CLEANUP_INTERVAL_MS` | 常量 |  |
| `parseJsonLines(stdout)` | 函数 | 清理脚本 --json 是一行一个 JSON；坏行跳过，不让一条坏记录挡住整张列表。 |
| `normalizeRow(row)` | 函数 |  |
| `buildCleanupArgs(op, sessionIds, confirmed)` | 函数 |  |
| `readScriptPath(ctx, resources)` | 函数 |  |
| `handleSessionCleanupCommand(ctx, resources, payload, dependencies)` | 函数 | 一次命令只跑脚本一次；确认标记只决定这次带不带 --dry-run。 |
| `default(ctx, resources, dependencies)` | 函数 |  |
