# sample-panel

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/sample-panel`（包名 `@feng/plugin-sample-panel`）

示例面板是装卸、热加载和壳侧假事件的验收夹具：只做能被观察、能卸干净的最小能力，不接成员、不建库、不写群聊。

为什么这么做、怎么用：[README](../../../plugins/sample-panel/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 示例面板（开发用） |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `samplePanel` |
| 要用的服务 | 无 |
| 权限 | `timer` |
| 插槽 | `sidebar` |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `notify/test`（`server/index.mjs:43`）
- `member/activity`（`server/index.mjs:53`）

订阅的事件（`ctx.on`）：

- `sample/ping`（`server/index.mjs:21`）
- `sample/notify`（`server/index.mjs:41`）
- `sample/member-activity`（`server/index.mjs:51`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `panel` | 常量 | 1 |  |

### `client/main.js`

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 7 | 示例插件服务端：所有外部资源都走内核下发的 resources 入口，卸载时由内核逆序收回（定时器、端口、文件句柄、界面元素、服务名）。 |
