# leak-check

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/leak-check`（包名 `@feng/plugin-leak-check`）

只给验收脚本 `npx pnpm verify:leak` 用，平时不启动——环境变量 `FENG_LEAK_CHECK` 没被脚本置成 `1` 时它直接返回，不占任何资源。

## 功能

出处：[docs/功能/leak-check.json](../../功能/leak-check.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 泄漏检查：插件卸载、成员撤下后查有没有留下进程、端口和定时器 | 命令行 npx pnpm verify:leak | 无 | 无 |

## 要点

- 平时不启动：`server/index.mjs` 开头先判 `FENG_LEAK_CHECK`，不是验收脚本置的 `1` 就啥也不做；只有脚本跑装卸时才真申请资源，免得常规装机把它当业务插件。
- 进程残留：`server/index.mjs` 把自己的 pid 写进 `state.json`；`scripts/verify-leak.mjs` 每轮卸载后拿这个 pid 查进程还在不在（`process.kill(pid, 0)`），还在就算漏。
- 端口残留：`server/index.mjs` 用 `net.listen('127.0.0.1', 0)` 占一个随机端口并记进 `state.json`；`scripts/verify-leak.mjs` 卸载后试着重新监听这个端口，能监听上才算释放了。
- 文件句柄残留：`server/index.mjs` 打开 `state.json` 和 `ticks.log` 两个文件；`scripts/verify-leak.mjs` 装载期要求 file 计数正好是 2，卸载后靠句柄总数回基线兜底。
- 定时器残留：`server/index.mjs` 起一个每 200 毫秒写 tick 的定时器；`scripts/verify-leak.mjs` 装载期要求 timer 计数是 1，卸载后这个定时器必须清掉。
- 事件监听器残留：`server/index.mjs` 订阅 `leak-check/ping` 写 ping；`scripts/verify-leak.mjs` 装载期要求 listener 计数是 1，卸载后必须退订。
- 优雅关停标记：`server/index.mjs` 回收时写 `stopped.marker`；`scripts/verify-leak.mjs` 每轮卸载后查这个文件在不在，在才说明走了正常回收、不是被强杀。
- 句柄总数回基线：`scripts/verify-leak.mjs` 用 `process.getActiveResourcesInfo` 数句柄，预热后取基线，连跑 20 轮装卸，每轮句柄数都得回到同一个读数，不许一轮比一轮多。

## 计划开发

- 暂无

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 卸载检查（开发用） |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | 无 |
| 权限 | `timer`、`file`、`net` |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

无。

订阅的事件（`ctx.on`）：

- `leak-check/ping`（`server/index.mjs:19`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 2 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 6 | M4-主 卸载验收插件：装载时申请端口、文件句柄、定时器和事件监听各一份，把端口与资源计数写进 dataDir 的状态文件；prepare-dispose 逆序回收后写停止标记。 verify:leak 每轮装卸后据此数五项读数，必须回到装载前。 |
