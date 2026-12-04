# member-codex（Codex 适配）

Codex 的 headless 启动参数、登录和 token 用量解析工具包，供 `member-registry` 调用；另有一个只做会话记录清理的后端入口（`server/index.mjs`）。

## 已实现

- 生成 `codex exec --json` 参数；带会话号时使用 `exec resume`，支持模型、单次模型覆盖、强度、沙箱、审批模式和开发者指示。
- 生成空的启动环境配置，不设置全局禁用变量。
- 生成并解析 `codex login status`，结合退出码和“not logged in”文本判断登录，并保留认证模式文本。
- 从 `turn.completed` 等事件提取输入、缓存输入和输出 token，汇总用量。
- 提供 `checkAuth`、`checkQuota` 执行器适配函数，但不自行执行命令或读取登录文件。
- 成员注册表已收集参数和解析函数；模型或强度覆盖时会生成 `codex exec` 启动参数。
- 删会话清记录（`server/index.mjs` + `history.mjs`）：订阅 `groups/session-deleted`，扫 `.codex/sessions` 下的 rollout，只删第一行 `session_meta.payload.cwd` 正好是 `数据/会话/<编号>` 的那份；用户自己项目的记录留着；路径算不出在 `.codex/sessions` 下就不删并记一条日志；插件关掉时退订。

## 计划开发

- 补 Codex 的默认启动与 ACP 适配接线；当前注册表没有默认可执行启动配置，也没有独立插件入口。照 Claude 成员的做法：风自己的 ACP 端拉起原样不改的官方 codex，用户在官方程序里登自己的订阅，不用别人写的中间程序（用户 2026-11-30：「对，其他家也是这样例如codex」）。用户定了 Codex 暂时不接，接的时候再做。
- 将 `exec --json` 事件流接入实际会话和用量上报；目前只有解析函数，没有事件消费链路。
- 将登录与用量函数接入体检和统一用量视图。
