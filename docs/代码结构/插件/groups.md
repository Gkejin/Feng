# groups

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/groups`（包名 `@feng/groups`）

管理群、会话、消息和群工作区。服务端收 `groups/command`，发 `groups/state` 与增量 `groups/timeline`，并向界面提供 `groups.workspace`。

## 功能

出处：[docs/功能/groups.json](../../功能/groups.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 新建帮手小组：起名、挑选群成员 | 左栏「新建」、命令面板「新建帮手小组」 | `m8-groups.spec.ts`、`o2-main-chain.spec.ts`、`all-plugins-start.spec.ts` | 无 |
| 对话列表管理：新建对话、自动命名、切换、按标题搜索、归档与恢复已归档对话 | 左栏对话列表、命令面板「新对话」「恢复正在看的已归档对话」 | `m8-groups.spec.ts`、`m8-s24.spec.ts`、`o2-main-chain.spec.ts`、`o3-main-chain.spec.ts` | 无 |
| 换成员接手提示：展开交接提要并跨群跳回上一位成员的对话 | 中栏时间线接手提示卡 | `m9-handoff.spec.ts`、`m9-handoff-shots.spec.ts`、`m9-session-jump.spec.ts` | 无 |
| 左栏单独暂停与恢复某位成员接话并提示暂停时长 | 左栏成员暂停/恢复控制 | `m9-member-pause.spec.ts`、`m9-member-pause-shots.spec.ts` | 无 |
| 群聊停滞提醒：成员回话长时间无新事件时弹出停滞条并可一键停止 | 中栏时间线末尾停滞提醒条 | `watch-alert.spec.ts` | 无 |
| 通知收件箱：顶栏查看未读提醒与审批通知、按页签切换，点一条一键跳到目标对话并支持返回原处 | 顶栏「通知」按钮、命令面板「通知」 | `m8-s25.spec.ts`、`m9-command-palette.spec.ts`、`m8-groups.spec.ts` | M-通知收件箱 |
| 小组设置改名、移出成员、换头像（小组和每位成员都能换，图片先缩成 128 像素见方再交群插件存） | 中栏顶栏「小组设置」 | `groups-bulk-delete.spec.ts` | M-小组改名移出 |
| 删除整个小组：连同里面的对话一起彻底删，管家小组不能删，原地二次确认；指向这个小组和它对话的通知一起清掉（删进最近删除、彻底删的对话同样不留通知） | 小组设置「删除小组」 | `groups-bulk-delete.spec.ts` | M-删小组 |
| 删除单个对话：先进「最近删除」，7 天内能恢复；提示条出在窗口底部提示栈、不夹在小组列表里，点撤销拿回来并在中栏跳回这条对话 | 左栏对话行「⋯」或右键菜单「删除」 | `groups-bulk-delete.spec.ts` | M-单删撤销 |
| 勾选删除：对话列表「选择」后勾选多个（可全选）一起删，底部提示条整批撤销；删时正看着的那条在里面，撤销后中栏跳回它 | 左栏对话列表顶上「选择」 | `groups-bulk-delete.spec.ts` | M-勾选删除撤销 |
| 全部删除：把当前小组的全部对话（连归档的）一次移到最近删除，小组留着，可整批撤销 | 左栏对话列表顶上「全部删除」 | `groups-bulk-delete.spec.ts`、`real-data-open.spec.ts` | M-全部删除 |
| 最近删除：恢复、单个彻底删、清空当前小组的最近删除；不再按 7 天自动彻底删，下次打开时整批并进归档（G3） | 左栏对话列表底部「最近删除 N 个」 | `groups-bulk-delete.spec.ts` | M-清空最近删除 |

## 要点

- 建群、切群；成员名单经注册表事件获取，同名显示成员去重。
- 会话自动命名、改名、归档恢复；删除相关的动作见上面「功能」各条。为什么做批量删除：派活会在管家小组里留下大量对话，一条条删不现实。右键菜单出在鼠标处。消息按游标每次加载 30 条，支持按成员查历史。左栏一个搜索框同时搜会话标题和消息正文，正文命中给最近的 30 句，点一句跳到那条消息。
- 从某句或从摘要分出新会话：时间线连轮次和细节一起复制，审批签条不跟过去；成员在新会话里是全新的一条，头一回收到的话前面带上分出来之前的对话（只带你说的、成员回的和摘要，最多 2 万字）。界面的旁问也是分出一个会话去问，标题写「旁问：…」，原会话不动。
- 侧边会话分叉（`mode: 'side'`）：只带原会话最近一条压缩摘要和摘要之后到分叉点的全部对话，请求前缀和原会话逐字相同；新会话记 `sourceSessionId` 和 `kind: 'side'`，kind 经 `group_extras` 落盘，重启后仍是侧边会话。
- 发话按 `@成员`、`@all`、`@idle`、调用方指定、上一回复成员、群内首位成员依次选收件人；每个成员使用独立 ACP 会话并携带最大轮次。
- 忙时排队、立即发送、修改、删除和调整顺序；全部回完后自动发下一条，停止后或风重启后不自动发，排着的话留着等你发、改、删。队列跨重启保存，读回后编号接着往后排。
- 发话发进中栏正在看的会话；临时新会话发第一句时新开一个会话并停在它上面。
- 输入框草稿按会话存（还没发第一句的新会话按群存一份），界面停手后经 `saveDraft` 交来，只存不推；发出去才清，发不出去时留着。
- 按发送句数统计在回话成员，支持停止、单成员暂停与恢复；暂停命令由成员连接排队重放。
- 将流式回复按成员和轮次归并，工具调用、审批进度、计划和用量更新只推变化条目；拒绝理由可作为用户下一句话发回成员。
- 群、会话（含分叉来源、侧边会话种类和归档时刻）、消息，以及排队、草稿、没读的通知、用量、压缩记录、预览经 `groups:store` 落盘；启动时恢复，把未完成回复标为定稿，把还在等你批的签条标为已失效并在通知记一条你没回复的，打开最近有动静的群。头像引用由基座按头像事件存进 `avatar_refs`。
- 左栏提供群、会话和消息搜索、成员状态、暂停恢复和待批数；提供新建群、群设置、新会话和通知命令，支持跨群会话跳转。
- 群设置改名最多 40 字；管家群不给删，群里有会话在跑时不删、正在回话的成员不移，被拒的原因原样显示在出错的那一处。
- 导出只拼 Markdown 正文、按请求编号交回，存到哪由窗口壳的另存为决定，文件由壳覆盖写。后端另有预览、头像命令，和只拍快照不问成员的 `sideQuestion`（界面不用它）。
- 权限档和会话工作区（G2）：会话可单独定档（`permissionTier`：`read-only` 仅可查看、`workspace-write` 工作区内修改、`full` 完全权限；不定就跟设置 `security.defaultPermissionTier`，默认工作区内修改），可绑一个或几个本机文件夹（`workspaces`，最多 8 个，只收绝对路径）。命令 `setSessionPermission {sessionId, permissionTier}`（传空回到跟默认）、`setSessionWorkspaces {sessionId, workspaces}`；状态里的会话直接带这两项。每次发话给驱动的 `prompt` 带上实际档位、工作区，绑了工作区再带 `cwd`（第一个工作区）。换工作区后，说过话的成员下一句先关掉旧会话、在新文件夹里重开，前情照「收起后接上」补回。两项存 group_extras 的 `sessionScope`，老会话没存就是跟默认、没绑。契约在 `packages/contracts/src/session-scope.ts`。
- 会话模型（G3）：会话直接带 `origin`（`main` 主会话、`dispatched` 派出会话、`side` 侧边会话）、`members`、`primaryMemberId`（新建时接的成员，没点名先发给它）、`dispatchedBy` 和 `mainSessionId`（派出会话的派出方和所属主会话）、`legacyGroupName`（升级前所在小组）。命令 `newSession {id?, memberId?, title?}` 新建一个会话交给设置 `sessions.defaultMember`（默认风）；`archiveSessions {sessionIds}` 归档；`purgeArchived {sessionIds}` 只删已归档的；`purgeSession` 只删已归档、在最近删除里或一句话都没有的会话。`openDispatchSession` 带 `memberId`、`mainSessionId` 时记成派出会话。第一轮回完用风的模型（设置 `feng.model`）起标题，只试一次，失败留首句截出的临时名，人改过名的不动。`searchSessions` 的状态多带 `hits`：命中句前后文、高亮位置、消息在会话里第几条、在不在归档。字段存 group_extras 的 `sessionModel`；读库时老数据升级：最近删除并进归档（归档时刻取删除时刻）、补成员和来路、首启群名和角色里的旧名字换成「主助手」，可以反复跑，一个会话一条消息都不删。老会话不补 `primaryMemberId`，收件人照旧。小组仍是库里的存放层，界面不再显示。契约在 `packages/contracts/src/session-model.ts`。
- 会话模式（G8）：会话带 `mode`（`normal` 普通、`plan` 计划、`goal` 目标；没有就是普通）。命令 `setSessionMode {sessionId, mode, objective?, maxRounds?}`，下一句发话起生效。计划模式：你发的每句话交给成员前带上计划说明（`PLAN_PREAMBLE`），这一轮回完把成员报的计划（ACP plan 更新；没报就从回话里认「1. …」「- …」这样的分步）用审批的 `plan` 命令出计划卡，会话记 `planCard`；你批准（审批发 `allowed: true` 的决定）就替你回「按计划做」，要改就把意见发回成员并在下一轮回完再交一张卡。目标模式：没设目标时你发的第一句就是目标，第一句前带目标说明（每轮结尾写「[目标已达成]」「[继续]」「[需要你决定]」），一轮回完按判定自动接着发下一轮，达成、要你决定、到最大轮数（默认设置 `chat.goalMaxRounds`，20 轮）、你点停止或成员出错就停，并在时间线留一句。模式替你发的话照你发话的路记进时间线，消息 `detail.auto` 标 `goal` 或 `plan`。会话里的 `goal` 带目标、最大轮数、已跑几轮和状态（`running`/`achieved`/`exhausted`/`blocked`/`stopped`）。字段存 group_extras 的 `sessionMode`，重启前还在推进的目标读回记成停下。契约在 `packages/contracts/src/chat-mode.ts`。
- 派活开的对话：派活按任务标题开好对话（`openDispatchSession`），带了派给成员的原话就记成用户这边的一句（`appendDispatchPrompt`），紧挨着重发同一句不记两遍，标题仍是任务标题
- 左栏「最近删除」：默认收起，「放满 7 天自动彻底删除」放进开关的悬停提示，展开后只有「清空最近删除」和列表；点对话、切小组、跳到消息都会先关掉中栏开着的整页，回到对话。
- 新建小组的成员清单不列这台电脑上没装的成员；状态栏那段把正打开的对话报给通知（`setViewingSession`），那个对话的新回复和进展随到随清（走查 27、56）

## 计划开发

- 界面接上权限档选择和会话工作区（输入框旁档位、选文件夹、撤掉底栏「禁止改文件」），归「接上后端的界面」那个 PR。
- 左栏接上会话模型（新建直接开会话、主会话和派出会话分开列、已归档入口、删除改成归档、去掉最近删除列表），归「接上后端的界面」那个 PR。
- 群状态仍携带全部群和会话元数据，尚未裁剪为当前群并增量推送。
- 模式切换、目标进度、计划卡和问答卡的界面归「接上后端的界面」那个 PR（走查 97、99）。
- 换好的头像目前只在小组设置里当场看得到：群插件不把头像图片交回界面、头像更新事件也不转给窗口，时间线和成员条上的头像要等外壳给「读头像图片」的接口后再换上。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 帮手小组 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `groups:store` |
| 权限 | `host:saveFile`、`host:modelServicesCall` |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `groups/state`（`server/index.mjs:280`）
- `groups/timeline`（`server/index.mjs:305`）
- `acp/command`（`server/index.mjs:319`）
- `dispatch/command`（`server/index.mjs:459`）
- `approvals/command`（`server/index.mjs:670`）
- `groups/preview`（`server/index.mjs:732`）
- `groups/session-deleted`（`server/index.mjs:797`）：插件之间不碰对方数据：只报「这个会话没了、里面有谁」，各插件自己清自己的文件和登记。
- `groups/running-stale-alert`（`server/index.mjs:919`）
- `avatar/updated`（`server/index.mjs:1418`）
- `member-registry/command`（`server/index.mjs:1679`）：注册表比群服务先装好时，靠这一句要名单；后装好时它装好那一刻自己会报一次。

订阅的事件（`ctx.on`）：

- `dispatch/state`（`server/index.mjs:435`）
- `groups/command`（`server/index.mjs:935`）
- `member/update`（`server/index.mjs:1444`）
- `approvals/decision`（`server/index.mjs:1472`）：拒绝时写了理由：理由作为用户的下一句话发回给提这件事的成员，落在同一个会话里。
- `approvals/state`（`server/index.mjs:1503`）：窗口不在时定不了的、成员退出后失效的卡，进收件箱「等你回复」，不再无声消失。
- `acp/pause`（`server/index.mjs:1527`）
- `member/attention`（`server/index.mjs:1548`）
- `usage/updated`（`server/index.mjs:1623`）
- `session/env`（`server/index.mjs:1640`）
- `context/compacted`（`server/index.mjs:1646`）
- `render-run/state`（`server/index.mjs:1658`）
- `member-registry/state`（`server/index.mjs:1673`）
- `groups/state`（`server/index.mjs:258`）
- `groups/timeline`（`server/index.mjs:283`）
- `acp/command`（`server/index.mjs:297`）
- `dispatch/command`（`server/index.mjs:425`）
- `groups/preview`（`server/index.mjs:600`）
- `groups/session-deleted`（`server/index.mjs:665`）：插件之间不碰对方数据：只报「这个会话没了、里面有谁」，各插件自己清自己的文件和登记。
- `groups/running-stale-alert`（`server/index.mjs:749`）
- `avatar/updated`（`server/index.mjs:1183`）
- `member-registry/command`（`server/index.mjs:1439`）：注册表比群服务先装好时，靠这一句要名单；后装好时它装好那一刻自己会报一次。
- `dispatch/state`（`server/index.mjs:401`）
- `groups/command`（`server/index.mjs:765`）
- `member/update`（`server/index.mjs:1209`）
- `approvals/decision`（`server/index.mjs:1237`）：拒绝时写了理由：理由作为用户的下一句话发回给提这件事的成员，落在同一个会话里。
- `approvals/state`（`server/index.mjs:1267`）：窗口不在时定不了的、成员退出后失效的卡，进收件箱「等你回复」，不再无声消失。
- `acp/pause`（`server/index.mjs:1291`）
- `member/attention`（`server/index.mjs:1312`）
- `usage/updated`（`server/index.mjs:1383`）
- `session/env`（`server/index.mjs:1400`）
- `context/compacted`（`server/index.mjs:1406`）
- `render-run/state`（`server/index.mjs:1418`）
- `member-registry/state`（`server/index.mjs:1433`）

## 文件

### `avatar.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `AVATAR_KINDS` | 常量 | 2 | M8 头像纯逻辑：应用数据目录下的引用表，没上传时返回默认图标名。 |
| `DEFAULT_AVATAR_ICONS` | 常量 | 3 |  |
| `AVATAR_MIME_TYPES` | 常量 | 9 |  |
| `MAX_AVATAR_BYTES` | 常量 | 16 |  |
| `normalizeAvatarKind(kind)` | 函数 | 26 |  |
| `createAvatarState()` | 函数 | 31 |  |
| `setAvatar(state, input)` | 函数 | 36 | 只记引用；图片字节由服务端写到应用数据目录，不在这里碰用户目录。 |
| `getAvatar(state, kind, id)` | 函数 | 55 | 没上传过就返回图标名，由前端决定画什么；后端不返回默认图片字节。 |
| `validateAvatarUpload(input)` | 函数 | 69 |  |

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | iframe 入口留空：群的界面（群列表、新建群和群设置对话框）是进程内界面插件，在 client/ui/。 |

### `client/ui/avatar-upload.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `AvatarKind` | 类型 | 10 | 和后端 AVATAR_KINDS 一一对应：风自己、在册的官方成员、自加的成员、小组。 |
| `AVATAR_EDGE` | 常量 | 15 | 缩成多大的见方小图。 |
| `AVATAR_BASE64_LIMIT` | 常量 | 17 | 交后端的 base64 最多这么长：命令通道 64 KB 封顶，留出别的字段的位置。 |
| `avatarKindOf(memberId)` | 函数 | 22 | 成员该记成哪一种头像：风自己、在册名单里的官方成员、别的都是自加的。 |
| `canHaveAvatar(id)` | 函数 | 28 | 这个编号后端收不收：收不了的不给换头像的入口。 |
| `splitDataUrl(url)` | 函数 | 33 | 数据网址拆成类型和 base64 正文。 |
| `uploadedAt(view)` | 函数 | 41 | 基座回的头像视图：是不是换过，换的时刻。 |
| `avatarImages` | 常量 | 49 | 这次打开期间换上的图：种类加编号 → 数据网址。 |
| `avatarKey(kind, id)` | 函数 | 53 |  |
| `uploadAvatar(input)` | 函数 | 109 | 换一张头像：缩图、交后端、确认存上了；存上了把图记进 avatarImages，没存上抛出原因。后端换好只发一条不转给界面的事件，所以再问基座：来源变成「换过」、时刻不早于这次才算数。 |

### `client/ui/AvatarButton.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `AvatarFace({…})` | 函数 | 15 | 换过就画换上的图，没换过画原来的印章。 |
| `AvatarButton({…})` | 函数 | 32 |  |

### `client/ui/GroupDialogs.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GroupDialogs()` | 函数 | 132 | 新建群和群设置两个对话框：开关由界面临时状态管，哪儿都能叫出来。 |

### `client/ui/GroupList.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GroupList()` | 函数 | 141 | 左栏：搜索、群、当前群下的对话、成员。当前群靠墨色竖线，当前对话靠底色加字重。 |

### `client/ui/GroupSettingsDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GroupSettingsDialog({…})` | 函数 | 39 | 小组设置：打开时对着当前小组，改名、移出成员、删小组（管家小组不给删）都在这里。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 13 | 群：左栏的群列表和成员、新建群和群设置两个对话框、消息流末尾的停滞提醒；把群工作区作为服务给对话和审批插件用。 |

### `client/ui/parse.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `parseMember(value)` | 函数 | 13 |  |
| `parseGroup(value)` | 函数 | 26 |  |
| `parseSession(value)` | 函数 | 45 |  |
| `parseItem(value)` | 函数 | 67 |  |

### `client/ui/reducer.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `compareItems(left, right)` | 函数 | 24 |  |
| `mergeItems(current, incoming)` | 函数 | 38 | 新到的条目并进已有的：同编号取更新的那份，整体按发生先后排。 |
| `applyEvent(data, event)` | 函数 | 250 | 收一条基座事件，返回新状态；不认识的事件原样返回。 |
| `pendingInGroup(data, pending, groupId)` | 函数 | 262 | 一个群里还在等批准的卡数：群列表标「N 件待批」用；审批插件没装时是 0。 |

### `client/ui/rename-keys.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `renameKeyAction(key, composing)` | 函数 | 2 | 左栏对话改名框的按键：回车定下名字（输入法选字时的回车是选字，不算），Esc 放弃，别的键不管。 |

### `client/ui/send-failure.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FailureKind` | 类型 | 8 | 原因分几种：等太久、后台没连上、群聊刚被关掉、服务端说了中文原因、认不出。 |
| `FailureReason` | 接口 | 11 | 一次失败的原因：哪种，和给人看的那句（不带句末句号）。 |
| `failureReason(error)` | 函数 | 32 | 把命令失败的错误换成一句原因。 |
| `SendAction` | 类型 | 46 | 发出去（send）还是排进队（enqueue）。 |
| `sendFailureText(action, error)` | 函数 | 66 | 发话或排队没成时输入框上方那句：原因加下一步，消息一直留在输入框里。 |

### `client/ui/session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GroupDialog` | 类型 | 42 |  |
| `GroupError` | 接口 | 45 | 群管理命令被后端拒了：原因原样留着；编号每来一次加一，同一句话连着被拒也认得出是新的一次。 |
| `UiState` | 接口 | 50 |  |
| `FORK_FAILED` | 常量 | 86 | 后端没分出新对话时的说法：调用方接在「没能…：」「没问出去：」后面。 |
| `waitForSession(store, sessionId, timeoutMs)` | 函数 | 89 | 等后端回来的状态里出现这个对话；已经有就马上回 true，等到期限还没有回 false。 |
| `restoreAvailable(data)` | 函数 | 112 | 命令面板里「恢复正在看的已归档对话」出不出：正看着一个对话，而且它确实已归档。 |
| `newId(prefix)` | 函数 | 117 |  |
| `useWorkspace()` | 函数 | 121 |  |
| `useWorkspace(selector)` | 函数 | 122 |  |
| `useWorkspace(selector)` | 函数 | 123 |  |
| `useWorkspaceService()` | 函数 | 128 |  |
| `useUi(selector)` | 函数 | 132 |  |
| `useLookOf()` | 函数 | 136 |  |
| `usePendingCards()` | 函数 | 141 | 审批插件装着时的待批卡（新来的在上）；没装就是空的。 |
| `switchGroup(groupId)` | 函数 | 151 | 换到别的群：中栏回到那个群里你最后打开的对话（还在、没归档才算），没有就是它最近的那条；上一个群里点开的、新建到一半的对话不带过去。 |
| `createGroup(name, members)` | 函数 | 169 |  |
| `manageGroup(payload)` | 函数 | 184 | 改小组名、移出成员、删小组：后端不回结果，办成看紧跟着推来的状态，被拒看 ui 里的 groupError。 |
| `lastGroupError()` | 函数 | 194 | 最近一次被后端拒的群管理命令原因，没有就是 null。 |
| `leaveDeletedGroup()` | 函数 | 199 | 删掉当前小组后调：中栏停着的对话已经跟着小组没了，放下它，回到后端挪好的当前小组最近的那条。 |
| `setRoles(groupId, roles)` | 函数 | 203 |  |
| `startGroups(host)` | 函数 | 208 | 装上：建仓库、登记工作区服务和两个对话框命令、接群事件，再向后端要一次全量状态。 |
| `openSession(sessionId)` | 函数 | 496 | 打开某个对话（含已归档的）：中栏跟过去，并向后端要这一条的消息页。 |
| `jumpToSession(sessionId)` | 函数 | 512 | 跨群也先等切群完成，再打开目标对话；找不到时刷新快照并出提示条。 |
| `startNewSession()` | 函数 | 537 | 新对话：中栏换空白，左栏临时出一行；发出第一句才真建，一句不发切走就没了。 |
| `renameSession(sessionId, title)` | 函数 | 546 |  |
| `restoreSession(sessionId)` | 函数 | 550 |  |
| `trashSessionsAndSwitch(sessionIds)` | 函数 | 592 | 一次删勾选的几条：一起进「最近删除」，7 天内能恢复；当前对话在里面就先换走。回删之前中栏正看着、被换走的那条（没有回空串），撤销时跳回它。 |
| `trashSessionAndSwitch(sessionId)` | 函数 | 602 | 删对话：先进「最近删除」，7 天内能恢复。删的是当前对话就先换到下一条。 |
| `untrashSession(sessionId)` | 函数 | 609 | 从「最近删除」拿回来。 |
| `untrashSessionAndOpen(sessionId)` | 函数 | 614 | 撤销删除：拿回来后中栏跳到这条，不停在删时换过去的那条或「新对话」。 |
| `untrashSessions(sessionIds, reopenId)` | 函数 | 621 | 一次删的那批整批从「最近删除」拿回来；给了 reopenId（删时正看着的那条）就跳回它。 |
| `purgeSession(sessionId)` | 函数 | 628 | 在「最近删除」里彻底删掉一个，连消息一起删，找不回。 |
| `emptyTrash(groupId)` | 函数 | 633 | 清空「最近删除」：给了群只清这个群的（界面按群列、按群数），不给清全部群的。 |
| `archiveSessionAndSwitch(sessionId)` | 函数 | 643 | 归档一个对话。归档的是当前对话时，先按「本群最近更新、未归档」挑下一条；一个不剩就进新对话。挑下一条这件事只能在前端按 currentSessionId 的口径算，后端的 activeGroupId 是另一个口径（见调研卡 S24 第 9 条）。 |
| `searchSessions(keyword)` | 函数 | 666 |  |
| `clearSearch()` | 函数 | 675 |  |

### `client/ui/stale-alert.ts`

群聊停滞提醒：会话在回话却几分钟没有新事件时，后台发 groups/running-stale-alert（只提醒、不中止）。这里认事件、记在哪条对话上；有新事件、点了停止、或那条对话不在回话了就收起。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RUNNING_STALE_ALERT_EVENT` | 常量 | 8 |  |
| `StaleAlert` | 接口 | 10 |  |
| `StaleAlerts` | 类型 | 15 |  |
| `parseStaleAlert(event)` | 函数 | 22 | 认出一条停滞提醒：带对话编号的才算，回 [对话编号, 提醒]；认不出回 null。 |
| `withStaleAlert(alerts, sessionId, alert)` | 函数 | 38 | 记上一条；同一条对话后来的盖掉先来的。 |
| `withoutStaleAlert(alerts, sessionId)` | 函数 | 47 | 收起一条对话的提醒；本来没有原样返回，免得白白重画。 |
| `staleAlertText(alert, name)` | 函数 | 55 | 窄条上那句：「风 3 分钟没有新进展，还在跑」；名字没有就说「成员」。 |

### `client/ui/StaleBar.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `runningIn(running, sessionId)` | 函数 | 12 | 这个对话里正在回话的成员；没在跑时是同一个固定空数组。 |
| `StaleBar()` | 函数 | 20 | 群聊停滞窄条：当前对话在回话却几分钟没新进展时，挂在消息流末尾、贴着输入框上方。「停止」就是输入框那个停止（同一条 cancel），不另造一条停的路；不给「继续等」：什么都不点就是在等。 |

### `client/ui/status.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LiveStatus()` | 函数 | 8 | 顶栏那句里关于成员的一段：几个在回话，或者都空着；后面接 S25 的通知和用量。 |

### `drafts.mjs`

输入框里还没发的话：按会话各存一份，界面每停一下手就交过来；发出去或删空了就清掉，重启后还在。键是群会话号；还没发第一句的新会话没有会话号，用「new:群编号」。纯逻辑：不发事件，服务端存完不推状态（界面手里就是最新的那份）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `draftKey(sessionId, groupId)` | 函数 | 19 | 草稿的键：有会话号用会话号，新会话用群编号；两个都没有返回空串（不存）。 |
| `normalizeDraft(value)` | 函数 | 37 | 整理成能存的样子；没字也没附件返回 null。 |
| `draftOf(state, key)` | 函数 | 44 |  |
| `setDraft(state, key, value)` | 函数 | 49 | 存一份；删空了等于清掉。 |
| `clearDraft(state, key)` | 函数 | 59 |  |
| `draftEntries(state)` | 函数 | 64 | 全部草稿：落盘按键一份份存。 |

### `fork-context.mjs`

分出去的会话（分叉、旁问、从摘要新开）里，成员那边是一条全新的会话，不知道分出来之前说过什么。给每个成员发头一句话时，把分出来之前的对话按「谁：说了什么」拼在前面，成员接着往下说。「回到这句之前」（收起）也一样：成员那边重开会话，头一回收到的话前面带上没被收起的历史。只带你说的、成员回的和摘要；工具调用、思考、计划不带。太长只留最近的一段。纯逻辑：不发事件。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FORK_CONTEXT_MAX_CHARS` | 常量 | 10 | 前情最多带这么多字：再长成员读着费劲，也挤占它的上下文。 |
| `forkTranscript(state, session, labelOf, skipMessageId)` | 函数 | 67 | 分出来之前的对话，拼成一段给成员看的文字；不是分出去的会话、没有可带的话返回空串。 skipMessageId 是正要说的这句：它已经记进会话了，不能再当前情带一遍。 |
| `sideForkSource(state, session, options)` | 函数 | 135 | 侧边分叉要带走的前情：原会话最近一条压缩摘要（没有就从头）起、到分叉点（含）的全部对话，顺序和原会话发请求时一致，侧边会话的请求前缀因此和原会话逐字相同。 summary 由调用方放成一条「摘要」系统消息，messages 原样复制进侧边会话；收起的条目不进来（和 rewindTranscript 一个道理：那几句原会话自己也不再往下带）。 options.toMessageId 是分叉点那句；找不到给 null。 |
| `withForkContext(state, conversationId, memberId, text, labelOf, skipMessageId)` | 函数 | 166 | 发给这个成员的那句话：会话是分出来的、成员在这里还没回过话，就在前面带上分出来之前的对话；否则原样。 skipMessageId 是正要说的这句，前情里不带它。 |
| `rewindTranscript(state, session, labelOf, skipMessageId)` | 函数 | 193 | 收起（回到这句之前）之后还会带上的历史：这个会话里没被收起的话，按「谁：说了什么」拼成一段。收起的条目和正要说的这句都不进来；一句都没留下（比如从第一句收起）返回空串。 |
| `withRewindContext(state, conversationId, text, labelOf, skipMessageId)` | 函数 | 213 | 收起之后头一回发给这个成员的话：前面带上没收起的历史，收起的条目不带；没有可带的历史就原样发（成员的旧会话照旧要关掉，那句由调用方发）。 |

### `member-error-text.mjs`

成员回话出错的话术：把驱动发来的原始报错换成日常话，说清原因和下一步。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `memberErrorText(input)` | 函数 | 39 |  |

### `mentions.mjs`

M18 组播点名解析（纯函数）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `normalizeMemberStatus(value)` | 函数 | 46 | 内部统一用 idle / busy / offline；中文状态与常见英文别名都收进来。 |
| `normalizeGroupMembers(value)` | 函数 | 61 | 群成员既可能是字符串编号，也可能是带状态/工作副本编号的对象；统一成解析器要的形状。 |
| `resolveMentions(textValue, members)` | 函数 | 177 | 解析一条群消息。 |

### `persist.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GROUPS_STORE_SERVICE` | 常量 | 20 | 和存储包的 GROUPS_STORE_SERVICE 同值；群服务的清单 requires 里写了它。 |
| `EXPIRED_BY_RESTART` | 常量 | 23 | 重启时还挂着等你批的那一步：提它的成员那一轮已经断了，签条改成已失效，记下是重启弄的，界面照它说。 |
| `createGroupsPersistence(store)` | 函数 | 360 |  |

### `queue.mjs`

排队等发（规格 01 S19）：有成员在回话时你回车发的话先排在这里，这个会话里的成员都回完了按顺序一句句发。成员这一轮停下了（你点了停止，或者风重启过）就不自动发，排着的话留着等你发、改、删；重启后还在，由落盘那边读回来放回原会话。纯逻辑：不发事件，服务端拿结果去发话、推状态。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `queueEntries(state)` | 函数 | 26 | 全部会话排着的话：落盘按会话一份份存。 |
| `restoreQueue(state, sessionId, items)` | 函数 | 33 | 重启后放回上次没发的：只收带正文的；编号接着往后排，新排的话不会和读回来的撞号。 |
| `queueOf(state, sessionId)` | 函数 | 53 | 这个群会话里排着的话，先发的在前。 |
| `queueView(state, sessionId)` | 函数 | 58 | 推给界面的那份：编号和正文。 |
| `enqueue(state, record)` | 函数 | 63 | 排一句：记下发话要的全部参数，轮到它时照原样发。 |
| `takeQueued(state, sessionId, id)` | 函数 | 71 | 拿出一句：不给编号就拿最前面那句；没有返回 null。 |
| `putBack(state, sessionId, item)` | 函数 | 86 | 发不出去的那句放回最前面，留着让你改或删。 |
| `editQueued(state, sessionId, id, text)` | 函数 | 91 | 改一句；删空了等于不改。 |
| `moveQueued(state, sessionId, id, to)` | 函数 | 108 | 把一句挪到第 to 位（从 0 数）；出界或原地不动返回 false。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 147 | apply 的第二个参数是内核下发的 resources；头像写到插件私有数据目录（dirs.pluginData/groups）。开发态是 运行数据/缓存/插件数据/groups，打包后是 exe 旁的 数据/缓存/插件数据/groups。 |

### `session-mode.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLAN_STEP_LIMIT` | 常量 | 34 | 计划最多收这么多步：再多的界面也列不下，成员写的计划照原文留在时间线里。 |
| `sessionModeOf(session)` | 函数 | 37 | 会话当前模式：没设过就是普通。 |
| `setSessionMode(state, sessionId, input, settingValues)` | 函数 | 59 | 改模式。返回改过的会话；会话不在或模式认不出回 null。 - 切到目标模式：带了 objective 就当场立目标（还没发话，等下一句话发出时带上目标说明）； maxRounds 不给按设置「目标模式默认最多几轮」。 - 切走目标模式：还在推进的目标记成你叫停的。 - 切走计划模式：还没批的计划卡留在审批里，只是这个会话不再等它。 |
| `promptTextFor(session, text, settingValues)` | 函数 | 87 | 你说的一句话发给成员前按模式带上说明。返回要发给成员的正文；时间线里记的还是你原话。计划模式：每句都带计划说明，并记下「这轮回完要交计划卡」。目标模式：没有在推进的目标时，这句话就是目标；目标第一次发出时带上目标说明。 |
| `planStepsFromText(text)` | 函数 | 138 | 成员没报计划条目时从回话里认分步：「1. …」「1、…」「- …」开头的行。 |
| `roundEnd(state, session, memberId)` | 函数 | 154 | 一轮回完（这个会话里没人还在回话）看下一步。返回： - { kind: 'plan', steps, reply }：计划模式，把计划交给审批的计划卡； - { kind: 'continue', prompt, rounds }：目标模式还没达成，接着发下一轮； - { kind: 'stop', status, text }：目标停下，text 留在时间线里； - null：不用做什么。 |
| `stopGoal(session)` | 函数 | 179 | 你点了停止：还在推进的目标停下。返回要留在时间线里的一句，没有在推进的回 null。 |
| `failGoal(session)` | 函数 | 186 | 成员回话出错：还在推进的目标停在「要你定」，不再自动发。返回要留的一句，没有在推进的回 null。 |
| `modeEntries(state)` | 函数 | 193 | 落盘用：设过模式的会话各存一份模式、目标进度和计划卡。 |
| `restoreMode(session, payload)` | 函数 | 209 | 读回：会话还在、形状对得上才补回内存。重启前在推进的目标停下（成员那一轮跟着应用一起断了）。 |

### `session-model.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `migrateSessionModel(state, options)` | 函数 | 77 | 老数据升级成会话模型。返回改过的会话（好落盘）。规则： 1. 进过「最近删除」（deletedAt）的会话挪进归档：archived，归档时刻没有就取删除时刻，去掉 deletedAt。 2. 没有 members 的：抄所在小组当前的成员（去掉移出过的），再并上在这个会话里说过话的成员。 3. 没有 origin 的：按 inferOrigin 认；没有 legacyGroupName 的：记下小组名。老会话不补 primaryMemberId：没点名时照旧按分工规则的默认成员、再退到上一位回话的，收件人和升级前一样。运行中（每次推群状态前）用 moveTrash: false 再跑一遍，给老路径新建的会话补上成员和来路；这时不动「最近删除」，老界面的删除、恢复照旧。只看缺字段的会话，都齐了就直接返回。 |
| `MAIN_SESSION_GROUP_NAME` | 常量 | 121 | 首启那个群的新名字（和 apps/shell/src/first-run.ts 的 BUTLER_GROUP_NAME 同值）。 |
| `renameLegacyGroups(state)` | 函数 | 131 | 老版本首启建的那个群改用新名字。只认首启建的那个：固定编号的，或名叫旧名、成员只有风的；用户自己起这个名的群不动。名单里成员角色写成旧叫法的，一并换成「主助手」。返回改过的群（好写回库里）。 |
| `defaultSessionMember(settingValues)` | 函数 | 165 | 新建会话默认接谁：设置里定的成员，没定接风。 |
| `newSession(state, input, settingValues)` | 函数 | 174 | 新建一个会话，直接交给 memberId（不给就按设置的默认成员）。成员不在群名单里就拉进来，好让群名单、头像这些老逻辑照常认得它。 |
| `markDispatched(state, session, input)` | 函数 | 198 | 派出会话记下派出方和所属主会话；主会话不存在就只记派出方。 |
| `addSessionMembers(session, memberIds)` | 函数 | 219 | 这次发给的成员记进会话名单：点名拉进来的人以后也算这个会话的成员。不改 primaryMemberId：没定过接谁的会话照旧跟着分工规则走，规则改了下一条就按新值发。 |
| `needsModelTitle(session)` | 函数 | 225 | 这个会话还等着模型起标题：只有首句截出的临时名才换，人改过名、应用起的都不动。 |
| `firstExchange(state, sessionId)` | 函数 | 235 | 第一问第一答：起标题用。 |
| `applyModelTitle(session, raw)` | 函数 | 246 | 收下模型起的标题；收拾完是空串或期间被人改了名，就不换。回 true 表示换了。 |
| `searchMessages(state, keyword, limit)` | 函数 | 261 | 正文搜索：每条命中带会话标题、前后文、高亮位置、消息在会话里的第几条和是否归档。最新的在前，最多 SEARCH_RESULT_LIMIT 条。 |
| `sessionModelEntries(state)` | 函数 | 303 | 落盘用：每个会话的模型字段。 |
| `restoreSessionModel(session, payload)` | 函数 | 318 | 读回：会话还在、形状对得上才补回内存。 |

### `session-scope.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `sessionScopeOf(session)` | 函数 | 23 | 会话自己的档（没定回 ''）和工作区。 |
| `setSessionPermission(state, sessionId, tier, now)` | 函数 | 31 | 定这个会话的档；传 '' / null 回到「跟默认」。认不出的档不改，回 null。 |
| `setSessionWorkspaces(state, sessionId, workspaces, now)` | 函数 | 49 | 换这个会话的工作区。回 { session, changed, restart }：restart 是要在新文件夹里重开的成员。清单原样（规整后）一样就不算改，不重开。 |
| `scopePayloadFor(session, settingValues)` | 函数 | 78 | 发话时带给驱动的三项：实际档位（会话的，或设置里的默认）、工作区、工作目录（第一个工作区）。没绑工作区不带 cwd，驱动照旧每个会话一个自己的文件夹。 |
| `scopeView(session, settingValues)` | 函数 | 93 | 界面要的视图：会话自己的档、实际生效的档和来源、工作区。 |
| `scopeEntries(state)` | 函数 | 109 | 落盘用：没定档也没绑工作区的会话不存。 |
| `restoreScope(session, payload)` | 函数 | 119 | 读回：会话还在、形状对得上才补回内存。 |
| `default(ctx, resources)` | 函数 | 128 | apply 的第二个参数是内核下发的 resources；头像写到插件私有数据目录（dirs.pluginData/groups）。开发态是 运行数据/缓存/插件数据/groups，打包后是 exe 旁的 数据/缓存/插件数据/groups。 |

### `state.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PAGE_SIZE` | 常量 | 19 |  |
| `ROLE_TABLE` | 常量 | 20 |  |
| `normalizeGroupRoles(roles)` | 函数 | 31 | 老叫法换成现在的名字；不认识的照旧返回，接着按 ROLE_TABLE 过滤。 |
| `DEFAULT_GROUP_NAME` | 常量 | 37 | 第一次打开自动建的那个群叫什么：界面以后可能改字，先在这里定。 |
| `ACTIVITY_STATES` | 常量 | 45 |  |
| `MESSAGE_SORTS` | 常量 | 46 |  |
| `AVATAR_KINDS` | 常量 | 47 |  |
| `ensureSessionTitles(state)` | 函数 | 99 | 老数据里没有标题的会话，读取时按用户首句补一次；没有用户首句就写「新对话」。 |
| `createGroupState(now)` | 函数 | 133 |  |
| `createGroup(state, input)` | 函数 | 161 | 建群：编号由调用方决定，同一个编号只准有一个群，重复的报错返回、不建。 |
| `butlerMemberOf(members)` | 函数 | 185 | 名单里哪个是主会话那位：注册表带了角色就按角色认，其次按编号或显示名，都没有就取第一位。 |
| `hasGroupHistory(state)` | 函数 | 199 | 库里建过群没有：现在有群，或者以前自动建过（删光了也不再建）。 |
| `createDefaultGroup(state, members)` | 函数 | 208 | 第一次打开就有一个能直接打字的对话：成员名单第一次到达、库里从来没建过群时，建「主对话」，只放管家，角色照 createGroup 默认，再建一个空会话设为当前。名单还没到、已经有群、或以前建过，返回 null 什么都不做。 |
| `switchGroup(state, groupId)` | 函数 | 232 | 换当前群，当前对话跟着换：那个群里有对话就取最近更新的一条（归档的、进了「最近删除」的不算），空群就清空（currentSessionId 为空串），不让页头、消息流和输入框停在上一个群的对话上。 |
| `latestSessionIn(state, groupId)` | 函数 | 243 | 群里最近更新、还看得见的那条对话；一条没有回空串。 |
| `activeGroup(state)` | 函数 | 253 |  |
| `BUTLER_GROUP_ID` | 常量 | 258 | 管家群的群编号：和 packages/contracts 的 BUTLER_GROUP_ID 同值，这个群不许删。 |
| `GROUP_NAME_LIMIT` | 常量 | 260 | 群名最长多少字：和改会话名同一个上限，直接发命令也拦得住。 |
| `runningSessionsInGroup(state, groupId)` | 函数 | 263 | 群里还在回话的会话编号：删群、移出正在回话的成员之前先看这里。 |
| `deleteGroup(state, groupId)` | 函数 | 284 | 删群：管家群不让删；群里有在跑的会话也不删（回错误码，由服务端说给人听）。这里只摘掉群本身，群里的会话编号一并交回，由服务端走既有的删会话路径（连消息、落盘、给别的插件的「会话已删」广播一起清）。删的是当前群时，当前群指针挪到剩下的第一个群。 |
| `updateGroup(state, groupId, name)` | 函数 | 307 | 改群名：两头空白去掉，最多 GROUP_NAME_LIMIT 字；空名字报错、名字不动。 |
| `removeMember(state, groupId, memberId)` | 函数 | 325 | 移出成员：群名单和编号表一起去掉，编号记进 removedMembers——点名点到他也不会被悄悄拉回群，之后发给这个群的话不再发给他。这位成员正在群里的会话回话时不移（回错误码），等它说完再移。 |
| `setGroupRoles(state, groupId, roles)` | 函数 | 353 |  |
| `createSession(state, input)` | 函数 | 364 |  |
| `DISPATCH_TITLE_MAX` | 常量 | 382 | 派活起的对话名最多这么多字：超出截断加省略号，全名另存 fullTitle 供悬停看。 |
| `dispatchSessionTitle(taskTitle)` | 函数 | 385 | 派活对话名：按字形数截到 DISPATCH_TITLE_MAX 个字，超了补「…」；只取任务标题首行。 |
| `openDispatchSession(state, input)` | 函数 | 398 | 派活新开的对话按任务标题起名：会话已经在（界面建的、之前开过的、老历史）一律原样不动，只有还没建过才新建一条，标题记成应用自产，成员回话和用户首句都不会再把它改回去。任务标题为空时不建，交回 sessionFor 照老规矩建占位会话。 |
| `renameSession(state, sessionId, title)` | 函数 | 419 |  |
| `searchSessions(state, keyword)` | 函数 | 437 |  |
| `archiveSession(state, sessionId)` | 函数 | 453 |  |
| `TRASH_KEEP_MS` | 常量 | 467 | 「最近删除」里留多久才彻底删：7 天，够回头找，又不让删掉的东西一直占着。 |
| `trashSession(state, sessionId, now)` | 函数 | 475 | 删会话先进「最近删除」：列表里不显示，7 天内能恢复。成员还在回话时不删，返回 null。 |
| `untrashSession(state, sessionId)` | 函数 | 484 | 从「最近删除」拿回来，回到原来所在的列表（归档的还在归档里）。 |
| `expiredTrash(state, now, keepMs)` | 函数 | 493 | 「最近删除」里放满保留期的会话编号，到点彻底删。 |
| `deleteSession(state, sessionId)` | 函数 | 503 | 彻底删掉一个会话：消息、收件箱、压缩记录、草稿、排队等发、侧边提问快照和预览来源一起删，找不回。成员还在这个会话里回话时不删，返回 null。 |
| `restoreSession(state, sessionId)` | 函数 | 523 |  |
| `MESSAGE_TEXT_LIMIT` | 常量 | 558 | 一条消息正文最多留这么多字：一次粘贴整份日志也不会把会话和落盘拖死。 |
| `appendMessage(state, input)` | 函数 | 569 | 消息入库后按游标分页：取「早于 cursor」的最近 30 条，再按时间从小到大给出。 |
| `appendHandoff(state, input)` | 函数 | 607 | S28：换成员接手时先落一条接手提示。它是新成员那一轮的第一块，提要原文与上一位是谁都带在 detail 里，界面照它画，不再另写一份摘要。 |
| `listMessages(state, options)` | 函数 | 623 |  |
| `forkSession(state, input)` | 函数 | 700 | M16：从指定消息（含）之前复制出新会话，消息另编号，两边之后互不影响。轮次和细节跟着复制，时间线照旧按轮分块；成员那边是新会话，头一句话由 fork-context.mjs 带上前情。 mode: 'side' 是侧边会话：只带原会话最近一条压缩摘要和它之后到分叉点的全部对话，记 kind: 'side'。 |
| `forkSessionFromSummary(state, input)` | 函数 | 745 | M16：从调用方给的摘要新开会话，只放一条系统消息，不调模型。 mode: 'side' 是侧边会话：给的摘要当最近一条摘要，后面接原会话摘要之后的全部对话。 |
| `rewindSession(state, input)` | 函数 | 792 | 帮手小组：把某条消息（含）之后的时间线标成已收起（rewound）。内容不删，只折叠，界面随时能展开；会话记下收起时间、这次新收起的条数和要补上下文的成员编号列表。再收起一次时只把还没标过的标上，messageId 找不到回错。 |
| `listSessionsByMember(state, memberId)` | 函数 | 842 | M16：按成员列出其说过话的会话，最近更新的排前面。 |
| `searchHistory(state, keyword)` | 函数 | 856 | M16：按消息正文关键字搜索，命中处前后各留一小段原文。 |
| `sideQuestion(state, input)` | 函数 | 884 | M16：侧边提问只快照主会话到此刻的消息，不写回、不落盘。 |
| `closeSideQuestion(state, sessionId)` | 函数 | 897 | M16：清掉侧边提问在内存里的快照；不给会话号就全清，返回清掉的个数。 |
| `relayToSource(state, input)` | 函数 | 922 | 侧边会话往 sourceSessionId 指向的原会话捎一句话：原会话在跑时先排队，跑完这一轮再收进去。只认 kind: 'side' 的会话，方向只有侧边 → 原会话；正文注明是哪条侧边会话捎来的。 |
| `relayEntries(state, sourceSessionId)` | 函数 | 954 | 原会话攒着的捎话，先捎的在前；只查看不拿走，发出去了再由 dropRelays 清掉。 |
| `dropRelays(state, sourceSessionId)` | 函数 | 959 | 捎话已经送进原会话，把攒着的那份清掉。 |
| `pageMessages(state, options)` | 函数 | 963 |  |
| `upsertInbox(state, input)` | 函数 | 993 |  |
| `markInboxRead(state, ids)` | 函数 | 1021 |  |
| `viewInbox(state)` | 函数 | 1038 |  |
| `recordUsage(state, input)` | 函数 | 1042 |  |
| `recordSessionEnv(state, input)` | 函数 | 1084 | 会话环境：acp-driver 发来的 session/env，按成员+会话号各存一份；env 另留每个成员最新一份给状态栏。 |
| `recordCompaction(state, input)` | 函数 | 1106 |  |
| `usageView(state)` | 函数 | 1120 |  |
| `openPreview(state, input)` | 函数 | 1148 | 预览窗格只认一个实例：多次 open 换源，不 new 第二个，也不崩。 |
| `previewView(state)` | 函数 | 1167 |  |
| `uploadAvatar(state, input)` | 函数 | 1175 |  |
| `avatarView(state, kind, id)` | 函数 | 1197 |  |
| `isMemberPaused(state, memberId)` | 函数 | 1208 |  |
| `beginMemberPause(state, memberId, now)` | 函数 | 1220 |  |
| `recordMemberPauseStop(state, memberId)` | 函数 | 1241 |  |
| `recordMemberPauseBlocked(state, memberId)` | 函数 | 1248 |  |
| `memberLabelOf(state, memberId)` | 函数 | 1265 |  |
| `endMemberPause(state, memberId, now)` | 函数 | 1281 |  |
| `viewState(state, sessionId)` | 函数 | 1307 |  |
| `normalizeGroupRoles(roles)` | 函数 | 25 | 老叫法换成现在的名字；不认识的照旧返回，接着按 ROLE_TABLE 过滤。 |
| `DEFAULT_GROUP_NAME` | 常量 | 30 | 第一次打开自动建的那个群叫什么：界面以后可能改字，先在这里定。 |
| `ACTIVITY_STATES` | 常量 | 35 |  |
| `MESSAGE_SORTS` | 常量 | 36 |  |
| `AVATAR_KINDS` | 常量 | 37 |  |
| `ensureSessionTitles(state)` | 函数 | 89 | 老数据里没有标题的会话，读取时按用户首句补一次；没有用户首句就写「新对话」。 |
| `createGroupState(now)` | 函数 | 123 |  |
| `createGroup(state, input)` | 函数 | 151 | 建群：编号由调用方决定，同一个编号只准有一个群，重复的报错返回、不建。 |
| `butlerMemberOf(members)` | 函数 | 175 | 名单里哪个是管家：注册表带了角色就按角色认，其次按编号或显示名，都没有就取第一位。 |
| `hasGroupHistory(state)` | 函数 | 189 | 库里建过群没有：现在有群，或者以前自动建过（删光了也不再建）。 |
| `createDefaultGroup(state, members)` | 函数 | 198 | 第一次打开就有一个能直接打字的对话：成员名单第一次到达、库里从来没建过群时，建「主对话」，只放管家，角色照 createGroup 默认，再建一个空会话设为当前。名单还没到、已经有群、或以前建过，返回 null 什么都不做。 |
| `switchGroup(state, groupId)` | 函数 | 222 | 换当前群，当前对话跟着换：那个群里有对话就取最近更新的一条（归档的、进了「最近删除」的不算），空群就清空（currentSessionId 为空串），不让页头、消息流和输入框停在上一个群的对话上。 |
| `latestSessionIn(state, groupId)` | 函数 | 233 | 群里最近更新、还看得见的那条对话；一条没有回空串。 |
| `activeGroup(state)` | 函数 | 243 |  |
| `BUTLER_GROUP_ID` | 常量 | 248 | 管家群的群编号：和 packages/contracts 的 BUTLER_GROUP_ID 同值，这个群不许删。 |
| `GROUP_NAME_LIMIT` | 常量 | 250 | 群名最长多少字：和改会话名同一个上限，直接发命令也拦得住。 |
| `runningSessionsInGroup(state, groupId)` | 函数 | 253 | 群里还在回话的会话编号：删群、移出正在回话的成员之前先看这里。 |
| `deleteGroup(state, groupId)` | 函数 | 274 | 删群：管家群不让删；群里有在跑的会话也不删（回错误码，由服务端说给人听）。这里只摘掉群本身，群里的会话编号一并交回，由服务端走既有的删会话路径（连消息、落盘、给别的插件的「会话已删」广播一起清）。删的是当前群时，当前群指针挪到剩下的第一个群。 |
| `updateGroup(state, groupId, name)` | 函数 | 297 | 改群名：两头空白去掉，最多 GROUP_NAME_LIMIT 字；空名字报错、名字不动。 |
| `removeMember(state, groupId, memberId)` | 函数 | 315 | 移出成员：群名单和编号表一起去掉，编号记进 removedMembers——点名点到他也不会被悄悄拉回群，之后发给这个群的话不再发给他。这位成员正在群里的会话回话时不移（回错误码），等它说完再移。 |
| `setGroupRoles(state, groupId, roles)` | 函数 | 343 |  |
| `createSession(state, input)` | 函数 | 354 |  |
| `DISPATCH_TITLE_MAX` | 常量 | 372 | 派活起的对话名最多这么多字：超出截断加省略号，全名另存 fullTitle 供悬停看。 |
| `dispatchSessionTitle(taskTitle)` | 函数 | 375 | 派活对话名：按字形数截到 DISPATCH_TITLE_MAX 个字，超了补「…」；只取任务标题首行。 |
| `openDispatchSession(state, input)` | 函数 | 388 | 派活新开的对话按任务标题起名：会话已经在（界面建的、之前开过的、老历史）一律原样不动，只有还没建过才新建一条，标题记成应用自产，成员回话和用户首句都不会再把它改回去。任务标题为空时不建，交回 sessionFor 照老规矩建占位会话。 |
| `appendDispatchPrompt(state, input)` | 函数 | 415 | 派活发给成员的那句话记进这段对话，当用户这边的一句：不然对话里只有成员的回答，看不出当初派了什么（定时任务那段「定时：…」对话就是这样，走查第 80 条）。记的是派活原话，不带派活卡和规则；同一句话紧挨着重发（起会话失败重试）不再记第二遍。会话不在或话是空的回 null。 |
| `renameSession(state, sessionId, title)` | 函数 | 443 |  |
| `searchSessions(state, keyword)` | 函数 | 461 |  |
| `archiveSession(state, sessionId)` | 函数 | 477 |  |
| `TRASH_KEEP_MS` | 常量 | 491 | 「最近删除」里留多久才彻底删：7 天，够回头找，又不让删掉的东西一直占着。 |
| `trashSession(state, sessionId, now)` | 函数 | 499 | 删会话先进「最近删除」：列表里不显示，7 天内能恢复。成员还在回话时不删，返回 null。 |
| `untrashSession(state, sessionId)` | 函数 | 508 | 从「最近删除」拿回来，回到原来所在的列表（归档的还在归档里）。 |
| `expiredTrash(state, now, keepMs)` | 函数 | 517 | 「最近删除」里放满保留期的会话编号，到点彻底删。 |
| `deleteSession(state, sessionId)` | 函数 | 527 | 彻底删掉一个会话：消息、收件箱、压缩记录、草稿、排队等发、侧边提问快照和预览来源一起删，找不回。成员还在这个会话里回话时不删，返回 null。 |
| `restoreSession(state, sessionId)` | 函数 | 547 |  |
| `MESSAGE_TEXT_LIMIT` | 常量 | 582 | 一条消息正文最多留这么多字：一次粘贴整份日志也不会把会话和落盘拖死。 |
| `appendMessage(state, input)` | 函数 | 593 | 消息入库后按游标分页：取「早于 cursor」的最近 30 条，再按时间从小到大给出。 |
| `appendHandoff(state, input)` | 函数 | 631 | S28：换成员接手时先落一条接手提示。它是新成员那一轮的第一块，提要原文与上一位是谁都带在 detail 里，界面照它画，不再另写一份摘要。 |
| `listMessages(state, options)` | 函数 | 647 |  |
| `forkSession(state, input)` | 函数 | 724 | M16：从指定消息（含）之前复制出新会话，消息另编号，两边之后互不影响。轮次和细节跟着复制，时间线照旧按轮分块；成员那边是新会话，头一句话由 fork-context.mjs 带上前情。 mode: 'side' 是侧边会话：只带原会话最近一条压缩摘要和它之后到分叉点的全部对话，记 kind: 'side'。 |
| `forkSessionFromSummary(state, input)` | 函数 | 769 | M16：从调用方给的摘要新开会话，只放一条系统消息，不调模型。 mode: 'side' 是侧边会话：给的摘要当最近一条摘要，后面接原会话摘要之后的全部对话。 |
| `rewindSession(state, input)` | 函数 | 816 | 帮手小组：把某条消息（含）之后的时间线标成已收起（rewound）。内容不删，只折叠，界面随时能展开；会话记下收起时间、这次新收起的条数和要补上下文的成员编号列表。再收起一次时只把还没标过的标上，messageId 找不到回错。 |
| `listSessionsByMember(state, memberId)` | 函数 | 866 | M16：按成员列出其说过话的会话，最近更新的排前面。 |
| `searchHistory(state, keyword)` | 函数 | 880 | M16：按消息正文关键字搜索，命中处前后各留一小段原文。 |
| `sideQuestion(state, input)` | 函数 | 908 | M16：侧边提问只快照主会话到此刻的消息，不写回、不落盘。 |
| `closeSideQuestion(state, sessionId)` | 函数 | 921 | M16：清掉侧边提问在内存里的快照；不给会话号就全清，返回清掉的个数。 |
| `relayToSource(state, input)` | 函数 | 946 | 侧边会话往 sourceSessionId 指向的原会话捎一句话：原会话在跑时先排队，跑完这一轮再收进去。只认 kind: 'side' 的会话，方向只有侧边 → 原会话；正文注明是哪条侧边会话捎来的。 |
| `relayEntries(state, sourceSessionId)` | 函数 | 978 | 原会话攒着的捎话，先捎的在前；只查看不拿走，发出去了再由 dropRelays 清掉。 |
| `dropRelays(state, sourceSessionId)` | 函数 | 983 | 捎话已经送进原会话，把攒着的那份清掉。 |
| `pageMessages(state, options)` | 函数 | 987 |  |
| `upsertInbox(state, input)` | 函数 | 1017 |  |
| `markInboxRead(state, ids)` | 函数 | 1045 |  |
| `viewInbox(state)` | 函数 | 1062 |  |
| `recordUsage(state, input)` | 函数 | 1066 |  |
| `recordSessionEnv(state, input)` | 函数 | 1108 | 会话环境：acp-driver 发来的 session/env，按成员+会话号各存一份；env 另留每个成员最新一份给状态栏。 |
| `recordCompaction(state, input)` | 函数 | 1130 |  |
| `usageView(state)` | 函数 | 1144 |  |
| `openPreview(state, input)` | 函数 | 1172 | 预览窗格只认一个实例：多次 open 换源，不 new 第二个，也不崩。 |
| `previewView(state)` | 函数 | 1191 |  |
| `uploadAvatar(state, input)` | 函数 | 1199 |  |
| `avatarView(state, kind, id)` | 函数 | 1221 |  |
| `isMemberPaused(state, memberId)` | 函数 | 1232 |  |
| `beginMemberPause(state, memberId, now)` | 函数 | 1244 |  |
| `recordMemberPauseStop(state, memberId)` | 函数 | 1265 |  |
| `recordMemberPauseBlocked(state, memberId)` | 函数 | 1272 |  |
| `memberLabelOf(state, memberId)` | 函数 | 1289 |  |
| `endMemberPause(state, memberId, now)` | 函数 | 1305 |  |
| `viewState(state, sessionId)` | 函数 | 1331 |  |

### `timeline.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `memberSessionKey(conversationId, memberId)` | 函数 | 42 | 群聊里一句话发给某个成员时，驱动那边的会话编号：同一群会话里每个成员各占一条。 |
| `runningMembers(state, sessionId)` | 函数 | 54 | 这个群会话里还在回话的成员编号（发出去还没收到完成或停止的）。 |
| `lastRound(state, sessionId, memberId)` | 函数 | 62 | 这个成员在这个群会话里用过的最大轮次。驱动每次起成员都从 0 数，发话时带上它，让驱动接着往后数：重启应用后的新回话不会跟库里的旧轮次撞号、并进旧块。 |
| `markRunning(state, sessionId, memberIds)` | 函数 | 76 | 发出去一句记一笔：同一成员手上可能压着好几句（Ctrl+回车不排队，成员按到达顺序一句句回），回完或停下一句减一笔，减到 0 才算回完，排着的话这时才接着发。 |
| `applyMemberUpdate(state, input, now)` | 函数 | 204 | 归并一条 member/update，返回新建或改动的条目；不该进时间线的返回 null。群会话编号取 conversationId，没有时退回 ACP 会话号（不经群聊发起的老路子）。 |
| `finishMemberTurn(state, input)` | 函数 | 286 | 成员这一轮完成或停下：它在这个会话里还在长的条目定稿，并从「在回话」里拿掉。 |
| `recipientsFor(state, input)` | 函数 | 354 | 收件人：点名 → 调用方给的 → 分工规则的默认成员（在岗）→ 上一个回话的 → 群里第一个成员。 |
| `sendMessage(state, input, now)` | 函数 | 446 | 用户在输入框发一句话：没有会话就按这句话新开一个；记下用户这条，算出发给谁。返回 null 表示没有可发的正文或没有收件人，调用方据此提示，不发命令。 |
| `approvalItem(state, approvalId)` | 函数 | 513 | 审批卡对应的那次工具调用：拒绝时把理由发回给提这件事的成员要用。 |
| `appendMemberError(state, input)` | 函数 | 525 | 成员这一轮出错：在时间线里留一行说清原因和下一步，收件箱另由服务照旧记。 model 类的错多带 settingTarget，界面据此给「去设置 > 模型服务」的按钮。 |
