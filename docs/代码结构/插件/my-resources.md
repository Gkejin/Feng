# my-resources

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/my-resources`（包名 `@feng/plugin-my-resources`）

左栏一个「我的资源」入口，整页用卡片列出用户自己记下的订阅和权益：名称、套餐、价格、周期、续费或到期日、状态、权益、临时活动、来源和核对日期。快到期的排最前，到期前 3 天发系统通知；AI 派活前能经只读的「查资源」工具看这份清单。

## 功能

出处：[docs/功能/my-resources.json](../../功能/my-resources.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 我的资源整页：卡片列出订阅和权益，快到期的排最前；新增、编辑，删除要二次确认 | 左栏插件组「我的资源」 | `my-resources.spec.ts` | 无 |
| 到期提醒：有效的资源离续费或到期日 3 天以内、临时活动 3 天内结束时，发一次系统通知 | 系统通知（跟着设置里的通知方式走） | 无 | 无 |
| 查资源：AI 会话里一个只读的 MCP 工具，按关键词、AI 名字筛这份清单，默认不带已过期的 | 派活起会话时自动挂上（任务中心派出去的辅助会话不挂） | 无 | 无 |

## 要点

- 数据文件：`server/store.mjs` 读写插件数据目录里的「我的资源.json」（带版本号），每次操作都重新读盘，写入排队、先写临时文件再改名；读不懂的文件先另存成「我的资源.读不懂-时间.json」，再从空清单开始，页面顶上提示一句。用户手改文件缺了编号的条目会补上编号写回，没名字的条目跳过。仓库里只放 `sample/我的资源.样例.json` 一份空白样例和 `sample/字段说明.md`。
- 字段与检查：`server/model.mjs` 是纯函数：名称必填；日子只认真实存在的 YYYY-MM-DD；状态是有效、已过期、暂停；权益可以多条（是什么、额度、怎么用、哪些 AI 能用）；临时活动有起止日，「到用户说停为止」时不写结束日；结束日早于开始日回中文错误。
- 排序：日子已过的最前，接着快到期（0 到 3 天）、还早（越近越前）、没写日子、暂停、已过期；同一档同一天按名称排。
- 编辑防冲突：编辑时带上打开表单那一刻的修改时间，后端发现这条刚在别处改过就回「刷新后再改」，不覆盖。
- 命令和回执：界面经 `host.backend.command` 发 `my-resources/command`（`resources.list`、`resources.add`、`resources.update`、`resources.remove`，带 requestId），外壳按白名单转给插件，回执经 `my-resources/state` 按 requestId 回；新增、编辑、删除成功后再广播一次清单变了，开着的页面自己重读。
- 到期提醒：插件起来 20 秒后查一次，之后每半小时查一次，每次改动后也查；只提醒「有效」的资源，经 `notify/test` 交给外壳发系统通知，按用户的通知方式和免打扰走。发过的提醒记在「提醒记录.json」，同一件同一个日子只发一次，日子改了会再提醒；记录 60 天后清掉。
- 查资源工具：`mcp/server.mjs` 是一个独立的 stdio MCP 进程，只读那份 JSON，工具名 `query_resources`、标题「查资源」，标了只读；插件服务 `my-resources:service` 给出启动配置，派活插件起会话时给直接对话的成员、主会话和管家挂上，任务中心派出去的辅助会话不挂。
- 开关与释放：插件关掉时撤下服务、停掉定时器和命令监听，之后的派活不再挂查资源；已经在跑的会话里的工具进程跟着会话结束。
- 界面：`client/ui/MyResourcesPage.tsx` 有加载中、出错（可重试）、空、清单四种状态；弹窗用风的 Dialog（遮罩、焦点围栏、Esc 关）；颜色、字号、间距全用主题令牌。
- 整页外框：页名「我的资源」只在统一页头写一次，「新增资源」在页头右侧；内容同页面统一宽度（--page-content-max），整页一层滚动。没写到期日的卡片不写字；编辑、删除悬停或键盘 Tab 进卡片时才出现（触屏一直显示）。

## 计划开发

- 提醒提前几天可调：现在固定 3 天。
- 卡片按状态或 AI 筛选：现在整页按到期远近排，没有筛选条。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 我的资源 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `plugin/log`（`server/index.mjs:33`）
- `my-resources/state`（`server/index.mjs:37`）
- `notify/test`（`server/index.mjs:117`）

订阅的事件（`ctx.on`）：

- `my-resources/command`（`server/index.mjs:181`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | 「我的资源」的界面走 client/ui（整页）；这里只留插件中心要的空挂载。 |

### `client/ui/api.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STATE_EVENT` | 常量 | 7 |  |
| `REPLY_TIMEOUT_MS` | 常量 | 9 | 读写本机的一份小文件，正常一两百毫秒就回。 |
| `Reply` | 类型 | 11 |  |
| `TIMEOUT_TEXT` | 常量 | 19 |  |
| `UNKNOWN_TEXT` | 常量 | 20 |  |
| `NOT_READY_TEXT` | 常量 | 21 |  |
| `replyOf(event, requestId)` | 函数 | 25 | 从 my-resources/state 事件里认出某个 requestId 的回执；不是这一条回 null。 |
| `isChangeEvent(event)` | 函数 | 36 | 后端说清单变了（别的窗口改过）：界面据此重读一次。 |
| `ask(host, op, fields)` | 函数 | 45 | 发一条命令，等它的回执；超时、发不出去都回 ok:false，不抛。 |

### `client/ui/Dialogs.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ResourceDialog({…})` | 函数 | 268 | 新增或编辑：除了名称都可以不填；日子用系统的日期选择，校验交给后端，错误原样显示在底部。 |
| `RemoveDialog({…})` | 函数 | 408 | 删除确认：说清楚删的是哪一条、删了找不回。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 6 | 我的资源：左栏插件组一个「我的资源」入口，打开是一整页资源卡；关掉插件左栏不留东西。 |

### `client/ui/model.ts`

「我的资源」整页的纯函数：后端回来的清单逐字段兜底解析，状态、周期、离到期几天换成中文，表单草稿和要发给后端的字段互转。不碰宿主、不碰时钟，单测直接引。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Status` | 类型 | 6 | 「我的资源」整页的纯函数：后端回来的清单逐字段兜底解析，状态、周期、离到期几天换成中文，表单草稿和要发给后端的字段互转。不碰宿主、不碰时钟，单测直接引。 |
| `Cycle` | 类型 | 7 |  |
| `DateKind` | 类型 | 8 |  |
| `ExpiryKind` | 类型 | 9 |  |
| `Benefit` | 接口 | 11 |  |
| `Promo` | 接口 | 18 |  |
| `ResourceView` | 接口 | 25 |  |
| `STATUS_OPTIONS` | 常量 | 42 |  |
| `CYCLE_OPTIONS` | 常量 | 48 |  |
| `DATE_KIND_OPTIONS` | 常量 | 57 |  |
| `resourceOf(value)` | 函数 | 123 | 一条资源：没编号、没名字的整条不要；别的字段坏了按空值，不让一个坏字段拖垮整页。 |
| `resourcesOf(value)` | 函数 | 150 | 后端回的清单：不是数组当空；顺序照后端排好的（快到期的在前）。 |
| `statusLabel(status)` | 函数 | 154 |  |
| `cycleLabel(cycle)` | 函数 | 158 |  |
| `dateKindLabel(kind)` | 函数 | 162 |  |
| `expiryText(resource)` | 函数 | 167 | 卡片右上角那句：离日子还有几天。暂停、已过期的不说远近；没写日子回空串，卡片上就不写（走查第 54 条：不用文字复述空）。 |
| `planLine(resource)` | 函数 | 179 | 套餐、价格、周期连成一句；都没填回空串。 |
| `promoLine(promo, today)` | 函数 | 185 | 活动的起止：「到你说停为止」照写；today 用来标出已结束的。 |
| `sourceLine(resource)` | 函数 | 202 | 来源和核对日期那一行。 |
| `BenefitDraft` | 接口 | 212 | 表单草稿：AI 名字在表单里是一格文字，用逗号或顿号隔开。 |
| `ResourceDraft` | 接口 | 219 |  |
| `EMPTY_BENEFIT` | 常量 | 233 |  |
| `EMPTY_PROMO` | 常量 | 240 |  |
| `emptyDraft()` | 函数 | 247 |  |
| `draftOf(resource)` | 函数 | 263 |  |
| `payloadOf(draft)` | 函数 | 294 | 草稿换成发给后端的字段：全空的权益、活动行不发；校验交给后端，回来的中文错误原样显示。 |
| `summaryLine(resources)` | 函数 | 331 | 页顶那句小结：一共几条、几条快到期或日子已过。 |

### `client/ui/MyResourcesPage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MyResourcesPage()` | 函数 | 41 |  |

### `mcp/core.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SUPPORTED_PROTOCOL_VERSION` | 常量 | 9 |  |
| `TOOL_NAME` | 常量 | 10 |  |
| `TOOL_TITLE` | 常量 | 11 |  |
| `TOOL` | 常量 | 23 |  |
| `checkArgs(args)` | 函数 | 62 | 参数：多出来的字段和类型不对的当场回绝，写清该怎么写。 |
| `viewOf(resource, today)` | 函数 | 78 | 给 AI 看的一条：枚举换成中文，日子写清是续费还是到期，带上离今天几天和活动眼下怎样。 |
| `createResourcesMcp({…})` | 函数 | 112 | 建一个只读 MCP 服务：readText() 回文件内容，文件不在回 null；today() 回本机今天 YYYY-MM-DD。 |

### `mcp/server.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `readResourcesFile(path)` | 函数 | 13 | 文件不在回 null（当没记过）；别的读错原样抛，交给核心回一句中文。 |
| `main()` | 函数 | 23 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `COMMAND_EVENT` | 常量 | 12 |  |
| `STATE_EVENT` | 常量 | 13 |  |
| `PLUGIN_ID` | 常量 | 16 |  |
| `RESOURCES_FILE_ENV` | 常量 | 18 | 只读工具读的那份文件经这个环境变量交给 MCP 子进程。 |
| `FIRST_CHECK_DELAY_MS` | 常量 | 20 | 起来后隔一会儿先查一次该不该提醒，别和开机时一堆插件抢。 |
| `CHECK_EVERY_MS` | 常量 | 22 | 之后每半小时再查一次：过了零点、电脑睡醒都能补上当天的提醒。 |
| `errorTextOf(error)` | 函数 | 41 | 出错文案：中文人话原样带回；英文异常、错误码换成日常提示。 |
| `default(ctx, resources)` | 函数 | 77 |  |

### `server/model.mjs`

「我的资源」的纯函数：一条资源长什么样、怎么校验、离续费或到期还有几天、清单怎么排、哪些该提醒。插件后端（server/index.mjs）和给 AI 的只读工具（mcp/server.mjs）都从这里取，同一套口径只写一处。不碰文件、不碰时钟：「今天」由调用方按本机时间算好传进来（todayKey）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STATUSES` | 常量 | 8 | 状态：有效、已过期、暂停。 |
| `CYCLES` | 常量 | 10 | 周期：月付、年付、周付、一次性、其他；不填是空串。 |
| `DATE_KINDS` | 常量 | 12 | 那个日子是续费日还是到期日。 |
| `REMIND_DAYS` | 常量 | 15 | 离续费或到期还剩几天以内算「快到期」，也是发系统通知的提前量。 |
| `EXPIRY_KINDS` | 常量 | 18 | 离日子的远近：过了、快到、还早、没填日子；暂停、已过期的另算，排在后面。 |
| `LIMITS` | 常量 | 27 |  |
| `lineOf(value, max)` | 函数 | 53 | 一行字：去首尾空白、压掉换行、截到上限；不是字符串当空串。 |
| `dateOf(value)` | 函数 | 62 | 「YYYY-MM-DD」且真有这一天就原样返回，否则空串。 |
| `todayKey(now)` | 函数 | 78 | 本机时间的「今天」，写成 YYYY-MM-DD。 |
| `daysBetween(from, to)` | 函数 | 90 | 从 from 到 to 差几天（to 在后为正）；有一个不是合法日子就回 null。 |
| `benefitOf(value)` | 函数 | 111 | 一条权益：是什么、额度、怎么用、哪些 AI 能用；四样都空就当没有。 |
| `promoOf(value)` | 函数 | 128 | 一个临时活动：写了什么、起止日子；「到你说停为止」时不要结束日。 |
| `fieldsOf(value)` | 函数 | 159 | 用户能填的那些字段，逐字段兜底：类型不对按空值，坏一段只丢这一段。读盘、读命令、给 AI 都过它，三条路交回的形状一样。 |
| `resourceOf(value)` | 函数 | 177 | 磁盘上读回的一条：没名字的丢掉；id 不合格返回 id 为空，由存储补一个。 |
| `checkInput(value)` | 函数 | 198 | 新增、编辑时的严格检查：名字必填，日子要么不填、要么是真有的一天，活动的结束不能早于开始。回 { ok, fields } 或 { ok:false, error }，error 是给人看的中文。 |
| `expiryOf(resource, today)` | 函数 | 232 | 离续费或到期日还有几天、算哪一档。暂停、已过期的不看日子远近，另成一档。 |
| `promoStateOf(promo, today)` | 函数 | 245 | 一个临时活动现在怎样：还没开始、进行中、快结束、已结束；「到你说停为止」的一直算进行中。 |
| `sortResources(resources, today)` | 函数 | 268 | 清单的先后：过了日子还标着有效的最前（要去改日子或续费），再是快到期、还早的（越近越前），然后没填日子的、暂停的、已过期的。同一档里按名字。返回新数组，每条带上 expiry。 |
| `dueReminders(resources, today, sent)` | 函数 | 298 | 该发的提醒：有效的资源离续费或到期还剩 0 到 3 天，或者有效资源的临时活动 0 到 3 天内结束。每条带一个 key（资源、哪一类、日子），发过的 key 记在 sent 里就不再发；日子改了 key 跟着变，会再提醒一次。 |
| `queryResources(resources, filter)` | 函数 | 338 | 给 AI 看的筛选：关键词（名称、套餐、权益、活动都搜）、哪个 AI 能用、要不要带上已过期的。 |

### `server/store.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RESOURCES_FILE` | 常量 | 9 |  |
| `REMINDERS_FILE` | 常量 | 10 |  |
| `STORE_VERSION` | 常量 | 11 |  |
| `parseResources(text)` | 函数 | 25 | 整份文件解析：顶层不对抛错，单条坏了只丢这一条；缺 id 的记下来，由调用方补号后写回。 |
| `serializeResources(resources)` | 函数 | 48 |  |
| `parseReminders(text)` | 函数 | 53 | 提醒记录：key → 发的时间。读不懂就当没发过（最多重复提醒一次，不拦正事）。 |
| `createResourceStore({…})` | 函数 | 70 | 建一个存储：fs 是 ScopedFs，root 是本插件数据文件夹；now、randomId 单测注入。 |
