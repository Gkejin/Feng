# member-feng

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-feng`（包名 `@feng/member-feng`）

把自建辅助蜂群「风」接进群聊：起风自己的 ACP 端、登记成员，并在设置页读写风的系统提示词、开关风能接的外部工具。

## 功能

出处：[docs/功能/member-feng.json](../../功能/member-feng.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 风的系统提示词：查看内置系统提示词、编辑个人补充规矩、对比默认与恢复默认（记忆插件关闭时可在设置页就地编辑） | 记忆管理页「风的系统提示词」、设置页「成员」中「风的系统提示词」 | `settings-feng-rules.spec.ts` | 无 |
| 内置辅助蜂群「风」成员：打包环境下独立启动、自动补齐默认设置并跑通自检与接活 | 成员管理「风」、派活与任务中心 | `feng-executor-packaged.spec.ts`、`all-plugins-start.spec.ts` | M-风会话回空重发 |

## 要点

- **ACP 端**（`agent/acp-agent.mjs`）：驱动按 ACP 跟它说话（initialize、session/new、session/load、session/prompt、session/cancel、session/close）。每一轮用当前 Node 起一次风的命令行 `apps/风/src/cli.ts --session-id … --cwd … -`，话从标准输入交进去；风逐行打出的事件经 `agent/feng-events.mjs` 翻成会话更新：正文进回话（同一轮第二段起前面空一行）、思考块进思考、MCP 连不上的提醒也进思考，工具调用和程序模式里的每个子调用进执行条（子调用跑完才报，自己量的耗时放在 `_meta.durationMs` 里带给执行条标时间）。风正常退出算说完；报了错按风说的原因失败，只写了报错输出就取最后几行（Node 自己的提醒不算）。停下这一轮连子进程一起结束风。
- **用量**：风的设置里写了模型的上下文窗口时，风在开会话那行报出来，每条助手消息后按读进去的（含缓存）加写出来的报一次这段对话占了多少，群里的用量面板照它画；没写窗口就不报。
- **会话接得上**：风的会话按群会话编号存在风的家里，编号里有不能做文件名的字就换成同一个摘要；应用重启后驱动按原编号接着做，风接着那段对话。
- **派活交来的 MCP**：ACP 会话带的 `mcpServers` 经环境变量 `FENG_MCP_SERVERS` 交给风，风起本机程序连上，任务中心和主会话的工具就到了风手里；里面有基座的令牌，不写日志。
- **用户自己接入的 MCP**：派活起风时经 `FENG_USER_MCP_DIR` 告诉 ACP 端记忆文件夹里「MCP」在哪，每一轮现读：每份 `.json` 一台，打开着、写对了的接在派活给的后面，名字和派活给的重了就不接，写了密钥的整份不认（校验用契约包的 `parseUserMcpFile`，记忆页列的是同一套结果）。
- **只读**：驱动切只读时找 id 为 `ask` 的权限档，风这一档是「只看不改」，只给读文件和看目录两个工具。
- **启动与登记**：`buildFengLaunch` 只拼「用当前 Node 跑 ACP 端」和用户给风选的模型（四个 `FENG_MODEL_*` 变量），话、会话编号、工作目录都经 ACP 交；派活插件在派给风之前调用 `registerFengMember` 登记成员。
- **系统提示词**：后端支持 `get`、`set`、`reset`、`restore`，按 `系统提示词.json` 读写各段，返回每段正文、说明、字数、摘要、默认正文和上一版；写前可用 `baseDigest` 防止盖掉别处刚改的，写操作串行。整份预览和风新开会话实际发的一字不差：拼法用契约包的 `feng-prompt`，技能索引接在最后；接上了记忆文件夹的，「我的」里的技能也列进去，和派活交给风后风读到的一样。文件访问经受限文件接口，不读带密钥的 `设置.json`，也不碰会话目录。
- **没有电脑操控**：风的工作方式里写明风不会看屏幕、点鼠标、敲键盘去操作别的软件，用户要操作电脑时直说没有这个功能，请用户改用已接入的 Codex、Antigravity、Claude 等成员。新版改了出厂的系统提示词时，外壳启动时给风的家里换上新版：用户没改过的那份跟着换，改过的不动（`apps/shell/src/feng-home.ts`）。
- **设置页「固定规矩」**：内置那几段只给看，它写的是风自己的机制（请求上限、run_code 怎么用），和代码绑在一起；「你加的规矩」（派活固定规矩）能改，和默认不一样时能「和默认比」（逐行列出多了、少了哪几行）、能「恢复默认」；「最后发给风的样子」带技能索引，和风新开会话实际发的一样；存好后行右边能「回到上一版」。从下一次新开的风会话起生效。
- **设置页「外部工具」**：`mcpGet` 列出风根目录 `MCP服务器.json` 里的每一台（显示它的「说明」），`mcpSet` 开关其中一台，只改那一台的开关，别的字段原样写回；校验和风读这份文件同一个口径，写了密钥字段就不改。 以前随包的「联网搜索（经 Magpie）」（`magpie-web-search`）不再随包：用户文件里留着的那项关着时不列，打开过的照列、关掉后不再列，文件里那一项不删。联网改由请求自带 `web_search_options`。
- **报实际模型**：右栏「工作环境」的模型报上游实际答话的那个（回包里的 `responseModel`）。风回话途中一拿到就打一行 `{"type":"model"}`，ACP 端当场发 `config_option_update`，不用等这条回完；回完时也优先用它。经 Magpie 路由时设置里的「模型名」是路由组名，不再显示成 `group/group`。

## 计划开发

- 暂无。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 风成员 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `member-feng/state`（`server/index.mjs:213`）

订阅的事件（`ctx.on`）：

- `member-feng/command`（`server/index.mjs:256`）
- `groups/session-deleted`（`server/index.mjs:279`）

## 文件

### `agent/acp-agent.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `resolveFengCli(env)` | 函数 | 36 | 找风的命令行入口：打包版跑 build-servers 打出的单文件 cli.mjs。外壳把产物根写进 FENG_BUNDLE_ROOT，单文件就在 <bundleRoot>/apps/风/cli.mjs；旧版按 FENG_PLUGINS_ROOT 拼出的 cli.mjs 仍在（兼容老的启动方式），这两份产物都不在（开发版）时退回按本模块自身位置拼的源码 cli.ts，Node 直接跑 .ts。打包版绝不能只靠最后的 new URL 回落：单文件里按自身位置算出的 build/bundle/apps/风/src/cli.ts 只在主仓的旧残留里有，干净出包目录里没有，出包后核对也会把它判成落空。 |
| `FENG_CLI` | 常量 | 52 | 风的命令行入口：打包版是构建后的 cli.mjs，开发版是源码 cli.ts。 |
| `MCP_SERVERS_ENV` | 常量 | 55 | 风命令行收派活交来的服务器清单用的环境变量，和 apps/风/src/mcp-client.ts 的 MCP_SERVERS_ENV 同名。 |
| `READ_ONLY_TOOLS` | 常量 | 58 | 只读时给风的工具：读文件、看目录；不给改文件、跑命令的。 |
| `MODES` | 常量 | 61 | 驱动切只读时找 id 是 ask 的那一档；风没有逐步审批，这一档就是只看不改。 |
| `agentSpawnOptions(platform, options)` | 函数 | 85 | 非 Windows 让风单独成进程组，取消时才能把它起的命令、MCP 一起结束；Windows 照旧，不加选项。 |
| `terminateProcessTree(platform, pid, options)` | 函数 | 93 | 怎么结束风进程：Windows 照旧 taskkill /T /F；其他平台按进程组发信号。平台、pid、kill 和 spawnSync 都从外面给，单测不用真起进程就能验出发出去的是什么。 |
| `readUserMcpDir(dir)` | 函数 | 124 | 读用户接入的 MCP：文件夹里每份 .json 按文件名排好、逐份校验，名字重了的后一份算写错。文件夹不在、读不了就当没有；太大的那份算写错，不往下读。 |
| `fengSessionIdOf(id)` | 函数 | 154 |  |
| `taskRoleEnvOf(mcpServers)` | 函数 | 164 | 派活交来的角色：任务中心那台 MCP 的环境变量里写着角色、成员和对话编号，挑出来原样交给风命令行——风按 FENG_TASK_ROLE 拼系统提示词（指挥规矩只给调度角色）。 |
| `promptText(blocks)` | 函数 | 180 | 这一轮交给风的话：文字块照拼；带进来的文件内容（embeddedContext）连同出处附在后面。 |
| `configOptions(session)` | 函数 | 193 |  |
| `runFengAcpAgent(io)` | 函数 | 254 | 起一个 ACP 端。io 给 stdin/stdout/env，默认用本进程的；cliPath 只给测试换成假的风。返回 { done }：驱动关掉输入后收拾完会话再结束。 |

### `agent/feng-events.mjs`

风命令行打出的一行 JSON 事件 → 发给驱动的 ACP 会话更新。纯函数：不起进程、不碰文件。事件名照 apps/风/src/cli.ts 实际打出来的写：session、message_end、tool_execution_start、 tool_execution_end、ptc_subcall、error、mcp_warning；message_update 和 tool_execution_update 风本来就不打。风打日志前已经剥掉了正文里的思考（cleanReportText），这里不再洗一遍。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createTurnState()` | 函数 | 36 | 一轮里要跨事件记的：说没说过话（下一段正文前空一行）、风报的最后一个错、风用的会话编号、模型的上下文窗口（风在 session 那行报，设置里没写就是 0，不报用量）、回包里写的模型名（换了才报一次给驱动，右栏「工作环境」的「模型」靠它）。 |
| `toolKind(name)` | 函数 | 57 | 风的工具 → ACP 的工具类别。 |
| `toolTitle(name, rawInput)` | 函数 | 67 | 执行条上那一步：动词和驱动的一样开头。接进来的 MCP 工具名是「mcp_服务器_工具」，去掉前缀。 |
| `toolLocations(rawInput)` | 函数 | 89 |  |
| `translateFengEvent(event, turn)` | 函数 | 141 | 风的一行事件 → { updates }；会话编号、报的错记进 turn，这一轮结束时由调用方读。程序模式（ptc）里模型只调 run_code，真正读了哪个文件、跑了什么在子调用里：子调用跑完才报，直接画成做完的一步。 |

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default()` | 函数 | 2 | 风成员的设置界面另做；这里只给宿主一个入口，后端接口见 server/index.mjs。 |

### `launch.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ACP_AGENT_ENTRY` | 常量 | 30 | 风的 ACP 端：它是成员进程，不在插件宿主里跑，所以放在 agent/ 里，和插件代码分开。 |
| `buildFengLaunch(options)` | 函数 | 40 | 起风这个成员的程序和参数。话、会话编号、工作目录都经 ACP 交（session/new、session/prompt），不拼进启动参数。用户在模型服务里给风选了模型时，外壳经基座交来四个 FENG_MODEL_* 变量，只并进这一个成员进程。 |

### `mcp.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MCP_FILE` | 常量 | 11 |  |
| `RETIRED_MCP_SERVERS` | 常量 | 20 | 不再随包的服务器：风的联网改由请求自带 web_search_options、交模型或 Magpie 代搜，「联网搜索（经 Magpie）」这台关着时设置页不再列出（免得以为关着就不能联网）；用户自己打开过的照常列出，好让他关掉。文件里那一项原样留着，不删用户的东西。 |
| `readMcpServers(openFs, home)` | 函数 | 90 | 列出每台：名字、网址、开没开，照文件里的先后；不再随包且关着的那几台不列。 |
| `setMcpServerEnabled(openFs, home, name, enabled)` | 函数 | 98 | 开或关一台：只改那一台的 enabled，别的原样写回；本来就是这样就不动文件。先写临时文件再换上，写到一半断电也不会留下半份。改了从风下一次起来（下一次派活）生效。 |

### `register.mjs`

把自建辅助蜂群「风」登记进成员注册表；只登记启动配置，不启动进程。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FENG_MEMBER_ID` | 常量 | 6 |  |
| `FENG_LABEL` | 常量 | 7 |  |
| `registerFengMember(registry, options)` | 函数 | 13 | options 可传启动参数对象，也可传返回该对象的函数（运行期再决定用哪个模型）。可重复调用：热重载时用同一份定义覆盖，不会新增第二种成员。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_ID` | 常量 | 21 |  |
| `MEMBER_IDS` | 常量 | 23 | 本插件认的成员编号：风的启动配置由派活登记，这里只管关掉时撤下、再开时放回。 |
| `COMMAND_EVENT` | 常量 | 24 |  |
| `STATE_EVENT` | 常量 | 25 |  |
| `fengHome()` | 函数 | 28 | 风的根目录：和风自己一样，设了 FENG_HOME 就用它，否则是仓库里的 apps/风/。 |
| `createMemberFengService({…})` | 函数 | 131 | 读写服务：openFs(允许的目录) 返回受限的文件读写口，dataDir 存各段上一版。 extraSkillDirs() 给派活会一起交给风的技能文件夹（「我的」里的「技能」），预览和风实际读到的一样。写动作排队一个个做，连点两下也不会交错着读写上一版或那份 MCP 配置。 |
| `default(ctx, resources)` | 函数 | 192 |  |

### `system-prompt.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MANIFEST_FILE` | 常量 | 19 |  |
| `PREVIOUS_FILE` | 常量 | 21 | 插件数据目录里存各段上一版的文件：{ 段名: { text, replacedAt, replacedBy } }。 |
| `normalizeText(raw)` | 函数 | 26 | 和风拼提示词时同一个口径：去掉 BOM，换行统一成 LF，去掉首尾空白。 |
| `digestOf(text)` | 函数 | 31 | 和风会话日志里 systemPrompt.digest 同一算法：sha256 前 12 位，空串记空串。 |
| `readState(openFs, home, dataDir, extraSkillDirs)` | 函数 | 188 | 按清单顺序读出每段，外加风新开会话实际会发的整份（各段之后接技能索引）。缺文件的段记 missing、正文记空串（风遇到会拒绝开工，界面上要看得出来）；配了默认的段带上默认正文。 |
| `writeSection(openFs, home, dataDir, name, text, baseDigest)` | 函数 | 258 | 改一段正文：只认清单里有的段名；正文不能为空（不想要这一段，改清单把它去掉）。写进去的就是风下次新开会话读到的，换行统一成 LF，末尾留一个换行。 |
| `resetSection(openFs, home, dataDir, name, baseDigest)` | 函数 | 271 | 恢复默认：写回清单「默认」指的那份，现在的正文存成上一版。 |
| `restorePrevious(openFs, home, dataDir, name, baseDigest)` | 函数 | 284 | 回到上一版：和现在的正文对调，再点一次就回来。 |
