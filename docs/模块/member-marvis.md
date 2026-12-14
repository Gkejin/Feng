# Marvis 成员（member-marvis）：用法与结构

> 从原 `plugins/member-marvis/README.md` 搬来；功能、要点和计划在 [docs/功能/member-marvis.json](../功能/member-marvis.json)。

## 结构

- `connection.mjs`：本机调试端口的连接策略与 Marvis 程序查找；`driver.mjs`：真驱动，用内置 fetch 和 WebSocket 经调试端口在界面里建对话、读侧栏、取回复、点卡片；`fake-driver.mjs`：测试与端到端用的假驱动。
- `index.mjs`：成员服务核心，派活、取回答、自动确认、审批、通知与清理；`server/index.mjs`：宿主入口、静默启动器、事件接线与卸载收尾；`client/index.mjs`：无独立界面。
