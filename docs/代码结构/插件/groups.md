# groups

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/groups`（包名 `@feng/groups`）

管理群、会话、消息和群工作区。

为什么这么做、怎么用：[README](../../../plugins/groups/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 帮手小组 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `groups:store` |
| 权限 | `host:saveFile` |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `avatar.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `AVATAR_KINDS` | 常量 | M8 头像纯逻辑：应用数据目录下的引用表，没上传时返回默认图标名。 |
| `DEFAULT_AVATAR_ICONS` | 常量 |  |
| `AVATAR_MIME_TYPES` | 常量 |  |
| `MAX_AVATAR_BYTES` | 常量 |  |
| `normalizeAvatarKind(kind)` | 函数 |  |
| `createAvatarState()` | 函数 |  |
| `setAvatar(state, input)` | 函数 | 只记引用；图片字节由服务端写到应用数据目录，不在这里碰用户目录。 |
| `getAvatar(state, kind, id)` | 函数 | 没上传过就返回图标名，由前端决定画什么；后端不返回默认图片字节。 |
| `validateAvatarUpload(input)` | 函数 |  |

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `mount()` | 函数 | iframe 入口留空：群的界面（群列表、新建群和群设置对话框）是进程内界面插件，在 client/ui/。 |

### `client/ui/GroupDialogs.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GroupDialogs()` | 函数 | 新建群和群设置两个对话框：开关由界面临时状态管，哪儿都能叫出来。 |

### `client/ui/GroupList.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GroupList()` | 函数 | 左栏：搜索、群、当前群下的对话、成员。当前群靠墨色竖线，当前对话靠底色加字重。 |

### `client/ui/GroupSettingsDialog.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GroupSettingsDialog({…})` | 函数 | 小组设置：打开时对着当前小组，改名、移出成员、删小组（管家小组不给删）都在这里。 |

### `client/ui/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 | 群：左栏的群列表和成员、新建群和群设置两个对话框；把群工作区作为服务给对话和审批插件用。 |

### `client/ui/parse.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `parseMember(value)` | 函数 |  |
| `parseGroup(value)` | 函数 |  |
| `parseSession(value)` | 函数 |  |
| `parseItem(value)` | 函数 |  |

### `client/ui/reducer.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `compareItems(left, right)` | 函数 |  |
| `mergeItems(current, incoming)` | 函数 | 新到的条目并进已有的：同编号取更新的那份，整体按发生先后排。 |
| `applyEvent(data, event)` | 函数 | 收一条基座事件，返回新状态；不认识的事件原样返回。 |
| `pendingInGroup(data, pending, groupId)` | 函数 | 一个群里还在等批准的卡数：群列表标「N 件待批」用；审批插件没装时是 0。 |

### `client/ui/rename-keys.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `renameKeyAction(key, composing)` | 函数 | 左栏对话改名框的按键：回车定下名字（输入法选字时的回车是选字，不算），Esc 放弃，别的键不管。 |

### `client/ui/send-failure.ts`

群聊里的命令没成时说人话：程序原始错误（英文、错误码、通道名）换成用户看得懂的原因；服务端给的已是中文日常话的去掉错误码原样说；认不出的保留原文，不替用户猜。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FailureKind` | 类型 | 原因分几种：等太久、后台没连上、群聊刚被关掉、服务端说了中文原因、认不出。 |
| `FailureReason` | 接口 | 一次失败的原因：哪种，和给人看的那句（不带句末句号）。 |
| `failureReason(error)` | 函数 | 把命令失败的错误换成一句原因。 |
| `SendAction` | 类型 | 发出去（send）还是排进队（enqueue）。 |
| `sendFailureText(action, error)` | 函数 | 发话或排队没成时输入框上方那句：原因加下一步，消息一直留在输入框里。 |

### `client/ui/session.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GroupDialog` | 类型 |  |
| `GroupError` | 接口 | 群管理命令被后端拒了：原因原样留着；编号每来一次加一，同一句话连着被拒也认得出是新的一次。 |
| `UiState` | 接口 |  |
| `newId(prefix)` | 函数 |  |
| `useWorkspace()` | 函数 |  |
| `useWorkspace(selector)` | 函数 |  |
| `useWorkspace(selector)` | 函数 |  |
| `useWorkspaceService()` | 函数 |  |
| `useUi(selector)` | 函数 |  |
| `useLookOf()` | 函数 |  |
| `usePendingCards()` | 函数 | 审批插件装着时的待批卡（新来的在上）；没装就是空的。 |
| `switchGroup(groupId)` | 函数 | 换到别的群：中栏回到那个群里你最后打开的对话（还在、没归档才算），没有就是它最近的那条；上一个群里点开的、新建到一半的对话不带过去。 |
| `createGroup(name, members)` | 函数 |  |
| `manageGroup(payload)` | 函数 | 改小组名、移出成员、删小组：后端不回结果，办成看紧跟着推来的状态，被拒看 ui 里的 groupError。 |
| `lastGroupError()` | 函数 | 最近一次被后端拒的群管理命令原因，没有就是 null。 |
| `leaveDeletedGroup()` | 函数 | 删掉当前小组后调：中栏停着的对话已经跟着小组没了，放下它，回到后端挪好的当前小组最近的那条。 |
| `setRoles(groupId, roles)` | 函数 |  |
| `startGroups(host)` | 函数 | 装上：建仓库、登记工作区服务和两个对话框命令、接群事件，再向后端要一次全量状态。 |
| `openSession(sessionId)` | 函数 | 打开某个对话（含已归档的）：中栏跟过去，并向后端要这一条的消息页。 |
| `jumpToSession(sessionId)` | 函数 | 跨群也先等切群完成，再打开目标对话；找不到时刷新快照并出提示条。 |
| `startNewSession()` | 函数 | 新对话：中栏换空白，左栏临时出一行；发出第一句才真建，一句不发切走就没了。 |
| `renameSession(sessionId, title)` | 函数 |  |
| `restoreSession(sessionId)` | 函数 |  |
| `trashSessionAndSwitch(sessionId)` | 函数 | 删对话：先进「最近删除」，7 天内能恢复。删的是当前对话就先换到下一条。 |
| `untrashSession(sessionId)` | 函数 | 从「最近删除」拿回来。 |
| `purgeSession(sessionId)` | 函数 | 在「最近删除」里彻底删掉一个，连消息一起删，找不回。 |
| `emptyTrash()` | 函数 | 清空「最近删除」。 |
| `archiveSessionAndSwitch(sessionId)` | 函数 | 归档一个对话。归档的是当前对话时，先按「本群最近更新、未归档」挑下一条；一个不剩就进新对话。挑下一条这件事只能在前端按 currentSessionId 的口径算，后端的 activeGroupId 是另一个口径（见调研卡 S24 第 9 条）。 |
| `searchSessions(keyword)` | 函数 |  |
| `clearSearch()` | 函数 |  |

### `client/ui/status.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `LiveStatus()` | 函数 | 顶栏那句里关于成员的一段：几个在回话，或者都空着；后面接 S25 的通知和用量。 |

### `drafts.mjs`

输入框里还没发的话：按会话各存一份，界面每停一下手就交过来；发出去或删空了就清掉，重启后还在。键是群会话号；还没发第一句的新会话没有会话号，用「new:群编号」。纯逻辑：不发事件，服务端存完不推状态（界面手里就是最新的那份）。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `draftKey(sessionId, groupId)` | 函数 | 草稿的键：有会话号用会话号，新会话用群编号；两个都没有返回空串（不存）。 |
| `normalizeDraft(value)` | 函数 | 整理成能存的样子；没字也没附件返回 null。 |
| `draftOf(state, key)` | 函数 |  |
| `setDraft(state, key, value)` | 函数 | 存一份；删空了等于清掉。 |
| `clearDraft(state, key)` | 函数 |  |
| `draftEntries(state)` | 函数 | 全部草稿：落盘按键一份份存。 |

### `fork-context.mjs`

分出去的会话（分叉、旁问、从摘要新开）里，成员那边是一条全新的会话，不知道分出来之前说过什么。给每个成员发头一句话时，把分出来之前的对话按「谁：说了什么」拼在前面，成员接着往下说。「回到这句之前」（收起）也一样：成员那边重开会话，头一回收到的话前面带上没被收起的历史。只带你说的、成员回的和摘要；工具调用、思考、计划不带。太长只留最近的一段。纯逻辑：不发事件。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FORK_CONTEXT_MAX_CHARS` | 常量 | 前情最多带这么多字：再长成员读着费劲，也挤占它的上下文。 |
| `forkTranscript(state, session, labelOf, skipMessageId)` | 函数 | 分出来之前的对话，拼成一段给成员看的文字；不是分出去的会话、没有可带的话返回空串。 skipMessageId 是正要说的这句：它已经记进会话了，不能再当前情带一遍。 |
| `sideForkSource(state, session, options)` | 函数 | 侧边分叉要带走的前情：原会话最近一条压缩摘要（没有就从头）起、到分叉点（含）的全部对话，顺序和原会话发请求时一致，侧边会话的请求前缀因此和原会话逐字相同。 summary 由调用方放成一条「摘要」系统消息，messages 原样复制进侧边会话；收起的条目不进来（和 rewindTranscript 一个道理：那几句原会话自己也不再往下带）。 options.toMessageId 是分叉点那句；找不到给 null。 |
| `withForkContext(state, conversationId, memberId, text, labelOf, skipMessageId)` | 函数 | 发给这个成员的那句话：会话是分出来的、成员在这里还没回过话，就在前面带上分出来之前的对话；否则原样。 skipMessageId 是正要说的这句，前情里不带它。 |
| `rewindTranscript(state, session, labelOf, skipMessageId)` | 函数 | 收起（回到这句之前）之后还会带上的历史：这个会话里没被收起的话，按「谁：说了什么」拼成一段。收起的条目和正要说的这句都不进来；一句都没留下（比如从第一句收起）返回空串。 |
| `withRewindContext(state, conversationId, text, labelOf, skipMessageId)` | 函数 | 收起之后头一回发给这个成员的话：前面带上没收起的历史，收起的条目不带；没有可带的历史就原样发（成员的旧会话照旧要关掉，那句由调用方发）。 |

### `mentions.mjs`

M18 组播点名解析（纯函数）。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `normalizeMemberStatus(value)` | 函数 | 内部统一用 idle / busy / offline；中文状态与常见英文别名都收进来。 |
| `normalizeGroupMembers(value)` | 函数 | 群成员既可能是字符串编号，也可能是带状态/工作副本编号的对象；统一成解析器要的形状。 |
| `resolveMentions(textValue, members)` | 函数 | 解析一条群消息。 |

### `persist.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GROUPS_STORE_SERVICE` | 常量 | 和存储包的 GROUPS_STORE_SERVICE 同值；群服务的清单 requires 里写了它。 |
| `EXPIRED_BY_RESTART` | 常量 | 重启时还挂着等你批的那一步：提它的成员那一轮已经断了，签条改成已失效，记下是重启弄的，界面照它说。 |
| `createGroupsPersistence(store)` | 函数 |  |

### `queue.mjs`

排队等发（规格 01 S19）：有成员在回话时你回车发的话先排在这里，这个会话里的成员都回完了按顺序一句句发。成员这一轮停下了（你点了停止，或者风重启过）就不自动发，排着的话留着等你发、改、删；重启后还在，由落盘那边读回来放回原会话。纯逻辑：不发事件，服务端拿结果去发话、推状态。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `queueEntries(state)` | 函数 | 全部会话排着的话：落盘按会话一份份存。 |
| `restoreQueue(state, sessionId, items)` | 函数 | 重启后放回上次没发的：只收带正文的；编号接着往后排，新排的话不会和读回来的撞号。 |
| `queueOf(state, sessionId)` | 函数 | 这个群会话里排着的话，先发的在前。 |
| `queueView(state, sessionId)` | 函数 | 推给界面的那份：编号和正文。 |
| `enqueue(state, record)` | 函数 | 排一句：记下发话要的全部参数，轮到它时照原样发。 |
| `takeQueued(state, sessionId, id)` | 函数 | 拿出一句：不给编号就拿最前面那句；没有返回 null。 |
| `putBack(state, sessionId, item)` | 函数 | 发不出去的那句放回最前面，留着让你改或删。 |
| `editQueued(state, sessionId, id, text)` | 函数 | 改一句；删空了等于不改。 |
| `moveQueued(state, sessionId, id, to)` | 函数 | 把一句挪到第 to 位（从 0 数）；出界或原地不动返回 false。 |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default(ctx, resources)` | 函数 | apply 的第二个参数是内核下发的 resources；头像写到插件私有数据目录（dirs.pluginData/groups）。开发态是 运行数据/缓存/插件数据/groups，打包后是 exe 旁的 数据/缓存/插件数据/groups。 |

### `state.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PAGE_SIZE` | 常量 |  |
| `ROLE_TABLE` | 常量 |  |
| `normalizeGroupRoles(roles)` | 函数 | 老叫法换成现在的名字；不认识的照旧返回，接着按 ROLE_TABLE 过滤。 |
| `DEFAULT_GROUP_NAME` | 常量 | 第一次打开自动建的那个群叫什么：界面以后可能改字，先在这里定。 |
| `ACTIVITY_STATES` | 常量 |  |
| `MESSAGE_SORTS` | 常量 |  |
| `AVATAR_KINDS` | 常量 |  |
| `ensureSessionTitles(state)` | 函数 | 老数据里没有标题的会话，读取时按用户首句补一次；没有用户首句就写「新对话」。 |
| `createGroupState(now)` | 函数 |  |
| `createGroup(state, input)` | 函数 |  |
| `butlerMemberOf(members)` | 函数 | 名单里哪个是管家：注册表带了角色就按角色认，其次按编号或显示名，都没有就取第一位。 |
| `hasGroupHistory(state)` | 函数 | 库里建过群没有：现在有群，或者以前自动建过（删光了也不再建）。 |
| `createDefaultGroup(state, members)` | 函数 | 第一次打开就有一个能直接打字的对话：成员名单第一次到达、库里从来没建过群时，建「主对话」，只放管家，角色照 createGroup 默认，再建一个空会话设为当前。名单还没到、已经有群、或以前建过，返回 null 什么都不做。 |
| `switchGroup(state, groupId)` | 函数 | 切群只是改当前指针，两个群的数据互不影响，来回切不重开服务。 |
| `activeGroup(state)` | 函数 |  |
| `setGroupRoles(state, groupId, roles)` | 函数 |  |
| `createSession(state, input)` | 函数 |  |
| `renameSession(state, sessionId, title)` | 函数 |  |
| `searchSessions(state, keyword)` | 函数 |  |
| `archiveSession(state, sessionId)` | 函数 |  |
| `TRASH_KEEP_MS` | 常量 | 「最近删除」里留多久才彻底删：7 天，够回头找，又不让删掉的东西一直占着。 |
| `trashSession(state, sessionId, now)` | 函数 | 删会话先进「最近删除」：列表里不显示，7 天内能恢复。成员还在回话时不删，返回 null。 |
| `untrashSession(state, sessionId)` | 函数 | 从「最近删除」拿回来，回到原来所在的列表（归档的还在归档里）。 |
| `expiredTrash(state, now, keepMs)` | 函数 | 「最近删除」里放满保留期的会话编号，到点彻底删。 |
| `deleteSession(state, sessionId)` | 函数 | 彻底删掉一个会话：消息、收件箱、压缩记录、草稿和排队等发一起删，找不回。成员还在这个会话里回话时不删，返回 null。 |
| `restoreSession(state, sessionId)` | 函数 |  |
| `appendMessage(state, input)` | 函数 | 消息入库后按游标分页：取「早于 cursor」的最近 30 条，再按时间从小到大给出。 |
| `appendHandoff(state, input)` | 函数 | S28：换成员接手时先落一条接手提示。它是新成员那一轮的第一块，提要原文与上一位是谁都带在 detail 里，界面照它画，不再另写一份摘要。 |
| `listMessages(state, options)` | 函数 |  |
| `forkSession(state, input)` | 函数 | M16：从指定消息（含）之前复制出新会话，消息另编号，两边之后互不影响。轮次和细节跟着复制，时间线照旧按轮分块；成员那边是新会话，头一句话由 fork-context.mjs 带上前情。 mode: 'side' 是侧边会话：只带原会话最近一条压缩摘要和它之后到分叉点的全部对话，记 kind: 'side'。 |
| `forkSessionFromSummary(state, input)` | 函数 | M16：从调用方给的摘要新开会话，只放一条系统消息，不调模型。 mode: 'side' 是侧边会话：给的摘要当最近一条摘要，后面接原会话摘要之后的全部对话。 |
| `rewindSession(state, input)` | 函数 | 帮手小组：把某条消息（含）之后的时间线标成已收起（rewound）。内容不删，只折叠，界面随时能展开；会话记下收起时间、这次新收起的条数和要补上下文的成员编号列表。再收起一次时只把还没标过的标上，messageId 找不到回错。 |
| `listSessionsByMember(state, memberId)` | 函数 | M16：按成员列出其说过话的会话，最近更新的排前面。 |
| `searchHistory(state, keyword)` | 函数 | M16：按消息正文关键字搜索，命中处前后各留一小段原文。 |
| `sideQuestion(state, input)` | 函数 | M16：侧边提问只快照主会话到此刻的消息，不写回、不落盘。 |
| `closeSideQuestion(state, sessionId)` | 函数 | M16：清掉侧边提问在内存里的快照；不给会话号就全清，返回清掉的个数。 |
| `relayToSource(state, input)` | 函数 | 侧边会话往 sourceSessionId 指向的原会话捎一句话：原会话在跑时先排队，跑完这一轮再收进去。只认 kind: 'side' 的会话，方向只有侧边 → 原会话；正文注明是哪条侧边会话捎来的。 |
| `relayEntries(state, sourceSessionId)` | 函数 | 原会话攒着的捎话，先捎的在前；只查看不拿走，发出去了再由 dropRelays 清掉。 |
| `dropRelays(state, sourceSessionId)` | 函数 | 捎话已经送进原会话，把攒着的那份清掉。 |
| `pageMessages(state, options)` | 函数 |  |
| `upsertInbox(state, input)` | 函数 |  |
| `markInboxRead(state, ids)` | 函数 |  |
| `viewInbox(state)` | 函数 |  |
| `recordUsage(state, input)` | 函数 |  |
| `recordSessionEnv(state, input)` | 函数 | 会话环境：acp-driver 发来的 session/env，按成员记最新一份，右栏「环境」组从这个字段读。 |
| `recordCompaction(state, input)` | 函数 |  |
| `usageView(state)` | 函数 |  |
| `openPreview(state, input)` | 函数 | 预览窗格只认一个实例：多次 open 换源，不 new 第二个，也不崩。 |
| `previewView(state)` | 函数 |  |
| `uploadAvatar(state, input)` | 函数 |  |
| `avatarView(state, kind, id)` | 函数 |  |
| `isMemberPaused(state, memberId)` | 函数 |  |
| `beginMemberPause(state, memberId, now)` | 函数 |  |
| `recordMemberPauseStop(state, memberId)` | 函数 |  |
| `recordMemberPauseBlocked(state, memberId)` | 函数 |  |
| `memberLabelOf(state, memberId)` | 函数 |  |
| `endMemberPause(state, memberId, now)` | 函数 |  |
| `viewState(state, sessionId)` | 函数 |  |

### `timeline.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `memberSessionKey(conversationId, memberId)` | 函数 | 群聊里一句话发给某个成员时，驱动那边的会话编号：同一群会话里每个成员各占一条。 |
| `runningMembers(state, sessionId)` | 函数 | 这个群会话里还在回话的成员编号（发出去还没收到完成或停止的）。 |
| `lastRound(state, sessionId, memberId)` | 函数 | 这个成员在这个群会话里用过的最大轮次。驱动每次起成员都从 0 数，发话时带上它，让驱动接着往后数：重启应用后的新回话不会跟库里的旧轮次撞号、并进旧块。 |
| `markRunning(state, sessionId, memberIds)` | 函数 | 发出去一句记一笔：同一成员手上可能压着好几句（Ctrl+回车不排队，成员按到达顺序一句句回），回完或停下一句减一笔，减到 0 才算回完，排着的话这时才接着发。 |
| `applyMemberUpdate(state, input, now)` | 函数 | 归并一条 member/update，返回新建或改动的条目；不该进时间线的返回 null。群会话编号取 conversationId，没有时退回 ACP 会话号（不经群聊发起的老路子）。 |
| `finishMemberTurn(state, input)` | 函数 | 成员这一轮完成或停下：它在这个会话里还在长的条目定稿，并从「在回话」里拿掉。 |
| `recipientsFor(state, input)` | 函数 | 收件人：点名 → 调用方给的 → 分工规则的默认成员（在岗）→ 上一个回话的 → 群里第一个成员。 |
| `sendMessage(state, input, now)` | 函数 | 用户在输入框发一句话：没有会话就按这句话新开一个；记下用户这条，算出发给谁。返回 null 表示没有可发的正文或没有收件人，调用方据此提示，不发命令。 |
| `approvalItem(state, approvalId)` | 函数 | 审批卡对应的那次工具调用：拒绝时把理由发回给提这件事的成员要用。 |
