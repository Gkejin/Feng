# 示例面板插件：用法与结构

> 从原 `plugins/sample-panel/README.md` 搬来；功能、要点和计划在 [docs/功能/sample-panel.json](../功能/sample-panel.json)。

## 验收

- `npx pnpm verify:e2e`：三次装卸面板出现／消失；改探针一行 2 秒内生效且基座 PID 不变；iframe 内读不到宿主接口。
- `npx pnpm test:unit`：卸载后定时器、订阅、服务计数都归零；装载失败后端口与定时器都停。
