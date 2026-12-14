# acp-driver（成员连接）：用法与结构

> 从原 `plugins/acp-driver/README.md` 搬来；功能、要点和计划在 [docs/功能/acp-driver.json](../功能/acp-driver.json)。

## 配置
- `ACP_SESSION_NEW_TIMEOUT_MS`：`session/new` 的独立超时，默认 60 秒；`initialize` 和其余请求仍是 10 秒。`ACP_SESSION_NEW_LOG_TIMING=1` 时把起会话各步用时写进一行日志。
- 派活那头等起会话最长 120 秒，大于 initialize 的 10 秒加 session/new 的 60 秒；改这两个超时时两边要一起调，别让派活先于驱动超时。
