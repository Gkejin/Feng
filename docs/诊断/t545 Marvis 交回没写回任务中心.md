# 摸底：t545 派给 Marvis 后任务中心没收到交回

只读排查，2026-12-04。结论：**卡在派活程序没回写任务中心**（Marvis 那一轮的交回事件发了，但任务中心那件从没被领，回写被两处提前 return 掉）。次因：Marvis 记下来的那条回复不含「状态：」行，是思考段。

## 这次派活的实况

- 派出：`派满风.cjs` 14:31:25 走管道 `dispatch/command op:'dispatch'` 把 t545 派给 marvis，日志 `%TEMP%/风派活/派满风.log:2217`「派出 t545…给 Marvis」。
- 派活会话登记：14:31 写入 `{"taskId":"t545","memberId":"marvis","sessionId":"m9-t545","pid":0}`（14:32 的会话记录里读到原文；现在该文件已被 16:01 的删会话清空成 27 字节）。
- Marvis 会话 `m9-t545`：`数据/设置/settings.db` 的 `sessions` 行 created_at 15:31:53、updated_at 16:01:06；`messages` 里只有 2 条 marvis 正文（seq 22、26），最后一条 16:01:06 是「8 张截图都在…现在派发 file-agent 写 md 文档…」——**没有「状态：」行**，是 Marvis 的思考段，不是交回正文。
- 记忆仓库提交 9506718 时间 15:54（`数据/我的` git log），活是真干完了。
- 任务中心 t545：`task_center_events` 只有两条——14:29:30 published、16:13:16 accepted（人工按文件验收，note 写着「Marvis 未在任务中心报交回，wait.mjs 超时」）。`claim` 为 null、`submission` 为 null、`startedAt` 为 null，**全程没有 claimed 事件**。
- `wait.mjs` 一直读中心状态，看到 open（待领）就继续等，90 分钟后在 `plugins/dispatch/mcp/wait.mjs:348` 报「等了 N 分钟还没交回」。

## 断在哪一环

1. **派活程序把「已在任务中心的那件」当新件发布，被编号重复挡下。**
   `plugins/dispatch/server/index.mjs:1575` 无条件 `publishToCenter(...)` → `:556` 的 `publishToCenter` 调 `center.publish({id: taskId, …})` → `plugins/task-board/center.mjs:405`「任务编号 t545 已经有了」直接 fail → `publishToCenter` 返回 null → `:1576` 的 `markCenterDoing` 不执行。
   结果：任务中心那件既没 claim 也没 startBySelf，状态永远停在 open（待领）；只发了一条 `emitNotice('task_center', …)`，界面上没落成事件，事后查不到。
2. **收尾时两条回写路都不认这件。**
   - `plugins/dispatch/server/index.mjs:641` `followCenterMirror`：`centerMirror.get(sessionId)` 是 undefined（mirror 只在 publish 成功时才有），第一句就 return。
   - `plugins/dispatch/center-dispatch.mjs:774` `onAttention`：`sessions.get('m9-t545')` 是 undefined（会话表只由调度器自己 claim 时填），第二句 return；即便填了，`settleTurn` 在 `:852` 还会因为 `task.status !== 'claimed'` 再 return 一次。
   所以 Marvis 15:31 之后那轮 `member/attention reason:'completed'`（`plugins/member-marvis/index.mjs:557` 发，前面 `:547` 已经把回复写进 `messages`）落地时，没有任何一处把结果写进任务中心。
3. **次因：Marvis 侧取到的回复不是交回正文。** `plugins/member-marvis/index.mjs:546` `driver.getReply` 取的是 DOM 里最后一段文本，这次取到的是思考段（无「状态：」行）。就算第 1、2 条修好，交上去的 summary 也会是这段思考文字。

## 改法

主改（派活插件，一处）：
- `publishToCenter`（`plugins/dispatch/server/index.mjs:556`）改成：先 `center.view()` 查同编号任务；**存在就 claim 不 publish**——`center.claim(DISPATCHER_ACTOR, { taskId, memberId, sessionId })`（领不到时退回 `center.startBySelf`），并照 `rememberCenterSession`（`:303`）把会话登记进 `centerDispatcher.sessions`；只有查不到才走现在的 publish。
- `followCenterMirror`（`:638`）按 mirror 来源分两种收尾：publish 出来的照旧 `accept`；claim 来的走 `center.submit`（summary 用成员回复，缺正文时写「成员没写交回正文」），不要直接 accept——否则又会跳过待验收。
- 发布/认领失败别只 `emitNotice`：加一条 `center.note({taskId, kind:'dispatch_attach_failed', text})`，把「没挂上任务中心」落到 `task_center_events`，下次能直接查。

次改（Marvis 取回复）：
- `plugins/member-marvis/index.mjs:546` 取回复后判一下：末段不是交回正文（没有「状态：」行且明显是思考/计划）时，往前找最近一条带「状态：」的正文；都没有就回一段固定说明「本轮没写交回正文」，别把思考段当交回交上去。

验法（改完要看到的）：
- 单测：`plugins/dispatch/center-member.test.mjs`、`plugins/dispatch/center-wiring.test.mjs` 加一例——taskId 已在中心时 dispatch 一件，断言出现 claimed 事件、完成时出现 submitted 事件、中心状态从 open → claimed → submitted。
- 实机：拿一件已在中心、pinnedMember 为 marvis 的待领件走 `派满风.cjs --once`，看 `task_center_events` 有 claimed，Marvis 那轮结束后有 submitted，`wait.mjs <编号>` 30 秒内返回「已交回」。

## 没做 / 仍待定

- 全程只读，没改代码、没重启风、没动浏览器。
- t545 已经是人工验收状态（accepted），这次不回头补 claim/submission。
- 会话登记里 pid 0（Marvis 没有进程号），改法里若要靠登记做重启对账，还得单独定一条 Marvis 的存活判据。
