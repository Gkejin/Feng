# butler

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/butler`（包名 `@feng/plugin-butler`）

主会话的修复工具和确认流程。主会话里接话的就是风：你在主会话里跟风说话，风用这里的 6 个工具诊断和修风，改设置、开关插件要你在确认卡上批。另保留一条自带的智能体循环（`ask`，用 `@feng/agent-core` 和 pi-ai），界面上没有入口。

## 功能

出处：[docs/功能/butler.json](../../功能/butler.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 主会话与 ACP 收发流量记录：首次打开自动建立主对话并记录成员收发流水便于排错 | 左栏「主对话」 | `o6-portable.spec.ts`、`o6d-first-run.spec.ts`、`m19-traffic.spec.ts` | 无 |
| 主会话给 AI 的 MCP 诊断与确认改配工具：读最新运行日志、跑体检、看成员收发流水、读设置，以及经确认卡改设置和开关插件 | feng MCP 主会话角色工具（butler_read_logs、butler_health_check、butler_acp_traffic、butler_read_setting、butler_change_setting、butler_toggle_plugin） | 无 | 无 |

## 要点

- 只读工具：读最新日志文件末尾 200 行并脱敏、调用 `health:report`、读最近 50 条内存 ACP 流量、读取清单内设置项。
- 写工具：修改清单内设置，或开关 `dispatch-rules`。确认卡列出旧值、新值和设置库路径；旧值由插件从设置服务读取，不相信模型提供的旧值。
- `butler`、`health`、`settings`、`ui-frame` 为受保护插件，不能停用；清单外设置、插件和路径一律拒绝。
- 智能体支持 OpenAI 兼容和 Anthropic 两类服务商；配置只保存接口、模型名和密钥编号。
- 带密钥问话经外壳解密并推送基座，插件用一次性随机数领取明文，调用结束即清空；密钥不进入插件状态、日志或设置。未配置、解不开、随机数失效等情况会给出中文原因。
- 提供 `butler:allowlist` 服务，以及 `butler/command` 的 `ask`、`confirm`、`cancel`、`tool`、`state` 和 `butler/state` 状态事件。
- 主会话里的风经任务那条线的 MCP 调这 6 个工具（`butler_read_logs` 等，只有主会话里的风看得到）：只读的当场给结果；改设置、开关插件生成确认卡放进审批队列，卡出现在主会话里，批了才写入、不批就作废，结果在主会话里说一声。
- 主会话里的风用模型服务里「主会话用的模型」，没选就和风这个成员用同一个。

## 计划开发

- 用真实用户密钥完成模型调用与“诊断问题—确认—修复”验收。
- 主会话改设置、开关插件后记一条审计；恢复快照、重装或升级命令行这几类修复的工具还没有。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 主会话工具 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `allowlist` |
| 要用的服务 | `settings:service`、`butler:secret` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `butler/state`（`server/index.mjs:237`）
- `groups/command`（`server/index.mjs:479`）
- `approvals/command`（`server/index.mjs:544`）

订阅的事件（`ctx.on`）：

- `groups/state`（`server/index.mjs:210`）
- `acp/traffic`（`server/index.mjs:226`）
- `butler/command`（`server/index.mjs:671`）
- `approvals/decision`（`server/index.mjs:677`）

## 文件

### `allowlist.mjs`

管家能力清单：固定 6 条，运行时不能增删。只读工具（读日志、跑体检、读 ACP 流量检查器的记录、读设置）不用确认；写工具（改一项设置、开关一个插件）每次都要出确认卡。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BUTLER_TOOL_COUNT` | 常量 | 9 | 管家能力清单：固定 6 条，运行时不能增删。只读工具（读日志、跑体检、读 ACP 流量检查器的记录、读设置）不用确认；写工具（改一项设置、开关一个插件）每次都要出确认卡。 |
| `ALLOWLIST_RE` | 常量 | 10 |  |
| `SETTINGS_DB_PATH` | 常量 | 12 |  |
| `DISABLED_PLUGINS_SETTING_KEY` | 常量 | 13 |  |
| `LOG_DIR` | 常量 | 14 |  |
| `ACP_TRAFFIC_DIR` | 常量 | 15 |  |
| `PLUGINS_DIR` | 常量 | 16 |  |
| `ALLOWED_SETTING_KEYS` | 常量 | 18 |  |
| `ALLOWED_PLUGIN_IDS` | 常量 | 36 |  |
| `PROTECTED_PLUGIN_IDS` | 常量 | 43 |  |
| `normalizeDisabledPluginIds(value)` | 函数 | 46 | 停用清单只留非空插件编号，去重，并剔除不能停的基础插件。 |
| `BUTLER_ALLOWLIST` | 常量 | 118 | 一条 grep 能列全：下面每条都以 ` id: 'BUTLER-...'` 开头。 |
| `planConfirmation(toolId, params)` | 函数 | 334 | 给写类工具算确认卡；不在清单里的工具、越出清单范围的设置项和目录一律拒绝。 |
| `BUTLER_ALLOWLIST_SERVICE` | 常量 | 351 |  |

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default()` | 函数 | 2 | 管家面板先留空壳，等确认卡组件阶段再接界面。 |

### `providers.mjs`

管家服务商配置：只存接口信息、模型名和密钥编号，不存密钥本体。这一件只把配置喂给智能体循环；真正取密钥由后面的件接。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PROVIDER_TYPES` | 常量 | 6 | 管家服务商配置：只存接口信息、模型名和密钥编号，不存密钥本体。这一件只把配置喂给智能体循环；真正取密钥由后面的件接。 |
| `DEFAULT_PROVIDER_CONFIGS` | 常量 | 8 |  |
| `normalizeProviderConfigs(configs)` | 函数 | 34 | 对外只暴露编号，不暴露任何密钥内容。 |
| `toAgentModel(config)` | 函数 | 60 | 转成 agent-core 接受的 pi-ai 模型描述；这里没有 apiKey，也不会去读密钥。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BUTLER_COMMAND_EVENT` | 常量 | 25 |  |
| `BUTLER_STATE_EVENT` | 常量 | 26 |  |
| `createButlerRuntime(ctx, resources)` | 函数 | 190 | 单独导出给单测或宿主调用；默认 apply 会用插件 ctx 建一个实例。 |
| `default(ctx, resources)` | 函数 | 661 |  |

### `state.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createButlerState(options)` | 函数 | 13 |  |
| `viewState(state)` | 函数 | 30 |  |
| `setPendingConfirmation(state, plan)` | 函数 | 42 |  |
| `clearPendingConfirmation(state)` | 函数 | 63 |  |

### `tools.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createButlerTools(options)` | 函数 | 470 | 建固定 6 条工具；依赖都从 options 注入，工具本身不找全局状态。 |
