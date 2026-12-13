# model-services

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/model-services`（包名 `@feng/plugin-model-services`）

你自己接入模型服务商、填密钥、给管家和风各挑一个模型，风和成员就用你接的模型跑；不用自己接模型的用户可以把整个插件关掉，风照默认走。

为什么这么做、怎么用：[README](../../../plugins/model-services/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 模型服务 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | 无 |
| 提供的服务 | `service` |
| 要用的服务 | `settings:service`、`butler:secret` |
| 权限 | `host:modelServicesSecret` |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `model-services/state`（`server/commands.mjs:42`）

订阅的事件（`ctx.on`）：

- `model-services/command`（`server/index.mjs:411`）

## 文件

### `server/commands.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MODEL_SERVICES_PLUGIN_ID` | 常量 | 8 |  |
| `MODEL_SERVICES_COMMAND_EVENT` | 常量 | 9 |  |
| `MODEL_SERVICES_STATE_EVENT` | 常量 | 10 |  |
| `handleModelServicesCommand(ctx, service, payload)` | 函数 | 52 | 处理一条模型服务命令：先按旧 IPC 的口径认 op，再转给 service。结果按事件回执的惯例放在 result 里；失败发一条带错误文案的状态，不往外抛（宿主用 cordis emit 不会 await 监听器，抛出去只会变成无人接的拒绝）。 setKey 即使误送进来也只回错误，绝不转给服务、绝不碰明文。 |

### `server/feng-launch.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FENG_LAUNCH_OP` | 常量 | 15 |  |
| `resolveFengLaunch(values, role)` | 函数 | 22 | 算出一位的启动配置；apiKey 恒为空，外壳按 serviceId 补明文后才推。 |
| `buildFengLaunchPayload(values)` | 函数 | 39 | 按基座认的顺序列出两位：null 表示清掉，风走默认。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `buildModelListRequest(type, baseUrl, apiKey)` | 函数 | 147 | 只拼模型列表请求；明文只在本体测服务时用，插件侧只留这个纯构造函数。 |
| `handleModelServicesCommand(payload, deps)` | 函数 | 335 | 同一个入口承接所有操作；每个 op 自己校验参数，坏数据一律拒绝并说明。 |
| `default(ctx, resources)` | 函数 | 357 |  |
