# model-services

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/model-services`（包名 `@feng/plugin-model-services`）

模型服务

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

## 文件

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `buildModelListRequest(type, baseUrl, apiKey)` | 函数 | 只拼模型列表请求；明文只在本体测服务时用，插件侧只留这个纯构造函数。 |
| `handleModelServicesCommand(payload, deps)` | 函数 | 同一个入口承接所有操作；每个 op 自己校验参数，坏数据一律拒绝并说明。 |
| `default(ctx, resources)` | 函数 |  |
