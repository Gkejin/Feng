# member-antigravity

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-antigravity`（包名 `@feng/member-antigravity`）

Antigravity 成员：会话彻底删掉后清掉它为用户目录里这个会话文件夹存的对话记录

为什么这么做、怎么用：[README](../../../plugins/member-antigravity/README.md)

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
