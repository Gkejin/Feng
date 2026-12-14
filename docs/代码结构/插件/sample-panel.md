# sample-panel

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/sample-panel`（包名 `@feng/plugin-sample-panel`）

示例面板是装卸、热加载和壳侧假事件的验收夹具：只做能被观察、能卸干净的最小能力，不接成员、不建库、不写群聊。正式启动默认不装，只有测试档（环境变量打开）才加载；`ui-frame` 的三类示例落点也只在开发态声明。

## 功能

出处：[docs/功能/sample-panel.json](../../功能/sample-panel.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 示例插件面板：给插件开发看的样板，测插件热加载、隔离和收尾 | 插件中心「示例面板」 | `plugin-panel.spec.ts`、`hot-reload.spec.ts` | 无 |

## 要点

- 面板服务与内容：提供 `samplePanel` 服务，文本「示例面板已就绪」；`client/index.mjs` 只导出面板描述，`client/index.html` + `main.js` 是可独立打开的沙箱帧
- 热重载探针：`client/panel.json` 只作为 client-only 热重载探针，供内核按路径判定改动；面板逻辑不读取它，改一行即可验「2 秒内生效、基座 PID 和端口不变」
- 定时器与日志：每 400 毫秒经 `resources.timer` 写一次 `panel.log`，文件句柄由 `resources.file` 交给内核记账；卸载时逆序收回
- 端口监听：经 `resources.net.listen('127.0.0.1', 0)` 占一个回环端口，把端口写进日志；装载失败后可按端口断言已交回内核
- 事件订阅：订阅 `sample/ping` 并计数；`ctx.effect` 退订，和定时器一起构成卸载回零证据
- 卸载标记：`sample-panel:stop-marker` 在卸载时写 `stopped.marker`，证明写盘在卸载回包前完成
- 外壳假事件：把壳发来的 `sample/notify`、`sample/member-activity` 转成 `notify/test`、`member/activity`，用来走通 WS→壳通道，不打扰真实成员与通知
- 沙箱帧桥：`main.js` 校验来源后接 `ui.theme`、`ui.width`，发 `ui.ready` 和带 w/h 的 `ui.resize`；CSP 不放行内联脚本，所以脚本单独成文件
- 三类落点：侧栏、设置节、聊天卡片三个 iframe 声明集中在 `ui-frame/server/index.mjs`，本插件不自己声明宿主组件
- 命令回包：装载/卸载命令按白名单校验，失败经 `requestId` 回包，不吞成空列表

## 计划开发

- 本插件没有业务功能路线：保持最小验收夹具，不接真实成员、审批、记忆或通知事件源。
- 需要真实面板时，从业务插件自己的 `client/ui/` 或 `ui-frame` 的落点声明接进去，不往示例插件里堆功能。

用法与结构详见 [docs/模块/sample-panel.md](../../../docs/模块/sample-panel.md)。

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
