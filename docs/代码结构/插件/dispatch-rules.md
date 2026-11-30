# dispatch-rules

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/dispatch-rules`（包名 `@feng/dispatch-rules`）

按任务标签、成员规则和并发情况计算派给谁、用什么模型，并给出中文理由。

为什么这么做、怎么用：[README](../../../plugins/dispatch-rules/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 派活规则后端 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | `dispatch-rules:store` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default()` | 函数 | 派活规则面板只给后端状态留接口，界面阶段再做。 |

### `plan.mjs`

派活规则纯逻辑：校验默认值，并按标签、规则、在跑数算一个派活方案。只算内存，不接插件、不存盘。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `normalizeRules(data)` | 函数 | 把设置里的六块数据校验、补默认值；不合法条目逐条跳过并记入 skipped。 |
| `planDispatch(rules, request, running)` | 函数 | 按四步算派活方案：打标签、挑成员、挑模型、交出理由。 |
| `preflightDispatch(rules, request, running)` | 函数 | 派活前把规则损坏、没有成员、并发已满、总并发超限和蜂群卡过重一次说清。 |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `defaultDispatchRules()` | 函数 |  |
| `default(ctx, resources)` | 函数 |  |
