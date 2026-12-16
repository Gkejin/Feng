# acp-driver

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/acp-driver`（包名 `@feng/plugin-acp-driver`）

通过 stdio 上的 JSON-RPC 管理 ACP 成员进程、会话和轮次。启动配置从 `member-registry:registry` 取，本插件不直接读取成员登录目录。

## 功能

出处：[docs/功能/acp-driver.json](../../功能/acp-driver.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 与命令行成员收发：经 ACP 连接 Claude Code、Codex 等成员，流水可在右栏和管家里查 | 群聊和派活（自动生效） | `m19-traffic.spec.ts` | 无 |

## 要点

- `start`：初始化 ACP、新建会话；带会话号时先尝试 `session/load`、`session/resume`，失败才新建。调用方会话号与成员会话号分开保存，支持指定工作目录、MCP 服务器和会话元数据。
- `prompt`：同一会话的轮次按顺序执行，不设超时；不同会话互不等待。`cancel` 立即发送停止并结清待批请求，`close`、`kill-parent` 负责释放进程。
- 单次模型、强度和 ACP 配置覆盖；成员未报告的配置项会跳过并给出警告。思考档（`effort`、`thought_level` 或归在 `thought_level` 类的项）下发前按成员报的可选值再对一次：不在里面就挑最接近的一档，八档以外认不出的跳过并警告，不让整条会话起不来；别的项（模型）照原样发（`config-values.mjs`）。进程退出后的会话明确失效，不静默重连。
- 将成员更新投影为消息、思考、工具调用、计划、配置、用量、压缩七类事件，并区分正常完成、停止、达到上限和拒绝等结局。
- 权限请求和成员提问进入审批队列；按成员给出的选项答复，支持自动放行、撤回和失效。禁止改文件时，读取、搜索、思考和联网读取可直接放行。
- 成员提问时把它给的表单拆成签条上的几栏（单选、多选、数字、是非、文字，可带「其他」），你填的按表单核过再交回；没填或核不过照旧交默认值。
- 支持全部或按成员暂停、恢复及暂停期间命令重放；只读模式优先切到成员上报的“每次都问”，无法切换的成员会被暂停。
- 每轮在内存中留下代码与对话恢复点；还原可选择代码、对话或两者，轮次编号不回退。当前代码快照只是内部标记，不是文件快照。
- 每会话保留最近 500 条脱敏流量，支持查询和清空；关闭或暂停会话时会清空对应流量。
- 起会话失败（initialize、session/new 失败或超时）后同一会话号不再被当成起来过：重派重新起进程，绝不把没起来的会话交回成完成。
- 一轮完成只认成员真有回应：收到 stopReason，或期间有消息、工具调用、思考、计划等更新；一个字没回且没有任何活动的轮次按「成员没回话」处理。
- 按会话权限档判权限请求（G2，`plugins/acp-driver/scope.mjs`）：`prompt` 带了 `permissionTier`、`workspaces` 就记在会话上，成员请求权限时按 `judgeScope` 判，能放行的直接回「这一次允许」（不替人点总是允许），要问的照旧出审批卡并带 `scopeReason`、`permissionTier`、`scopeNote`。仅可查看、或绑了工作区时把成员切到它上报的「每次都问」（ask）模式，解绑后切回原来的模式；成员没有 ask 模式只能管它报上来的那几步，记一条日志。不管哪一档碰 .git/.ssh/.env 和删文件都出卡。「禁止改文件」总开关开着时仍以总开关为准。没带档位的调用方（派活等）不判，和升级前一样。
- 问答卡（G8）：表单字段可带 `x-feng-recommended`（一个选项值或一组）标推荐项，签条字段的选项带 `recommended: true`；一张卡可含多题、可多选、可写「其他」（`x-feng-other`）。设置 `questions.silentSkipSeconds` 大于 0 时，问答卡到点没人答就回成员 `cancel`，向审批发 `expire`（理由 `QUESTION_SKIPPED_REASON`），执行条那一步标已失效；秒数每张卡现读，默认 0 一直等。驱动卸载时清掉全部跳过计时。

## 计划开发

- 将恢复点接到真实文件或工作副本回滚，并同步成员侧上下文；目前只还原驱动内的内存状态。
- 恢复点和流量记录跨重启保存；目前都只在内存中。

用法与结构详见 [docs/模块/acp-driver.md](../../../docs/模块/acp-driver.md)。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 成员连接 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `member-registry:registry` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `event`（`driver.mjs:546`）
- `acp/read-only`（`driver.mjs:1471`）
- `acp/pause`（`driver.mjs:1644`）
- `plugin/log`（`server/index.mjs:16`）
- `acp/traffic`（`server/index.mjs:74`）
- `acp-driver/traffic`（`server/index.mjs:87`）

订阅的事件（`ctx.on`）：

- `approvals/decision`（`driver.mjs:2644`）
- `groups/session-deleted`（`driver.mjs:2646`）：会话彻底删掉：先停掉它下面在跑的成员（session/cancel 并结束进程），再删文件夹。
- `commandEvent`（`driver.mjs:2649`）
- `member/attention`（`server/index.mjs:122`）
- `event`（`driver.mjs:539`）
- `acp/read-only`（`driver.mjs:1435`）
- `acp/pause`（`driver.mjs:1566`）
- `plugin/log`（`server/index.mjs:13`）
- `acp/traffic`（`server/index.mjs:62`）
- `acp-driver/traffic`（`server/index.mjs:75`）
- `approvals/decision`（`driver.mjs:2565`）
- `groups/session-deleted`（`driver.mjs:2567`）：会话彻底删掉：先停掉它下面在跑的成员（session/cancel 并结束进程），再删文件夹。
- `commandEvent`（`driver.mjs:2570`）
- `member/attention`（`server/index.mjs:110`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | M5 不做界面：客户端入口留空，前端阶段从这里挂成员列表与执行条。 |

### `config-values.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `selectValuesOf(option)` | 函数 | 14 | 下拉项的全部可选值：平铺的 { value } 和分组的 { options: [{ value }] } 都认；不是下拉或没报可选值回 null。 |
| `fitConfigValue(configId, option, value)` | 函数 | 45 | 要下发的值成员认不认：不是思考档、没报可选值或认得的都原样回；思考档不认就在成员报的档里挑最接近的（一样近取低一档）；挑不出来回 null，由调用方跳过这一项并提醒。 |

### `driver.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `defaultAgentArgs()` | 函数 | 91 |  |
| `defaultSessionCwd(dataDir)` | 函数 | 99 | 没指定工作目录的会话站在哪：成员进程是外部程序，站在「程序」文件夹里会让启动器换版改名被挡，所以只认数据文件夹，拿不到就用系统临时目录，任何情况下都不回落到 process.cwd()。 |
| `isDispatchNewSessionId(sessionId)` | 函数 | 131 | 派活编号直接进入 ACP 驱动时的前缀：`m9-mcp-…`（任务中心直派）、`center-<任务号>-<成员>-<时间>`（中心调度）。应用重启后驱动不认识这个编号，按老规矩会走 session/load、session/resume；这里认出它是派活新会话，不续接。群里成员会话走 ACP 驱动会话号或群会话号，不带这两种前缀，续接照旧。 |
| `createAcpDriver(ctx, resources, options)` | 函数 | 480 |  |

### `scope.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `scopeFromPayload(payload)` | 函数 | 12 | 从命令里取档位和工作区；没带档位回 null（不判）。 |
| `scopeNeedsAskMode(scope)` | 函数 | 25 | 要不要把成员切到「每次都问」：仅可查看、或绑了工作区，才需要成员把每一步都报上来由这里判；不然成员按自己的模式直接动手，工作区边界就拦不住。没绑工作区的另外两档不动成员的模式。 |
| `scopeVerdictFor(scope, kind, paths, cwd)` | 函数 | 30 | 判一步：回 { decision, reason?, outside? }；没档位回 null。 |
| `scopeCardFields(scope, verdict)` | 函数 | 36 | 要问时卡上多写的几项：理由编号、档位，和给人看的一句。 |
| `defaultAgentArgs()` | 函数 | 89 |  |
| `defaultSessionCwd(dataDir)` | 函数 | 97 | 没指定工作目录的会话站在哪：成员进程是外部程序，站在「程序」文件夹里会让启动器换版改名被挡，所以只认数据文件夹，拿不到就用系统临时目录，任何情况下都不回落到 process.cwd()。 |
| `isDispatchNewSessionId(sessionId)` | 函数 | 129 | 派活编号直接进入 ACP 驱动时的前缀：`m9-mcp-…`（任务中心直派）、`center-<任务号>-<成员>-<时间>`（中心调度）。应用重启后驱动不认识这个编号，按老规矩会走 session/load、session/resume；这里认出它是派活新会话，不续接。群里成员会话走 ACP 驱动会话号或群会话号，不带这两种前缀，续接照旧。 |
| `createAcpDriver(ctx, resources, options)` | 函数 | 478 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources, options)` | 函数 | 33 |  |

### `traffic.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DEFAULT_TRAFFIC_LIMIT` | 常量 | 5 |  |
| `createTrafficRecorder(options)` | 函数 | 139 | 创建每会话一个环形缓冲的流量记录器。 options.limit 默认 500；options.onFrame 收到的是打过码的帧副本，抛错会被吞掉。 |
