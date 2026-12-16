# member-codex

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-codex`（包名 `@feng/member-codex`）

Codex 的 headless 启动参数、登录和 token 用量解析工具包，供 `member-registry` 调用；另有一个只做会话记录清理的后端入口（`server/index.mjs`）。

## 功能

出处：[docs/功能/member-codex.json](../../功能/member-codex.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| Codex 成员：登记在名单里、有在岗开关；注册表还没有它的启动配置，派给它拉不起来（见计划） | 设置页「成员」中的 Codex；插件中心「成员」分类里的「Codex 命令行成员」（开关它会把 codex 撤出或放回派活名单） | 无 | 无 |

## 要点

- 生成 `codex exec --json` 参数；带会话号时使用 `exec resume`，支持模型、单次模型覆盖、强度、沙箱、审批模式和开发者指示。
- 生成空的启动环境配置，不设置全局禁用变量。
- 生成并解析 `codex login status`，结合退出码和“not logged in”文本判断登录，并保留认证模式文本。
- 从 `turn.completed` 等事件提取输入、缓存输入和输出 token，汇总用量。
- 提供 `checkAuth`、`checkQuota` 执行器适配函数，但不自行执行命令或读取登录文件。
- 成员管理已收集参数和解析函数；模型或强度覆盖时会生成 `codex exec` 启动参数。
- 删会话清记录（`server/index.mjs` + `history.mjs`）：订阅 `groups/session-deleted`，扫 `.codex/sessions` 下的 rollout，只删第一行 `session_meta.payload.cwd` 正好是 `数据/会话/<编号>` 的那份；用户自己项目的记录留着；路径算不出在 `.codex/sessions` 下就不删并记一条日志；插件关掉时退订。

## 计划开发

- 补 Codex 的默认启动与 ACP 适配接线；当前注册表没有默认可执行启动配置（插件本身已有独立入口，只管删会话清记录和撤出、放回名单）。照 Claude 成员的做法：风自己的 ACP 端拉起原样不改的官方 codex，用户在官方程序里登自己的订阅，不用第三方中间程序。当前阶段暂缓接入，后续再补齐。
- 将 `exec --json` 事件流接入实际会话和用量上报；目前只有解析函数，没有事件消费链路。
- 将登录与用量函数接入体检和统一用量视图。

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

- `plugin/log`（`server/index.mjs:47`）

订阅的事件（`ctx.on`）：

- `groups/session-deleted`（`server/index.mjs:73`）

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
| `THINKING` | 常量 | 18 | 思考档：经启动参数 -c model_reasoning_effort=… 下发（buildLaunchArgs 的 effort 选项）。取值按官方配置说明写的 minimal、low、medium、high、xhigh；xhigh 只有部分模型认，模型不认时由 codex 自己报错。选「不思考」发最低的 minimal（不同模型认不认 none 说法不一，不冒险发）；选 max 发 xhigh。 |
| `buildLaunchArgs(options)` | 函数 | 28 | 生成 codex exec 的 headless 启动参数。续接走 exec resume [SESSION_ID]。 |
| `buildLaunchEnv()` | 函数 | 63 | 代码生成配置用的环境：不设置全局禁用变量，记忆由 developer_instructions 逐会话注入。 |
| `buildAuthStatusArgs()` | 函数 | 68 | 登录体检命令：codex login status（exit 0 表示已登录）。 |
| `parseAuthStatus(stdout, exitCode)` | 函数 | 73 | 解析 codex login status 的输出；文本里出现 not logged in 或 exit 1 都视为未登录。 |
| `checkAuth(executor)` | 函数 | 86 | 用注入的执行器跑登录体检。 |
| `parseQuota(events)` | 函数 | 95 | 额度识别：从 codex exec --json 的事件流里提取 token 用量。事件形如 { type: 'turn.completed', usage: { input_tokens, cached_input_tokens, output_tokens } }。 |
| `checkQuota(executor, events)` | 函数 | 160 | 用注入的执行器跑额度识别（登录体检 + 事件流用量）。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_ID` | 常量 | 17 |  |
| `MEMBER_IDS` | 常量 | 19 | 本插件认的成员编号。 |
| `sessionDirOf(dataDir, sessionId)` | 函数 | 24 | 这个会话的独立工作目录：<数据文件夹>/会话/<编号>，和 acp-driver 的 t559 口径一致。 |
| `default(ctx, resources)` | 函数 | 35 |  |
