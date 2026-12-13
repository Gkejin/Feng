# 示例面板插件

示例面板是装卸、热加载和壳侧假事件的验收夹具：只做能被观察、能卸干净的最小能力，不接成员、不建库、不写群聊。正式启动默认不装，只有测试档（环境变量打开）才加载；`ui-frame` 的三类示例落点也只在开发态声明。

## 已实现

| 功能 | 现状与为什么 |
| --- | --- |
| 面板服务与内容 | 提供 `samplePanel` 服务，文本「示例面板已就绪」；`client/index.mjs` 只导出面板描述，`client/index.html` + `main.js` 是可独立打开的沙箱帧 |
| 热重载探针 | `client/panel.json` 只作为 client-only 热重载探针，供内核按路径判定改动；面板逻辑不读取它，改一行即可验「2 秒内生效、基座 PID 和端口不变」 |
| 定时器与日志 | 每 400 毫秒经 `resources.timer` 写一次 `panel.log`，文件句柄由 `resources.file` 交给内核记账；卸载时逆序收回 |
| 端口监听 | 经 `resources.net.listen('127.0.0.1', 0)` 占一个回环端口，把端口写进日志；装载失败后可按端口断言已交回内核 |
| 事件订阅 | 订阅 `sample/ping` 并计数；`ctx.effect` 退订，和定时器一起构成卸载回零证据 |
| 卸载标记 | `sample-panel:stop-marker` 在卸载时写 `stopped.marker`，证明写盘在卸载回包前完成 |
| 外壳假事件 | 把壳发来的 `sample/notify`、`sample/member-activity` 转成 `notify/test`、`member/activity`，用来走通 WS→壳通道，不打扰真实成员与通知 |
| 沙箱帧桥 | `main.js` 校验来源后接 `ui.theme`、`ui.width`，发 `ui.ready` 和带 w/h 的 `ui.resize`；CSP 不放行内联脚本，所以脚本单独成文件 |
| 三类落点 | 侧栏、设置节、聊天卡片三个 iframe 声明集中在 `ui-frame/server/index.mjs`，本插件不自己声明宿主组件 |
| 命令回包 | 装载/卸载命令按白名单校验，失败经 `requestId` 回包，不吞成空列表 |

## 计划开发

- 本插件没有业务功能路线：保持最小验收夹具，不接真实成员、审批、记忆或通知事件源。
- 需要真实面板时，从业务插件自己的 `client/ui/` 或 `ui-frame` 的落点声明接进去，不往示例插件里堆功能。

## 验收

- `npx pnpm verify:e2e`：三次装卸面板出现／消失；改探针一行 2 秒内生效且基座 PID 不变；iframe 内读不到宿主接口。
- `npx pnpm test:unit`：卸载后定时器、订阅、服务计数都归零；装载失败后端口与定时器都停。
