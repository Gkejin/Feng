# approvals

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/approvals`（包名 `@feng/approvals`）

集中管理成员危险动作的审批卡。接收 `approvals/command`，广播队列状态、决定、提醒和审计；本身不执行命令。

## 功能

出处：[docs/功能/approvals.json](../../功能/approvals.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 审批签条与计划卡：成员改文件、执行操作或提问时出卡，支持同意、拒绝、改一步、删除二次确认与同类合并 | 中栏时间线审批签条/计划卡、顶栏待批提醒、任务中心「等你处理」 | `m7-approvals.spec.ts`、`o2-main-chain.spec.ts`、`o3-main-chain.spec.ts`、`m12-members.spec.ts` | 无 |

## 要点

- 审批卡校验命令、路径、工作副本、可撤性和三类理由；按会话保存，同类待批卡可合并，成员请求可用 `merge: false` 禁止合并。
- 批准、拒绝及理由回传；成员请求只在待批时允许决定一次。改一步提供改路径、改参数、缩小文件三种选项，实际流程是修改后拒绝，让成员按新条件重新申请。
- 只读、可撤且范围明确的卡自动放行，同样发送带 `auto: true` 的决定并记审计。
- `execute` 对命令、路径和工作副本重新计算哈希，不一致就打回待批；支持发起方撤回和成员退出后的失效。同一个审批编号再进队时，还在待批就原样返回、不重复记审计也不重复提醒；已撤回或已过期的同号卡重新打开成待批。
- 提供计划卡、未批准写操作的暂存记录，以及“按此执行”“接着改”命令；目前没有独立执行器。
- 成员问你问题时签条上直接作答：选项一行一个、说明跟在下面，多选打勾，选项外能自己写；必答没答完就留在卡上说清差哪栏，不发出去。
- 审批卡和计划经 `approvals:store` 落盘，重启读回最近 200 张卡、50 份计划；还没定的标成已失效，签条写「风重启过，这一步没做」，失效的计划不能再批。审计由基座统一落盘。
- 时间线审批签条和计划卡、顶栏待批件数、队列服务；卡不在手上时照时间线记的状态画已失效、已撤回，不再一直说「还在路上」；删除操作二次确认，焦点默认落在安全动作。新卡提醒在用户输入或查看差异时等待，停手 3 秒后汇总提示。
- 成员权限卡可带按会话权限档出卡的理由：`scopeReason`（见契约 `ScopeAskReason`）、`permissionTier`、`scopeNote`（给人看的一句），原样透传给界面，不参与哈希。
- G8 计划模式复用这里已有的计划卡：群服务在计划模式的一轮回完后发 `plan` 命令（带 `id`、`taskId`、`goal`、`memberId`、`steps`），你点「按此执行」（`executePlan`）或「要改」（`revisePlan`）发出的决定由群服务按计划编号接回会话。问答卡的静默跳过由驱动到点发 `expire` 命令，卡记「已失效」，理由写「没人回答，按设置自动跳过了」。本插件这两处不用改代码。

## 计划开发

- 将哈希校验和计划拦截接入真实执行链，而不只提供命令与状态记录。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 审批 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `approvals:store` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `audit/entry`（`server/index.mjs:41`）
- `approvals/notice`（`server/index.mjs:77`）
- `approvals/state`（`server/index.mjs:86`）
- `approvals/read-only-exited`（`server/index.mjs:110`）
- `approvals/decision`（`server/index.mjs:161`）：和人批的一样发决定：发起方（成员的权限请求）靠它接着走，界面「最近定下的」也看得到这一条。

订阅的事件（`ctx.on`）：

- `approvals/command`（`server/index.mjs:97`）
- `member/update`（`server/index.mjs:402`）

## 文件

### `binding.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `normalizePaths(paths)` | 函数 | 13 |  |
| `normalizeCommand(command)` | 函数 | 23 | 命令规范化：收起多余空白，按空白切词后对参数排序，使参数顺序与空格不影响哈希。 |
| `normalizeWorkCopy(workCopy)` | 函数 | 34 |  |
| `computeCommandHash(request)` | 函数 | 41 | 计算审批绑定哈希。同一个命令、同一组路径、同一个工作副本任何时候都得到同一个值。 |
| `verifyBinding(request, expectedHash)` | 函数 | 52 | 执行前重算并比对；不一致返回 false，交给审批服务打回待批。 |

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | iframe 入口留空：审批的界面（签条、任务中心、顶栏件数）是进程内界面插件，在 client/ui/。 |

### `client/ui/ApprovalSlip.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ApprovalSlip({…})` | 函数 | 38 | 审批签条：成员要做的那一步停在这里等你定。一屏给齐五样——为什么、不批会怎样和替代做法、原始命令、动哪些路径、在哪个工作副本、能不能撤。默认焦点不放在「允许」上；回车只落安全动作， Alt+A / Alt+R 才允许 / 不允许；不可撤的删除、推送、改配置先就地复述后果再让你点一次。 |

### `client/ui/fields.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `EDIT_CHOICES` | 常量 | 4 | 界面文字照规格；value 与后端 state.mjs 的 EDIT_OPTIONS 一一对应。 |
| `EditChoice` | 类型 | 10 |  |
| `hasSubmissionFields(card)` | 函数 | 13 | 三样理由缺一样就不渲染可提交状态；后端也会拒收缺字段的卡。 |
| `splitPaths(value)` | 函数 | 19 |  |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 9 | 审批：时间线里的签条、右栏任务中心、顶栏待批件数；把审批队列作为服务给群插件标「N 件待批」。 |

### `client/ui/NewApprovalNotice.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `goApprove(target, deps)` | 函数 | 27 | 「去批准」：和顶栏「待批准 N 件」同一个走法——卡先交任务中心（别的对话里的卡也跳得过去），计划或任务中心没装时在时间线里定位；时间线定位后把焦点落在签条的安全按钮（不允许）上。 |
| `NewApprovalNotice()` | 函数 | 57 | S22 不打扰：在忙时新来的卡只入账，停手 3 秒后汇总一条，不弹模态；接着打字就接着等。件数和标题按出提示那一刻还没批的算，中途批掉的不再算进去。 |

### `client/ui/pending-target.ts`

顶栏「待批准 N 件」点了定位哪一件：待批的卡和计划里最新的那一件。卡交给任务中心对外的口子 task-board.open-approval（有对话号的跳过去，没有的在任务中心就地展开）；计划照「有新的待批准」提示的做法，在时间线里定位那份计划。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PendingTarget` | 类型 | 17 |  |
| `pendingTarget(cards, plans)` | 函数 | 21 |  |
| `pendingLabel(count)` | 函数 | 40 | 按钮的读屏名。 |

### `client/ui/PlanCard.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PlanCard({…})` | 函数 | 11 | S22 计划卡：点「按此执行」之前写操作一直被后端拦着。焦点和回车默认给「接着改」，不让一路回车就把计划放行。风重启时还没点头的计划留一张「已失效」，不能再批。 |

### `client/ui/question-answers.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `AnswerValue` | 类型 | 4 | 一栏的答案：选项值、自己写的一句、数字、是非，多选是一组。 |
| `Answers` | 类型 | 5 |  |
| `OTHER` | 常量 | 8 | 「其他」那一项在单选里的占位值（只在界面里用，不显示）；交答案时换成你写的那句。 |
| `initialAnswers(fields)` | 函数 | 16 | 每栏的起始值：成员给了默认的照默认，多选空着，其余留空等你填。 |
| `submittedAnswers(fields, answers, others)` | 函数 | 26 | 签条上的答案 → 交给成员的：单选里选了「其他」的换成你写的那句。 |

### `client/ui/QuestionForm.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `QuestionForm({…})` | 函数 | 9 | 成员问你的几个问题：选项一行一个、说明跟在下面；多选用方框；选项外想自己写就点「其他」。只管填，交不交、核不核由签条的按钮做。 |

### `client/ui/queue.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `parseCard(value, queueId)` | 函数 | 23 |  |
| `applyApprovalEvent(data, event)` | 函数 | 94 | 收一条审批事件，返回新状态；别的事件原样返回。 |

### `client/ui/session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useQueue()` | 函数 | 38 |  |
| `useWorkspaceData()` | 函数 | 43 | 群工作区（群插件装着时）：群名、对话、在回话的成员；没装就是空的。 |
| `useLookOf()` | 函数 | 48 |  |
| `decide(card, allowed, reason, answers)` | 函数 | 53 | 批准或不批准；失败时抛出，由签条就地显示「没发出去」并给重试。 |
| `editThenResubmit(card, patch, reason)` | 函数 | 69 | 改一步：先把固定选项的改动写回卡，再按「没批准」收走并把理由回给成员。 |
| `executePlan(plan)` | 函数 | 89 | 计划卡：点「按此执行」才放行被拦下的写操作。 |
| `revisePlan(plan, reason)` | 函数 | 98 | 「接着改」：计划不放行，把理由回给成员重新规划。 |
| `startApprovals(host)` | 函数 | 108 | 装上：建仓库、登记审批队列服务、接审批事件，再向后端要一次快照。 |

### `client/ui/slip-confirm.ts`

审批签条上两件要判断的事：成员写的「不批会怎样」「也可以这样」怎么出；哪些卡批准前要先就地再确认一次、确认区怎么写。删除、推送、改配置三类硬操作不可撤时，批准前都先复述后果再让你点一次；可撤的和别的类别直接批。类别跟审批后端 plugins/approvals/state.mjs 的 HARD_DELETE_CATEGORIES 同一份，单测对着它查，界面不引后端代码。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CONFIRM_CATEGORIES` | 常量 | 8 | 批准前要二次确认的类别（不可撤时）：删除、推送、改配置。 |
| `SlipConfirm` | 接口 | 11 | 确认区要写的：那句后果、确认和不确认两颗按钮的字、整块的读屏名。 |
| `slipConfirm(card, short)` | 函数 | 57 | 这张卡批准前要不要二次确认：三类硬操作且不可撤才要，回确认区的字；不要回 null。列了路径就把路径接在后果后面（路径用传进来的写法缩短），没列就问一句。 |
| `slipNotes(card)` | 函数 | 84 | 「不批会怎样」「也可以这样」两栏各占一行，成员没填的那栏不出；两栏都空就一行都没有。替代做法的话已经整句写在「不批会怎样」里时（成员驱动的卡两栏常是同一句），不再重复一行。 |

### `client/ui/slots.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SlipSlot({…})` | 函数 | 15 | 时间线里等你批准的那一步：按编号找到卡，画签条。 |
| `PendingStatus()` | 函数 | 42 | 顶栏里关于审批的一段：有要你批的才出现，没有就不占地方（挑刺 2026-12-01：同一状态别说三遍）。点了定位最新的那一件：卡交给任务中心（有对话号的跳过去，没有的在任务中心就地展开），计划在时间线里定位。 |
| `usePendingBadge()` | 函数 | 73 | 右栏的件数：窄屏页签和中宽时的抽屉条上显示。 |

### `persist.mjs`

审批卡和计划落盘：基座提供的 approvals:store 服务（存储包里 002、016 两个迁移的表）。装好时未决卡全部读回、已决卡只读最近 50 张；还挂着没定的一律标成已失效：提它的成员那一轮跟着应用一起断了，批了也没人接。之后每次推审批状态之前，把这个会话里变了的卡和计划写进去。没有这个服务（单测里的假上下文）就只在内存里，跟落盘之前一样。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `APPROVALS_STORE_SERVICE` | 常量 | 9 | 和存储包的 APPROVALS_STORE_SERVICE 同值；审批插件的清单 requires 里写了它。 |
| `RESTART_REASON` | 常量 | 12 | 重启时还没定的卡和计划：写进卡上的原因，签条照它说。 |
| `planIsOpen(plan)` | 函数 | 53 | 计划还在等你点头：没批、没退回、也没失效。 |
| `createApprovalsPersistence(store, now)` | 函数 | 64 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx)` | 函数 | 53 |  |

### `state.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `APPROVAL_CARD_FIELDS` | 常量 | 7 |  |
| `APPROVAL_ACTIONS` | 常量 | 17 |  |
| `APPROVAL_KEYS` | 常量 | 18 |  |
| `HARD_DELETE_CATEGORIES` | 常量 | 26 |  |
| `createApprovalState(sessionId)` | 函数 | 46 |  |
| `validateCard(input)` | 函数 | 60 | 五样缺一不可：任一必填字段缺失就抛 AppError 风格的错误，不允许出半成品卡。 |
| `buildCard(input)` | 函数 | 77 |  |
| `enqueueCard(state, input)` | 函数 | 152 | 同类动作合并：同一任务、同一来源、同一类别且都待批时只保留一张卡。 merge: false 的卡不合并：成员每次权限请求都在等一个答复，合并就会让后一个请求永远等不到，也会让人看不到第二条命令就批了它。 |
| `isAutoApprovable(input)` | 函数 | 199 | 只读且可撤销、范围清楚的动作先做后告知，不占队列。 |
| `DECIDED_BY_USER` | 常量 | 207 | 卡上写谁定的：用户点的记「你」，管家代批记「管家」，只读自动放行记「自动放行」；撤回、失效不写。 |
| `DECIDED_BY_BUTLER` | 常量 | 208 |  |
| `DECIDED_BY_AUTO` | 常量 | 209 |  |
| `autoApprove(state, input)` | 函数 | 217 |  |
| `approveCard(state, approvalId, reason, approver)` | 函数 | 231 |  |
| `rejectCard(state, approvalId, reason, approver)` | 函数 | 250 |  |
| `withdrawCard(state, approvalId, reason)` | 函数 | 284 | 成员不再等这张卡（本轮结束、停止或会话关闭）：记「已撤回」。 |
| `markReadOnlyExited(state)` | 函数 | 289 | 退出全部只读：待批签条原样留着，只补一句状态说明，不批准、不清空。 |
| `expireCard(state, approvalId, reason)` | 函数 | 301 | 提这张卡的成员进程退出了：记「已失效」。审批不设超时，只有这种时候卡会自己失效。 |
| `EDIT_OPTIONS` | 常量 | 306 | 第三个动作：固定选项改路径/改参数/缩小文件，不给空输入框。待批、已批准未执行、自动放行的卡能改，改完回到待批重新批准；已执行、已拒绝、已失效、已撤回的卡不能再改。 |
| `editCard(state, approvalId, patch)` | 函数 | 310 |  |
| `checkBeforeExecute(state, approvalId, request)` | 函数 | 335 | 执行前重算哈希：不一致就把卡打回待批，并把原因记在 decisions 里，让审计能用同一个 approval_id 串起「原批准」和「实际请求」两条。 |
| `enqueuePlan(state, input)` | 函数 | 375 | 计划模式：计划卡先批准，批准前任何写操作都只记 held，不发执行决策。 |
| `holdPlanWrite(state, planId, write)` | 函数 | 391 |  |
| `approvePlan(state, planId)` | 函数 | 403 |  |
| `revisePlan(state, planId, reason)` | 函数 | 415 | 「接着改」：计划不放行写操作，把理由作为决定回给成员，让他重新规划。 |
| `setInterrupt(state, kind, value)` | 函数 | 428 | 打扰节流：人正在输入或读 diff 时把通知延后到停顿。 |
| `notify(state, input)` | 函数 | 437 |  |
| `viewState(state, sessionId)` | 函数 | 452 |  |
