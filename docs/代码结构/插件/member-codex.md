# member-codex

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-codex`（包名 `@feng/member-codex`）

Codex 成员：生成 codex exec 的无界面启动参数、登录体检命令，解析命令输出，删会话时清自己的对话记录

为什么这么做、怎么用：[README](../../../plugins/member-codex/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | Codex 命令行成员 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | 无 |
| 提供的服务 | 无 |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `plugin/log`（`server/index.mjs:42`）

订阅的事件（`ctx.on`）：

- `groups/session-deleted`（`server/index.mjs:68`）

## 文件

### `history.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CODEX_SESSIONS_DIR` | 常量 | 13 |  |
| `samePath(left, right)` | 函数 | 24 | 两个路径是不是同一个目录：分隔符和结尾斜杠不计，Windows 上不分大小写。 |
| `isInsideDir(parent, child)` | 函数 | 36 | child 是不是 parent 里面的一层（不含 parent 自己）。 |
| `readHead(file, bytes)` | 函数 | 44 | 读文件开头一段：第一行就够判断，不整份读。 |
| `codexCwdOfRecord(text)` | 函数 | 56 | 一份 codex rollout 记录里写的工作目录：session_meta 的 payload.cwd。 |
| `removeCodexSessionRecords(options)` | 函数 | 99 | 删掉工作目录正好是 sessionDir 的 codex 记录，返回删了哪些、留了几份。只碰 <home>/.codex/sessions 下面。 |

### `launch.mjs`

Codex 成员适配：headless 启动参数、登录体检、额度识别的解析逻辑。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMBER_ID` | 常量 | 11 | Codex 成员适配：headless 启动参数、登录体检、额度识别的解析逻辑。 |
| `buildLaunchArgs(options)` | 函数 | 18 | 生成 codex exec 的 headless 启动参数。续接走 exec resume [SESSION_ID]。 |
| `buildLaunchEnv()` | 函数 | 53 | 代码生成配置用的环境：不设置全局禁用变量，记忆由 developer_instructions 逐会话注入。 |
| `buildAuthStatusArgs()` | 函数 | 58 | 登录体检命令：codex login status（exit 0 表示已登录）。 |
| `parseAuthStatus(stdout, exitCode)` | 函数 | 63 | 解析 codex login status 的输出；文本里出现 not logged in 或 exit 1 都视为未登录。 |
| `checkAuth(executor)` | 函数 | 76 | 用注入的执行器跑登录体检。 |
| `parseQuota(events)` | 函数 | 85 | 额度识别：从 codex exec --json 的事件流里提取 token 用量。事件形如 { type: 'turn.completed', usage: { input_tokens, cached_input_tokens, output_tokens } }。 |
| `checkQuota(executor, events)` | 函数 | 150 | 用注入的执行器跑额度识别（登录体检 + 事件流用量）。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_ID` | 常量 | 15 |  |
| `MEMBER_IDS` | 常量 | 17 | 本插件认的成员编号。 |
| `sessionDirOf(dataDir, sessionId)` | 函数 | 22 | 这个会话的独立工作目录：<数据文件夹>/会话/<编号>，和 acp-driver 的 t559 口径一致。 |
| `default(ctx, resources)` | 函数 | 33 |  |
