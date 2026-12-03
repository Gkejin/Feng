# acp-driver

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/acp-driver`（包名 `@feng/plugin-acp-driver`）

通过 stdio 上的 JSON-RPC 管理 ACP 成员进程、会话和轮次。

为什么这么做、怎么用：[README](../../../plugins/acp-driver/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | ACP 成员驱动 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `member-registry:registry` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `checkpoint.ts`

A1 检查点：每轮提示前留一份可回退的代码与对话快照。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CheckpointMode` | 类型 | A1 检查点：每轮提示前留一份可回退的代码与对话快照。 |
| `ConversationTurn` | 接口 |  |
| `CheckpointState` | 接口 |  |
| `CheckpointRecord` | 接口 |  |
| `createCheckpoint(state, mode, id)` | 函数 |  |
| `applyCheckpoint(checkpoint, current, requestedMode)` | 函数 |  |

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `mount()` | 函数 | M5 不做界面：客户端入口留空，前端阶段从这里挂成员列表与执行条。 |

### `driver.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `defaultAgentArgs()` | 函数 |  |
| `defaultSessionCwd(dataDir)` | 函数 | 没指定工作目录的会话站在哪：成员进程是外部程序，站在「程序」文件夹里会让启动器换版改名被挡，所以只认数据文件夹，拿不到就用系统临时目录，任何情况下都不回落到 process.cwd()。 |
| `createAcpDriver(ctx, resources, options)` | 函数 |  |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default(ctx, resources, options)` | 函数 |  |

### `traffic.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DEFAULT_TRAFFIC_LIMIT` | 常量 |  |
| `createTrafficRecorder(options)` | 函数 | 创建每会话一个环形缓冲的流量记录器。 options.limit 默认 500；options.onFrame 收到的是打过码的帧副本，抛错会被吞掉。 |
