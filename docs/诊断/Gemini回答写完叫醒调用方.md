# Gemini 回答写完怎么叫醒调用方（摸底）

结论：在连接器里加一个 **gemini_wait 长等待工具**，服务端替调用方盯着 job，回答写完就把这次工具调用返回。不走 MCP 的异步任务（tasks）：两边客户端都拿不到"会声明 tasks 能力"的证据，规范里 tasks 也还是实验特性。

- 现状与行号：[一、现在为什么叫不醒](#一现在为什么叫不醒)
- 可照抄的现成做法：[`task_wait` 怎么做到一到就回话](#二task_wait-怎么做到一到就回话)
- tasks 路线与 SDK：[`tasks` 规范与 SDK 1.32.2 支持到哪一步](#三tasks-规范与-sdk-1322-支持到哪一步)
- 两边客户端：[`Claude Code` 与 `Codex` 能不能收到](#四claude-code-与-codex-能不能收到)
- 改哪里：[`推荐做法与改动清单`](#五推荐做法与改动清单)

## 一、现在为什么叫不醒

`gemini_ask` 只回编号，回答写完这件事停在连接器进程里，调用方只能自己轮 `gemini_result`：

| 环节 | 位置 | 现在的行为 |
| --- | --- | --- |
| 交题 | `plugins/gemini-bridge/connector/bridge.mjs:165` | `ask()` 建 job、丢进队列，只 `return { id }` |
| 取结果 | `bridge.mjs:196` | `result(id)` 读 job 当前状态：queued / running / done / failed |
| 回答写完 | `bridge.mjs:239` 的 `case 'answer'` → `bridge.mjs:259` | `finish(job, 'done', …)` 写答案和文件，**不通知任何人** |
| MCP 工具定义 | `plugins/gemini-bridge/connector/mcp.mjs:8`、`mcp.mjs:30` | 只有 `gemini_ask`、`gemini_result` 两个 |
| MCP 接线 | `plugins/gemini-bridge/connector/client.mjs:209-233` | 低层 `Server`，`capabilities: { tools: {} }`（`client.mjs:212`） |

所以背景里那条"回答写完调用方不知道、要人提醒"是结构性的：连接器手上已经有 job 完成这件事，但没有一个口子把它交回调用方。

## 二、`task_wait` 怎么做到一到就回话

`plugins/dispatch/mcp/core.mjs` 的 `task_wait`（`core.mjs:979` 起）不是"推送"，是**把等待放在服务端的一次工具调用里**：

- 工具自己先派活，再让调用方紧接着调 `task_wait`（`core.mjs:125` 的派活描述里就写了"派完调 task_wait 等交回，不用另起等待命令"）。
- `callTaskWait`（`core.mjs:979-1120`）解析 `taskId`、`maxMinutes`（默认 20）、`quietMinutes`（默认 15），默认值在 `core.mjs:68-71`（`WAIT_EVERY_MS = 15s`、`WAIT_MAX_MIN = 20`、`WAIT_QUIET_MIN = 15`）。
- 真正的等待在 `plugins/dispatch/mcp/wait.mjs:206` 的 `pollTask`：`for (;;)` 每一拍查一次状态（`wait.mjs:220-233`），命中结束态就立刻 `return snapshot('settled', …)`（`wait.mjs:244-246`），到点 `return snapshot('timeout', …)`（`wait.mjs:255-262`），中间 `await sleep(everyMs)`（`wait.mjs:263`）。
- 除了"交回"，还会因为进程退出、疑似卡死、没进展提前回来（`core.mjs:1002-1060` 借 sweep 造事件），并且带 `doing` 说明正在做什么。

要点：调用方**一次工具调用就在等**，服务端一看到结果就把这次调用返回——对调用方来说这就是"被叫醒"，不需要它自己盯、也不需要任何钩子。

## 三、`tasks` 规范与 SDK 1.32.2 支持到哪一步

规范：MCP 2025-11-25 版的 tasks 工具，<https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks>（实验特性）。要点是客户端和服务端各自声明能力，`tools/call` 可以带任务参数，完成靠 `notifications/tasks/status` 和 `tasks/result`。

SDK 1.32.2（`plugins/gemini-bridge/package.json:21`）已经带了实现，源码行号都在 `plugins/gemini-bridge/node_modules/@modelcontextprotocol/sdk/dist/esm/` 下：

| 能力 | 位置 |
| --- | --- |
| 服务端挂上任务支持 | `server/index.js:76`：`tasks: new ExperimentalServerTasks(this)` |
| 必须声明能力才认 `tasks/*` | `server/index.js:234-238`（服务端 `capabilities.tasks`）、`server/index.js:249-257`（客户端 `tasks.requests`） |
| 客户端没声明就抛错 | `experimental/tasks/helpers.js:20-33`：`assertToolsCallTaskCapability`，`requests.tools.call` 缺失直接抛 `does not support task creation for tools/call` |
| 任务型工具注册 | `experimental/tasks/mcp-server.js:12-27`：`server.experimental.tasks.registerToolTask(...)`，默认 `taskSupport: 'required'` |
| 完成通知 | `shared/protocol.js:1072`、`shared/protocol.js:1100` 发 `notifications/tasks/status`；schema 在 `types.d.ts:1117`、`types.d.ts:1201`（`tasks/result`） |
| 能力字段定义 | `spec.types.d.ts:323-333`（客户端 `tasks.requests`）、`spec.types.d.ts:417-427`（服务端） |

走这条路要付的代价：

1. 连接器现在是低层 `Server` + `setRequestHandler`（`client.mjs:209-233`），任务型工具是 `McpServer` 的 `experimental.tasks.registerToolTask` 那一套，得换接线方式并自己实现 TaskStore（`experimental/tasks/interfaces.d.ts` 里的 `TaskStore`、`TaskMessageQueue`）。
2. 得在 `capabilities` 里加 `tasks`，并且客户端必须声明 `tasks.requests.tools.call`；客户端不声明，SDK 直接抛错（上面 `helpers.js:20-33`），要么退回同步路径，要么整个工具用不了。
3. API 自己标着 "WARNING: These APIs are experimental and may change without notice"（`experimental/tasks/interfaces.d.ts` 开头）。

## 四、`Claude Code` 与 `Codex` 能不能收到

**Claude Code**：二进制里能找到 tasks 的协议串（`claude.exe` 中 `notifications/tasks/status` 4 处、`tasks/result` 4 处、`taskSupport` 3 处），但那是它打包的 SDK 代码，不等于它会声明 `tasks.requests.tools.call`。真正查到的是它对**一次工具调用**的规定（`claude.exe` 里 per-server timeout 字段的说明原文）：

> Per-server tool-call timeout in milliseconds. Overrides the MCP_TOOL_TIMEOUT environment variable for this server. Hard wall-clock limit per call; progress notifications do not extend it.

也就是说一次调用的墙钟上限是硬的，进度通知也续不了命；这正好说明"叫醒"只能发生在工具调用返回的那一刻，靠服务端发通知叫醒模型这条路在它这里没有支撑。仓库里改这个上限的先例：`plugins/member-claude/agent/stream-json.mjs:79`（`MCP_TOOL_TIMEOUT`）、`stream-json.mjs:115`（`mcpServers[name].timeout`）。

**Codex**：本机没装（`where codex` 无结果，也没有 `~/.codex`），没法实测。官方 config reference（<https://developers.openai.com/codex/config-reference/>，仓库里 `plugins/member-codex/launch.mjs:33-35` 也引了这份）里 MCP 服务器只有超时一类的配置（`tool_timeout_sec` 这种），没有 tasks 能力的开关。

**结论**：两边都确认不了"能收到 tasks 通知"；两边都现成能收"一次工具调用在服务端等到结果再返回"。所以推荐长等待工具。

## 五、推荐做法与改动清单

做法：`gemini_ask` 照旧立刻回编号，另加 `gemini_wait`——连接器在自己的进程里等 job 落地，`done` 就把回答正文、链接、文件一起交回；`failed` 交回原因；等满 `maxMinutes` 交回当前状态让调用方接着等。等待逻辑照 `wait.mjs:206` 的 `pollTask` 同构，不新造判定。

| 文件 | 行号 | 改什么 |
| --- | --- | --- |
| `plugins/gemini-bridge/connector/mcp.mjs` | `39` 的 `];` 之前 | 加 `gemini_wait` 工具定义：`id`（必填）、`maxMinutes`（默认 5）、`quietMinutes`（默认 0，不因没动静早退） |
| 同上 | `1`、`3` | `ASK_DESCRIPTION` / `RESULT_DESCRIPTION` 改成"交完紧接着调 gemini_wait 等回话，别自己盯"，让调用方不用人提醒 |
| `plugins/gemini-bridge/connector/client.mjs` | `165-170` 的 `result` 之后 | 加 `wait(id, options)`：每 2 秒查一次 `gateway.result(id)`，命中 `done`/`failed` 立即返回，到 `maxMinutes` 返回最后一拍的状态 |
| 同上 | `187-193` 的返回对象 | 把 `wait` 暴露出去 |
| 同上 | `224-228` 的 `gemini_result` 分支之后 | 加 `gemini_wait` 的调用分支（校验 `id`、`maxMinutes` 夹在 1-30） |
| 可选：`plugins/gemini-bridge/connector/bridge.mjs` | `150-163` 的 `finish()`、`196` 的 `result` 之后 | 本机直连时在 `finish()` 里唤醒登记的等待者，做到零延迟；不写也行，统一轮询 `gateway.result` 时本机和 relay 走同一条路（relay 那条路见 `client.mjs:72-145` 的 `openRelay`/`ensureRelay`/`request`） |

超时预算要对齐（不然工具等到了、客户端先掐了）：

- 风自己调 MCP：一次调用默认 2 分钟、总上限 10 分钟（`apps/风/src/mcp-client.ts:20-26`），所以 `maxMinutes` 默认别超过 2；连接器被 Claude Code 直接调时按它的 per-server `timeout` 或 `MCP_TOOL_TIMEOUT` 配。
- 深度研究要十几到几十分钟：调用方连调几次 `gemini_wait` 就行，每次都在墙钟上限内返回，也不会因为"没等到"被当成失败。
- 完成通知归连接器（本卡背景），不加钩子、不动扩展侧：`bridge.mjs:259` 已经有 `finish(job, 'done', …)` 这个唯一的完成点，等待逻辑挂在它下游即可。

## 没做的事

- 只读摸底：没改代码、没起连接器、没起 Chrome。
- 没有实测 Claude Code / Codex 的 tasks 行为：Codex 本机没装；Claude Code 只做了二进制里的协议串和超时说明核对，没有拿它连连接器跑一次。
