# butler

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/butler`（包名 `@feng/plugin-butler`）

管家的修复工具和确认流程。

为什么这么做、怎么用：[README](../../../plugins/butler/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 管家 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `allowlist` |
| 要用的服务 | `settings:service`、`butler:secret` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `allowlist.mjs`

管家能力清单：固定 6 条，运行时不能增删。只读工具（读日志、跑体检、读 ACP 流量检查器的记录、读设置）不用确认；写工具（改一项设置、开关一个插件）每次都要出确认卡。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `BUTLER_TOOL_COUNT` | 常量 | 管家能力清单：固定 6 条，运行时不能增删。只读工具（读日志、跑体检、读 ACP 流量检查器的记录、读设置）不用确认；写工具（改一项设置、开关一个插件）每次都要出确认卡。 |
| `ALLOWLIST_RE` | 常量 |  |
| `SETTINGS_DB_PATH` | 常量 |  |
| `DISABLED_PLUGINS_SETTING_KEY` | 常量 |  |
| `LOG_DIR` | 常量 |  |
| `ACP_TRAFFIC_DIR` | 常量 |  |
| `PLUGINS_DIR` | 常量 |  |
| `ALLOWED_SETTING_KEYS` | 常量 |  |
| `ALLOWED_PLUGIN_IDS` | 常量 |  |
| `PROTECTED_PLUGIN_IDS` | 常量 |  |
| `normalizeDisabledPluginIds(value)` | 函数 | 停用清单只留非空插件编号，去重，并剔除不能停的基础插件。 |
| `BUTLER_ALLOWLIST` | 常量 | 一条 grep 能列全：下面每条都以 ` id: 'BUTLER-...'` 开头。 |
| `planConfirmation(toolId, params)` | 函数 | 给写类工具算确认卡；不在清单里的工具、越出清单范围的设置项和目录一律拒绝。 |
| `BUTLER_ALLOWLIST_SERVICE` | 常量 |  |

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default()` | 函数 | 管家面板先留空壳，等确认卡组件阶段再接界面。 |

### `providers.mjs`

管家服务商配置：只存接口信息、模型名和密钥编号，不存密钥本体。这一件只把配置喂给智能体循环；真正取密钥由后面的件接。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PROVIDER_TYPES` | 常量 | 管家服务商配置：只存接口信息、模型名和密钥编号，不存密钥本体。这一件只把配置喂给智能体循环；真正取密钥由后面的件接。 |
| `DEFAULT_PROVIDER_CONFIGS` | 常量 |  |
| `normalizeProviderConfigs(configs)` | 函数 | 对外只暴露编号，不暴露任何密钥内容。 |
| `toAgentModel(config)` | 函数 | 转成 agent-core 接受的 pi-ai 模型描述；这里没有 apiKey，也不会去读密钥。 |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `BUTLER_COMMAND_EVENT` | 常量 |  |
| `BUTLER_STATE_EVENT` | 常量 |  |
| `createButlerRuntime(ctx, resources)` | 函数 | 单独导出给单测或宿主调用；默认 apply 会用插件 ctx 建一个实例。 |
| `default(ctx, resources)` | 函数 |  |

### `state.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createButlerState(options)` | 函数 |  |
| `viewState(state)` | 函数 |  |
| `setPendingConfirmation(state, plan)` | 函数 |  |
| `clearPendingConfirmation(state)` | 函数 |  |

### `tools.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createButlerTools(options)` | 函数 | 建固定 6 条工具；依赖都从 options 注入，工具本身不找全局状态。 |
