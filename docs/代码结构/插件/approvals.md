# approvals

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/approvals`（包名 `@feng/approvals`）

集中管理成员危险动作的审批卡。

为什么这么做、怎么用：[README](../../../plugins/approvals/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 审批队列后端 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `approvals:store` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `binding.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `normalizePaths(paths)` | 函数 |  |
| `normalizeCommand(command)` | 函数 | 命令规范化：收起多余空白，按空白切词后对参数排序，使参数顺序与空格不影响哈希。 |
| `normalizeWorkCopy(workCopy)` | 函数 |  |
| `computeCommandHash(request)` | 函数 | 计算审批绑定哈希。同一个命令、同一组路径、同一个工作副本任何时候都得到同一个值。 |
| `verifyBinding(request, expectedHash)` | 函数 | 执行前重算并比对；不一致返回 false，交给审批服务打回待批。 |

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `mount()` | 函数 | iframe 入口留空：审批的界面（签条、任务中心、顶栏件数）是进程内界面插件，在 client/ui/。 |

### `client/ui/ApprovalSlip.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ApprovalSlip({…})` | 函数 | 审批签条：成员要做的那一步停在这里等你定。一屏给齐五样——为什么、不批会怎样和替代做法、原始命令、动哪些路径、在哪个工作副本、能不能撤。默认焦点不放在「允许」上；回车只落安全动作， Alt+A / Alt+R 才允许 / 不允许；不可逆的删除先就地复述路径再让你点一次。 |

### `client/ui/fields.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `EDIT_CHOICES` | 常量 | 界面文字照规格；value 与后端 state.mjs 的 EDIT_OPTIONS 一一对应。 |
| `EditChoice` | 类型 |  |
| `hasSubmissionFields(card)` | 函数 | 三样理由缺一样就不渲染可提交状态；后端也会拒收缺字段的卡。 |
| `splitPaths(value)` | 函数 |  |

### `client/ui/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 | 审批：时间线里的签条、右栏任务中心、顶栏待批件数；把审批队列作为服务给群插件标「N 件待批」。 |

### `client/ui/NewApprovalNotice.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `NewApprovalNotice()` | 函数 | S22 不打扰：在忙时新来的卡只入账，停手 3 秒后汇总一条，不弹模态；接着打字就接着等。件数和标题按出提示那一刻还没批的算，中途批掉的不再算进去。 |

### `client/ui/PlanCard.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PlanCard({…})` | 函数 | S22 计划卡：点「按此执行」之前写操作一直被后端拦着。焦点和回车默认给「接着改」，不让一路回车就把计划放行。风重启时还没点头的计划留一张「已失效」，不能再批。 |

### `client/ui/question-answers.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `AnswerValue` | 类型 | 一栏的答案：选项值、自己写的一句、数字、是非，多选是一组。 |
| `Answers` | 类型 |  |
| `OTHER` | 常量 | 「其他」那一项在单选里的占位值（只在界面里用，不显示）；交答案时换成你写的那句。 |
| `initialAnswers(fields)` | 函数 | 每栏的起始值：成员给了默认的照默认，多选空着，其余留空等你填。 |
| `submittedAnswers(fields, answers, others)` | 函数 | 签条上的答案 → 交给成员的：单选里选了「其他」的换成你写的那句。 |

### `client/ui/QuestionForm.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `QuestionForm({…})` | 函数 | 成员问你的几个问题：选项一行一个、说明跟在下面；多选用方框；选项外想自己写就点「其他」。只管填，交不交、核不核由签条的按钮做。 |

### `client/ui/queue.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `parseCard(value, queueId)` | 函数 |  |
| `applyApprovalEvent(data, event)` | 函数 | 收一条审批事件，返回新状态；别的事件原样返回。 |

### `client/ui/session.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useQueue()` | 函数 |  |
| `useWorkspaceData()` | 函数 | 群工作区（群插件装着时）：群名、对话、在回话的成员；没装就是空的。 |
| `useLookOf()` | 函数 |  |
| `decide(card, allowed, reason, answers)` | 函数 | 批准或不批准；失败时抛出，由签条就地显示「没发出去」并给重试。 |
| `editThenResubmit(card, patch, reason)` | 函数 | 改一步：先把固定选项的改动写回卡，再按「没批准」收走并把理由回给成员。 |
| `executePlan(plan)` | 函数 | 计划卡：点「按此执行」才放行被拦下的写操作。 |
| `revisePlan(plan, reason)` | 函数 | 「接着改」：计划不放行，把理由回给成员重新规划。 |
| `startApprovals(host)` | 函数 | 装上：建仓库、登记审批队列服务、接审批事件，再向后端要一次快照。 |

### `client/ui/slots.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SlipSlot({…})` | 函数 | 时间线里等你批准的那一步：按编号找到卡，画签条。 |
| `PendingStatus()` | 函数 | 顶栏里关于审批的一段：有要你批的才出现，没有就不占地方（挑刺 2026-12-01：同一状态别说三遍）。 |
| `usePendingBadge()` | 函数 | 右栏的件数：窄屏页签和中宽时的抽屉条上显示。 |

### `persist.mjs`

审批卡和计划落盘：基座提供的 approvals:store 服务（存储包里 002、016 两个迁移的表）。装好时读回最近的若干张；还挂着没定的一律标成已失效：提它的成员那一轮跟着应用一起断了，批了也没人接。之后每次推审批状态之前，把这个会话里变了的卡和计划写进去。没有这个服务（单测里的假上下文）就只在内存里，跟落盘之前一样。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `APPROVALS_STORE_SERVICE` | 常量 | 和存储包的 APPROVALS_STORE_SERVICE 同值；审批插件的清单 requires 里写了它。 |
| `RESTART_REASON` | 常量 | 重启时还没定的卡和计划：写进卡上的原因，签条照它说。 |
| `planIsOpen(plan)` | 函数 | 计划还在等你点头：没批、没退回、也没失效。 |
| `createApprovalsPersistence(store, now)` | 函数 |  |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default(ctx)` | 函数 |  |

### `state.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `APPROVAL_CARD_FIELDS` | 常量 |  |
| `APPROVAL_ACTIONS` | 常量 |  |
| `APPROVAL_KEYS` | 常量 |  |
| `HARD_DELETE_CATEGORIES` | 常量 |  |
| `createApprovalState(sessionId)` | 函数 |  |
| `validateCard(input)` | 函数 | 五样缺一不可：任一必填字段缺失就抛 AppError 风格的错误，不允许出半成品卡。 |
| `buildCard(input)` | 函数 |  |
| `enqueueCard(state, input)` | 函数 | 同类动作合并：同一任务、同一来源、同一类别且都待批时只保留一张卡。 merge: false 的卡不合并：成员每次权限请求都在等一个答复，合并就会让后一个请求永远等不到，也会让人看不到第二条命令就批了它。 |
| `isAutoApprovable(input)` | 函数 | 只读且可撤销、范围清楚的动作先做后告知，不占队列。 |
| `autoApprove(state, input)` | 函数 |  |
| `approveCard(state, approvalId, reason)` | 函数 |  |
| `rejectCard(state, approvalId, reason)` | 函数 |  |
| `withdrawCard(state, approvalId, reason)` | 函数 | 成员不再等这张卡（本轮结束、停止或会话关闭）：记「已撤回」。 |
| `markReadOnlyExited(state)` | 函数 | 退出全部只读：待批签条原样留着，只补一句状态说明，不批准、不清空。 |
| `expireCard(state, approvalId, reason)` | 函数 | 提这张卡的成员进程退出了：记「已失效」。审批不设超时，只有这种时候卡会自己失效。 |
| `EDIT_OPTIONS` | 常量 | 第三个动作：固定选项改路径/改参数/缩小文件，不给空输入框。 |
| `editCard(state, approvalId, patch)` | 函数 |  |
| `checkBeforeExecute(state, approvalId, request)` | 函数 | 执行前重算哈希：不一致就把卡打回待批，并把原因记在 decisions 里，让审计能用同一个 approval_id 串起「原批准」和「实际请求」两条。 |
| `enqueuePlan(state, input)` | 函数 | 计划模式：计划卡先批准，批准前任何写操作都只记 held，不发执行决策。 |
| `holdPlanWrite(state, planId, write)` | 函数 |  |
| `approvePlan(state, planId)` | 函数 |  |
| `revisePlan(state, planId, reason)` | 函数 | 「接着改」：计划不放行写操作，把理由作为决定回给成员，让他重新规划。 |
| `setInterrupt(state, kind, value)` | 函数 | 打扰节流：人正在输入或读 diff 时把通知延后到停顿。 |
| `notify(state, input)` | 函数 |  |
| `viewState(state, sessionId)` | 函数 |  |
