# acp-driver

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/acp-driver`（包名 `@feng/plugin-acp-driver`）

通过 stdio 上的 JSON-RPC 管理 ACP 成员进程、会话和轮次。

为什么这么做、怎么用：[README](../../../plugins/acp-driver/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 成员连接 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `member-registry:registry` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `event`（`driver.mjs:535`）
- `acp/read-only`（`driver.mjs:1399`）
- `acp/pause`（`driver.mjs:1530`）
- `plugin/log`（`server/index.mjs:13`）
- `acp/traffic`（`server/index.mjs:62`）
- `acp-driver/traffic`（`server/index.mjs:75`）

订阅的事件（`ctx.on`）：

- `approvals/decision`（`driver.mjs:2529`）
- `groups/session-deleted`（`driver.mjs:2531`）：会话彻底删掉：先停掉它下面在跑的成员（session/cancel 并结束进程），再删文件夹。
- `commandEvent`（`driver.mjs:2534`）
- `member/attention`（`server/index.mjs:110`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | M5 不做界面：客户端入口留空，前端阶段从这里挂成员列表与执行条。 |

### `driver.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `defaultAgentArgs()` | 函数 | 88 |  |
| `defaultSessionCwd(dataDir)` | 函数 | 96 | 没指定工作目录的会话站在哪：成员进程是外部程序，站在「程序」文件夹里会让启动器换版改名被挡，所以只认数据文件夹，拿不到就用系统临时目录，任何情况下都不回落到 process.cwd()。 |
| `isDispatchNewSessionId(sessionId)` | 函数 | 128 | 派活编号直接进入 ACP 驱动时的前缀：`m9-mcp-…`（任务中心直派）、`center-<任务号>-<成员>-<时间>`（中心调度）。应用重启后驱动不认识这个编号，按老规矩会走 session/load、session/resume；这里认出它是派活新会话，不续接。群里成员会话走 ACP 驱动会话号或群会话号，不带这两种前缀，续接照旧。 |
| `createAcpDriver(ctx, resources, options)` | 函数 | 477 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources, options)` | 函数 | 30 |  |

### `traffic.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DEFAULT_TRAFFIC_LIMIT` | 常量 | 5 |  |
| `createTrafficRecorder(options)` | 函数 | 139 | 创建每会话一个环形缓冲的流量记录器。 options.limit 默认 500；options.onFrame 收到的是打过码的帧副本，抛错会被吞掉。 |
