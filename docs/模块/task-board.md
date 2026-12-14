# 任务中心（task-board）插件：用法与结构

> 从原 `plugins/task-board/README.md` 搬来；功能、要点和计划在 [docs/功能/task-board.json](../功能/task-board.json)。

## 结构

- `center.mjs`：状态机与任务卡拼装；`center/constants.mjs`：状态与时限常量；`center/scope.mjs`：写范围判定；`center/core.mjs`：构造与快照；`center/graph.mjs`：依赖成环与可达判定；`center/publish.mjs`：发布、提案、改卡、取消和依赖校验；`center/blocking.mjs`：排队卡住判定、依赖解锁和接续判定；`center/claim.mjs`：认领、租约、心跳、放回和失联；`center/submit.mjs`：交回和机器校验；`center/settle.mjs`：验收、退回、重派、重开与会话失败收尾；`center/sweep.mjs`：清扫、看门狗、暂停、视图和任务卡；`center-service.mjs`：存档、事件和动作分发；`report.mjs`：统计、全部任务汇总、改动清单、日记。
- `server/index.mjs`：命令接线、用量归群、存档服务注入、按到期时刻挂的无响应看门狗和日记定时器。
- `state.mjs`：旧内存队列的四组状态、决策门、交接提要和按群用量。
- `client/ui/`：`TaskBoard.tsx` 是整页入口（排法在 `tc-page.css`，取消后的撤销条在 `UndoToast.tsx`），各组在 `CenterSections.tsx`、`CenterRunning.tsx`、`CenterFinished.tsx`，行和组头在 `CenterRows.tsx`，点开的详情在 `CenterDetail.tsx`、`CenterDelivery.tsx`；分组和文字规则在 `center-view.ts`，界面动作在 `center-actions.ts`；另有 `DecisionCard.tsx` 和会话接线 `session.ts`，是进程内界面插件，不是 iframe。
