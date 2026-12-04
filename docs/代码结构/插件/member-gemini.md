# member-gemini

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-gemini`（包名 `@feng/member-gemini`）

Gemini 命令行成员：会话彻底删掉后清掉它为用户目录里这个会话文件夹存的对话记录

为什么这么做、怎么用：[README](../../../plugins/member-gemini/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | Gemini 成员 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | 无 |
| 提供的服务 | 无 |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `history.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GEMINI_HOME_DIR` | 常量 |  |
| `geminiProjectHash(cwd)` | 函数 | 工作目录 → Gemini 的项目哈希：sha256(工作目录) 前 16 位十六进制。 |
| `samePath(left, right)` | 函数 | 两个路径是不是同一个目录：分隔符和结尾斜杠不计，Windows 上不分大小写。 |
| `isInsideDir(parent, child)` | 函数 | child 是不是 parent 里面的一层（不含 parent 自己）。 |
| `removeGeminiSessionRecords(options)` | 函数 | 删掉工作目录正好是 sessionDir 的 Gemini 记录，返回删了哪些、跳过哪个。只碰 <home>/.gemini/tmp/<哈希> 和 <home>/.gemini/history/<哈希>。 |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PLUGIN_ID` | 常量 |  |
| `MEMBER_IDS` | 常量 | 本插件认的成员编号。 |
| `sessionDirOf(dataDir, sessionId)` | 函数 | 这个会话的独立工作目录：<数据文件夹>/会话/<编号>，和 acp-driver 的 t559 口径一致。 |
| `default(ctx, resources)` | 函数 |  |
