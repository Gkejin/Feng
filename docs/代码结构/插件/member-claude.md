# member-claude

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-claude`（包名 `@feng/member-claude`）

Claude 成员：风自己的 ACP 端拉起原样不改的官方 claude，登录体检命令和输出解析，删会话时清自己的对话记录

为什么这么做、怎么用：[README](../../../plugins/member-claude/README.md)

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

- `plugin/log`（`server/index.mjs:67`）

订阅的事件（`ctx.on`）：

- `groups/session-deleted`（`server/index.mjs:94`）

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
| `MEMBER_ID` | 常量 | 17 |  |
| `ACP_AGENT_ENTRY` | 常量 | 41 | 风自己的 ACP 端：驱动按 ACP 跟它说话，它用 claude 的无界面模式收发。它是成员进程，不在插件宿主里跑，所以放在 agent/ 里，和插件代码分开。 |
| `pickClaudeExecutable(whereOutput)` | 函数 | 55 | `where claude` 的输出里挑能直接起的那个：先 .exe，再 .cmd；npm 装的同名无后缀文件是给 bash 用的，起不了。一个都没有就是 undefined。 |
| `buildMemberLaunch(options)` | 函数 | 71 | 成员启动配置：用当前 Node 跑风自己的 ACP 端；找到的官方 claude 路径经环境变量交给它。 options.which 由调用方注入，只传命令名，不在本模块查 PATH、启动进程或读用户目录。 |
| `buildSessionMeta(options)` | 函数 | 83 | ACP session/new 的 _meta：要禁掉的工具；默认禁掉开子会话（同一家模型不给自己开子会话）。 |
| `buildAuthStatusArgs()` | 函数 | 94 | 登录体检命令：claude auth status（JSON 输出；exit 0 表示已登录，1 表示未登录）。 |
| `parseAuthStatus(stdout, exitCode)` | 函数 | 99 | 解析 claude auth status 的输出。exit code 是登录与否的权威判据。 |
| `checkAuth(executor)` | 函数 | 123 | 用注入的执行器跑登录体检。executor(argv) -> { stdout, stderr, exitCode }。 |
| `parseQuota(authStatus, usageEvents)` | 函数 | 132 | 额度识别：把登录体检与会话用量事件整理成一份额度视图。 usageEvents 形如 { used, size, cost }，与 M5 的 usage/updated 事件对齐。 |
| `checkQuota(executor, usageEvents)` | 函数 | 147 | 用注入的执行器跑额度识别（登录体检 + 会话用量）。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_ID` | 常量 | 15 |  |
| `MEMBER_IDS` | 常量 | 17 | 本插件认的成员编号。 |
| `sessionDirOf(dataDir, sessionId)` | 函数 | 22 | 这个会话的独立工作目录：<数据文件夹>/会话/<编号>，和 acp-driver 的 t559 口径一致。 |
| `default(ctx, resources)` | 函数 | 55 |  |
