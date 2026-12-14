# member-antigravity

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-antigravity`（包名 `@feng/member-antigravity`）

Antigravity 命令行（`agy acp`）成员的插件入口。目前只管一件事：群会话彻底删掉后，把 Antigravity 为这次会话的工作目录（`数据/会话/<编号>`）存在用户目录里的对话记录一起删；用户自己平时用命令行留下的记录一律不碰。成员进程本身由 `acp-driver` 按 `member-registry` 的启动参数拉起（谷歌那池和 Claude 那池是同一个命令行），风不碰它的登录和设置。

## 功能

出处：[docs/功能/member-antigravity.json](../../功能/member-antigravity.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| Antigravity 成员：经 agy 命令行接活，在岗开关 | 设置页「成员」中的 Antigravity | 无 | 无 |

## 要点

- 订阅 `groups/session-deleted`：只在这个会话里有 Antigravity 说过话时动手。
- Antigravity 不按项目分目录、只按对话分（`conversations/<对话编号>.db`、`brain/<对话编号>/`），所以按它自己写的 `history.jsonl` 认：`workspace` 正好等于这次会话文件夹的对话才删，用户自己开的项目（`workspace` 是项目目录）一律留着。
- 对话编号要过格式校验、算出来的路径要落在 `.gemini/antigravity-cli` 下，否则不删并记一条日志；`history.jsonl` 只读不写，那是用户自己的输入历史。
- 插件关掉时退订，不再去删文件。

## 计划开发

- 对话与工作目录的对应关系目前只认 `history.jsonl` 里写了 `conversationId` 的那些行；等 Antigravity 的对话摘要库（`conversation_summaries.db` 的 `workspace_uris`）有稳定的只读读法，再补上没写编号的那些对话。
- 补 Antigravity 的额度识别与用量上报（现在只在它自己的窗口里看）。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | Antigravity 命令行成员 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | 无 |
| 提供的服务 | `service` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `plugin/log`（`server/index.mjs:67`）

订阅的事件（`ctx.on`）：

- `groups/session-deleted`（`server/index.mjs:114`）

## 文件

### `history.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ANTIGRAVITY_CLI_DIR` | 常量 | 17 |  |
| `samePath(left, right)` | 函数 | 32 | 两个路径是不是同一个目录：分隔符和结尾斜杠不计，Windows 上不分大小写。 |
| `isInsideDir(parent, child)` | 函数 | 44 | child 是不是 parent 里面的一层（不含 parent 自己）。 |
| `antigravityConversationIds(text, sessionDir)` | 函数 | 52 | history.jsonl 里 workspace 正好是 sessionDir 的对话编号。 |
| `deleteAntigravitySessions(options)` | 函数 | 187 | 对外服务：items 每条带 id（对话号）或 sessionDir（会话文件夹，从 history.jsonl 反查对话号）。先一批跑 agy conversations clean --yes，再把还在的 brain/<对话号> 送回收站； agy 没装或跑失败就退回送回收站，并把这个情况写进逐条结果的 error。返回的是每条对话号的结果 { id, ok, error }，假 agy、假回收站经选项注入，不碰真机。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_ID` | 常量 | 15 |  |
| `MEMBER_IDS` | 常量 | 17 | 本插件认的成员编号：谷歌那池和 Claude 那池都是同一个命令行。 |
| `sessionDirOf(dataDir, sessionId)` | 函数 | 22 | 这个会话的独立工作目录：<数据文件夹>/会话/<编号>，和 acp-driver 的 t559 口径一致。 |
| `default(ctx, resources)` | 函数 | 55 |  |
