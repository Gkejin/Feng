# member-claude

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-claude`（包名 `@feng/member-claude`）

风自己的 ACP 端：驱动按 ACP 跟它说话，它拉起用户自己装的、原样不改的官方 `claude` 程序，用 claude 的无界面模式（`-p`，一行一个 JSON）收发。用户在官方程序里登录自己的账号，风不碰登录。供 `member-registry` 调用；另有一个只做会话记录清理的后端入口（`server/index.mjs`，见下）。

为什么不用别人的转接程序：那些转接程序底下是 Agent SDK，官方规定用 Agent SDK 做的产品要用 API 密钥、不能配订阅登录；用户拿自己的订阅登录原样不改的 Claude Code，官方写明不禁止。出处：[法律与合规](https://code.claude.com/docs/en/legal-and-compliance)，2026-11-30 核过。

## 功能

出处：[docs/功能/member-claude.json](../../功能/member-claude.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| Claude Code 成员：拉起用户自己装的 claude 程序接活，打开官方登录、在岗开关 | 设置页「成员」中的 Claude Code | 无 | 无 |

## 要点

- 启动：成员注册表经 `where claude` 找到官方程序（先 `.exe` 再 `.cmd`），用当前 Node 跑 `agent/acp-agent.mjs`（成员进程，不在插件宿主里跑，和插件代码分开放），路径经环境变量 `FENG_CLAUDE_EXECUTABLE` 交给它；没装就在这一轮报「找不到官方 claude 程序」。
- 一个会话一个 claude 进程，连着几轮都用它；新开用 `--session-id`，重开用 `--resume` 接上同一段对话，接不上就开一段新的接着做并说一声。
- 只读项目和本机设置（`--setting-sources project,local`），不读用户级全局设置和用户自己配的 MCP（`--strict-mcp-config`）；会话中途也切不到跳过确认；默认禁掉开子会话的工具。
- 审批：claude 要动手前经 `--permission-prompt-tool` 调风的审批工具（只在 127.0.0.1 上听、地址带随机段的 MCP 服务），风转成 ACP 的审批请求问用户，批了才做；等人不设超时。
- claude 的提问工具（AskUserQuestion）转成签条上的选择题，你选的或自己写的，照官方工具参数填进 `answers`（以问题原文为键）交回，claude 拿着答案接着做。
- 三种模式：每次改动都问、自动改文件（只放行工作目录里的改文件，跑命令还问）、只出方案（claude 自己的 plan）；驱动禁止改文件时切到每次都问。换模型、换思考强度、进出只出方案模式在下一轮前重开 claude。
- 输出翻成 ACP：文字、思考、工具调用和结果、上下文用量和估算花费（用订阅时不按这个扣钱）；claude 报的错（没登录、用量到上限这些）说成人话让这一轮失败；停下这一轮立刻结束 claude 和它起的子进程。
- 登录体检：生成并解析 `claude auth status`，以退出码判断登录，提取配置目录和额度重置日期；登录状态与最近一条用量整理成额度视图，识别上下文耗尽。命令由调用方注入的执行器跑，本模块不读登录文件和配置目录。
- 删会话清记录（`server/index.mjs` + `history.mjs`）：订阅 `groups/session-deleted`，只删工作目录正好是 `数据/会话/<编号>` 的那份 claude 记录——`.claude/projects/<工作目录转写名>/` 下 `cwd` 写着这个文件夹的 jsonl，转写撞名时同目录里用户自己项目的记录留着；目录算不出在 `.claude/projects` 下就不删并记一条日志；插件关掉时退订。

## 计划开发

- 将登录与额度解析接入体检和实际用量上报；目前注册表收集了这些函数，体检未使用 Claude 的登录查询。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | Claude Code 成员 |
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

- `groups/session-deleted`（`server/index.mjs:74`）

## 文件

### `agent/acp-agent.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `agentSpawnOptions(platform, options)` | 函数 | 53 | 非 Windows 让成员单独成进程组，取消时才能把它起的命令、MCP 一起结束；Windows 照旧，不加选项。 |
| `terminateProcessTree(platform, pid, options)` | 函数 | 61 | 怎么结束成员进程：Windows 照旧 taskkill /T /F；其他平台按进程组发信号。平台、pid、kill 和 spawnSync 都从外面给，单测不用真起进程就能验出发出去的是什么。 |
| `runClaudeAcpAgent(io)` | 函数 | 154 | 起一个 ACP 端。io 给 stdin/stdout/env，默认用本进程的；测试里换成管道。返回 { done }：驱动关掉输入后收拾完会话再结束。 |

### `agent/permission-server.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `startPermissionServer(ask)` | 函数 | 53 | ask(sessionId, { toolName, input, toolUseId }) 返回 PermissionResult；抛错按不允许处理。返回 { urlFor(sessionId), close() }。 |

### `agent/stream-json.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PERMISSION_SERVER` | 常量 | 11 | 风自己提供给 claude 的审批工具：claude 要动手前经它问风，风再问用户。 |
| `PERMISSION_TOOL` | 常量 | 12 |  |
| `PERMISSION_TOOL_NAME` | 常量 | 13 |  |
| `MODES` | 常量 | 21 | 三种模式，不给跳过确认： - ask：每次改动、跑命令都问（claude 的 default）； - acceptEdits：工作目录里的改文件自动放行，跑命令还问（由风的审批工具放行，切过去立刻生效）； - plan：只出方案不动手（claude 的 plan，换模式要重开 claude，下一轮生效）。 |
| `DEFAULT_MODE` | 常量 | 26 |  |
| `MODEL_CHOICES` | 常量 | 28 |  |
| `EFFORT_CHOICES` | 常量 | 34 |  |
| `buildCliArgs(options)` | 函数 | 58 | 启动官方 claude 的参数：只读项目和本机的设置，不读用户级全局设置，也不读用户自己配的 MCP。 |
| `PERMISSION_TIMEOUT_MS` | 常量 | 110 | 等用户批的那一步可能隔很久才回来：审批工具一次调用的时限放到一天（官方 MCP 配置的 timeout，单位毫秒）。 |
| `buildMcpConfig(servers, permissionUrl)` | 函数 | 113 | ACP 会话给的 MCP 服务器，加上风的审批工具，拼成 claude --mcp-config 认的那份。 |
| `userMessageLine(prompt, sessionId)` | 函数 | 140 | ACP 发来的一轮话（一串内容块）→ claude 输入里的一条用户消息。 |
| `toolKind(name)` | 函数 | 162 | claude 的工具名 → ACP 的工具类型；驱动按类型挑动词、判只读。 |
| `toolTitle(name, rawInput)` | 函数 | 180 | 执行条和审批卡上的那一步：动词和驱动的一样开头，审批卡不会写成「要执行命令：执行命令…」。 |
| `toolLocations(rawInput)` | 函数 | 209 | 这一步碰哪些文件：审批卡的「路径」一栏和自动改文件的范围判断都用它。 |
| `autoAllowEdit(mode, name, rawInput, cwd)` | 函数 | 216 | 自动改文件模式放不放行：只放工作目录里的改文件，别的一律问。 |
| `errorText(kind)` | 函数 | 243 |  |
| `createTurnState()` | 函数 | 258 | 一轮里要跨消息记的东西：最后一次的上下文用量、claude 报的错。 |
| `translateEvent(event, turn)` | 函数 | 312 | claude 输出的一行 → 要发给驱动的 ACP 更新；result 那行另给 done（这一轮怎么结束）和 usage。子会话（parent_tool_use_id 不为空）的内部消息不摊开：执行条上那一步就是开子会话的工具调用。 |
| `configOptions(session)` | 函数 | 435 | 配置项：模式（驱动只读时切到 ask）、模型、思考强度；当前值随会话变。 |

### `history.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CLAUDE_PROJECTS_DIR` | 常量 | 16 |  |
| `claudeProjectDirName(cwd)` | 函数 | 25 | 工作目录 → claude 的项目目录名：字母数字原样留，其余每个字符换一个 '-'。 |
| `samePath(left, right)` | 函数 | 30 | 两个路径是不是同一个目录：分隔符和结尾斜杠不计，Windows 上不分大小写。 |
| `isInsideDir(parent, child)` | 函数 | 42 | child 是不是 parent 里面的一层（不含 parent 自己）。 |
| `readHead(file, bytes)` | 函数 | 50 | 读文件开头一段：找 cwd 够用，不用把几百兆整份读进来。 |
| `firstCwd(text)` | 函数 | 62 | 一份 claude 记录里写的 cwd；开头几行都没有就是空串。 |
| `removeClaudeSessionRecords(options)` | 函数 | 79 | 删掉工作目录正好是 sessionDir 的 claude 记录，返回删了哪些、留了几份。只碰 <home>/.claude/projects 下按会话文件夹转写出来的那一层。 |

### `launch.mjs`

global process, URL

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMBER_ID` | 常量 | 18 |  |
| `THINKING` | 常量 | 24 | 思考档：经 ACP 会话配置 effort 下发，取值就是官方 claude --effort 认的那几档（agent/stream-json.mjs 的 EFFORT_CHOICES，default 除外）。官方没有关思考，选「不思考」发最低档。 |
| `ACP_AGENT_ENTRY` | 常量 | 53 | 风自己的 ACP 端：驱动按 ACP 跟它说话，它用 claude 的无界面模式收发。它是成员进程，不在插件宿主里跑，所以放在 agent/ 里，和插件代码分开。 |
| `pickClaudeExecutable(whereOutput)` | 函数 | 67 | `where claude` 的输出里挑能直接起的那个：先 .exe，再 .cmd；npm 装的同名无后缀文件是给 bash 用的，起不了。一个都没有就是 undefined。 |
| `buildMemberLaunch(options)` | 函数 | 83 | 成员启动配置：用当前 Node 跑风自己的 ACP 端；找到的官方 claude 路径经环境变量交给它。 options.which 由调用方注入，只传命令名，不在本模块查 PATH、启动进程或读用户目录。 |
| `buildSessionMeta(options)` | 函数 | 95 | ACP session/new 的 _meta：要禁掉的工具；默认禁掉开子会话（同一家模型不给自己开子会话）。 |
| `buildAuthStatusArgs()` | 函数 | 106 | 登录体检命令：claude auth status（JSON 输出；exit 0 表示已登录，1 表示未登录）。 |
| `parseAuthStatus(stdout, exitCode)` | 函数 | 111 | 解析 claude auth status 的输出。exit code 是登录与否的权威判据。 |
| `checkAuth(executor)` | 函数 | 135 | 用注入的执行器跑登录体检。executor(argv) -> { stdout, stderr, exitCode }。 |
| `parseQuota(authStatus, usageEvents)` | 函数 | 144 | 额度识别：把登录体检与会话用量事件整理成一份额度视图。 usageEvents 形如 { used, size, cost }，与 M5 的 usage/updated 事件对齐。 |
| `checkQuota(executor, usageEvents)` | 函数 | 159 | 用注入的执行器跑额度识别（登录体检 + 会话用量）。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_ID` | 常量 | 17 |  |
| `MEMBER_IDS` | 常量 | 19 | 本插件认的成员编号。 |
| `sessionDirOf(dataDir, sessionId)` | 函数 | 24 | 这个会话的独立工作目录：<数据文件夹>/会话/<编号>，和 acp-driver 的 t559 口径一致。 |
| `default(ctx, resources)` | 函数 | 35 |  |
