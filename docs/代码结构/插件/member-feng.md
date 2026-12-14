# member-feng

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-feng`（包名 `@feng/member-feng`）

把自建辅助蜂群「风」接进群聊：起风自己的 ACP 端、登记成员，并在设置页读写风的系统提示词、开关风能接的外部工具。

为什么这么做、怎么用：[README](../../../plugins/member-feng/README.md)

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

- `member-feng/state`（`server/index.mjs:233`）

订阅的事件（`ctx.on`）：

- `member-feng/command`（`server/index.mjs:276`）
- `groups/session-deleted`（`server/index.mjs:299`）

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
| `runFengAcpAgent(io)` | 函数 | 240 | 起一个 ACP 端。io 给 stdin/stdout/env，默认用本进程的；cliPath 只给测试换成假的风。返回 { done }：驱动关掉输入后收拾完会话再结束。 |

### `agent/feng-events.mjs`

风命令行打出的一行 JSON 事件 → 发给驱动的 ACP 会话更新。纯函数：不起进程、不碰文件。事件名照 apps/风/src/cli.ts 实际打出来的写：session、message_end、tool_execution_start、 tool_execution_end、ptc_subcall、error、mcp_warning；message_update 和 tool_execution_update 风本来就不打。风打日志前已经剥掉了正文里的思考（cleanReportText），这里不再洗一遍。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createTurnState()` | 函数 | 35 | 一轮里要跨事件记的：说没说过话（下一段正文前空一行）、风报的最后一个错、风用的会话编号、模型的上下文窗口（风在 session 那行报，设置里没写就是 0，不报用量）。 |
| `toolKind(name)` | 函数 | 56 | 风的工具 → ACP 的工具类别。 |
| `toolTitle(name, rawInput)` | 函数 | 66 | 执行条上那一步：动词和驱动的一样开头。接进来的 MCP 工具名是「mcp_服务器_工具」，去掉前缀。 |
| `toolLocations(rawInput)` | 函数 | 88 |  |
| `translateFengEvent(event, turn)` | 函数 | 140 | 风的一行事件 → { updates }；会话编号、报的错记进 turn，这一轮结束时由调用方读。程序模式（ptc）里模型只调 run_code，真正读了哪个文件、跑了什么在子调用里：子调用跑完才报，直接画成做完的一步。 |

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
| `readMcpServers(openFs, home)` | 函数 | 79 | 列出每台：名字、网址、开没开，照文件里的先后。 |
| `setMcpServerEnabled(openFs, home, name, enabled)` | 函数 | 87 | 开或关一台：只改那一台的 enabled，别的原样写回；本来就是这样就不动文件。先写临时文件再换上，写到一半断电也不会留下半份。改了从风下一次起来（下一次派活）生效。 |

### `register.mjs`

把自建辅助蜂群「风」登记进成员注册表；只登记启动配置，不启动进程。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FENG_MEMBER_ID` | 常量 | 5 |  |
| `FENG_LABEL` | 常量 | 6 |  |
| `registerFengMember(registry, options)` | 函数 | 12 | options 可传启动参数对象，也可传返回该对象的函数（运行期再决定用哪个模型）。可重复调用：热重载时用同一份定义覆盖，不会新增第二种成员。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_ID` | 常量 | 19 |  |
| `MEMBER_IDS` | 常量 | 21 | 本插件认的成员编号：风的启动配置由派活登记，这里只管关掉时撤下、再开时放回。 |
| `COMMAND_EVENT` | 常量 | 22 |  |
| `STATE_EVENT` | 常量 | 23 |  |
| `fengHome()` | 函数 | 26 | 风的根目录：和风自己一样，设了 FENG_HOME 就用它，否则是仓库里的 apps/风/。 |
| `createMemberFengService({…})` | 函数 | 151 | 读写服务：openFs(允许的目录) 返回受限的文件读写口，dataDir 存各段上一版。 extraSkillDirs() 给派活会一起交给风的技能文件夹（「我的」里的「技能」），预览和风实际读到的一样。写动作排队一个个做，连点两下也不会交错着读写上一版或那份 MCP 配置。 |
| `default(ctx, resources)` | 函数 | 212 |  |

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
