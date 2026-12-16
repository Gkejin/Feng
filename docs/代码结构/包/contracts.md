# contracts

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`packages/contracts`（包名 `@feng/contracts`）

各部分共用的类型、事件名和服务名，改了这里就是改了插件之间的约定

## 文件

### `src/acp.ts`

M5 ACP 驱动事件与命令契约：手写类型守卫，沿用本包的既有写法。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ACP_COMMAND_EVENT` | 常量 | 3 | M5 ACP 驱动事件与命令契约：手写类型守卫，沿用本包的既有写法。 |
| `MEMBER_UPDATE_EVENT` | 常量 | 4 |  |
| `MEMBER_ATTENTION_EVENT` | 常量 | 5 |  |
| `USAGE_UPDATED_EVENT` | 常量 | 6 |  |
| `CONTEXT_COMPACTED_EVENT` | 常量 | 7 |  |
| `ACP_STATE_EVENT` | 常量 | 8 |  |
| `ACP_TRAFFIC_EVENT` | 常量 | 9 |  |
| `MemberUpdateKind` | 类型 | 11 |  |
| `MemberAttentionReason` | 类型 | 14 |  |
| `AcpSessionStatus` | 类型 | 16 |  |
| `MemberUpdateEvent` | 接口 | 22 | conversationId 是应用里的群会话编号：群聊里一句话发给某个成员时，驱动按「会话 + 成员」开一条 ACP 会话，回来的事件都带上它，群服务据此把回复落回发话的那个会话。不经群聊发起的事件不带。 |
| `MemberAttentionEvent` | 接口 | 33 |  |
| `UsageUpdatedEvent` | 接口 | 46 |  |
| `ContextCompactedEvent` | 接口 | 58 |  |
| `AcpMcpServerView` | 接口 | 70 |  |
| `AcpStateView` | 接口 | 77 |  |
| `AcpStateEvent` | 接口 | 95 |  |
| `AcpTrafficDirection` | 类型 | 105 |  |
| `AcpTrafficKind` | 类型 | 107 |  |
| `AcpTrafficFrame` | 接口 | 109 |  |
| `AcpTrafficEvent` | 接口 | 125 |  |
| `AcpEvent` | 类型 | 133 |  |
| `ACP_EVENT_NAMES` | 常量 | 141 |  |
| `AcpPluginCommand` | 接口 | 150 |  |
| `parseAcpEvent(value)` | 函数 | 210 |  |
| `parseAcpCommand(value)` | 函数 | 389 |  |

### `src/approvals.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `APPROVAL_COMMAND_EVENT` | 常量 | 4 |  |
| `APPROVAL_STATE_EVENT` | 常量 | 5 |  |
| `APPROVAL_NOTICE_EVENT` | 常量 | 6 |  |
| `APPROVAL_DECISION_EVENT` | 常量 | 7 |  |
| `GUARD_COMMAND_EVENT` | 常量 | 8 |  |
| `GUARD_HIT_EVENT` | 常量 | 9 |  |
| `AUDIT_ENTRY_EVENT` | 常量 | 10 |  |
| `DISCLOSURE_APPROVAL_TYPE` | 常量 | 13 | M10 越界写披露卡沿用 M7 队列，但卡种单独标记，便于界面和审计区分。 |
| `MARVIS_CONFIRM_APPROVAL_TYPE` | 常量 | 15 | M12 Marvis 专用成员的等确认卡片，同样走 M7 审批队列。 |
| `ApprovalCardType` | 类型 | 16 |  |
| `APPROVAL_KEYS` | 常量 | 25 | 回车只落在安全动作上；允许/不允许用 Alt+A / Alt+R，绝不让一路回车等于一路批准。 |
| `APPROVAL_ACTIONS` | 常量 | 33 |  |
| `ApprovalStatus` | 类型 | 39 | withdrawn：成员已不再等这张卡（本轮结束、被停止或会话关闭），卡留作记录，不能再批。 expired：提这张卡的成员进程退出了，卡没人等了，移出队列留作记录，不能再批。 |
| `ApprovalSource` | 类型 | 41 |  |
| `ApprovalActionName` | 类型 | 42 |  |
| `ApprovalCard` | 接口 | 44 |  |
| `ApprovalStateEvent` | 接口 | 85 |  |
| `ApprovalDecisionEvent` | 接口 | 91 |  |
| `ApprovalNoticeEvent` | 接口 | 103 |  |
| `GuardCategory` | 类型 | 112 |  |
| `GuardHit` | 接口 | 114 |  |
| `GuardHitEvent` | 接口 | 124 |  |
| `AuditKind` | 类型 | 130 |  |
| `AuditEntryEvent` | 接口 | 142 |  |
| `isApprovalCard(value)` | 函数 | 180 |  |
| `isGuardHit(value)` | 函数 | 202 |  |
| `parseApprovalEvent(value)` | 函数 | 217 |  |
| `parseGuardHitEvent(value)` | 函数 | 259 |  |
| `parseAuditEntryEvent(value)` | 函数 | 275 |  |
| `isApprovalAction(value)` | 函数 | 301 |  |

### `src/base-runtime.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BaseRuntimeAddress` | 接口 | 7 | 基座单独跑（后台服务）时写进数据文件夹的运行地址：别的进程照这份文件找到端口和令牌，不用等窗口壳经 parentPort 转交。 |

### `src/bridge.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BRIDGE_METHODS` | 常量 | 1 |  |
| `BridgeMethod` | 类型 | 2 |  |
| `MAX_BRIDGE_BYTES` | 常量 | 3 |  |
| `BridgeRequest` | 接口 | 5 |  |
| `BridgeError` | 接口 | 13 |  |
| `BridgeReply` | 接口 | 18 |  |
| `pluginBridgeOrigin(pluginId)` | 函数 | 32 |  |
| `isTrustedBridgeSource(eventSource, eventOrigin, contentWindow, pluginId, nonce, expectedNonce)` | 函数 | 36 |  |
| `parseBridgeRequest(value, maxBytes)` | 函数 | 53 |  |
| `buildBridgeReply(id, ok, data, code, message)` | 函数 | 83 |  |

### `src/butler-secrets.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BUTLER_SECRET_SET_CHANNEL` | 常量 | 2 | 主助手密钥的三个 IPC 通道：界面只能拿状态与掩码，永远拿不到明文。 |
| `BUTLER_SECRET_STATUS_CHANNEL` | 常量 | 3 |  |
| `BUTLER_SECRET_CLEAR_CHANNEL` | 常量 | 4 |  |
| `HOST_BUTLER_ASK_CHANNEL` | 常量 | 7 | 由外壳发给基座的问话 IPC；基座再经插件事件通道转给主助手插件（butler）。 |
| `BUTLER_SECRET_PUSH_PATH` | 常量 | 10 | 基座收一次性明文的本机 HTTP 路径，走基座现有的来源、令牌、限流校验。 |
| `BUTLER_SECRET_TTL_MS` | 常量 | 13 | 一次性明文最长存活 30 秒；外壳发的时候也按这个窗口取 expiresAt。 |
| `BUTLER_SECRET_SERVICE` | 常量 | 16 | 基座给主助手插件（butler）的一次性明文领取服务名。 |
| `BUTLER_SECRET_STATES` | 常量 | 19 | 三态：可用、已配置但解不开、未配置。 |
| `ButlerSecretState` | 类型 | 20 |  |
| `BUTLER_PROVIDER_TYPES` | 常量 | 23 | 与主助手 providers 配置里的服务商类型一致，不引用插件代码。 |
| `ButlerProviderType` | 类型 | 24 |  |
| `ButlerSecretRefRequest` | 接口 | 26 |  |
| `ButlerSecretSetRequest` | 接口 | 30 |  |
| `ButlerSecretSetResult` | 接口 | 35 |  |
| `ButlerSecretStatus` | 接口 | 42 |  |
| `ButlerSecretClearResult` | 接口 | 48 |  |
| `ButlerSecretRevealResult` | 类型 | 53 |  |
| `ButlerSecretPushRequest` | 接口 | 65 | 外壳推给基座的一次性明文；nonce 只用一次，expiresAt 到期后失效。 |
| `ButlerSecretPushResult` | 接口 | 72 |  |
| `BUTLER_SECRET_TAKE_FAILURES` | 常量 | 78 | 基座插件领取明文时的失败类别，明文与失败原因分开，避免日志带出内容。 |
| `ButlerSecretTakeFailure` | 类型 | 85 |  |
| `ButlerSecretTakeResult` | 类型 | 87 |  |
| `ButlerSecretAskFailure` | 接口 | 99 | 外壳没拿到明文时交给插件写状态的类别，不会带明文。 |
| `ButlerAskRequest` | 接口 | 107 |  |
| `maskSecret(plaintext)` | 函数 | 125 | 掩码只暴露末尾最多 4 位，其余字符一律用圆点盖住。 |
| `parseButlerSecretRefRequest(value)` | 函数 | 131 | 三个通道统一收 `{ secretRef }`，避免把编号混在别的字段里。 |
| `parseButlerSecretSetRequest(value)` | 函数 | 138 |  |
| `parseButlerSecretPushRequest(value)` | 函数 | 163 | 基座 HTTP 路由的请求体守卫；明文只在请求体与进程内存里出现一次。 |
| `parseButlerSecretAskRequest(value)` | 函数 | 181 |  |

### `src/chat-mode.ts`

会话模式和问答卡的约定（走查 97、99 的契约与后端部分）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CHAT_MODES` | 常量 | 17 | 会话模式和问答卡的约定（走查 97、99 的契约与后端部分）。 |
| `ChatMode` | 类型 | 18 |  |
| `CHAT_MODE_LABELS` | 常量 | 20 |  |
| `CHAT_MODE_DESCRIPTIONS` | 常量 | 26 |  |
| `isChatMode(value)` | 函数 | 32 |  |
| `normalizeChatMode(value)` | 函数 | 36 |  |
| `GOAL_MAX_ROUNDS_SETTING_KEY` | 常量 | 41 | 设置：目标模式默认最多跑几轮。 |
| `DEFAULT_GOAL_MAX_ROUNDS` | 常量 | 42 |  |
| `GOAL_MAX_ROUNDS_LIMIT` | 常量 | 43 |  |
| `GOAL_OBJECTIVE_LIMIT` | 常量 | 45 | 目标正文最多多少字。 |
| `GOAL_STATUSES` | 常量 | 48 | 目标跑到哪了：running 在跑；achieved 达成；exhausted 用完轮数；blocked 成员说卡住要你定；stopped 你叫停。 |
| `GoalStatus` | 类型 | 49 |  |
| `GoalState` | 接口 | 51 |  |
| `normalizeGoalMaxRounds(value, fallback)` | 函数 | 62 | 收最大轮数：1 到上限的整数；认不出用 fallback（设置里的默认）。 |
| `GOAL_MARK_ACHIEVED` | 常量 | 71 | 成员每轮结尾写的判定行：方括号里的字固定，群服务按它判。 |
| `GOAL_MARK_CONTINUE` | 常量 | 72 |  |
| `GOAL_MARK_BLOCKED` | 常量 | 73 |  |
| `GoalVerdict` | 类型 | 75 |  |
| `parseGoalVerdict(reply)` | 函数 | 78 | 读一轮回复的判定：只看最后几行里最后出现的那个标记；一个都没有算 unknown。 |
| `GoalStep` | 类型 | 98 | 一轮结束后目标往哪走：continue 接着发下一轮；stop 停下并把状态改成 status。 |
| `nextGoalStep(goal, verdict)` | 函数 | 106 | 判下一步：达成、卡住就停；轮数用完停在 exhausted；没写标记也按继续算（成员常忘写），但同样占一轮，到上限一样停，不会无限跑。 |
| `PLAN_PREAMBLE` | 常量 | 118 | 计划模式发话前带的说明（成员没有自带计划档时用）。 |
| `PLAN_APPROVED_PROMPT` | 常量 | 123 | 计划卡批准后，群服务替你回成员的那句。 |
| `planRevisePrompt(reason)` | 函数 | 126 | 计划卡让改时，你写的意见前面带的一句。 |
| `goalPreamble(objective, maxRounds)` | 函数 | 131 | 目标模式第一句前带的说明。 |
| `goalContinuePrompt(goal, rounds)` | 函数 | 141 | 自动接着发的那一句。 |
| `GOAL_END_TEXT` | 常量 | 149 | 目标停下时在时间线里留的一句。 |
| `GOAL_ERROR_TEXT` | 常量 | 158 | 成员回话出错时目标停下留的一句（状态记 blocked，等你看过再发话接着推进）。 |
| `CHAT_MODE_AUTO_SOURCES` | 常量 | 161 | 模式替你发的那句话在消息 detail.auto 里标是谁发的：目标自动推进或计划批改。 |
| `ChatModeAutoSource` | 类型 | 162 |  |
| `SessionModeFields` | 接口 | 165 | 群会话记录上 G8 加的字段（groups 插件 sessions 里每条会话可带）。 |
| `QUESTION_SKIP_SECONDS_SETTING_KEY` | 常量 | 182 | 设置：问答卡没人答多少秒后静默跳过；0 是一直等。 |
| `DEFAULT_QUESTION_SKIP_SECONDS` | 常量 | 183 |  |
| `QUESTION_SKIP_SECONDS_MAX` | 常量 | 184 |  |
| `questionDeadline(createdAt, skipSeconds)` | 函数 | 187 | 问答卡到点的时刻；不跳过（0 或认不出）回 null。 |
| `QUESTION_SKIPPED_REASON` | 常量 | 195 | 问答卡跳过时回成员的理由（成员那边收到 cancel）。 |

### `src/csp.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CspSurface` | 类型 | 1 |  |
| `buildCsp(surface)` | 函数 | 11 | 三处 CSP 的单一来源：iframe 是 sandbox 独立文档，脚本只放行本来源，不内联。 |
| `APP_CSP` | 常量 | 44 |  |
| `APP_META_CSP` | 常量 | 45 |  |
| `PLUGIN_RESOURCE_CSP` | 常量 | 46 |  |
| `PLUGIN_IFRAME_CSP` | 常量 | 47 |  |

### `src/data-repo.ts`

风的用户数据仓库（走查 104）：Git 仓库的根在「数据」这一层，一个私有仓库同时装「我的」和「设置」。缓存、运行、密钥、数据库临时文件、旧备份不进历史；提交前先把 settings.db 的日志并回数据库。外壳生成空白记忆、记忆插件上传远程都按这一份规矩办，规矩只在这里定一次。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DATA_REPO_TRACKED_DIRS` | 常量 | 8 | 数据仓库要装的两块；「缓存」「运行」删了能再生成，不进仓库。 |
| `DATA_REPO_IGNORE_LINES` | 常量 | 14 | 数据仓库根上的 .gitignore 里必须有的几行（顺序就是写进去的顺序）。用户自己已经写了 .gitignore 的，只把缺的补在末尾，不改动原来的行。 |
| `DATA_REPO_GITIGNORE` | 常量 | 50 | 新建数据仓库时写的整份 .gitignore。 |
| `missingDataRepoIgnoreLines(existing)` | 函数 | 53 | 已有的 .gitignore 里还缺哪几行（按去掉首尾空白后的整行比，注释不算）。 |
| `mergeDataRepoGitignore(existing)` | 函数 | 67 | 把缺的行补到已有 .gitignore 末尾；一行都不缺就回 null（不用写）。原来的内容一个字都不改，补的几行前面加一句说明。 |

### `src/dispatch-quota.ts`

成员名额：派活配置.json 里每个成员的并发上限、休息时段和在不在岗。外壳读好交给派活插件，派活照它挡活：上限满了排队，休息时段里不派新活，不在岗的不派；已经跑着的会话一概不动。外壳和派活插件都用这里的算法，设置页上「下次休息」和派活真正停手的时刻对得上。成员两档额度（5 小时、一周）各自的重置时刻也记在这里，供解析和界面读。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemberRestRule` | 接口 | 9 | 一条休息规则：从「首次」那一刻起，每隔 everyMinutes 分钟休 restMinutes 分钟。 |
| `QuotaWindowSource` | 类型 | 17 | 这回重置时刻从哪来：报错里带回来的、主动查回来的、还是人填的。 |
| `QuotaWindow` | 接口 | 20 | 一档滚动额度现在的重置时刻。 |
| `MemberQuota` | 接口 | 30 |  |
| `DispatchQuota` | 接口 | 44 |  |
| `RestStatus` | 接口 | 52 |  |
| `parseLocalMinute(value)` | 函数 | 63 | 本机时间 YYYY-MM-DD HH:MM（中间可以是空格或 T）换成毫秒；写错或日子不存在给 null。 |
| `isValidRestRule(rule)` | 函数 | 83 | 休息规则写得对不对：首次能认、两个分钟数是正整数、休息短于间隔。 |
| `restStatusAt(rule, now)` | 函数 | 96 | 这一刻在不在休息。还没到首次：没在休息，下一次就是首次；过了首次：落在哪一轮的前 restMinutes 分钟里就在休息。规则没写对给 null，当它没设休息。算法与旧派活名额脚本的 restStatus 一致。 |
| `dispatchQuotaStamp(members, duty)` | 函数 | 110 | 指纹：成员按编号排好、在岗按编号排好再拼成一串；内容一样指纹就一样，键的先后不影响。 |
| `isValidQuotaWindow(window)` | 函数 | 141 | 一档额度记得对不对：两个时刻都是能用的毫秒数、来源认得、账号写了就不能是空串。 |
| `parseDispatchQuota(value)` | 函数 | 202 | 收到的名额先过一遍：不是对象给 null，派活就当没收到、照默认上限派。单个成员写坏的那一项按没写处理（上限 null、不休息、两档额度都不知道），不连累别的成员；指纹按过完的内容重算。 |

### `src/dispatch-rules.ts`

派活规则插件：命令、状态快照与规则存档服务契约。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DISPATCH_RULES_COMMAND_EVENT` | 常量 | 3 | 派活规则插件：命令、状态快照与规则存档服务契约。 |
| `DISPATCH_RULES_STATE_EVENT` | 常量 | 4 |  |
| `DISPATCH_RULES_SERVICE` | 常量 | 5 |  |
| `DISPATCH_RULES_STORE_SERVICE` | 常量 | 6 |  |
| `DispatchRulesOp` | 类型 | 8 |  |
| `DispatchRulesSkipped` | 接口 | 10 |  |
| `DispatchRulesCommandPayload` | 接口 | 15 |  |
| `DispatchRulesStateEvent` | 接口 | 22 |  |
| `DispatchRulesRecord` | 接口 | 36 |  |
| `DispatchRulesStore` | 接口 | 41 |  |
| `parseDispatchRulesStateEvent(value)` | 函数 | 62 |  |
| `parseDispatchRulesCommandPayload(value)` | 函数 | 108 |  |

### `src/dispatch-session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DISPATCH_SESSION_RECORD_EVENT` | 常量 | 14 | 帮手会话开了：群会话号没有时是空串（比如从任务中心派的活）。 |
| `DispatchSessionRecordEvent` | 接口 | 16 |  |
| `parseDispatchSessionRecordEvent(value)` | 函数 | 33 |  |

### `src/error-guidance.ts`

把本地错误翻成用户能懂、能接着操作的一句话。只输出固定的中文指引，不回显原始报错，避免泄露令牌、密码和本机路径。纯逻辑，主进程和界面共用，不依赖 node 模块。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ErrorActionKind` | 类型 | 13 | 下一步按钮的种类。界面按种类接动作，接不上的种类不出按钮： retry 重试；settings 打开设置；switchModel 打开派活规则换个模型； butler 把脱敏后的错误摘要填进主助手的对话；dismiss 关掉提示。不设「查文档」：项目里还没有对应的说明页，不编网址。 |
| `ErrorGuidance` | 接口 | 15 |  |
| `explainError(input)` | 函数 | 153 |  |
| `QuotaResetInfo` | 接口 | 254 | 额度重置解析结果：window 是能认出的配额周期，认不出时留 undefined；resetAt 是 epoch 毫秒。 |
| `parseQuotaReset(text, at)` | 函数 | 338 | 从报错原文认出额度重置时刻。 at 是收到报错的时刻（epoch 毫秒）；相对时长从它起算，带时区的钟点取最近的未来时刻。认 Claude 的人话与结构字段、Antigravity 的「Resets in XhYmZs」、 Codex 的 resets_at + window_minutes；Gemini CLI 已停运营，不认它的写法。认不出返回 null。 |

### `src/feng-prompt.ts`

风的系统提示词怎么拼：风新开会话时拼、设置页预览时拼，用的是这同一份，预览和风实际发出去的才一字不差。只管文字，不读文件：风和风成员插件各自读清单、各段正文和技能目录，再交给这里。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FENG_SKILLS_DIR` | 常量 | 7 | 技能目录在风的根目录（FENG_HOME）下；每个技能一个子目录，正文是里面的 SKILL.md。 |
| `FENG_SKILL_FILE` | 常量 | 8 |  |
| `FengSkillEntry` | 接口 | 11 | 技能索引里的一条：名字、描述、正文在哪（模型要用时自己去读）。 |
| `normalizePromptText(raw)` | 函数 | 20 | 同样的文字拼出同样的字节：去掉 BOM、换行统一成 LF、去掉首尾空白；编辑器存成 CRLF 也不会打掉缓存。 |
| `parseSkillFrontMatter(raw)` | 函数 | 29 | 技能正文开头两行「---」之间的 name 和 description；description 写成「\|」「>」接多行的也认。缺一样就不算技能，返回 undefined。 |
| `skillIndexText(skills)` | 函数 | 63 | 技能索引那一段：只列名字和描述，不把正文拼进去；一个技能都没有就是空串。 |
| `joinSystemPrompt(sections, skillIndex)` | 函数 | 72 | 整份提示词：各段正文按清单顺序，技能索引放最后；空的跳过，段间空一行。 |

### `src/groups.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GROUPS_COMMAND_EVENT` | 常量 | 10 |  |
| `GROUPS_STATE_EVENT` | 常量 | 11 |  |
| `GROUPS_PREVIEW_EVENT` | 常量 | 12 |  |
| `GROUPS_TIMELINE_EVENT` | 常量 | 13 |  |
| `GROUPS_SESSION_DELETED_EVENT` | 常量 | 15 | 一个会话被彻底删除（不是进「最近删除」）：别的插件据此清自己那份文件和登记。 |
| `GROUPS_RUNNING_STALE_ALERT_EVENT` | 常量 | 17 | 会话在回话却几分钟没有新事件：只提醒、不中止，界面在消息流末尾出窄条。 |
| `AVATAR_UPDATED_EVENT` | 常量 | 18 |  |
| `AVATAR_UPLOAD_CHANNEL` | 常量 | 19 |  |
| `AVATAR_GET_CHANNEL` | 常量 | 20 |  |
| `GroupsStateEvent` | 接口 | 22 |  |
| `GroupsTimelineEvent` | 接口 | 34 | 群会话时间线的增量：成员边生成边推，界面按条目 id 覆盖本地那一条，不必每来一个字就重拉整份群状态。running 是这个会话里还在回话的成员编号。 |
| `GroupsPreviewEvent` | 接口 | 42 |  |
| `GroupsSessionDeletedEvent` | 接口 | 54 | 会话被彻底删掉了：sessionId 是被删的那个会话，memberIds 是在这个会话里说过话的成员编号，别的插件按这两样清自己的文件与登记，插件之间不直接碰对方数据。 |
| `AvatarUpdatedEvent` | 接口 | 61 |  |
| `AvatarUploadRequest` | 接口 | 69 |  |
| `AvatarView` | 接口 | 78 |  |
| `parseGroupsPreviewEvent(value)` | 函数 | 86 |  |
| `parseGroupsSessionDeletedEvent(value)` | 函数 | 111 |  |
| `parseGroupsTimelineEvent(value)` | 函数 | 132 |  |
| `parseAvatarUpdatedEvent(value)` | 函数 | 160 |  |

### `src/hmr.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PluginChangeKind` | 类型 | 1 |  |
| `pluginChangeKind(relativeFile)` | 函数 | 4 | 热重载只按路径段判定，不猜文件内容：`server/` 算服务端，其余可展示目录算客户端。 |
| `isServerPluginFile(relativeFile)` | 函数 | 20 |  |
| `isClientPluginFile(relativeFile)` | 函数 | 24 |  |

### `src/host-bridge.ts`

插件请本体代办：插件的后端跑在基座里，碰不到只有本体（Electron 主进程）才有的能力，比如弹另存为、选文件夹。插件发一条 host/request，基座按插件清单 permissions 里写的 `host:<能力>` 核过再转给本体；本体办完用 host/reply 回给发请求的那个插件。没写的能力基座直接回拒绝。请求和回包按 requestId 对上，插件这边用 askHost 发、等回包，超时算失败。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HOST_REQUEST_EVENT` | 常量 | 8 | 插件请本体代办：插件的后端跑在基座里，碰不到只有本体（Electron 主进程）才有的能力，比如弹另存为、选文件夹。插件发一条 host/request，基座按插件清单 permissions 里写的 `host:<能力>` 核过再转给本体；本体办完用 host/reply 回给发请求的那个插件。没写的能力基座直接回拒绝。请求和回包按 requestId 对上，插件这边用 askHost 发、等回包，超时算失败。 |
| `HOST_REPLY_EVENT` | 常量 | 9 |  |
| `HOST_CAPABILITIES` | 常量 | 12 | 本体能代办的事。加一样就在这里加一行，再在本体里写它怎么办。 |
| `HostOp` | 类型 | 46 |  |
| `HostAskRequest` | 接口 | 48 |  |
| `HostAskReply` | 接口 | 56 |  |
| `isHostOp(value)` | 函数 | 67 |  |
| `hostPermissionOf(op)` | 函数 | 72 | 清单里要写的那一项：`host:saveFile` 这种。 |
| `parseHostAskRequest(value)` | 函数 | 76 |  |
| `parseHostAskReply(value)` | 函数 | 91 |  |
| `askHost(ctx, op, args, timeoutMs)` | 函数 | 114 | 插件后端请本体办一件事，等回包。本体办不成、没声明能力、超时，都抛出一句人话。用户在另存为里点了取消不算失败：回 { canceled: true }。 |
| `MODEL_SERVICES_CALL_PATHS` | 常量 | 141 | 外壳代发模型请求只许打这三个接口，都在该服务自己的 baseUrl 下面。 |
| `ModelServicesCallPath` | 类型 | 142 |  |
| `ModelServicesCallArgs` | 接口 | 145 | modelServicesCall：只给设置里那项服务的编号、接口路径和请求体，地址与鉴权头由外壳补。 |
| `ModelServicesCallResult` | 类型 | 151 | 办成了回状态码和回包；办不成回人话原因，里面绝没有密钥明文。 |
| `TaskHandoffFolderArgs` | 接口 | 156 | taskHandoffFolder：选交接资料包根目录，可给对话框一个标题。 |
| `TaskHandoffFolderResult` | 接口 | 160 | 用户点了取消时回这个；否则回根目录和一次性 token。 |
| `TaskHandoffCanceled` | 接口 | 164 |  |
| `TaskHandoffDocumentName` | 类型 | 169 | 写进资料包的四份文档，只认这四个固定键，多出来的键由外壳拒掉。 |
| `TASK_HANDOFF_DOCUMENT_NAMES` | 常量 | 170 |  |
| `TaskHandoffFileRef` | 接口 | 178 | 待拷文件只给任务编号和清单里的相对路径，绝对位置由外壳校验后拼。 |
| `TaskHandoffWriteArgs` | 接口 | 183 | taskHandoffWrite：token 绑插件、一次性；documents 的键限定如上。 |
| `TaskHandoffWriteResult` | 接口 | 188 |  |
| `TaskHandoffSessionArgs` | 接口 | 195 | taskHandoffSession：插件只能给任务编号，外壳自己从任务板快照取会话。 |
| `TaskHandoffSessionResult` | 接口 | 199 | run 是 JSON 安全的 render-run 状态；读不到或超时时为 null（null 也是 unknown 的一种）。 |
| `TaskDeliveryFileArgs` | 接口 | 204 | taskDeliveryFile：交付文件的打开/定位/复制路径，drag 不在这条能力里。 |
| `TaskDeliveryFileResult` | 类型 | 209 |  |
| `CanvasImportArgs` | 接口 | 213 | canvasImport：只给画布名；数据文件夹、素材路径和绝对路径都由外壳自己算。 |
| `CanvasImportFile` | 接口 | 217 | 拷进素材的那一份：相对路径 + nativeImage 能读到的宽高（svg 往往读不到，就不给）。 |
| `CanvasImportSkipped` | 接口 | 223 | 没拷的：原文件名和原因（符号链接、超 20 张、单张超 50 MB 等）。 |
| `CanvasImportResult` | 接口 | 227 |  |
| `CanvasImportCanceled` | 接口 | 232 | 对话框点了取消。 |
| `CanvasExportFile` | 接口 | 237 | canvasExportFolder：只给文件名和 base64，目标文件夹由外壳弹窗选。 |
| `CanvasExportArgs` | 接口 | 241 |  |
| `CanvasExportFailed` | 接口 | 245 | 没写成的：原文件名和原因（非法名、超时、单张超大等）。 |
| `CanvasExportResult` | 接口 | 249 |  |
| `CanvasExportCanceled` | 接口 | 255 | 用户在选文件夹对话框里点了取消。 |

### `src/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `*` | 转出 | 1 | 从 ./acp.js |
| `*` | 转出 | 2 | 从 ./session-env.js |
| `explainError、ErrorActionKind、ErrorGuidance` | 转出 | 3 | 从 ./error-guidance.js |
| `*` | 转出 | 4 | 从 ./model-services.js |
| `findRepeatedConclusions、RepeatedConclusion、RepeatedConclusionOptions` | 转出 | 5 | 从 ./repeated-conclusions.js |
| `BaseRuntimeAddress` | 转出 | 10 | 从 ./base-runtime.js |
| `ACP_DRIVER_PLUGIN_ID、BASE_PLUGIN_EVENT_OWNERS、PLUGIN_COMMAND_ROUTES、PLUGIN_EVENT_OWNERS、PLUGIN_TARGET_FIELD、isBasePluginEvent、isPluginCommandForTarget、pluginCommandRoute、pluginEventOwner、withPluginSource` | 转出 | 20 | 从 ./plugin-event-owners.js |
| `AVATAR_UPLOAD_CHANNEL、AVATAR_GET_CHANNEL、parseGroupsSessionDeletedEvent、parseGroupsTimelineEvent` | 转出 | 83 | 从 ./groups.js |
| `AvatarUpdatedEvent、AvatarUploadRequest、AvatarView、GroupsPreviewEvent、GroupsSessionDeletedEvent、GroupsStateEvent、GroupsTimelineEvent` | 转出 | 89 | 从 ./groups.js |
| `DISPATCH_NOTICE_KINDS、isSelfReleaseView、isSubmittableDecision、parseDecisionOption、parseDispatchEvent` | 转出 | 118 | 从 ./m9.js |
| `DispatchNoticeKind、DecisionConfidence、DecisionGateStatus、DecisionGateView、DecisionOptionView、DispatchEvent、DispatchNoticeEvent、DispatchOperationView、DispatchStateEvent、DispatchStateView、ScheduleView、SelfReleaseView、TaskBoardEvent、TaskBoardLogEvent、TaskBoardLogView、TaskBoardStateEvent、TaskBoardStateView、TaskStatus、TaskView、UsageByGroupView` | 转出 | 125 | 从 ./m9.js |
| `TASK_HANDOFF_DOCUMENT_NAMES、CanvasImportArgs、CanvasImportCanceled、CanvasImportFile、CanvasImportResult、CanvasImportSkipped、CanvasExportArgs、CanvasExportCanceled、CanvasExportFailed、CanvasExportFile、CanvasExportResult、TaskDeliveryFileArgs、TaskDeliveryFileResult、TaskHandoffCanceled、TaskHandoffDocumentName、TaskHandoffFileRef、TaskHandoffFolderArgs、TaskHandoffFolderResult、TaskHandoffSessionArgs、TaskHandoffSessionResult、TaskHandoffWriteArgs、TaskHandoffWriteResult` | 转出 | 179 | 从 ./host-bridge.js |
| `TOKEN_HEADER` | 常量 | 211 |  |
| `KNOWLEDGE_SEARCH_MAX、TASK_MCP_PROTOCOL、TASK_CENTER_JOURNAL_FILE、isTaskMcpCommand、isTaskMcpKnowledgeCommand、isTaskMcpGeminiCommand、GEMINI_PROMPT_MAX、taskMcpPipeName、TaskMcpGeminiCommand、TaskMcpKnowledgeCommand` | 转出 | 213 | 从 ./mcp-bridge.js |
| `cleanReportText` | 转出 | 225 | 从 ./report-text.js |
| `renderSessionMarkdown、sessionRunIsEmpty、SessionMarkdownOptions` | 转出 | 226 | 从 ./session-markdown.js |
| `questionAnswers、questionFieldsFrom、QuestionField、QuestionOption` | 转出 | 231 | 从 ./question-fields.js |
| `EMPTY_PORTABLE_UPDATE_STATE、MAX_RELEASE_PACKAGE_BYTES、RELEASE_HISTORY_DIR、RELEASE_MANIFEST_NAME、comparePortableVersions、isNewerBuild、isPortableReleaseChoices、isPortableUpdateState、isSafeUpdatePath、parseBuildInfo、parseReleaseManifest` | 转出 | 237 | 从 ./portable-update.js |
| `BuildInfo、PortableReleaseChoice、PortableUpdateFile、PortableUpdatePhase、PortableUpdateState、ReleaseDelta、ReleaseManifest、ReleasePackage` | 转出 | 250 | 从 ./portable-update.js |
| `SHUTDOWN_MESSAGE_TYPE` | 常量 | 261 |  |
| `ParentShutdownCommand` | 接口 | 263 |  |
| `isShutdownMessage(value)` | 函数 | 267 |  |
| `DaemonStatus` | 类型 | 276 |  |
| `StartMode` | 类型 | 282 | 启动档位：正常装全部插件、只装上次可用那一组、只装安全模式那一组。插件文件始终留在磁盘上，降档只是不装载（同 VS Code 的 --disable-extensions、Obsidian 的受限模式）。 |
| `START_MODES` | 常量 | 285 | 降档顺序就是这里的顺序，最后一档不能再降。 |
| `START_MODE_ENV_KEY` | 常量 | 288 | 壳→基座的档位环境变量：只由窗口壳按自己的降档状态写，基座只读不猜。 |
| `START_MODE_ARG_PREFIX` | 常量 | 291 | 启动参数：以指定档位启动（托盘三项、「回到正常启动」用）。 |
| `StartupStage` | 类型 | 294 | 基座启动失败时停在的阶段；顺序就是实际启动顺序。 |
| `STARTUP_STAGES` | 常量 | 296 |  |
| `StartupFailure` | 接口 | 299 | 启动没到握手就失败时的可展示事实：哪一步、什么错、出错的文件和行。 |
| `STARTUP_STAGE_FILE_NAME` | 常量 | 309 | 基座把当前启动阶段写在这个数据目录文件里；握手成功后清掉。 |
| `isStartupStage(value)` | 函数 | 311 |  |
| `parseStartupFailure(value)` | 函数 | 316 | 读坏了、写错阶段、行号不合法都按「没有失败」处理。 |
| `StartModeSwitch` | 接口 | 336 | 一次降档的事实：从哪档、到哪档、什么时候、连败几次。 |
| `isStartMode(value)` | 函数 | 344 |  |
| `parseStartMode(value)` | 函数 | 349 | 不传或不认识的取值一律按正常档，避免一个写错的变量把应用锁在安全模式里。 |
| `SkippedPlugin` | 接口 | 354 | 一次降档里被跳过装载的插件：编号给逻辑对账，中文名给界面显示。 |
| `Handshake` | 接口 | 359 |  |
| `StoreRecovery` | 接口 | 376 | 开库时从备份恢复的结果：哪份备份顶了上来、什么时候恢复的。 |
| `HostStatus` | 接口 | 381 |  |
| `HANDSHAKE_MESSAGE_TYPE` | 常量 | 402 |  |
| `HandshakeMessage` | 接口 | 404 |  |
| `parseHandshakeMessage(value)` | 函数 | 433 | 握手只走 utilityProcess 的 postMessage，不从 stdout 字符串解析（token 绝不进日志）。 |
| `RuntimeAddressExtras` | 接口 | 489 | 地址文件里的档位信息：壳重拉基座后照地址文件接管，这些字段不认出来，界面就只会看到正常档、空跳过清单，备份恢复横幅也不会出现。老地址文件没有这些字段，认不出来的一项当没带，不半信半疑地留一半。 |
| `parseRuntimeAddressExtras(record)` | 函数 | 497 |  |
| `SlotSource` | 接口 | 513 |  |
| `PLUGIN_LOADED_EVENT` | 常量 | 517 |  |
| `PLUGIN_UNLOADED_EVENT` | 常量 | 518 |  |
| `PLUGIN_HMR_EVENT` | 常量 | 519 |  |
| `SAMPLE_NOTIFY_EVENT` | 常量 | 526 | 示例插件经基座转发给壳的两类假事件；白名单之外一律不接受。 |
| `SAMPLE_MEMBER_ACTIVITY_EVENT` | 常量 | 527 |  |
| `HEALTH_REPORT_EVENT` | 常量 | 528 |  |
| `SAMPLE_PLUGIN_EVENTS` | 常量 | 529 |  |
| `SamplePluginEventName` | 类型 | 530 |  |
| `NOTIFY_TEST_EVENT` | 常量 | 532 |  |
| `MEMBER_ACTIVITY_EVENT` | 常量 | 533 |  |
| `RENDER_RUN_COMMAND_EVENT` | 常量 | 536 | M6 render-run 插件命令与状态快照事件：经 plugin:event 通道转发到插件。 |
| `RENDER_RUN_STATE_EVENT` | 常量 | 537 |  |
| `BUTLER_COMMAND_EVENT` | 常量 | 540 | 主助手命令与状态事件：明文不走这两个事件，只走一次性 HTTP + 内存服务。 |
| `BUTLER_STATE_EVENT` | 常量 | 541 |  |
| `GEMINI_BRIDGE_COMMAND_EVENT` | 常量 | 544 | 任务中心 MCP 的 Gemini 命令与回执状态：外壳经基座转给 gemini-bridge。 |
| `GEMINI_BRIDGE_STATE_EVENT` | 常量 | 545 |  |
| `CANVAS_COMMAND_EVENT` | 常量 | 548 | 画布命令与回执状态：外壳把界面的画布命令经基座转给 canvas 插件，回执按 requestId 认领。 |
| `CANVAS_STATE_EVENT` | 常量 | 549 |  |
| `NOVEL_COMMAND_EVENT` | 常量 | 551 | 写小说：界面经外壳发命令，回执走 novel/state，写作中的流式片段走 novel/event。 |
| `NOVEL_STATE_EVENT` | 常量 | 552 |  |
| `NOVEL_STREAM_EVENT` | 常量 | 553 |  |
| `PROJECTS_COMMAND_EVENT` | 常量 | 555 | 项目工作台：界面经外壳发命令，回执和清单变化都走 projects/state，回执按 requestId 认领。 |
| `PROJECTS_STATE_EVENT` | 常量 | 556 |  |
| `QUICK_MEMO_COMMAND_EVENT` | 常量 | 558 | 随手记：整页和速记小窗经外壳发命令，回执走 quick-memo/state，按 requestId 认领。 |
| `QUICK_MEMO_STATE_EVENT` | 常量 | 559 |  |
| `MY_RESOURCES_COMMAND_EVENT` | 常量 | 561 | 我的资源：整页经外壳发命令，回执和清单变化都走 my-resources/state，回执按 requestId 认领。 |
| `MY_RESOURCES_STATE_EVENT` | 常量 | 562 |  |
| `KNOWLEDGE_COMMAND_EVENT` | 常量 | 565 | 任务中心 MCP 的资料库命令与回执状态：外壳经基座转给 knowledge 插件。 |
| `KNOWLEDGE_STATE_EVENT` | 常量 | 566 |  |
| `MODEL_SERVICES_COMMAND_EVENT` | 常量 | 569 | 模型服务命令与回执状态：外壳把除 setKey 外的命令经基座转给 model-services 插件。 |
| `MODEL_SERVICES_STATE_EVENT` | 常量 | 570 |  |
| `UI_FRAME_COMMAND_EVENT` | 常量 | 573 | 界面框架：提示词模板库的结果、成员总体状态（需输入、阻塞、运行中、就绪）。 |
| `UI_FRAME_COMMAND_OPS` | 常量 | 575 | 界面经外壳发给 ui-frame 的命令：提示词模板的增删改查和用一次，再加要一份总体状态。 |
| `UiFrameCommandOp` | 类型 | 585 |  |
| `isUiFrameCommandOp(value)` | 函数 | 586 |  |
| `UI_FRAME_TEMPLATES_EVENT` | 常量 | 589 |  |
| `UI_FRAME_OVERALL_STATUS_EVENT` | 常量 | 590 |  |
| `PASS_THROUGH_EVENT_NAMES` | 常量 | 593 | 形状由发出的插件定、基座只核类型和来源就原样转的几类事件。 |
| `PassThroughEvent` | 接口 | 609 |  |
| `RenderRunStateEvent` | 接口 | 628 |  |
| `SESSION_CLEANUP_COMMAND_EVENT` | 常量 | 634 |  |
| `SESSION_CLEANUP_STATE_EVENT` | 常量 | 635 |  |
| `PluginEventCommandName` | 类型 | 637 |  |
| `Disposable` | 接口 | 674 | 可释放资源：内核登记后按注册逆序释放。 |
| `ServiceDefinition` | 接口 | 679 | 一个服务的声明：名字唯一，依赖其它服务名。 |
| `PluginManifest` | 接口 | 685 | `plugins/<id>/package.json` 里 `fengApp` 字段的结构。 |
| `PluginPanelSpec` | 接口 | 709 |  |
| `PluginLoadedEvent` | 接口 | 741 |  |
| `PluginUnloadedEvent` | 接口 | 746 |  |
| `PluginHmrEvent` | 接口 | 752 |  |
| `NotifyTestEvent` | 接口 | 759 |  |
| `MemberActivityEvent` | 接口 | 767 |  |
| `SessionCleanupStateEvent` | 接口 | 774 |  |
| `HealthReportEvent` | 接口 | 780 |  |
| `PluginEvent` | 类型 | 787 |  |
| `parsePluginManifest(value)` | 函数 | 825 | 插件清单：没界面的插件不写 client、只有界面的插件不写 server，解析时都当空串；下游按空串过滤掉界面入口、跳过起后端。 |
| `panelDeclarationsOf(manifest)` | 函数 | 893 | 插件清单里的面板换成插槽声明：编号「插件编号-序号」，排在内置面板后面。 |
| `isServiceDefinition(value)` | 函数 | 906 |  |
| `parsePluginEvent(value)` | 函数 | 914 |  |
| `PluginClientEntry` | 接口 | 1037 |  |
| `PluginCatalogEntry` | 接口 | 1043 |  |
| `PluginCommand` | 接口 | 1054 |  |
| `PluginFireEventCommand` | 接口 | 1061 | 测试与后续事件源共用的假事件命令，只放行示例插件的两个事件名。 |
| `AnyPluginCommand` | 类型 | 1069 |  |
| `CommandFailure` | 接口 | 1071 |  |
| `PluginStateMessage` | 接口 | 1086 |  |
| `MAX_PLUGIN_COMMAND_FIELDS` | 常量 | 1095 | 一条 WS 命令最多认这几个字段：多出来的按非法命令丢弃，不让它占着消息体往上送。 |
| `parsePluginCommand(value)` | 函数 | 1097 |  |
| `parsePluginStateMessage(value)` | 函数 | 1174 |  |
| `parsePluginClientList(value)` | 函数 | 1201 |  |
| `PluginControl` | 接口 | 1208 |  |
| `parsePluginControl(value)` | 函数 | 1213 |  |
| `PluginResourceKind` | 类型 | 1226 | 内核代管的资源种类。 |
| `PluginResourceCounts` | 接口 | 1229 |  |
| `PluginEventTarget` | 接口 | 1240 |  |
| `JobWriteStream` | 接口 | 1245 |  |
| `JobReadStream` | 接口 | 1251 |  |
| `JobProcessHandle` | 接口 | 1257 |  |
| `EXEC_OUTPUT_LIMIT_BYTES` | 常量 | 1268 | 单次 exec.run 的默认输出上限；超出即截断并在文本末尾标明。 |
| `EXEC_TRUNCATED_MARKER` | 常量 | 1269 |  |
| `ExecRunOptions` | 接口 | 1271 |  |
| `ExecRunResult` | 接口 | 1278 |  |
| `PluginResources` | 接口 | 1287 | 内核下发给插件的资源入口：从这里拿的资源一律由内核逆序收回。 |
| `AppError` | 类 | 1323 | 全流程只抛这一种错误：带 code 与一句人话文案，界面只显示码和文案。 |
| `*` | 转出 | 1334 | 从 ./acp.js |
| `*` | 转出 | 1335 | 从 ./approvals.js |
| `*` | 转出 | 1336 | 从 ./butler-secrets.js |
| `*` | 转出 | 1337 | 从 ./settings.js |
| `*` | 转出 | 1338 | 从 ./thinking-level.js |
| `*` | 转出 | 1339 | 从 ./quick-memo.js |
| `*` | 转出 | 1340 | 从 ./slots.js |
| `*` | 转出 | 1341 | 从 ./bridge.js |
| `*` | 转出 | 1342 | 从 ./csp.js |
| `*` | 转出 | 1343 | 从 ./hmr.js |
| `*` | 转出 | 1344 | 从 ./plugin-host.js |
| `*` | 转出 | 1345 | 从 ./memory.js |
| `*` | 转出 | 1346 | 从 ./worktrees.js |
| `*` | 转出 | 1347 | 从 ./schedules.js |
| `*` | 转出 | 1348 | 从 ./schedule-plugin.js |
| `*` | 转出 | 1349 | 从 ./dispatch-rules.js |
| `*` | 转出 | 1350 | 从 ./member-registry.js |
| `*` | 转出 | 1351 | 从 ./task-center.js |
| `*` | 转出 | 1352 | 从 ./member-feng.js |
| `*` | 转出 | 1353 | 从 ./member-marvis.js |
| `*` | 转出 | 1354 | 从 ./host-bridge.js |
| `*` | 转出 | 1355 | 从 ./feng-prompt.js |
| `*` | 转出 | 1356 | 从 ./dispatch-quota.js |
| `*` | 转出 | 1357 | 从 ./dispatch-session.js |
| `*` | 转出 | 1358 | 从 ./portable.js |
| `*` | 转出 | 1359 | 从 ./local-address.js |
| `*` | 转出 | 1360 | 从 ./task-delivery.js |
| `MAX_NEW_FILE_BYTES、MAX_TOTAL_DIFF_CHARS、buildArtifacts、diffText、safeRelativePath` | 转出 | 1362 | 从 ./task-delivery.js |
| `*` | 转出 | 1369 | 从 ./user-extensions.js |
| `*` | 转出 | 1370 | 从 ./user-mcp.js |
| `TASK_MCP_PUSH_DISPATCH_NOTICE、parseTaskMcpDispatchNoticePayload、TaskMcpDispatchNoticePayload` | 转出 | 1371 | 从 ./task-mcp-pipe.js |
| `*` | 转出 | 1376 | 从 ./task-mcp-pipe.js |
| `*` | 转出 | 1377 | 从 ./session-scope.js |
| `*` | 转出 | 1378 | 从 ./session-model.js |
| `*` | 转出 | 1379 | 从 ./chat-mode.js |
| `DISPATCH_NOTICE_KINDS、isSelfReleaseView、isSubmittableDecision、parseDecisionOption、parseDispatchEvent、SCHEDULE_COMMAND_OPS` | 转出 | 118 | 从 ./m9.js |
| `DispatchNoticeKind、DecisionConfidence、DecisionGateStatus、DecisionGateView、DecisionOptionView、DispatchEvent、DispatchNoticeEvent、DispatchOperationView、DispatchStateEvent、DispatchStateView、ScheduleCommandOp、ScheduleView、SelfReleaseView、TaskBoardEvent、TaskBoardLogEvent、TaskBoardLogView、TaskBoardStateEvent、TaskBoardStateView、TaskStatus、TaskView、UsageByGroupView` | 转出 | 126 | 从 ./m9.js |
| `TASK_HANDOFF_DOCUMENT_NAMES、CanvasImportArgs、CanvasImportCanceled、CanvasImportFile、CanvasImportResult、CanvasImportSkipped、CanvasExportArgs、CanvasExportCanceled、CanvasExportFailed、CanvasExportFile、CanvasExportResult、TaskDeliveryFileArgs、TaskDeliveryFileResult、TaskHandoffCanceled、TaskHandoffDocumentName、TaskHandoffFileRef、TaskHandoffFolderArgs、TaskHandoffFolderResult、TaskHandoffSessionArgs、TaskHandoffSessionResult、TaskHandoffWriteArgs、TaskHandoffWriteResult` | 转出 | 181 | 从 ./host-bridge.js |
| `TOKEN_HEADER` | 常量 | 213 |  |
| `KNOWLEDGE_SEARCH_MAX、TASK_MCP_PROTOCOL、TASK_CENTER_JOURNAL_FILE、isTaskMcpCommand、isTaskMcpKnowledgeCommand、isTaskMcpGeminiCommand、GEMINI_PROMPT_MAX、taskMcpPipeName、TaskMcpGeminiCommand、TaskMcpKnowledgeCommand` | 转出 | 215 | 从 ./mcp-bridge.js |
| `cleanReportText` | 转出 | 227 | 从 ./report-text.js |
| `renderSessionMarkdown、sessionRunIsEmpty、SessionMarkdownOptions` | 转出 | 228 | 从 ./session-markdown.js |
| `questionAnswers、questionFieldsFrom、QuestionField、QuestionOption` | 转出 | 233 | 从 ./question-fields.js |
| `EMPTY_PORTABLE_UPDATE_STATE、MAX_RELEASE_PACKAGE_BYTES、RELEASE_HISTORY_DIR、RELEASE_MANIFEST_NAME、comparePortableVersions、isNewerBuild、isPortableReleaseChoices、isPortableUpdateState、isSafeUpdatePath、parseBuildInfo、parseReleaseManifest` | 转出 | 239 | 从 ./portable-update.js |
| `BuildInfo、PortableReleaseChoice、PortableUpdateFile、PortableUpdatePhase、PortableUpdateState、ReleaseDelta、ReleaseManifest、ReleasePackage` | 转出 | 252 | 从 ./portable-update.js |
| `SHUTDOWN_MESSAGE_TYPE` | 常量 | 263 |  |
| `ParentShutdownCommand` | 接口 | 265 |  |
| `isShutdownMessage(value)` | 函数 | 269 |  |
| `DaemonStatus` | 类型 | 278 |  |
| `StartMode` | 类型 | 284 | 启动档位：正常装全部插件、只装上次可用那一组、只装安全模式那一组。插件文件始终留在磁盘上，降档只是不装载（同 VS Code 的 --disable-extensions、Obsidian 的受限模式）。 |
| `START_MODES` | 常量 | 287 | 降档顺序就是这里的顺序，最后一档不能再降。 |
| `START_MODE_ENV_KEY` | 常量 | 290 | 壳→基座的档位环境变量：只由窗口壳按自己的降档状态写，基座只读不猜。 |
| `START_MODE_ARG_PREFIX` | 常量 | 293 | 启动参数：以指定档位启动（托盘三项、「回到正常启动」用）。 |
| `StartupStage` | 类型 | 296 | 基座启动失败时停在的阶段；顺序就是实际启动顺序。 |
| `STARTUP_STAGES` | 常量 | 298 |  |
| `StartupFailure` | 接口 | 301 | 启动没到握手就失败时的可展示事实：哪一步、什么错、出错的文件和行。 |
| `STARTUP_STAGE_FILE_NAME` | 常量 | 311 | 基座把当前启动阶段写在这个数据目录文件里；握手成功后清掉。 |
| `isStartupStage(value)` | 函数 | 313 |  |
| `parseStartupFailure(value)` | 函数 | 318 | 读坏了、写错阶段、行号不合法都按「没有失败」处理。 |
| `StartModeSwitch` | 接口 | 338 | 一次降档的事实：从哪档、到哪档、什么时候、连败几次。 |
| `isStartMode(value)` | 函数 | 346 |  |
| `parseStartMode(value)` | 函数 | 351 | 不传或不认识的取值一律按正常档，避免一个写错的变量把应用锁在安全模式里。 |
| `SkippedPlugin` | 接口 | 356 | 一次降档里被跳过装载的插件：编号给逻辑对账，中文名给界面显示。 |
| `Handshake` | 接口 | 361 |  |
| `StoreRecovery` | 接口 | 378 | 开库时从备份恢复的结果：哪份备份顶了上来、什么时候恢复的。 |
| `HostStatus` | 接口 | 383 |  |
| `HANDSHAKE_MESSAGE_TYPE` | 常量 | 404 |  |
| `HandshakeMessage` | 接口 | 406 |  |
| `parseHandshakeMessage(value)` | 函数 | 435 | 握手只走 utilityProcess 的 postMessage，不从 stdout 字符串解析（token 绝不进日志）。 |
| `RuntimeAddressExtras` | 接口 | 491 | 地址文件里的档位信息：壳重拉基座后照地址文件接管，这些字段不认出来，界面就只会看到正常档、空跳过清单，备份恢复横幅也不会出现。老地址文件没有这些字段，认不出来的一项当没带，不半信半疑地留一半。 |
| `parseRuntimeAddressExtras(record)` | 函数 | 499 |  |
| `SlotSource` | 接口 | 515 |  |
| `PLUGIN_LOADED_EVENT` | 常量 | 519 |  |
| `PLUGIN_UNLOADED_EVENT` | 常量 | 520 |  |
| `PLUGIN_HMR_EVENT` | 常量 | 521 |  |
| `SAMPLE_NOTIFY_EVENT` | 常量 | 528 | 示例插件经基座转发给壳的两类假事件；白名单之外一律不接受。 |
| `SAMPLE_MEMBER_ACTIVITY_EVENT` | 常量 | 529 |  |
| `HEALTH_REPORT_EVENT` | 常量 | 530 |  |
| `SAMPLE_PLUGIN_EVENTS` | 常量 | 531 |  |
| `SamplePluginEventName` | 类型 | 532 |  |
| `NOTIFY_TEST_EVENT` | 常量 | 534 |  |
| `MEMBER_ACTIVITY_EVENT` | 常量 | 535 |  |
| `RENDER_RUN_COMMAND_EVENT` | 常量 | 538 | M6 render-run 插件命令与状态快照事件：经 plugin:event 通道转发到插件。 |
| `RENDER_RUN_STATE_EVENT` | 常量 | 539 |  |
| `BUTLER_COMMAND_EVENT` | 常量 | 542 | 管家命令与状态事件：明文不走这两个事件，只走一次性 HTTP + 内存服务。 |
| `BUTLER_STATE_EVENT` | 常量 | 543 |  |
| `GEMINI_BRIDGE_COMMAND_EVENT` | 常量 | 546 | 任务中心 MCP 的 Gemini 命令与回执状态：外壳经基座转给 gemini-bridge。 |
| `GEMINI_BRIDGE_STATE_EVENT` | 常量 | 547 |  |
| `CANVAS_COMMAND_EVENT` | 常量 | 550 | 画布命令与回执状态：外壳把界面的画布命令经基座转给 canvas 插件，回执按 requestId 认领。 |
| `CANVAS_STATE_EVENT` | 常量 | 551 |  |
| `NOVEL_COMMAND_EVENT` | 常量 | 553 | 写小说：界面经外壳发命令，回执走 novel/state，写作中的流式片段走 novel/event。 |
| `NOVEL_STATE_EVENT` | 常量 | 554 |  |
| `NOVEL_STREAM_EVENT` | 常量 | 555 |  |
| `PROJECTS_COMMAND_EVENT` | 常量 | 557 | 项目工作台：界面经外壳发命令，回执和清单变化都走 projects/state，回执按 requestId 认领。 |
| `PROJECTS_STATE_EVENT` | 常量 | 558 |  |
| `QUICK_MEMO_COMMAND_EVENT` | 常量 | 560 | 随手记：整页和速记小窗经外壳发命令，回执走 quick-memo/state，按 requestId 认领。 |
| `QUICK_MEMO_STATE_EVENT` | 常量 | 561 |  |
| `MY_RESOURCES_COMMAND_EVENT` | 常量 | 563 | 我的资源：整页经外壳发命令，回执和清单变化都走 my-resources/state，回执按 requestId 认领。 |
| `MY_RESOURCES_STATE_EVENT` | 常量 | 564 |  |
| `KNOWLEDGE_COMMAND_EVENT` | 常量 | 567 | 任务中心 MCP 的资料库命令与回执状态：外壳经基座转给 knowledge 插件。 |
| `KNOWLEDGE_STATE_EVENT` | 常量 | 568 |  |
| `MODEL_SERVICES_COMMAND_EVENT` | 常量 | 571 | 模型服务命令与回执状态：外壳把除 setKey 外的命令经基座转给 model-services 插件。 |
| `MODEL_SERVICES_STATE_EVENT` | 常量 | 572 |  |
| `UI_FRAME_COMMAND_EVENT` | 常量 | 575 | 界面框架：提示词模板库的结果、成员总体状态（需输入、阻塞、运行中、就绪）。 |
| `UI_FRAME_COMMAND_OPS` | 常量 | 577 | 界面经外壳发给 ui-frame 的命令：提示词模板的增删改查和用一次，再加要一份总体状态。 |
| `UiFrameCommandOp` | 类型 | 587 |  |
| `isUiFrameCommandOp(value)` | 函数 | 588 |  |
| `UI_FRAME_TEMPLATES_EVENT` | 常量 | 591 |  |
| `UI_FRAME_OVERALL_STATUS_EVENT` | 常量 | 592 |  |
| `PASS_THROUGH_EVENT_NAMES` | 常量 | 595 | 形状由发出的插件定、基座只核类型和来源就原样转的几类事件。 |
| `PassThroughEvent` | 接口 | 611 |  |
| `RenderRunStateEvent` | 接口 | 630 |  |
| `SESSION_CLEANUP_COMMAND_EVENT` | 常量 | 636 |  |
| `SESSION_CLEANUP_STATE_EVENT` | 常量 | 637 |  |
| `PluginEventCommandName` | 类型 | 639 |  |
| `Disposable` | 接口 | 676 | 可释放资源：内核登记后按注册逆序释放。 |
| `ServiceDefinition` | 接口 | 681 | 一个服务的声明：名字唯一，依赖其它服务名。 |
| `PluginManifest` | 接口 | 687 | `plugins/<id>/package.json` 里 `fengApp` 字段的结构。 |
| `PluginPanelSpec` | 接口 | 711 |  |
| `PluginLoadedEvent` | 接口 | 743 |  |
| `PluginUnloadedEvent` | 接口 | 748 |  |
| `PluginHmrEvent` | 接口 | 754 |  |
| `NotifyTestEvent` | 接口 | 761 |  |
| `MemberActivityEvent` | 接口 | 769 |  |
| `SessionCleanupStateEvent` | 接口 | 776 |  |
| `HealthReportEvent` | 接口 | 782 |  |
| `PluginEvent` | 类型 | 789 |  |
| `parsePluginManifest(value)` | 函数 | 827 | 插件清单：没界面的插件不写 client、只有界面的插件不写 server，解析时都当空串；下游按空串过滤掉界面入口、跳过起后端。 |
| `panelDeclarationsOf(manifest)` | 函数 | 895 | 插件清单里的面板换成插槽声明：编号「插件编号-序号」，排在内置面板后面。 |
| `isServiceDefinition(value)` | 函数 | 908 |  |
| `parsePluginEvent(value)` | 函数 | 916 |  |
| `PluginClientEntry` | 接口 | 1039 |  |
| `PluginCatalogEntry` | 接口 | 1045 |  |
| `PluginCommand` | 接口 | 1056 |  |
| `PluginFireEventCommand` | 接口 | 1063 | 测试与后续事件源共用的假事件命令，只放行示例插件的两个事件名。 |
| `AnyPluginCommand` | 类型 | 1071 |  |
| `CommandFailure` | 接口 | 1073 |  |
| `PluginStateMessage` | 接口 | 1088 |  |
| `MAX_PLUGIN_COMMAND_FIELDS` | 常量 | 1097 | 一条 WS 命令最多认这几个字段：多出来的按非法命令丢弃，不让它占着消息体往上送。 |
| `parsePluginCommand(value)` | 函数 | 1099 |  |
| `parsePluginStateMessage(value)` | 函数 | 1176 |  |
| `parsePluginClientList(value)` | 函数 | 1203 |  |
| `PluginControl` | 接口 | 1210 |  |
| `parsePluginControl(value)` | 函数 | 1215 |  |
| `PluginResourceKind` | 类型 | 1228 | 内核代管的资源种类。 |
| `PluginResourceCounts` | 接口 | 1231 |  |
| `PluginEventTarget` | 接口 | 1242 |  |
| `JobWriteStream` | 接口 | 1247 |  |
| `JobReadStream` | 接口 | 1253 |  |
| `JobProcessHandle` | 接口 | 1259 |  |
| `EXEC_OUTPUT_LIMIT_BYTES` | 常量 | 1270 | 单次 exec.run 的默认输出上限；超出即截断并在文本末尾标明。 |
| `EXEC_TRUNCATED_MARKER` | 常量 | 1271 |  |
| `ExecRunOptions` | 接口 | 1273 |  |
| `ExecRunResult` | 接口 | 1280 |  |
| `PluginResources` | 接口 | 1289 | 内核下发给插件的资源入口：从这里拿的资源一律由内核逆序收回。 |
| `AppError` | 类 | 1325 | 全流程只抛这一种错误：带 code 与一句人话文案，界面只显示码和文案。 |
| `*` | 转出 | 1336 | 从 ./acp.js |
| `*` | 转出 | 1337 | 从 ./approvals.js |
| `*` | 转出 | 1338 | 从 ./butler-secrets.js |
| `*` | 转出 | 1339 | 从 ./settings.js |
| `*` | 转出 | 1340 | 从 ./thinking-level.js |
| `*` | 转出 | 1341 | 从 ./quick-memo.js |
| `*` | 转出 | 1342 | 从 ./slots.js |
| `*` | 转出 | 1343 | 从 ./bridge.js |
| `*` | 转出 | 1344 | 从 ./csp.js |
| `*` | 转出 | 1345 | 从 ./hmr.js |
| `*` | 转出 | 1346 | 从 ./plugin-host.js |
| `*` | 转出 | 1347 | 从 ./memory.js |
| `*` | 转出 | 1348 | 从 ./worktrees.js |
| `*` | 转出 | 1349 | 从 ./schedules.js |
| `*` | 转出 | 1350 | 从 ./schedule-plugin.js |
| `*` | 转出 | 1351 | 从 ./dispatch-rules.js |
| `*` | 转出 | 1352 | 从 ./member-registry.js |
| `*` | 转出 | 1353 | 从 ./task-center.js |
| `*` | 转出 | 1354 | 从 ./member-feng.js |
| `*` | 转出 | 1355 | 从 ./member-marvis.js |
| `*` | 转出 | 1356 | 从 ./host-bridge.js |
| `*` | 转出 | 1357 | 从 ./feng-prompt.js |
| `*` | 转出 | 1358 | 从 ./dispatch-quota.js |
| `*` | 转出 | 1359 | 从 ./dispatch-session.js |
| `*` | 转出 | 1360 | 从 ./portable.js |
| `*` | 转出 | 1361 | 从 ./local-address.js |
| `*` | 转出 | 1362 | 从 ./task-delivery.js |
| `MAX_NEW_FILE_BYTES、MAX_TOTAL_DIFF_CHARS、buildArtifacts、diffText、safeRelativePath` | 转出 | 1364 | 从 ./task-delivery.js |
| `*` | 转出 | 1371 | 从 ./user-extensions.js |
| `*` | 转出 | 1372 | 从 ./user-mcp.js |
| `TASK_MCP_PUSH_DISPATCH_NOTICE、parseTaskMcpDispatchNoticePayload、TaskMcpDispatchNoticePayload` | 转出 | 1373 | 从 ./task-mcp-pipe.js |
| `*` | 转出 | 1378 | 从 ./task-mcp-pipe.js |
| `*` | 转出 | 5 | 从 ./data-repo.js |
| `findRepeatedConclusions、RepeatedConclusion、RepeatedConclusionOptions` | 转出 | 6 | 从 ./repeated-conclusions.js |
| `BaseRuntimeAddress` | 转出 | 11 | 从 ./base-runtime.js |
| `ACP_DRIVER_PLUGIN_ID、BASE_PLUGIN_EVENT_OWNERS、PLUGIN_COMMAND_ROUTES、PLUGIN_EVENT_OWNERS、PLUGIN_TARGET_FIELD、isBasePluginEvent、isPluginCommandForTarget、pluginCommandRoute、pluginEventOwner、withPluginSource` | 转出 | 21 | 从 ./plugin-event-owners.js |
| `AVATAR_UPLOAD_CHANNEL、AVATAR_GET_CHANNEL、parseGroupsSessionDeletedEvent、parseGroupsTimelineEvent` | 转出 | 84 | 从 ./groups.js |
| `AvatarUpdatedEvent、AvatarUploadRequest、AvatarView、GroupsPreviewEvent、GroupsSessionDeletedEvent、GroupsStateEvent、GroupsTimelineEvent` | 转出 | 90 | 从 ./groups.js |
| `DISPATCH_NOTICE_KINDS、isSelfReleaseView、isSubmittableDecision、parseDecisionOption、parseDispatchEvent` | 转出 | 119 | 从 ./m9.js |
| `DispatchNoticeKind、DecisionConfidence、DecisionGateStatus、DecisionGateView、DecisionOptionView、DispatchEvent、DispatchNoticeEvent、DispatchOperationView、DispatchStateEvent、DispatchStateView、ScheduleView、SelfReleaseView、TaskBoardEvent、TaskBoardLogEvent、TaskBoardLogView、TaskBoardStateEvent、TaskBoardStateView、TaskStatus、TaskView、UsageByGroupView` | 转出 | 126 | 从 ./m9.js |
| `TASK_HANDOFF_DOCUMENT_NAMES、CanvasImportArgs、CanvasImportCanceled、CanvasImportFile、CanvasImportResult、CanvasImportSkipped、CanvasExportArgs、CanvasExportCanceled、CanvasExportFailed、CanvasExportFile、CanvasExportResult、TaskDeliveryFileArgs、TaskDeliveryFileResult、TaskHandoffCanceled、TaskHandoffDocumentName、TaskHandoffFileRef、TaskHandoffFolderArgs、TaskHandoffFolderResult、TaskHandoffSessionArgs、TaskHandoffSessionResult、TaskHandoffWriteArgs、TaskHandoffWriteResult` | 转出 | 180 | 从 ./host-bridge.js |
| `TOKEN_HEADER` | 常量 | 212 |  |
| `KNOWLEDGE_SEARCH_MAX、TASK_MCP_PROTOCOL、TASK_CENTER_JOURNAL_FILE、isTaskMcpCommand、isTaskMcpKnowledgeCommand、isTaskMcpGeminiCommand、GEMINI_PROMPT_MAX、taskMcpPipeName、TaskMcpGeminiCommand、TaskMcpKnowledgeCommand` | 转出 | 214 | 从 ./mcp-bridge.js |
| `cleanReportText` | 转出 | 226 | 从 ./report-text.js |
| `renderSessionMarkdown、sessionRunIsEmpty、SessionMarkdownOptions` | 转出 | 227 | 从 ./session-markdown.js |
| `questionAnswers、questionFieldsFrom、QuestionField、QuestionOption` | 转出 | 232 | 从 ./question-fields.js |
| `EMPTY_PORTABLE_UPDATE_STATE、MAX_RELEASE_PACKAGE_BYTES、RELEASE_HISTORY_DIR、RELEASE_MANIFEST_NAME、comparePortableVersions、isNewerBuild、isPortableReleaseChoices、isPortableUpdateState、isSafeUpdatePath、parseBuildInfo、parseReleaseManifest` | 转出 | 238 | 从 ./portable-update.js |
| `BuildInfo、PortableReleaseChoice、PortableUpdateFile、PortableUpdatePhase、PortableUpdateState、ReleaseDelta、ReleaseManifest、ReleasePackage` | 转出 | 251 | 从 ./portable-update.js |
| `SHUTDOWN_MESSAGE_TYPE` | 常量 | 262 |  |
| `ParentShutdownCommand` | 接口 | 264 |  |
| `isShutdownMessage(value)` | 函数 | 268 |  |
| `DaemonStatus` | 类型 | 277 |  |
| `StartMode` | 类型 | 283 | 启动档位：正常装全部插件、只装上次可用那一组、只装安全模式那一组。插件文件始终留在磁盘上，降档只是不装载（同 VS Code 的 --disable-extensions、Obsidian 的受限模式）。 |
| `START_MODES` | 常量 | 286 | 降档顺序就是这里的顺序，最后一档不能再降。 |
| `START_MODE_ENV_KEY` | 常量 | 289 | 壳→基座的档位环境变量：只由窗口壳按自己的降档状态写，基座只读不猜。 |
| `START_MODE_ARG_PREFIX` | 常量 | 292 | 启动参数：以指定档位启动（托盘三项、「回到正常启动」用）。 |
| `StartupStage` | 类型 | 295 | 基座启动失败时停在的阶段；顺序就是实际启动顺序。 |
| `STARTUP_STAGES` | 常量 | 297 |  |
| `StartupFailure` | 接口 | 300 | 启动没到握手就失败时的可展示事实：哪一步、什么错、出错的文件和行。 |
| `STARTUP_STAGE_FILE_NAME` | 常量 | 310 | 基座把当前启动阶段写在这个数据目录文件里；握手成功后清掉。 |
| `isStartupStage(value)` | 函数 | 312 |  |
| `parseStartupFailure(value)` | 函数 | 317 | 读坏了、写错阶段、行号不合法都按「没有失败」处理。 |
| `StartModeSwitch` | 接口 | 337 | 一次降档的事实：从哪档、到哪档、什么时候、连败几次。 |
| `isStartMode(value)` | 函数 | 345 |  |
| `parseStartMode(value)` | 函数 | 350 | 不传或不认识的取值一律按正常档，避免一个写错的变量把应用锁在安全模式里。 |
| `SkippedPlugin` | 接口 | 355 | 一次降档里被跳过装载的插件：编号给逻辑对账，中文名给界面显示。 |
| `Handshake` | 接口 | 360 |  |
| `StoreRecovery` | 接口 | 377 | 开库时从备份恢复的结果：哪份备份顶了上来、什么时候恢复的。 |
| `HostStatus` | 接口 | 382 |  |
| `HANDSHAKE_MESSAGE_TYPE` | 常量 | 403 |  |
| `HandshakeMessage` | 接口 | 405 |  |
| `parseHandshakeMessage(value)` | 函数 | 434 | 握手只走 utilityProcess 的 postMessage，不从 stdout 字符串解析（token 绝不进日志）。 |
| `RuntimeAddressExtras` | 接口 | 490 | 地址文件里的档位信息：壳重拉基座后照地址文件接管，这些字段不认出来，界面就只会看到正常档、空跳过清单，备份恢复横幅也不会出现。老地址文件没有这些字段，认不出来的一项当没带，不半信半疑地留一半。 |
| `parseRuntimeAddressExtras(record)` | 函数 | 498 |  |
| `SlotSource` | 接口 | 514 |  |
| `PLUGIN_LOADED_EVENT` | 常量 | 518 |  |
| `PLUGIN_UNLOADED_EVENT` | 常量 | 519 |  |
| `PLUGIN_HMR_EVENT` | 常量 | 520 |  |
| `SAMPLE_NOTIFY_EVENT` | 常量 | 527 | 示例插件经基座转发给壳的两类假事件；白名单之外一律不接受。 |
| `SAMPLE_MEMBER_ACTIVITY_EVENT` | 常量 | 528 |  |
| `HEALTH_REPORT_EVENT` | 常量 | 529 |  |
| `SAMPLE_PLUGIN_EVENTS` | 常量 | 530 |  |
| `SamplePluginEventName` | 类型 | 531 |  |
| `NOTIFY_TEST_EVENT` | 常量 | 533 |  |
| `MEMBER_ACTIVITY_EVENT` | 常量 | 534 |  |
| `RENDER_RUN_COMMAND_EVENT` | 常量 | 537 | M6 render-run 插件命令与状态快照事件：经 plugin:event 通道转发到插件。 |
| `RENDER_RUN_STATE_EVENT` | 常量 | 538 |  |
| `BUTLER_COMMAND_EVENT` | 常量 | 541 | 管家命令与状态事件：明文不走这两个事件，只走一次性 HTTP + 内存服务。 |
| `BUTLER_STATE_EVENT` | 常量 | 542 |  |
| `GEMINI_BRIDGE_COMMAND_EVENT` | 常量 | 545 | 任务中心 MCP 的 Gemini 命令与回执状态：外壳经基座转给 gemini-bridge。 |
| `GEMINI_BRIDGE_STATE_EVENT` | 常量 | 546 |  |
| `CANVAS_COMMAND_EVENT` | 常量 | 549 | 画布命令与回执状态：外壳把界面的画布命令经基座转给 canvas 插件，回执按 requestId 认领。 |
| `CANVAS_STATE_EVENT` | 常量 | 550 |  |
| `NOVEL_COMMAND_EVENT` | 常量 | 552 | 写小说：界面经外壳发命令，回执走 novel/state，写作中的流式片段走 novel/event。 |
| `NOVEL_STATE_EVENT` | 常量 | 553 |  |
| `NOVEL_STREAM_EVENT` | 常量 | 554 |  |
| `PROJECTS_COMMAND_EVENT` | 常量 | 556 | 项目工作台：界面经外壳发命令，回执和清单变化都走 projects/state，回执按 requestId 认领。 |
| `PROJECTS_STATE_EVENT` | 常量 | 557 |  |
| `QUICK_MEMO_COMMAND_EVENT` | 常量 | 559 | 随手记：整页和速记小窗经外壳发命令，回执走 quick-memo/state，按 requestId 认领。 |
| `QUICK_MEMO_STATE_EVENT` | 常量 | 560 |  |
| `MY_RESOURCES_COMMAND_EVENT` | 常量 | 562 | 我的资源：整页经外壳发命令，回执和清单变化都走 my-resources/state，回执按 requestId 认领。 |
| `MY_RESOURCES_STATE_EVENT` | 常量 | 563 |  |
| `KNOWLEDGE_COMMAND_EVENT` | 常量 | 566 | 任务中心 MCP 的资料库命令与回执状态：外壳经基座转给 knowledge 插件。 |
| `KNOWLEDGE_STATE_EVENT` | 常量 | 567 |  |
| `MODEL_SERVICES_COMMAND_EVENT` | 常量 | 570 | 模型服务命令与回执状态：外壳把除 setKey 外的命令经基座转给 model-services 插件。 |
| `MODEL_SERVICES_STATE_EVENT` | 常量 | 571 |  |
| `UI_FRAME_COMMAND_EVENT` | 常量 | 574 | 界面框架：提示词模板库的结果、成员总体状态（需输入、阻塞、运行中、就绪）。 |
| `UI_FRAME_COMMAND_OPS` | 常量 | 576 | 界面经外壳发给 ui-frame 的命令：提示词模板的增删改查和用一次，再加要一份总体状态。 |
| `UiFrameCommandOp` | 类型 | 586 |  |
| `isUiFrameCommandOp(value)` | 函数 | 587 |  |
| `UI_FRAME_TEMPLATES_EVENT` | 常量 | 590 |  |
| `UI_FRAME_OVERALL_STATUS_EVENT` | 常量 | 591 |  |
| `PASS_THROUGH_EVENT_NAMES` | 常量 | 594 | 形状由发出的插件定、基座只核类型和来源就原样转的几类事件。 |
| `PassThroughEvent` | 接口 | 610 |  |
| `RenderRunStateEvent` | 接口 | 629 |  |
| `SESSION_CLEANUP_COMMAND_EVENT` | 常量 | 635 |  |
| `SESSION_CLEANUP_STATE_EVENT` | 常量 | 636 |  |
| `PluginEventCommandName` | 类型 | 638 |  |
| `Disposable` | 接口 | 675 | 可释放资源：内核登记后按注册逆序释放。 |
| `ServiceDefinition` | 接口 | 680 | 一个服务的声明：名字唯一，依赖其它服务名。 |
| `PluginManifest` | 接口 | 686 | `plugins/<id>/package.json` 里 `fengApp` 字段的结构。 |
| `PluginPanelSpec` | 接口 | 710 |  |
| `PluginLoadedEvent` | 接口 | 742 |  |
| `PluginUnloadedEvent` | 接口 | 747 |  |
| `PluginHmrEvent` | 接口 | 753 |  |
| `NotifyTestEvent` | 接口 | 760 |  |
| `MemberActivityEvent` | 接口 | 768 |  |
| `SessionCleanupStateEvent` | 接口 | 775 |  |
| `HealthReportEvent` | 接口 | 781 |  |
| `PluginEvent` | 类型 | 788 |  |
| `parsePluginManifest(value)` | 函数 | 826 | 插件清单：没界面的插件不写 client、只有界面的插件不写 server，解析时都当空串；下游按空串过滤掉界面入口、跳过起后端。 |
| `panelDeclarationsOf(manifest)` | 函数 | 894 | 插件清单里的面板换成插槽声明：编号「插件编号-序号」，排在内置面板后面。 |
| `isServiceDefinition(value)` | 函数 | 907 |  |
| `parsePluginEvent(value)` | 函数 | 915 |  |
| `PluginClientEntry` | 接口 | 1038 |  |
| `PluginCatalogEntry` | 接口 | 1044 |  |
| `PluginCommand` | 接口 | 1055 |  |
| `PluginFireEventCommand` | 接口 | 1062 | 测试与后续事件源共用的假事件命令，只放行示例插件的两个事件名。 |
| `AnyPluginCommand` | 类型 | 1070 |  |
| `CommandFailure` | 接口 | 1072 |  |
| `PluginStateMessage` | 接口 | 1087 |  |
| `MAX_PLUGIN_COMMAND_FIELDS` | 常量 | 1096 | 一条 WS 命令最多认这几个字段：多出来的按非法命令丢弃，不让它占着消息体往上送。 |
| `parsePluginCommand(value)` | 函数 | 1098 |  |
| `parsePluginStateMessage(value)` | 函数 | 1175 |  |
| `parsePluginClientList(value)` | 函数 | 1202 |  |
| `PluginControl` | 接口 | 1209 |  |
| `parsePluginControl(value)` | 函数 | 1214 |  |
| `PluginResourceKind` | 类型 | 1227 | 内核代管的资源种类。 |
| `PluginResourceCounts` | 接口 | 1230 |  |
| `PluginEventTarget` | 接口 | 1241 |  |
| `JobWriteStream` | 接口 | 1246 |  |
| `JobReadStream` | 接口 | 1252 |  |
| `JobProcessHandle` | 接口 | 1258 |  |
| `EXEC_OUTPUT_LIMIT_BYTES` | 常量 | 1269 | 单次 exec.run 的默认输出上限；超出即截断并在文本末尾标明。 |
| `EXEC_TRUNCATED_MARKER` | 常量 | 1270 |  |
| `ExecRunOptions` | 接口 | 1272 |  |
| `ExecRunResult` | 接口 | 1279 |  |
| `PluginResources` | 接口 | 1288 | 内核下发给插件的资源入口：从这里拿的资源一律由内核逆序收回。 |
| `AppError` | 类 | 1324 | 全流程只抛这一种错误：带 code 与一句人话文案，界面只显示码和文案。 |
| `*` | 转出 | 1335 | 从 ./acp.js |
| `*` | 转出 | 1336 | 从 ./approvals.js |
| `*` | 转出 | 1337 | 从 ./butler-secrets.js |
| `*` | 转出 | 1338 | 从 ./settings.js |
| `*` | 转出 | 1339 | 从 ./thinking-level.js |
| `*` | 转出 | 1340 | 从 ./quick-memo.js |
| `*` | 转出 | 1341 | 从 ./slots.js |
| `*` | 转出 | 1342 | 从 ./bridge.js |
| `*` | 转出 | 1343 | 从 ./csp.js |
| `*` | 转出 | 1344 | 从 ./hmr.js |
| `*` | 转出 | 1345 | 从 ./plugin-host.js |
| `*` | 转出 | 1346 | 从 ./memory.js |
| `*` | 转出 | 1347 | 从 ./worktrees.js |
| `*` | 转出 | 1348 | 从 ./schedules.js |
| `*` | 转出 | 1349 | 从 ./schedule-plugin.js |
| `*` | 转出 | 1350 | 从 ./dispatch-rules.js |
| `*` | 转出 | 1351 | 从 ./member-registry.js |
| `*` | 转出 | 1352 | 从 ./task-center.js |
| `*` | 转出 | 1353 | 从 ./member-feng.js |
| `*` | 转出 | 1354 | 从 ./member-marvis.js |
| `*` | 转出 | 1355 | 从 ./host-bridge.js |
| `*` | 转出 | 1356 | 从 ./feng-prompt.js |
| `*` | 转出 | 1357 | 从 ./dispatch-quota.js |
| `*` | 转出 | 1358 | 从 ./dispatch-session.js |
| `*` | 转出 | 1359 | 从 ./portable.js |
| `*` | 转出 | 1360 | 从 ./local-address.js |
| `*` | 转出 | 1361 | 从 ./task-delivery.js |
| `MAX_NEW_FILE_BYTES、MAX_TOTAL_DIFF_CHARS、buildArtifacts、diffText、safeRelativePath` | 转出 | 1363 | 从 ./task-delivery.js |
| `*` | 转出 | 1370 | 从 ./user-extensions.js |
| `*` | 转出 | 1371 | 从 ./user-mcp.js |
| `TASK_MCP_PUSH_DISPATCH_NOTICE、parseTaskMcpDispatchNoticePayload、TaskMcpDispatchNoticePayload` | 转出 | 1372 | 从 ./task-mcp-pipe.js |
| `*` | 转出 | 1377 | 从 ./task-mcp-pipe.js |

### `src/local-address.ts`

S26 预览能开的本机地址：主进程守门、界面入口（命令面板填地址、成员回复里的链接）用同一个判断，挡下时说的两句也只写在这里（规格 03「能预览什么」和「文字」预览那行）。只用 URL 运算，不引 node 模块：界面也要能用。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PREVIEW_ADDRESS_INVALID` | 常量 | 7 | S26 预览能开的本机地址：主进程守门、界面入口（命令面板填地址、成员回复里的链接）用同一个判断，挡下时说的两句也只写在这里（规格 03「能预览什么」和「文字」预览那行）。只用 URL 运算，不引 node 模块：界面也要能用。 |
| `PREVIEW_ADDRESS_EXTERNAL` | 常量 | 8 |  |
| `parseLocalAppUrl(raw)` | 函数 | 28 | 只认 http 的本机回环地址；凭据保留给应用登录用，局域网 IP、0.0.0.0 与外网不算。 |
| `parseWebUrl(raw)` | 函数 | 48 | 判断是不是一个完整 http/https 地址，用来区分「格式不对」与「外网地址」。 |
| `typedPreviewAddress(raw)` | 函数 | 61 | 人手填的地址：没写协议的（localhost:3000、127.0.0.1:8080/app）按 http 补上，跟浏览器地址栏一样；写了协议的、不像地址的原样交回，由 previewAddressProblem 说哪里不对。 |
| `previewAddressProblem(address)` | 函数 | 69 | 能开回 ''；不能开回挡下的那一句，填地址的地方原样显示。 |

### `src/m9.ts`

M9 派活、任务清单与决策门的后端契约：手写类型守卫，沿用本包既有写法。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DISPATCH_COMMAND_EVENT` | 常量 | 5 |  |
| `DISPATCH_STATE_EVENT` | 常量 | 6 |  |
| `DISPATCH_SERVICE` | 常量 | 8 | 派活插件对其它插件提供的服务名（如主会话用的任务中心 MCP 配置）。 |
| `DISPATCH_NOTICE_EVENT` | 常量 | 9 |  |
| `TASK_BOARD_COMMAND_EVENT` | 常量 | 10 |  |
| `TASK_BOARD_STATE_EVENT` | 常量 | 11 |  |
| `TASK_BOARD_LOG_EVENT` | 常量 | 12 |  |
| `DecisionConfidence` | 类型 | 14 |  |
| `DecisionGateStatus` | 类型 | 15 |  |
| `TaskStatus` | 类型 | 16 |  |
| `DecisionOptionView` | 接口 | 18 |  |
| `DecisionGateView` | 接口 | 29 |  |
| `TaskView` | 接口 | 40 |  |
| `UsageByGroupView` | 接口 | 52 |  |
| `TaskBoardLogView` | 接口 | 65 |  |
| `CommanderView` | 接口 | 79 | 指挥岗在岗记录：谁当指挥、从何时起、最后一次动静；超过 5 分钟没动静别人可接班。 who 记的是本机身份（MCP 的 owner）：调度工具顺带刷新动静按同一个身份认，接岗时填别的名字会让两边对不上、被当成没动静顶掉，所以接岗一律按本机身份记。 |
| `TaskBoardStateView` | 接口 | 87 |  |
| `DispatchOperationView` | 接口 | 98 |  |
| `SCHEDULE_COMMAND_OPS` | 常量 | 108 | 定时任务插件认的派活命令；新加一条要同时登记到插件清单和外壳放行表。 |
| `ScheduleCommandOp` | 类型 | 119 |  |
| `ScheduleView` | 接口 | 122 | 定时派活一条：存档字段加上算好的下一次运行时刻（ISO 8601，暂停时为 null）。 |
| `SelfReleaseView` | 接口 | 135 | 风改自己（有源码的那条路）：改 Feng 源码的活验收通过、改动并回去以后，派活排队出一次新版。 running 正在跑整轮检查和打包；done 新版放进了源码的「发布」文件夹；failed 没出成，failedStep 说卡在哪一步。 |
| `DispatchStateView` | 接口 | 171 |  |
| `DispatchStateEvent` | 接口 | 212 |  |
| `DISPATCH_NOTICE_KINDS` | 常量 | 222 | 派活通知的全部种类，只在这一处列。壳按这张表放行，表外的种类在壳里就被丢掉、界面收不到；派活插件新加一种通知要同时加进来，tests/unit/dispatch-notice-kinds.test.ts 会扫插件源码对账。 |
| `DispatchNoticeKind` | 类型 | 267 |  |
| `DispatchNoticeEvent` | 接口 | 269 |  |
| `TaskBoardStateEvent` | 接口 | 278 |  |
| `TaskBoardLogEvent` | 接口 | 284 |  |
| `DispatchEvent` | 类型 | 290 |  |
| `TaskBoardEvent` | 类型 | 291 |  |
| `isSelfReleaseView(value)` | 函数 | 310 | 派活状态里那份出新版是不是这个样子：界面只认长得对的。 |
| `parseDecisionOption(value)` | 函数 | 343 |  |
| `isSubmittableDecision(value)` | 函数 | 347 |  |
| `parseDispatchEvent(value)` | 函数 | 431 |  |
| `parseTaskBoardEvent(value)` | 函数 | 471 |  |

### `src/mcp-bridge.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TASK_MCP_PROTOCOL` | 常量 | 1 |  |
| `taskMcpPipeName(identity)` | 函数 | 4 | 管道名按 Windows 用户和主机隔离；名字不是凭据，不能单靠它授权。 |
| `TaskMcpCommandRejection` | 类型 | 17 | 命令校验给出「原因码 + 提示」，网关据此回具体文案，调用方也能按 reason 自查。布尔版 isTaskMcpCommand 保留给现有调用方兼容。 |
| `TaskMcpCommandCheck` | 类型 | 27 |  |
| `explainTaskMcpCommand(value)` | 函数 | 87 |  |
| `isTaskMcpCommand(value)` | 函数 | 203 |  |
| `KNOWLEDGE_SEARCH_MAX` | 常量 | 208 | 搜索笔记一次最多给几段。 |
| `TaskMcpKnowledgeCommand` | 类型 | 214 | 搜索笔记、读原文：外壳自己答，不转给插件；只读设置里选的知识目录。知识目录、按意思找的索引都在外壳里，所以这两样只走本机管道。 |
| `isTaskMcpKnowledgeCommand(value)` | 函数 | 233 |  |
| `GEMINI_PROMPT_MAX` | 常量 | 260 | 交给 Gemini 网页版的提示词最长几个字；再长的拆开问。 |
| `TaskMcpGeminiCommand` | 类型 | 266 | 交给 Gemini 网页版：外壳在自己的 Gemini 窗口里替用户填提示词、点发送、等写完再取回答。一问要几分钟到几十分钟（深度研究），所以分两步：ask 立刻给编号，result 按编号取结果。 |
| `isTaskMcpGeminiCommand(value)` | 函数 | 275 |  |
| `TASK_CENTER_JOURNAL_FILE` | 常量 | 299 | 风没开时主助手经任务中心 MCP 记下的改动，放在数据文件夹「设置」下这份文件里，一行一条；风下次打开时外壳按顺序补写进任务中心，补成的行删掉。 |

### `src/member-feng.ts`

风成员插件：读写风的系统提示词，开关风能接的 MCP 服务器。正文存在风根目录「系统提示词.json」清单列出的文件里，风和派活脚本都直接读那些文件；改了从下一次新开的风会话起生效，续接的会话沿用开头那份。每段被替换前的正文由插件存一版，能对比、能回到上一版；清单给了「默认」的段能恢复默认。 MCP 服务器的开关写回风根目录的「MCP服务器.json」，风下一次起来（下一次派活）照新的接。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMBER_FENG_COMMAND_EVENT` | 常量 | 9 | 风成员插件：读写风的系统提示词，开关风能接的 MCP 服务器。正文存在风根目录「系统提示词.json」清单列出的文件里，风和派活脚本都直接读那些文件；改了从下一次新开的风会话起生效，续接的会话沿用开头那份。每段被替换前的正文由插件存一版，能对比、能回到上一版；清单给了「默认」的段能恢复默认。 MCP 服务器的开关写回风根目录的「MCP服务器.json」，风下一次起来（下一次派活）照新的接。 |
| `MEMBER_FENG_STATE_EVENT` | 常量 | 10 |  |
| `MEMBER_FENG_SERVICE` | 常量 | 11 |  |
| `MemberFengWriteOp` | 类型 | 14 | 会改文件的三个动作：改一段、恢复默认、回到上一版。 |
| `MemberFengMcpOp` | 类型 | 16 | MCP 服务器：mcpGet 列出每台，mcpSet 开或关一台。 |
| `MemberFengOp` | 类型 | 17 |  |
| `FengPromptPrevious` | 接口 | 22 | 某段被替换前的那一版，每段只留一版。 |
| `FengPromptSection` | 接口 | 32 | 系统提示词的一段：清单里的名称、实际文件、给人看的说明，和文件正文。 |
| `FengPromptPreview` | 接口 | 50 | 风新开会话实际会发的整份系统提示词：各段非空正文按清单顺序，技能索引接在最后，段间空一行。 |
| `FengMcpServer` | 接口 | 60 | 风能接的一台 MCP 服务器：配置文件里的名字、网址、开没开，和给人看的一句「说明」（没写就没有）。 |
| `MemberFengCommandPayload` | 接口 | 72 | get 读全部段；set 把 section 那段改成 text；reset 写回那段的默认；restore 回到那段的上一版。三个写动作都可带 baseDigest（改之前读到的 digest），和文件现在的对不上就不写。 mcpGet 列出每台 MCP 服务器；mcpSet 把 server 那一台开（enabled 为 true）或关。 |
| `MemberFengStateEvent` | 接口 | 81 |  |
| `parseMemberFengCommandPayload(value)` | 函数 | 159 |  |
| `parseMemberFengStateEvent(value)` | 函数 | 192 |  |

### `src/member-marvis.ts`

Marvis 成员插件：界面只发一个命令「用风打开 Marvis」。风打开的 Marvis 带着调试端口，风才看得见它、帮你自动点确认卡；你直接双击打开的 Marvis 风连不上。结果不回在命令里，插件发一条 dispatch/notice 说打开了没有、没打开为什么。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMBER_MARVIS_COMMAND_EVENT` | 常量 | 7 | Marvis 成员插件：界面只发一个命令「用风打开 Marvis」。风打开的 Marvis 带着调试端口，风才看得见它、帮你自动点确认卡；你直接双击打开的 Marvis 风连不上。结果不回在命令里，插件发一条 dispatch/notice 说打开了没有、没打开为什么。 |

### `src/member-registry.ts`

成员注册表：服务名、取注册表的小函数、哪个成员插件管哪几位成员。成员插件和成员注册表都从这里取，免得各写一份（插件之间不互相 import）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMBER_REGISTRY_SERVICE` | 常量 | 7 | 成员注册表服务名：成员插件在清单里记成可选依赖，注册表没装时照常起，只是不撤不放。 |
| `MEMBER_PLUGINS` | 常量 | 13 | 哪个成员插件管哪几位成员：插件关着时这几位不该在派活名单里。成员注册表装载时按设置里关掉的插件撤出；插件开着时它自己 apply 会放回（reinstate）。 |
| `membersOfPlugin(pluginId)` | 函数 | 21 | 某个成员插件管的成员编号（拷一份，调用方改了不影响这里）。 |
| `membersOfDisabledPlugins(disabledPluginIds)` | 函数 | 26 | 关掉的这些插件管的成员编号（去重，保持出现顺序）。 |
| `MemberRegistryWithdrawable` | 接口 | 37 | 注册表上成员插件要用的两样：关掉时撤下、再开时放回。 |
| `memberRegistryOf(ctx)` | 函数 | 43 | 取成员注册表：没装、没起来或不认 withdraw/reinstate 的老注册表都给 null。 |

### `src/memory.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMORY_COMMAND_EVENT` | 常量 | 5 |  |
| `MEMORY_STATE_EVENT` | 常量 | 6 |  |
| `MEMORY_RULES_READER_SERVICE` | 常量 | 7 |  |
| `MEMORY_COMPOSE_SERVICE` | 常量 | 13 | 记忆插件给派活用的服务：firstMessage({ groupId, memberId, taskText }) 给新对话第一条拼好的整段（勾了「新对话带上规则」就带规则，再带群记忆、成员私有记忆）；什么都没带上给 null，调用方照发原话。派活会话带 sessionId，带了只取通用记忆里「所有会话」和「边界」两节；不带 sessionId 的群聊、主助手对话照旧整份。 |
| `CORE_MEMORY_FILE_NAME` | 常量 | 15 | 记忆文件夹（「我的」）最外层那份核心记忆：各家 AI 每次开工前读它，「加载记忆规则」也带它。 |
| `MEMORY_SKILLS_DIR_NAME` | 常量 | 17 | 记忆文件夹里放技能的那一格：一个技能一个文件夹，里面一份 SKILL.md。 |
| `MEMORY_SKILL_FILE_NAME` | 常量 | 18 |  |
| `MEMORY_RULES_DIR_NAME` | 常量 | 20 | 放细则的那一格：记忆页「规则」除了最外层的几份，还列这里各层的 .md。 |
| `CORE_MEMORY_PATHS` | 常量 | 25 | 核心记忆在记忆文件夹里的两个位置，新的在前：先找「记忆/通用记忆.md」，再找最外层的「通用记忆.md」。核心记忆已经挪进「记忆」的照新位置读；没挪过的老用户的还留在最外层，两个都认。 |
| `MEMORY_PROJECTS_DIR_NAME` | 常量 | 30 | 放项目资料的那一格：有它时记忆页「项目资料」列它下面各层的文件。 |
| `MEMORY_EXPERIENCE_DIR_NAME` | 常量 | 32 | 放踩坑和跨项目结论的那一格：记忆页单列「经验」，和用户文件夹里的叫法一样。 |
| `MEMORY_MCP_DIR_NAME` | 常量 | 34 | 放用户自己接入的 MCP 服务器的那一格：一个服务器一份 .json，写法和风设置里「外部工具」的条目一样。 |
| `MemoryHomeState` | 接口 | 36 | 第一次打开时「我的」是空的、规则路径也还没设过：界面问用户怎么接上记忆。 |
| `MemoryHomeChoice` | 类型 | 43 | existing：选一个自己已有的记忆文件夹；blank：在「我的」建一份空白的。 |
| `MemoryHomeChoiceResult` | 接口 | 45 |  |
| `MEMORY_MAGPIE_OFF_CODE` | 常量 | 56 | 设置里没开「接入 Magpie 记忆」时，要 Magpie 建议回的出错代码：界面据此提示去开，不当成没做成。 |
| `MEMORY_AUTO_RECORD_INTERVALS` | 常量 | 59 | 自动记录要求的频率档位：设置项和记忆插件共用这一份，顺序即设置页下拉的顺序。 |
| `MemoryAutoRecordInterval` | 类型 | 60 |  |
| `MemoryAutoRecordStatus` | 接口 | 63 | 自动记录的状态：「检查」那一行照它拼字；note 是一句大白话，写上次结果或缺什么。 |
| `MemoryScope` | 类型 | 73 |  |
| `MemorySettingKey` | 类型 | 74 |  |
| `MemoryBlock` | 接口 | 76 |  |
| `MemoryChange` | 接口 | 89 |  |
| `MemoryCapacity` | 接口 | 99 |  |
| `MemoryWriteInput` | 接口 | 108 |  |
| `MemoryWriteResult` | 接口 | 120 |  |
| `MemoryUndoResult` | 接口 | 130 |  |
| `MemoryProjectFile` | 接口 | 143 | 项目资料：记忆文件夹里有「项目」时列它下面各层的普通文件，没有时只列最外层一层；不展开别的子文件夹。路径只用于展示，不提供写入口。 |
| `MemoryRuleFile` | 接口 | 150 |  |
| `MemoryDocument` | 接口 | 157 |  |
| `MemorySearchResult` | 接口 | 165 |  |
| `MemoryHealthLocation` | 接口 | 172 |  |
| `MemoryHealthIssue` | 接口 | 177 |  |
| `MemoryHealthReport` | 接口 | 188 |  |
| `MEMORY_SYNC_CLIENTS` | 常量 | 199 | 记忆同步客户端只在这一处登记；目录名相对用户目录或 memory.clientHome。 |
| `MemoryClientId` | 类型 | 233 |  |
| `MemoryClientStatus` | 接口 | 235 |  |
| `MemorySyncResult` | 接口 | 245 |  |
| `MEMORY_LOCAL_STEP_IDS` | 常量 | 255 |  |
| `MemoryLocalSyncStepId` | 类型 | 256 |  |
| `MEMORY_LOCAL_STEP_LABELS` | 常量 | 257 |  |
| `MemoryLocalSyncStep` | 接口 | 264 |  |
| `MEMORY_GIT_STEP_IDS` | 常量 | 276 | 用户数据仓库远程同步按顺序走的六步（走查 104：仓库根在「数据」这一层，先提交再核对远程）；界面照这份顺序显示哪一步失败、怎么修。 |
| `MemoryGitStepId` | 类型 | 284 |  |
| `MEMORY_GIT_STEP_LABELS` | 常量 | 286 |  |
| `MemoryRemoteSyncStep` | 接口 | 295 |  |
| `MemoryRemoteSyncResult` | 接口 | 304 | 远程同步结果：地址已确认不带凭据才回填；失败时 error 说明第几步，hint 说明怎么修。 |
| `MemorySessionReview` | 接口 | 315 |  |
| `MemoryMagpieCandidate` | 接口 | 327 |  |
| `MemoryUndoItem` | 接口 | 336 |  |
| `MemoryFileVersion` | 接口 | 357 | 记忆页保存的文件留下的一版旧内容；fileHistory 按新到旧列。 |
| `MEMORY_COMMAND_OPS` | 常量 | 367 | 记忆插件认的命令：类型、解析和壳的白名单都从这一份来，加命令只改这里。 |
| `MemoryCommandOp` | 类型 | 397 |  |
| `MemoryCommandPayload` | 接口 | 399 |  |
| `MemoryComposeNote` | 接口 | 413 | compose 回包里的一张便签：编号给引用用，名字给总览显示。 |
| `MemoryComposeParts` | 接口 | 422 | compose 的拆好清单：只说这次拼首条实际用了什么，给「下次新对话会带上」总览和只读预览用。界面照这份显示，不再照 plugins/memory/state.mjs composeFirstMessage 另拼一遍。 |
| `MemoryStateEvent` | 接口 | 437 |  |
| `isMemoryCommandOp(value)` | 函数 | 513 |  |
| `parseMemoryStateEvent(value)` | 函数 | 834 |  |
| `parseMemoryCommandPayload(value)` | 函数 | 1022 | 命令只认已声明的字段；多出来的字段不往存储层送。 |

### `src/model-services.ts`

模型服务：用户自己接入的第三方模型，照同类桌面 AI 产品的做法。设置里只存接口地址、选用的模型和密钥编号；密钥本体由外壳加密保存，不进设置、不进界面。纯逻辑，界面、外壳和插件共用，不依赖 Node 内置模块。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ModelServiceType` | 类型 | 7 | 模型服务：用户自己接入的第三方模型，照同类桌面 AI 产品的做法。设置里只存接口地址、选用的模型和密钥编号；密钥本体由外壳加密保存，不进设置、不进界面。纯逻辑，界面、外壳和插件共用，不依赖 Node 内置模块。 |
| `MODEL_SERVICE_TYPES` | 常量 | 9 |  |
| `ModelServiceTypeInfo` | 接口 | 11 |  |
| `MODEL_SERVICE_TYPE_INFO` | 常量 | 19 |  |
| `ModelService` | 接口 | 33 |  |
| `MODEL_SERVICES_SETTING_KEY` | 常量 | 47 | 服务清单存成一段 JSON 文本，和「主题覆盖」一样走普通文本设置项。 |
| `BUTLER_MODEL_SETTING_KEY` | 常量 | 49 | 主助手用哪个模型：「服务编号/模型名」，空串是默认。 |
| `FENG_MODEL_SETTING_KEY` | 常量 | 51 | 风这个成员用哪个模型：「服务编号/模型名」，空串是默认的 Magpie 路由组。 |
| `KNOWLEDGE_CHAT_SETTING_KEY` | 常量 | 53 | 知识库问答扩词重排与问答用的对话模型：填 feng 复用风当前模型，也可填「服务编号/模型名」。 |
| `KNOWLEDGE_CHAT_REUSE_FENG` | 常量 | 55 | 知识库主力对话模型复用风当前模型时填这个值。 |
| `KNOWLEDGE_EMBEDDING_SETTING_KEY` | 常量 | 57 | 知识问答按意思找用哪个嵌入模型：只认 OpenAI 兼容服务，空串是只按词找。 |
| `normalizeBaseUrl(type, baseUrl)` | 函数 | 70 | 地址去掉结尾的斜杠；Anthropic 的地址再去掉结尾的 /v1，请求时统一补。 |
| `parseModelServices(raw)` | 函数 | 84 | 读设置里的服务清单。坏掉的条目跳过并说明原因，不让一条坏数据拖垮整页；编号或密钥编号重复的，后面那条跳过。 |
| `serializeModelServices(services)` | 函数 | 157 |  |
| `newServiceId(name, taken)` | 函数 | 162 | 新服务的编号：按名字取能用的字符，撞了就加序号。 |
| `nextSecretRef(services)` | 函数 | 175 | 新服务的密钥编号：比已有的都大一。 |
| `modelChoice(serviceId, model)` | 函数 | 180 | 选用某个服务的某个模型，写成「服务编号/模型名」。 |
| `parseModelChoice(value)` | 函数 | 184 |  |
| `resolveModelChoice(services, choice)` | 函数 | 192 | 按选用找到能用的服务和模型；服务没了、关了或模型不在清单里，都当没选、退回默认。 |
| `modelListRequest(type, baseUrl, apiKey)` | 函数 | 207 | 测连通、取模型列表用的请求：只列模型，从不发提示词，不花额度。 Anthropic 用 x-api-key 加版本头；OpenAI 兼容用 Bearer；密钥留空时不发鉴权头，给本机或局域网免密服务用。 |
| `modelIdsFrom(body)` | 函数 | 230 | 从模型列表接口的返回里取模型名；两家的返回都是 { data: [{ id }] }。 |
| `modelListFailure(status)` | 函数 | 242 | 测连通失败时给人话：按状态码分，不回显服务商的原文（可能带密钥片段）。 |
| `EMBEDDING_BATCH_SIZE` | 常量 | 254 | 按意思找：把一批段落交给 OpenAI 兼容的 /embeddings 接口算向量。Anthropic 没有这个接口。每批条数有上限，免得一次请求太大被服务商拒掉。 |
| `embeddingRequest(baseUrl, apiKey, model, inputs)` | 函数 | 256 |  |
| `embeddingsFrom(body, expected)` | 函数 | 278 | 从 /embeddings 的返回里按 index 取回向量；条数对不上或不是数字就当没取到。 |
| `embeddingFailure(status)` | 函数 | 295 | 算向量失败时的人话：按状态码分，不回显服务商原文。 |
| `FengModelLaunch` | 接口 | 306 | 风这个成员改用自己接入的模型时，启动它要的东西。壳在主进程里解出密钥后推给基座，基座只放内存、不落盘；风成员每次启动时取一次，经环境变量交给风的进程（只给这一个子进程，不进日志和状态事件）。 |
| `FENG_MODEL_LAUNCH_SERVICE` | 常量 | 314 | 基座上的内核服务名：`get(位)` 给那一位当前的启动配置，没选就是 null。 |
| `FENG_MODEL_LAUNCH_PATH` | 常量 | 316 | 基座的 HTTP 路径：壳带基座令牌 PUT 一份配置、DELETE 清掉，`?role=` 指哪一位。 |
| `FENG_MODEL_LAUNCH_ROLES` | 常量 | 322 | 风有两个用处，各选各的模型：风这个成员（feng），和当主助手（butler，就是用风）。主助手没选时用风这个成员的。 |
| `FengModelLaunchRole` | 类型 | 323 |  |
| `FENG_MODEL_LAUNCH_SETTING_KEYS` | 常量 | 324 |  |
| `parseFengModelLaunchRole(value)` | 函数 | 329 |  |
| `BUTLER_GROUP_ID` | 常量 | 337 | 主助手那个群的编号：首次打开时建，群里的风按主助手那一位起。 |
| `FENG_MODEL_ENV` | 常量 | 340 | 风的进程认的环境变量名，和 apps/风 里读的一一对应。 |
| `fengModelLaunchOf(service, model, apiKey)` | 函数 | 347 |  |
| `parseFengModelLaunch(value)` | 函数 | 361 | 推过来的配置先过一遍：接口只认两种、地址模型非空；密钥给了必须是文字，空串是免密启动。 |
| `fengModelEnv(launch)` | 函数 | 375 | 启动风的进程时并进去的环境变量；没选就是空对象，风照旧读自己的设置。 |

### `src/plugin-event-owners.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_EVENT_OWNERS` | 常量 | 2 | 主界面插件事件按类型登记归属；base、shell 和 renderer 共用这份来源口径。 |
| `BASE_PLUGIN_EVENT_OWNERS` | 常量 | 36 | 基座广播事件的唯一注册表：键是监听的事件类型，值是允许的真实来源插件。渲染进程只放行上面的 PLUGIN_EVENT_OWNERS，两张表职责不同、互不冒充。 |
| `PLUGIN_TARGET_FIELD` | 常量 | 96 | 发给插件的命令用独立目标字段；pluginId 始终只表示真实发出者。 |
| `ACP_DRIVER_PLUGIN_ID` | 常量 | 97 |  |
| `PluginCommandRoute` | 接口 | 99 |  |
| `PLUGIN_COMMAND_ROUTES` | 常量 | 105 | 命令按「目标 + 允许来源」登记，不沿用单归属的事件表。 |
| `pluginEventOwner(type)` | 函数 | 112 |  |
| `isBasePluginEvent(type, pluginId)` | 函数 | 116 |  |
| `pluginCommandRoute(type)` | 函数 | 123 |  |
| `isPluginCommandForTarget(type, record, target)` | 函数 | 127 |  |
| `withPluginSource(payload, pluginId)` | 函数 | 144 | 基座只改来源，不碰调用方写明的目标。 |

### `src/plugin-host.ts`

插件宿主跨进程契约（M4-隔2 / 隔3）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PluginHost` | 接口 | 10 | 插件执行体的宿主接口：同进程与每插件一进程共用这一组四方法。 |
| `PluginManifestLike` | 接口 | 19 | 用最小结构避免契约层依赖完整 PluginManifest（宿主侧只需要这几项就能起插件）。 |
| `HOST_REQUEST` | 常量 | 26 |  |
| `HOST_RESPONSE` | 常量 | 27 |  |
| `HOST_READY` | 常量 | 28 |  |
| `HOST_EVENT` | 常量 | 29 |  |
| `HostRequestMessage` | 接口 | 31 |  |
| `HostFailure` | 接口 | 39 |  |
| `HostResponseMessage` | 接口 | 44 |  |
| `HostReadyMessage` | 接口 | 53 |  |
| `HostEventMessage` | 接口 | 59 |  |
| `HostMessage` | 类型 | 68 |  |
| `HOST_ERROR_TIMEOUT` | 常量 | 71 |  |
| `HOST_ERROR_GONE` | 常量 | 72 |  |
| `HOST_ERROR_NO_SERVICE` | 常量 | 73 |  |
| `HOST_ERROR_UNCLONEABLE` | 常量 | 74 |  |
| `HOST_ERROR_START_FAILED` | 常量 | 75 |  |
| `HOST_ERROR_DISABLED` | 常量 | 76 |  |
| `HOST_ERROR_CODES` | 常量 | 79 | 所有跨进程错误码都出自这张表，界面按码取文案。 |
| `HOST_RPC_TIMEOUT_MS` | 常量 | 92 | 单次跨进程调用上限：取 spike 实测（fork→ready 中位 58ms、热重载中位 43ms）之上、界面能感知的等待（2 秒）之内。集中在这里，宿主与插件侧共用。 |
| `HOST_RESTART_BASE_MS` | 常量 | 94 | 宿主崩溃后退避重拉的基础间隔与上限，连续失败达上限即停用该插件。 |
| `HOST_RESTART_MAX_MS` | 常量 | 95 |  |
| `HOST_RESTART_MAX_ATTEMPTS` | 常量 | 96 |  |
| `isHostFailure(value)` | 函数 | 112 |  |
| `parseHostRequest(value)` | 函数 | 116 |  |
| `parseHostResponse(value)` | 函数 | 133 |  |
| `parseHostReady(value)` | 函数 | 161 |  |
| `parseHostEvent(value)` | 函数 | 172 |  |
| `PLUGIN_LOG_EVENT` | 常量 | 194 | 插件往基座日志里写一行：插件不许直接用 console（规范检查拦着），要留痕就发这个事件，基座按级别写进自己的日志，写之前照常抹掉密钥。只给人排查用，不进审计、不推给界面。 |
| `PluginLogLevel` | 类型 | 196 |  |
| `PluginLogEvent` | 接口 | 198 |  |
| `parsePluginLogEvent(value)` | 函数 | 205 |  |

### `src/portable-update.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PortableUpdatePhase` | 类型 | 5 | 便携版一键更新的契约：发布清单（feng-update.json）、「程序」文件夹里的版本文件（版本.json）、界面看到的更新状态。壳、界面和打包脚本（scripts/build-release.mjs）照的都是这一份。 |
| `PortableUpdateFile` | 接口 | 9 | 「程序」文件夹里一个文件：相对「程序」的路径（用 / 分隔）、校验值和大小。 |
| `ReleasePackage` | 接口 | 19 | 一个包：名字是发布清单旁边的文件名。完整包是根目录启动器加整个「程序」文件夹，普通用户第一次下载的就是它；差量包只装「程序」里相对底版改过和新加的文件。 |
| `ReleaseDelta` | 接口 | 26 | 差量包的底版按版本号加打包时间认：手上这一份两样都对上才用它，否则下完整包。 |
| `ReleaseManifest` | 接口 | 32 | 发布清单：每次出发布写一份，和完整包、差量包放在一起（源码的「发布」文件夹，或 GitHub 发布）。 |
| `BuildInfo` | 接口 | 51 | 「程序」文件夹里的 版本.json：这一份是哪个版本、什么时候打的。 |
| `RELEASE_MANIFEST_NAME` | 常量 | 59 |  |
| `RELEASE_HISTORY_DIR` | 常量 | 61 | 发布文件夹里放旧版的子文件夹：每出一版，打包脚本把上一版的清单和完整包挪进来，「装别的版本」从这里列。 |
| `MAX_RELEASE_PACKAGE_BYTES` | 常量 | 63 | 单个包的上限：超过就当出错，不下。 |
| `PortableUpdateState` | 接口 | 65 |  |
| `PortableReleaseChoice` | 接口 | 88 | 「装别的版本」列表里的一项；id 只有主进程认得，界面原样带回去。 |
| `EMPTY_PORTABLE_UPDATE_STATE` | 常量 | 99 |  |
| `parseReleaseManifest(value)` | 函数 | 180 |  |
| `parseBuildInfo(value)` | 函数 | 236 |  |
| `isSafeUpdatePath(path)` | 函数 | 271 | 包里和清单里的路径：相对「程序」、用 / 分隔，不许越出去、不许碰数据目录、不许是设备名。 |
| `comparePortableVersions(left, right)` | 函数 | 317 |  |
| `isNewerBuild(latest, current)` | 函数 | 343 | 发布的这一份比手上这一份新吗：版本号大就新；版本号一样再比打包时间，开发者本机每打一次包都认得出。手上这一份读不出打包时间时，只按版本号比。 |
| `isPortableUpdateState(value)` | 函数 | 355 |  |
| `isPortableReleaseChoices(value)` | 函数 | 377 |  |

### `src/portable.ts`

免安装文件夹版在壳、基座、界面之间共用的约定：一、用户选的外部路径怎么存成「上次盘符 + 相对路径」两段，换了盘符或挪了程序文件夹怎么解析回来；二、数据盘读写出错时，基座怎么告诉壳（壳再告诉界面出横幅、停写）。只用字符串运算，不引 node:path：界面和预加载脚本也要能用。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `EXTERNAL_PATH_PREFIX` | 常量 | 9 | 存进库里的外部路径带这个前缀；没有前缀的是老值（整条绝对路径），照样能解析。 |
| `EXTERNAL_PATH_SETTING_KEYS` | 常量 | 12 | 设置里存外部路径的项：写进库前编码成两段，读出来时按这台电脑解析回绝对路径。 |
| `StoredExternalPath` | 类型 | 29 |  |
| `ExternalPathContext` | 接口 | 31 |  |
| `ResolveExternalPathContext` | 接口 | 36 |  |
| `ResolvedExternalPath` | 接口 | 40 |  |
| `driveOf(path)` | 函数 | 52 | 盘符写成 `E:`；网络路径、相对路径没有盘符，给空串。 |
| `encodeExternalPath(path, context)` | 函数 | 96 | 把用户选的绝对路径编成两段存库；空串、网络路径、相对路径原样存。 |
| `decodeExternalPath(value)` | 函数 | 119 | 读回存的值：带前缀的按两段解，老值的绝对路径也拆成两段；解不出来给 null。 |
| `resolveExternalPath(value, context)` | 函数 | 157 | 按这台电脑解析存的外部路径，依次试：程序文件夹里的 → 现在的程序文件夹；跟着移动硬盘走的 → 现在程序所在的盘；最后才试上次的原位置。老值不知道当时程序在哪个盘，原位置找不到时再试一次现在程序所在的盘。都不在就给 missing，不抛错：调用方据此提示「找不到，重新选」。 |
| `HEALTH_COMMAND_EVENT` | 常量 | 203 | 体检插件的命令事件：首次启动、换电脑、「去登录」的窗口关掉后，壳叫它重跑一遍。 |
| `STORE_FAULT_MESSAGE_TYPE` | 常量 | 206 | 基座经 parentPort 报给壳：数据盘读写出错，已经停下写入。 |
| `StoreFaultMessage` | 接口 | 208 |  |
| `parseStoreFaultMessage(value)` | 函数 | 217 |  |
| `PortableOpenKind` | 类型 | 231 | 这次打开算哪一种：这份数据第一次打开、换了一台电脑、同一台电脑再打开。 |
| `StartMenuState` | 类型 | 234 | 开始菜单入口：在且是自己的、没有、在但指向旧位置或不是自己建的、这个平台没有开始菜单。 |
| `PortableStateView` | 接口 | 237 | 壳报给界面的便携运行状态：体检卡多出的几行、拔盘横幅、数据存不进去的挡板都从这里取。 |
| `PortableActionResult` | 接口 | 256 |  |

### `src/question-fields.ts`

成员问你问题（ACP 的 elicitation/create，表单写法照 MCP 的 requestedSchema）：把表单拆成签条上画得出来的几栏，再把你填的、选的核一遍，交回成员。驱动和界面用同一份。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `QuestionOption` | 接口 | 10 | 成员问你问题（ACP 的 elicitation/create，表单写法照 MCP 的 requestedSchema）：把表单拆成签条上画得出来的几栏，再把你填的、选的核一遍，交回成员。驱动和界面用同一份。 |
| `QuestionField` | 接口 | 18 |  |
| `questionFieldsFrom(schema)` | 函数 | 73 | 表单 → 签条上的几栏；看不懂的字段照文字框处理，不丢。 |
| `questionAnswers(fields, answers)` | 函数 | 131 | 你填的答案按栏核一遍：必答的没答、数字写成字、选了表外的（又不许自己写）都算不对，给人话原因。没答的选答栏不交。 |

### `src/quick-memo.ts`

随手记的共用标识：状态名、命令名、长度上限、目录名、缩略图怎么起名。外壳（速记小框）、插件后端、整页界面都从这里取，不各写一份（复审 12-15 第六节：长度上限曾一边按 UTF-16 码元算、一边按字算，对不上）。事件名在 index.ts 的 QUICK_MEMO_COMMAND_EVENT / QUICK_MEMO_STATE_EVENT。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `QUICK_MEMO_STATUSES` | 常量 | 9 | 条目的四种状态：待处理、已派活、已归档、回收站。 |
| `QuickMemoStatus` | 类型 | 10 |  |
| `QUICK_MEMO_OPS` | 常量 | 13 | quick-memo/command 里的 op：插件后端认的全部命令。 |
| `QuickMemoOp` | 类型 | 24 |  |
| `QUICK_MEMO_OP_LIST` | 常量 | 25 |  |
| `QUICK_MEMO_CHANGING_OPS` | 常量 | 30 | 会改动条目列表的命令：别处做成了，整页要重新读一遍。 |
| `QUICK_MEMO_MAX_TEXT_LENGTH` | 常量 | 39 | 一条正文最多多少字：按字（码点）算，一个表情、一个生僻字都算一个。 |
| `QUICK_MEMO_MAX_ATTACHMENTS` | 常量 | 41 | 一条最多带几张图。 |
| `quickMemoTextLength(text)` | 函数 | 44 | 正文有几个字：外壳、插件、整页都用它数，免得一边按 UTF-16 码元、一边按字。 |
| `QUICK_MEMO_DIR` | 常量 | 49 | 插件数据目录下放随手记的文件夹，和它下面放截图的那层。 |
| `QUICK_MEMO_ATTACHMENT_DIR` | 常量 | 50 |  |
| `quickMemoThumbnailName(name)` | 函数 | 53 | 缩略图文件名：原图名（或整条路径）去掉扩展名接「-thumb.png」，和原图放在同一层。 |

### `src/repeated-conclusions.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RepeatedConclusionSource` | 接口 | 1 |  |
| `RepeatedConclusionInput` | 接口 | 8 |  |
| `RepeatedConclusion` | 接口 | 15 |  |
| `RepeatedConclusionOptions` | 接口 | 27 |  |
| `findRepeatedConclusions(items, options)` | 函数 | 101 | 找出同一时间窗口内、至少跨 minCount 个不同会话重复出现的自然语言结论。每个归一化文本取命中会话最多的窗口；会话数相同则取最近结束的窗口。同一会话里刷屏只算一个会话，不会把重复刷屏当成多次确认。 |

### `src/report-text.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `cleanReportText(value)` | 函数 | 73 | 去掉混进正文的思考段；代码块里的标记不算。 |

### `src/schedule-plugin.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SCHEDULE_COMMAND_EVENT` | 常量 | 7 |  |
| `SCHEDULE_STATE_EVENT` | 常量 | 8 |  |
| `SCHEDULE_NOTICE_EVENT` | 常量 | 9 |  |
| `SCHEDULE_NOTICE_KINDS` | 常量 | 15 | 定时任务通知的全部种类，只在这一处列；壳按种类表放行，表外的在壳里就被丢掉、界面收不到。插件里新加一种通知要同时加进来，tests/unit/schedule-notice-kinds.test.ts 会扫插件源码对账。 |
| `ScheduleNoticeKind` | 类型 | 22 |  |
| `ScheduleStateView` | 接口 | 24 |  |
| `ScheduleStateEvent` | 接口 | 29 |  |
| `ScheduleNoticeEvent` | 接口 | 35 |  |
| `parseScheduleEvent(value)` | 函数 | 44 | 状态事件和通知事件共用的解析；认不出或形状不对都回 null，壳不转给界面。 |

### `src/schedules.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SCHEDULES_STORE_SERVICE` | 常量 | 2 | M19 调度存档服务：宿主侧用数据库保存派活插件的调度表。 |
| `SCHEDULE_LOCAL_TIMEZONE` | 常量 | 8 | 时区填这个值表示「按这台电脑现在的时区算」：每次算时间都现取本机时区，换了时区跟着换。新建、改时不填时区一律存这个值；老存档里写死的 IANA 时区名照旧认。 |
| `SCHEDULE_CATCH_UP_POLICIES` | 常量 | 15 | 补做选项：电脑关着或睡着时错过了到点，醒来怎么办。 latest：醒来补做错过的最近一次；skip：不补，等下一次到点。只在这一处列，插件、存档、界面都引用它；界面文字见 SCHEDULE_CATCH_UP_LABELS。 |
| `ScheduleCatchUpPolicy` | 类型 | 16 |  |
| `SCHEDULE_CATCH_UP_LABELS` | 常量 | 19 | 补做选项的界面说法（编辑表单用），和 SCHEDULE_CATCH_UP_POLICIES 一一对应。 |
| `ScheduleRecord` | 接口 | 25 | 与调度表 toJSON() 一一对应的存档记录；所有时间列都是 ISO 字符串。 |
| `SCHEDULE_RUN_TRIGGERS` | 常量 | 51 | 这一次是怎么跑起来的：到点（scheduled）、开机或醒来补跑（catch-up）、点「立即跑一次」（manual）、暂停后点「继续」当场跑的那次（resume）。 |
| `ScheduleRunTrigger` | 类型 | 52 |  |
| `SCHEDULE_RUN_STATUSES` | 常量 | 55 | 一次运行的状态：已交给成员在跑、做完、没做成。 |
| `ScheduleRunStatus` | 类型 | 56 |  |
| `SCHEDULE_RUN_HISTORY_LIMIT` | 常量 | 59 | 每条定时任务最多留这么多次运行记录，超出的从最早的删起。 |
| `ScheduleRunRecord` | 接口 | 65 | 一次运行的记录。按 taskId 认一次：同一个 taskId 只记一条，状态随后更新。打开这次结果：sessionId 是这次跑的那段对话，taskId 是任务中心里那件。 |
| `SchedulesStore` | 接口 | 89 | 调度存档的宿主服务；upsert 是 put 的同义别名，方便插件按名字调用。运行记录那三个是后加的：老宿主没有时插件只在内存里记，重启就没了。 |
| `scheduledResultBody(value)` | 函数 | 108 | 交回给用户看的定时任务结果只留正文：去掉成员按派活规矩写的交回格式。去掉的有：`<think>` 思考段、「状态：做完／没做完：原因」那一行（含加粗写法和括号里的提交号说明）、开头「说法提醒：…」那一段（那是只对用户本人说话时用的，不属于结果）。代码块里的内容原样保留。去完是空的回空串，调用方据此写「成员没写正文」。 |

### `src/session-env.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SESSION_ENV_EVENT` | 常量 | 2 | 右侧面板「环境」组的数据源：acp-driver 在会话环境变化时发一次。 |
| `SessionEnv` | 接口 | 4 |  |

### `src/session-markdown.ts`

会话导出成 Markdown：群聊导出一段对话、外壳导出单件任务资料包都用这一份，排版只改这里。只拼正文，不碰文件系统；时间、标题由调用方给。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SessionMarkdownOptions` | 接口 | 14 |  |
| `sessionRunIsEmpty(run)` | 函数 | 20 | 执行条有没有东西：一条执行条、一步都没有，就是这一路会话没留下记录。 |
| `renderSessionMarkdown(messages, run, options)` | 函数 | 27 | 会话消息 + 执行条 -> Markdown 正文。 |

### `src/session-model.ts`

会话模型（走查 12、13、14、16、29、69、72、95 的后端和数据部分）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SESSION_ORIGINS` | 常量 | 21 | 会话来路。 |
| `SessionOrigin` | 类型 | 22 |  |
| `isSessionOrigin(value)` | 函数 | 24 |  |
| `DEFAULT_SESSION_MEMBER_SETTING_KEY` | 常量 | 29 | 设置：新建会话默认接谁（成员编号）。成员是动态的，取值由设置页的成员选择写入。 |
| `DEFAULT_SESSION_MEMBER` | 常量 | 31 | 没设或设的成员不在岗时接风。 |
| `SESSION_TITLE_SOURCES` | 常量 | 34 | 标题来源：first-message 是首句截出的临时名，model-summary 是模型总结的，renamed 是人改的。 |
| `SessionTitleSource` | 类型 | 40 |  |
| `MODEL_TITLE_MAX` | 常量 | 43 | 模型总结的标题最多几个字（字形簇）。 |
| `TITLE_SOURCE_LIMIT` | 常量 | 45 | 喂给模型总结的对话最多多少字：只看第一问第一答，够起名。 |
| `SessionModelFields` | 接口 | 48 | 界面和后端共用的会话视图字段（groups 插件推的 sessions 数组里每条都带）。 |
| `buildTitleRequest(model, userText, replyText)` | 函数 | 73 | 请模型起标题的请求体（OpenAI 兼容的 /chat/completions）。只给第一问和第一答，要求只回标题本身；回包用 cleanModelTitle 收拾。 |
| `titleCallFor(type, model, userText, replyText)` | 函数 | 100 | 按服务类型给出起标题的接口路径和请求体：OpenAI 兼容走 /chat/completions， Anthropic 走 /messages（system 单独放，消息里只留用户那一条）。都由外壳代发。 |
| `titleTextFromResponse(body)` | 函数 | 122 | 从 /chat/completions 或 /messages 的回包里取出正文。 |
| `cleanModelTitle(raw)` | 函数 | 150 | 收拾模型回的标题：只取第一行，去掉「标题：」、引号、书名号、结尾标点和思考段，截到 MODEL_TITLE_MAX 个字；收拾完是空串就当没起成，调用方保留临时标题。 |
| `SessionSearchHit` | 接口 | 169 | 搜索命中一句：带前后文和位置，界面高亮 [matchStart, matchEnd)（相对 snippet）。 |
| `SEARCH_CONTEXT_CHARS` | 常量 | 188 | 搜索前后文各留多少字。 |
| `SEARCH_RESULT_LIMIT` | 常量 | 190 | 一次搜索最多回多少条。 |
| `searchSnippet(text, keyword, context)` | 函数 | 196 | 在一条正文里找关键词，给出带前后文的片段和高亮位置；大小写不敏感。没命中回 null。片段尽量从句首开始：往前找到句号、问号、换行就从那里切，不在半个词中间断开。 |

### `src/session-scope.ts`

会话的权限档和工作区（走查 19、20、28、79 的后端部分）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PERMISSION_TIERS` | 常量 | 15 | 三档：只看、工作区内改、完全放开。顺序就是界面上从严到松的顺序。 |
| `PermissionTier` | 类型 | 16 |  |
| `PERMISSION_TIER_LABELS` | 常量 | 19 | 界面上的名字，一处定义；输入框旁的档位选择和设置页下拉都用它。 |
| `PERMISSION_TIER_DESCRIPTIONS` | 常量 | 26 | 悬停说明：每档一句，写清成员能做什么。 |
| `DEFAULT_PERMISSION_TIER_SETTING_KEY` | 常量 | 35 | 设置里的全局默认档。 |
| `DEFAULT_PERMISSION_TIER` | 常量 | 40 | 默认「工作区内修改」：没绑工作区的会话照旧每件都问（和升级前一样），绑了工作区才放行工作区里的改动。 |
| `MAX_SESSION_WORKSPACES` | 常量 | 43 | 一个会话最多绑几个工作区文件夹。 |
| `isPermissionTier(value)` | 函数 | 45 |  |
| `normalizePermissionTier(value, fallback)` | 函数 | 50 | 认不出的档（含空串、旧数据没有这一项）按 fallback；fallback 也认不出时用默认档。 |
| `resolveSessionTier(sessionTier, defaultTier)` | 函数 | 60 | 会话实际用哪一档：会话自己定过就用它，否则跟设置里的默认档。返回 source 好让界面写「这次对话」还是「默认」。 |
| `normalizeScopePath(path)` | 函数 | 74 | 统一分隔符、去掉 . 和 ..、去掉结尾的斜杠；Windows 路径按不分大小写比较。 |
| `normalizeWorkspaces(value)` | 函数 | 97 | 收工作区清单：只要绝对路径，去空、去重（按规整后的路径），最多 MAX_SESSION_WORKSPACES 个；返回原样写法（界面显示用户选的那个写法），规整只用来比较。 |
| `isInsideWorkspaces(path, workspaces, cwd)` | 函数 | 123 | 路径在不在某个工作区里（等于工作区本身也算）；`..` 跳出去的不算。 |
| `isAlwaysAskPath(path)` | 函数 | 138 | 这个路径属于「永远要问」：碰 .git、.ssh、.env 一类。 |
| `READ_TOOL_KINDS` | 常量 | 146 | 只读类动作：读文件、搜索、想、查网页。和驱动只读门放行的四种一致。 |
| `WRITE_TOOL_KINDS` | 常量 | 153 | 改文件类动作：在工作区内且档位允许时可以直接放行。删除不在这里，永远先问。 |
| `ScopeDecision` | 类型 | 155 |  |
| `ScopeAskReason` | 类型 | 158 | 为什么要问：驱动写进审批卡，界面照它说。 |
| `ScopeVerdict` | 接口 | 167 |  |
| `ScopeRequest` | 接口 | 174 |  |
| `judgeScope(request)` | 函数 | 193 | 成员要做一步需要批准的动作时，按会话的档和工作区判：放行还是出卡给你批。规则从严到松： 1. 碰 .git/.ssh/.env 一律问；删文件一律问。 2. 仅可查看：只放行读类动作，而且绑了工作区时只放行工作区里的读。 3. 工作区内修改：绑了工作区时，读和改都要全部落在工作区里才放行；跑命令、别的动作都问。没绑工作区：每件都问，普通对话保持升级前的样子。 4. 完全权限：放行；绑了工作区仍按工作区外要问（工作区是会话自己选的边界）。 |
| `SCOPE_ASK_TEXT` | 常量 | 231 | 卡上给人看的一句：为什么这一步要你批。 |

### `src/settings.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SETTINGS_VERSION` | 常量 | 20 |  |
| `DISABLED_PLUGINS_SETTING_KEY` | 常量 | 23 | 正式插件停用清单：值是插件编号数组，空数组表示不停用任何插件。 |
| `SIDEBAR_PLUGIN_ORDER_SETTING_KEY` | 常量 | 26 | 插件中心侧栏的插件顺序：值是插件编号数组，空数组表示按默认顺序。 |
| `DEFAULT_PLUGIN_ORDER` | 常量 | 33 | 插件组左栏入口的默认顺序：照原来左栏的顺序，记忆管理、定时任务、资料库、画布； Gemini 和别的新入口排在最后。顺序里一个都没写时按它排，老用户第一次打开新版时也按它写一次 sidebar.pluginOrder（插件中心规格 3.7）。 |
| `BACKUP_SCHEDULE_SETTING_KEY` | 常量 | 42 | 设置库自动备份的档位：每小时、每天、每周。基座按它决定备份间隔和查勤节奏。 |
| `QUICK_ASK_SETTING_KEY` | 常量 | 45 | 随手问全局快捷键的设置键与默认值；外壳启动时按它注册，设置里改了就重新注册。 |
| `DEFAULT_QUICK_ASK_ACCELERATOR` | 常量 | 46 |  |
| `QUICK_MEMO_SETTING_KEY` | 常量 | 48 | 随手记：任何软件里按它弹出速记小窗；清空就是不要这个键。 |
| `DEFAULT_QUICK_MEMO_ACCELERATOR` | 常量 | 49 |  |
| `QUICK_MEMO_FLOATING_BUTTON_SETTING_KEY` | 常量 | 51 | 随手记的桌面边缘悬浮按钮，默认不开。 |
| `PROTECTED_PLUGIN_IDS` | 常量 | 57 | 安全模式必须保留的基础插件。即使设置里误写进停用清单，装载时也要忽略。 ui-frame 现在界面上叫「基础界面」。 |
| `CORE_PLUGIN_IDS` | 常量 | 68 | 随风一起、不进插件中心、不许关的基础插件编号。与 PROTECTED_PLUGIN_IDS 的区别：这里管插件中心的名单范围，那边管停用清单里不许写的。 |
| `SettingSource` | 类型 | 88 |  |
| `SettingKind` | 类型 | 89 |  |
| `THEME_MODES` | 常量 | 92 | 明暗模式保留旧设置值；system 由渲染进程按当前主题包解析成 light 或 dark。 |
| `ThemeMode` | 类型 | 93 |  |
| `DEFAULT_THEME_PACKAGE` | 常量 | 96 | 主题包决定整套视觉参数，light/dark 只决定该包的明暗变体。 |
| `THEME_PACKAGES` | 常量 | 97 |  |
| `ThemePackage` | 类型 | 98 |  |
| `ThemePackageDefinition` | 接口 | 100 |  |
| `THEME_PACKAGE_DEFINITIONS` | 常量 | 107 | 设置页按这份清单渲染主题卡；介绍与存储编号分开，改文案不会改坏旧设置。 |
| `SettingDefinition` | 接口 | 125 |  |
| `SETTING_DEFINITIONS` | 常量 | 146 | 能落地的设置项。成员的并发上限与休息由设置页成员组读写派活配置.json；下面的 concurrency.marvis 只给群聊派活兜底读，设置页不显示（settings 插件的 REMOVED_KEYS）。 |
| `SettingVerdict` | 接口 | 693 |  |
| `SettingProblem` | 接口 | 698 |  |
| `SettingsView` | 接口 | 705 |  |
| `MemberHealthCheckView` | 接口 | 715 | 派活配置.json 在设置页的成员组视图。读不到时 error 非空，members 为空，不给默认值。 |
| `MemberHealthRowView` | 接口 | 724 |  |
| `MemberHealthReportView` | 接口 | 733 |  |
| `DispatchMemberView` | 接口 | 738 |  |
| `DispatchConfigView` | 接口 | 753 |  |
| `DispatchRestPatch` | 接口 | 763 |  |
| `DispatchMemberPatch` | 接口 | 771 |  |
| `SettingsChangeEvent` | 接口 | 786 |  |
| `SettingsPatchResult` | 接口 | 792 |  |
| `SettingsRestoreResult` | 接口 | 798 |  |
| `SettingsRestoreTarget` | 类型 | 803 |  |
| `isSettingsRestoreTarget(value)` | 函数 | 809 |  |
| `isKnownSetting(key)` | 函数 | 845 |  |
| `definitionOf(key)` | 函数 | 849 |  |
| `defaultSettingValues()` | 函数 | 853 |  |
| `normalizeDisabledPluginIds(value)` | 函数 | 858 | 读停用清单时一律清洗：只留非空编号，去重，并剔除受保护的基础插件。 |
| `validateSettingValue(key, value)` | 函数 | 876 |  |
| `isSettingsView(value)` | 函数 | 938 |  |
| `parseSettingsChange(value)` | 函数 | 953 |  |

### `src/slots.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SLOT_KINDS` | 常量 | 1 |  |
| `SlotKind` | 类型 | 2 |  |
| `SLOT_DECLARED_EVENT` | 常量 | 4 |  |
| `SETTINGS_DECLARED_EVENT` | 常量 | 5 |  |
| `IframePanelDeclaration` | 接口 | 15 | 一个落点面板的声明：前端是独立 origin 的 iframe，宿主只认这份数据，不 import 插件组件。 |
| `SettingsDeclaration` | 接口 | 26 |  |
| `SettingsIndexEntry` | 接口 | 37 |  |
| `SettingsDeclarationsView` | 接口 | 42 |  |
| `SlotDeclaredEvent` | 接口 | 47 |  |
| `parseIframePanelDeclaration(value)` | 函数 | 53 |  |
| `parseIframePanelDeclarations(value)` | 函数 | 102 |  |
| `parseSettingsDeclaration(value)` | 函数 | 120 |  |
| `parseSettingsIndexEntry(value)` | 函数 | 155 |  |
| `parseSettingsDeclarations(value)` | 函数 | 169 |  |
| `parseSettingsIndex(value)` | 函数 | 182 |  |
| `isSettingsDeclarationsView(value)` | 函数 | 195 |  |
| `parseSlotDeclaredEvent(value)` | 函数 | 204 |  |

### `src/task-center.ts`

任务中心：存档服务契约。任务和事件的结构由任务清单插件的状态机定，存档只管原样存取。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TASK_CENTER_STORE_SERVICE` | 常量 | 3 | 任务中心：存档服务契约。任务和事件的结构由任务清单插件的状态机定，存档只管原样存取。 |
| `TASK_CENTER_AWAIT_DISPATCH` | 常量 | 9 | 排队的件还没人点名派时的说法：任务中心不自动派，成员只在主助手点名派或用户点「派出」时开工。任务中心后端、界面、派活 MCP 的摘要都用这一句，只在这里定义。 |
| `TaskCenterEventRecord` | 接口 | 11 |  |
| `TaskCenterLoaded` | 接口 | 20 |  |
| `TaskCenterIncrementalLoaded` | 接口 | 31 | 按件重读：只回 rev 变了的行和这一轮完整的每件行版本。 |
| `TaskCenterStore` | 接口 | 46 |  |

### `src/task-delivery.ts`

本次交付：文件和产物只由派活程序从工作目录收集后交给状态机。这里只做路径、类型和差异大小的纯处理，不读用户文件。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAX_DIFF_CHARS` | 常量 | 7 | 单个文件差异写进存档前的字符上限。 |
| `MAX_TOTAL_DIFF_CHARS` | 常量 | 9 | 整件交付全部差异加总的字符上限。 |
| `MAX_NEW_FILE_BYTES` | 常量 | 11 | 本次新文件超过这个字节数就不读进内存，交付里只写一句说明；与 diff 的几个上限同一类口径。 |
| `safeRelativePath(path)` | 函数 | 40 | 仓库内相对路径：拒绝绝对路径、盘符和向上跳，避免把工作目录外的文件算成交付。 |
| `artifactType(path)` | 函数 | 69 |  |
| `DeliveryArtifact` | 接口 | 75 | 一件新产物：相对路径、绝对位置、按扩展名分的类型和给人看的一句说明。 |
| `buildArtifacts(root, addedFiles)` | 函数 | 83 | 新文件就是本次新产物；位置由工作目录和相对路径拼出，不采信模型报的绝对路径。 |
| `diffText(text, remaining)` | 函数 | 102 | 差异写进存档前截断；单文件和整件交付都有上限，避免二进制或大生成文件撑爆状态。 |
| `deliveryLocation(task, file)` | 函数 | 113 | 受控打开／复制位置前再核一次：必须是这件交回清单里的文件，且真的在工作目录内。 |

### `src/task-mcp-pipe.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TASK_MCP_MESSAGE_MAX_BYTES` | 常量 | 13 | 一条管道消息最多多少字节；超了当场断开，不在内存里攒。 |
| `TASK_MCP_PIPE_ENV` | 常量 | 16 | 管道名可以按环境变量改：端到端测试各给一个，免得测试里的风和用户正开着的风抢。 |
| `dataRootFingerprint(dataRoot)` | 函数 | 22 | 数据文件夹的指纹：同一个文件夹永远算出同一个，不同文件夹算出不同的。路径写法不同（斜杠、盘符大小写、末尾斜杠）也算同一个文件夹，免得同一份数据算出两条管道。 |
| `taskMcpPipeNameForDataRoot(identity, dataRoot)` | 函数 | 34 | 管道名按主机、用户和数据文件夹算：同一台电脑上同一个数据文件夹里的风都用这一个；不同数据文件夹（端到端测试的临时目录、用户自己的数据目录）算出不同的管道名，测试里的基座就不会和用户正开着的风抢同一条管道（2026-12-02 查出来的）。名字不是凭据，不能单靠它授权（见 taskMcpPipeName 的说明）。 |
| `resolveTaskMcpPipePath(override, identity, dataRoot)` | 函数 | 42 | 管道名默认按主机、用户和数据文件夹算；给了环境变量就用它。不知道数据文件夹时（老外壳那份不验令牌）退回只按主机和用户算的老名字。 |
| `taskMcpPipeBusyNote(path)` | 函数 | 55 | 管道已经被别的后台占着：基座和外壳记同一行日志，别再说成「开好了」。 |
| `isTaskMcpPipeBusyError(error)` | 函数 | 60 | 抢同一条管道时 Node 报的两种错都算「已被占用」：名字已经在、或者没权限建同名实例。 |
| `BASE_RUNTIME_DIR_NAME` | 常量 | 67 | 基座写地址文件的目录和文件名，和 apps/base/src/data-dir.ts 一致。 |
| `BASE_RUNTIME_ADDRESS_FILE_NAME` | 常量 | 68 |  |
| `baseRuntimeAddressPath(dataRoot)` | 函数 | 71 | 数据文件夹/运行/基座地址.json：MCP 和命令行照它拿令牌。 |
| `BasePipeAddress` | 接口 | 77 | 地址文件里的字段，和基座写下去的那份一致。 |
| `isBaseProcessAlive(pid)` | 函数 | 88 | 进程还活着没有；EPERM 只说明没权限发信号，也算活着。 |
| `readBasePipeAddress(dataRoot)` | 函数 | 99 | 读地址文件；文件不在、写了一半、字段不全都当没有。 |
| `clientTaskMcpPipePath(override, identity, dataRoot)` | 函数 | 131 | 客户端连管道前先问地址文件：FENG_MCP_PIPE 最优先，其次是基座写下的实际管道，都没有才按数据文件夹算（兼容还没写 pipe 的老基座）。有的脚本没设 FENG_DATA_DIR，自己按老算法算会连到不存在的老管道、转去直写任务库，和开着的风打架。 |
| `SpawnedBaseProcess` | 接口 | 150 | 拉起来的基座进程：这几个字段够判断存活和收尾停掉。 |
| `LaunchBaseOptions` | 接口 | 157 |  |
| `BasePipeAccess` | 接口 | 164 |  |
| `EnsureBasePipeOptions` | 接口 | 171 |  |
| `ensureBasePipeAddress(options)` | 函数 | 265 | 连任务中心管道前先找基座：地址文件里 pid 活着就直接用它的令牌；没有或已经死了就自己拉一个 --standalone 基座，最多等 15 秒，等不到就返回 null，由调用方退回直写任务库。 |
| `TaskMcpPipeSocket` | 接口 | 309 | 管道这一头用得上的最小接口：net.Socket 设成 utf8 编码后直接传进来。 |
| `TaskMcpPipeHandlers` | 接口 | 319 |  |
| `TASK_MCP_PUSH_TASK_CHANGED` | 常量 | 337 | 任务中心推送的名字：有件变了（派出去了、交了、失败了），等的人收到就立刻去查，不用等下一拍。 |
| `TASK_MCP_PUSH_DISPATCH_NOTICE` | 常量 | 340 | 派活通知推送的名字：派活插件提醒了，等任务中心的人收到就去查一趟。 |
| `TaskMcpPushFrame` | 接口 | 343 | 服务端推给客户端的一帧：没有 id，不参与请求/应答配对。 |
| `TaskMcpReplyFrame` | 接口 | 350 | 客户端收到的一条回包：带 id，形状和以前一样。 |
| `isTaskMcpPushFrame(value)` | 函数 | 360 | 认一帧推送：协议对、没有 id、push 是非空字符串；缺一样都不算推送，照旧当回包或丢掉。 |
| `readTaskMcpServerFrame(line)` | 函数 | 372 | 客户端把管道上的一行拆成推送帧或回包：没有 id 的推送帧先认，带 id 的照旧当回包配请求。坏行、别的协议、空 id 都回 null（和以前一样丢掉），老客户端不认识的帧也不会打乱应答。 |
| `writeTaskMcpPush(socket, push, payload)` | 函数 | 394 | 服务端往一条连接写一帧推送：没有 id，认不出 id 的老客户端照旧丢掉，不影响那条连接上的请求/应答。 |
| `isTaskMcpReadOnlyCommand(command)` | 函数 | 409 | 只读查询（查状态、按编号取、看汇总）：这种命令不回推。等的人自己每拍发的就是这几条，回推会变成「自己叫醒自己」，越等越忙。 |
| `TaskMcpPushHub` | 接口 | 467 | 订阅处：同一条管道上的连接都挂在这；改完任务中心 publish 一帧，等的人立刻去查。 |
| `createTaskMcpPushHub()` | 函数 | 476 | 开一处推送订阅：挂监听、摘监听、publish 一帧都在这一份里。 |
| `sharedTaskMcpPushHub()` | 函数 | 508 |  |
| `TaskMcpDispatchNoticePayload` | 接口 | 526 | 派活通知推送的载荷：派活插件那条提醒，加上这件活的编号。 |
| `parseTaskMcpDispatchNoticePayload(value)` | 函数 | 535 | 解析派活通知载荷：表外种类、缺了的必填项都回 null，taskId 可缺省按空串收下，坏载荷不叫醒等的人。 |
| `serveTaskMcpConnection(socket, handlers, expectedToken, hub)` | 函数 | 564 | 一条管道连接的处理：一行一个 JSON，按 id 配回包。带 subscribe 的帧是订阅推送：回一条回执后，这条连接往后还会收到没有 id 的推送帧。外壳和基座各开自己的 net.Server，收下连接后都交给这一份，免得协议写两遍。 |
| `TaskMcpPushStream` | 接口 | 705 | 订阅推送的一头：连接一直活着就等推送；断了就一直等，不再空转把等的人叫醒。 |
| `OpenTaskMcpPushStreamOptions` | 接口 | 726 | 订阅推送要给的几项：管道、令牌、只等哪件活、回执等多久。 |
| `TASK_MCP_PUSH_ACK_TIMEOUT_MS` | 常量 | 739 | 默认等订阅回执多久：老版本的风不会理订阅，等这么久就退回按间隔查。 |
| `openTaskMcpPushStream(options)` | 函数 | 760 | 订阅任务中心推送：连上管道发一条订阅帧，回执说行就回一条能等的流；连不上、这条管道不支持推送（老版本的风、回执报错、等不到回执）都回 null，调用方照旧按间隔查。 |
| `resolveTaskMcpPushTarget(env)` | 函数 | 880 | 等的人自己算该连哪条管道：FENG_MCP_PIPE 最优先，其次数据文件夹里基座地址文件记的管道；令牌只在基座还活着时用地址文件那份，老外壳那份不验令牌就发空令牌。 |

### `src/thinking-level.ts`

思考程度：每个成员可选八档，默认自动。自动＝请求里不带任何思考参数，跟模型那一头走；none＝关思考；其余按档发，模型没有这一档时按最接近的有的那档发，一样近取低一档。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `THINKING_LEVELS` | 常量 | 8 | 八档：auto 是默认，不发给模型；none 对应关思考；其余是具体思考档。 |
| `ThinkingLevel` | 类型 | 18 |  |
| `MODEL_THINKING_LEVELS` | 常量 | 21 | 真正发给模型的思考档（不含 auto；none 单独发关思考 off）。 |
| `ModelThinkingLevel` | 类型 | 22 |  |
| `DEFAULT_THINKING_LEVEL` | 常量 | 25 | 默认档：自动，不发思考参数。 |
| `FENG_THINKING_LEVEL_ENV` | 常量 | 28 | 派活把路线的 effort 经这个环境变量交给风命令行；没给就用设置里的档。 |
| `isThinkingLevel(value)` | 函数 | 30 |  |
| `normalizeThinkingLevel(value)` | 函数 | 35 | 把任意文字收成八档：认不出（含空串）按自动。 |
| `normalizeEffort(value)` | 函数 | 45 | 路线的 effort 收成八档：空串保持空（表示没设），其余认不出按自动。派活记录和启动配置都经它，旧自由文字不会带着怪值一路传下去。 |
| `closestThinkingLevel(chosen, supported, options)` | 函数 | 56 | 挑最接近的档：给定所选档和模型支持的档，返回要发的档。 - auto：返回 undefined，不发任何思考参数。 - none：模型能关就返回 'off'；关不掉就取它支持的最低档；一个档都不支持也返回 undefined。 - 具体档：模型支持就发它；不支持按档位距离取最近的，一样近取低一档。 |
| `MemberThinkingSpec` | 接口 | 87 | 成员自己的思考档怎么设：派活和设置里选的是八档，外部命令行成员各认各的几档，由成员登记时写明，成员注册表照它把八档换成成员认的值（memberThinkingValue）。 |
| `MEMBER_THINKING_NATIVE` | 常量 | 103 | 成员自己从启动环境读思考档（风：派活经 FENG_THINKING_LEVEL 交过去，原样认八档）：成员登记里 thinking 写这个，注册表不另发思考配置，也不算不支持。 |
| `memberThinkingValue(chosen, spec)` | 函数 | 109 | 把八档换成某个成员认的值：自动回 undefined（不发，跟成员自己的默认走）；不思考：成员能关就发 offValue，关不掉发最低档；其余按最接近的档发。成员一档都没写也回 undefined。 |

### `src/user-extensions.ts`

风改自己：没有源码的人改数据文件夹里的插件和主题，马上生效。插件放「数据\设置\插件\<编号>\」，写法和内置插件一样；第一次见到的先不装，用户在设置里点了才装。主题放「数据\设置\主题\<名字>.css」，在内置主题上面盖一层颜色变量，外观里能选。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `USER_PLUGINS_DIR_NAME` | 常量 | 8 | 数据文件夹「设置」里放用户自己插件的那一格。 |
| `USER_THEMES_DIR_NAME` | 常量 | 10 | 数据文件夹「设置」里放用户自己主题的那一格。 |
| `USER_PLUGINS_APPROVED_SETTING_KEY` | 常量 | 12 | 用户点过「装上」的数据文件夹插件编号；不在这里的先不装。 |
| `THEME_CUSTOM_SETTING_KEY` | 常量 | 14 | 外观里选的自己的主题：主题文件夹里那份 .css 的名字（不带 .css）；空是不用。 |
| `USER_THEME_MAX_BYTES` | 常量 | 16 | 主题文件最大多少：只放颜色变量，几 KB 就够，太大多半是放错了文件。 |
| `UserPluginState` | 类型 | 22 | pending：第一次见到，等用户点「装上」；loaded：装上在跑；disabled：装过，用户在停用清单里关了； failed：点了装上但没起来；invalid：清单不对、编号和内置撞了这类，装不了。 |
| `UserPluginView` | 接口 | 24 |  |
| `UserThemeView` | 接口 | 34 |  |
| `userThemeProblem(name, css)` | 函数 | 46 | 主题文件能不能用；null 是能用。只放颜色变量：不许 |
| `isUserPluginViews(value)` | 函数 | 63 |  |

### `src/user-mcp.ts`

「我的\MCP」：用户自己接入的 MCP 服务器，一个服务器一份 .json。记忆页把它们列出来，派活起风这个成员时，把打开着的一起接给它；「我的\技能」也一起交给它，和风自带的技能进同一份索引。这个文件夹跟着记忆进 Git，所以密钥一律不收：字段名带密钥字样、地址里带密钥参数的整份不认。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `USER_MCP_DIR_ENV` | 常量 | 8 | 派活起风时，「我的\MCP」的位置经这个环境变量交给风成员。 |
| `EXTRA_SKILL_DIRS_ENV` | 常量 | 10 | 派活起风时，「我的\技能」这类额外的技能文件夹经这个环境变量交给风，几个之间用系统的路径分隔符隔开。 |
| `USER_MCP_MAX_BYTES` | 常量 | 12 | 一份服务器配置最大多少：几百个字就够，太大多半是放错了文件。 |
| `UserMcpServer` | 类型 | 14 |  |
| `UserMcpEntry` | 接口 | 18 |  |
| `isUserMcpEntry(value)` | 函数 | 52 | 记忆插件交来的一条是不是这个样子：界面只认长得对的。 |
| `isUserMcpFileName(file)` | 函数 | 66 | 是不是一份服务器配置：只认 .json，「说明.md」这类不算。 |
| `parseUserMcpFile(file, text)` | 函数 | 86 | 读一份服务器配置：写对了带上 server，写错了带上 problem；name、说明、开关能读出来的都带上，记忆页好列。 |
| `checkUserMcpEntries(entries)` | 函数 | 148 | 一个文件夹里的几份放到一起看：name 重了的，排在后面的那份算写错（风接服务器时 name 不能重复）。传进来的顺序就是列出来的顺序，调用方按文件名排好。 |
| `withUserMcpServers(dispatched, user)` | 函数 | 171 | 交给风的服务器清单：派活给的在前，用户打开着的接在后面。name 和派活给的重了，用派活给的那份（任务中心的工具不能被同名的顶掉），用户那份这次不接。返回的格式和派活给的一样，风原样读。 |

### `src/worktrees.ts`

工作副本契约：建、列、删、路径校验、写入撤销快照命令与状态/路径事件。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `WORKTREES_STORE_SERVICE` | 常量 | 3 | 工作副本契约：建、列、删、路径校验、写入撤销快照命令与状态/路径事件。 |
| `WORKTREES_COMMAND_EVENT` | 常量 | 4 |  |
| `WORKTREES_STATE_EVENT` | 常量 | 5 |  |
| `WORKTREES_PATH_EVENT` | 常量 | 6 |  |
| `WorktreeStatus` | 类型 | 8 |  |
| `WorktreePathResult` | 类型 | 9 |  |
| `WorktreeUndoKind` | 类型 | 12 | 工作副本动作的撤销记录；external 只登记明确不可撤回的动作。 |
| `WorktreeUndoRisk` | 类型 | 13 |  |
| `WorktreeUndoState` | 类型 | 14 |  |
| `WorktreeUndoItem` | 接口 | 16 |  |
| `WorktreeCheckpointItem` | 接口 | 53 | 开工或受控工具调用前的 git tree 检查点；选中它会把后续步骤一起撤回去。 |
| `WorktreeUndoPreview` | 接口 | 73 | 撤销检查点前的预览：文件清单、审批闸门和预览后版本校验值。 |
| `WorktreeRecord` | 接口 | 87 |  |
| `WorktreeMergeInfo` | 接口 | 105 |  |
| `WorktreeCheckpointAnchor` | 类型 | 121 | 找恢复点（findCheckpointBefore、findCheckpointForMessage）的回帧：找到的那条恢复点，或没找到的原因。原因只写原因本身，界面接「，文件退不了」、派活接「没能退回文件：」。 |
| `WorktreeUndoResultKind` | 类型 | 126 | 撤回结果：跟 notice 一样只随那一次状态发，不存库；界面按 resultId 去重，同一个结果只提示一次。 |
| `WorktreeUndoResult` | 接口 | 128 |  |
| `WorktreeUndoDetail` | 接口 | 142 | 撤回记录的前后全文：列表只截前 120 字，命令 undoDetail 取整段用于就地对比。beforeText 为 null 表示改之前没有这个文件。 |
| `WorktreesStateView` | 接口 | 148 |  |
| `WorktreesStateEvent` | 接口 | 183 |  |
| `WorktreesPathEvent` | 接口 | 189 |  |
| `parseWorktreesStateEvent(value)` | 函数 | 400 |  |
| `parseWorktreesPathEvent(value)` | 函数 | 469 |  |
