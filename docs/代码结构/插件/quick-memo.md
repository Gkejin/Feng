# quick-memo

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/quick-memo`（包名 `@feng/plugin-quick-memo`）

任何软件里按快捷键（默认 Alt+Shift+N）、点托盘「随手记」或桌面边缘的小按钮，弹出一个置顶小框记一笔；回头在左栏插件组的「随手记」整页里筛选、编辑、汇总、转成任务。设计与脱敏规则见 [全局随手记](../../docs/方案/全局随手记.md)。

## 功能

出处：[docs/功能/quick-memo.json](../../功能/quick-memo.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 随手记整页：写一条（Ctrl+Enter 保存）、按待处理/已派活/归档分组、按项目筛、搜索、编辑、归档、在归档里彻底删除 | 左栏插件组「随手记」 | 无 | M-随手记 |
| 速记小窗：快捷键、托盘或悬浮按钮呼出，记下当时的前台程序，能粘截图 | 全局快捷键（设置页「随手记」一节配置）、托盘 | 无 | 无 |

## 要点

- 呼出速记小窗：由外壳 `apps/shell/src/quick-memo-window.ts` 提供：快捷键、托盘项、悬浮按钮三种入口；小窗自动聚焦，Enter 保存并收起，Shift+Enter 换行，Esc 取消；点到别处不会自动收起，没写完的字还在。；插件关掉时外壳放掉快捷键、藏起悬浮按钮、托盘项置灰，装回来全部恢复
- 来源提示：呼出瞬间外壳读当时的前台程序名和窗口标题，显示在小框里，可点 × 不带；取不到就留空，不弹窗、不挡呼出。
- 粘贴截图：小框里 Ctrl+V 粘贴剪贴板图片，最多 6 张、单张 20 MB 以内；按 Enter 时外壳直接写进「随手记/附件/」，绕开基座命令通道 64 KB 上限，取消就不落盘。；同时另存一张 96 像素高的缩略图「原名-thumb.png」，整页列表只读缩略图（老条目没有才读原图），整页缓存最多 60 张、关页即清
- 条目存储：`server/store.mjs` 把条目存进风私有数据目录「随手记/条目.json」，写入排队、先写临时文件再改名；坏文件先另存再从空开始；正文和图至少有一样（速记小框只贴图不写字也能存，和外壳同一条规矩）；附件路径只认「附件/」下一层的图片。
- 整页清单：`client/ui/QuickMemoPage.tsx`：页名只在统一页头写一次；写一条的输入框、项目标签、待处理 / 已派活 / 归档三个页签、项目筛选（输入框加候选，不用系统原生下拉）、搜索收成一行工具条；内容同页面统一宽度。关键词搜正文、来源和项目；每条显示正文、时间、来源和截图缩略图，长正文可展开。
- 单条操作：编辑正文和项目标签、归档或放回待处理；界面上「已归档」和「回收站」合称「归档」（底层仍是 archived / trashed 两种状态，老数据照读，归档页签把两种一起列、新的在前）；空、加载中、出错、长内容四种状态都有画法。
- 多选与闭环：勾选后底部浮出操作条：复制脱敏汇总（`server/summary.mjs` 去掉截图、本机路径、窗口标题、邮箱、密钥）、转任务草稿、批量归档；在归档里能放回待处理或彻底删除（先把已归档的转成 trashed 再删，附件进系统回收站，彻底删除只认归档里的条目）。
- 任务中心联动：任务中心开着时草稿可以直接「发到任务中心」，按用户身份发布并把条目标为已派活；没开就只能复制草稿，不报错。发布带由条目、标题、补充说明算出的请求号，任务中心按它去重，没收到回话再点一次不会多出一件；任务发出但没标上已派活时回成功并提示手动归档；已派活的条目不再发。
- 项目工作台联动：可选依赖 `projects:registry`：读已登记项目名作为下拉候选，只取名字不取路径；没装或关着时退回到自由输入和以前用过的标签。
- 只读服务：`quick-memo:service` 提供「待处理」清单与脱敏汇总，返回拷贝，插件关闭时随之撤下，命令监听一并释放；目前还没有插件调用它，留给以后主会话或资料库读。
- 条目正文点一下就地改（不再单独挂「编辑」按钮），改的时候 Ctrl+Enter 或 Ctrl+S 保存；归档、删除平时收着，鼠标移上来、键盘落到这行或勾选后才出现（走查 84）

## 计划开发

- 速记小窗里直接选项目标签：现在小窗只记正文，项目标签在整页里补。
- 悬浮按钮位置跨重启记住：现在每次启动回到右侧默认位置。
- 任务中心的「草稿卡」状态：任务中心目前只收正式任务，等它有草稿状态后改为先进草稿。
- 截图点开看大图：整页现在只显示缩略图。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 随手记 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `plugin/log`（`server/index.mjs:54`）
- `STATE_EVENT`（`server/index.mjs:58`）

订阅的事件（`ctx.on`）：

- `COMMAND_EVENT`（`server/index.mjs:341`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | iframe 入口留空：随手记是进程内界面插件，在 client/ui/。 |

### `client/ui/api.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STATE_EVENT` | 常量 | 18 |  |
| `REPLY_TIMEOUT_MS` | 常量 | 20 | 读写本机一个小文件，正常一两百毫秒内就回；任务中心收草稿也很快。 |
| `MemoStatus` | 类型 | 22 |  |
| `STATUSES` | 常量 | 23 |  |
| `MemoSource` | 接口 | 25 |  |
| `MemoEntry` | 接口 | 30 |  |
| `StatusCounts` | 类型 | 41 |  |
| `EMPTY_COUNTS` | 常量 | 42 |  |
| `ProjectChoices` | 接口 | 44 |  |
| `NO_PROJECTS` | 常量 | 53 |  |
| `Reply` | 类型 | 60 |  |
| `TIMEOUT_TEXT` | 常量 | 78 |  |
| `NOT_READY_TEXT` | 常量 | 79 |  |
| `MAX_TEXT_LENGTH` | 常量 | 82 | 正文上限（按字算，和外壳、后端同一份）；发之前先拦，超长的不往基座送。 |
| `TEXT_TOO_LONG_TEXT` | 常量 | 83 |  |
| `textTooLong(fields)` | 函数 | 86 | 新增、修改带的正文超了上限给提示文字，没超给 null。 |
| `sendFailureText(error)` | 函数 | 94 | 命令没发出去的原因：壳报「内容太大」就照实给，别的按「没准备好」说。 |
| `replyOf(event, requestId)` | 函数 | 101 | 从 quick-memo/state 事件里认出某个 requestId 的回执；不是这一条返回 null。 |
| `entryOf(value)` | 函数 | 111 | 回执里的一条随手记：只留界面认得的字段，缺 id 或正文的丢掉。 |
| `entriesOf(value)` | 函数 | 138 |  |
| `countsOf(value)` | 函数 | 146 |  |
| `projectsOf(fields)` | 函数 | 156 |  |
| `changesList(event)` | 函数 | 169 | 这条状态事件是不是「列表变了」：成功的改动操作才算，读操作和失败的不算。 |
| `ask(host, op, fields, timeoutMs)` | 函数 | 180 | 发一条命令，等它的回执；超时、发不出去都回 ok:false，不抛。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 6 | 随手记：左栏底部一个入口，打开是一整页随手记清单；速记小窗由外壳管，记下的条目在这里整理。 |

### `client/ui/model.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STATUS_LABELS` | 常量 | 13 | 界面上只有「归档」一个叫法（界面架构重整「概念模型」：会话、任务、随手记统一用归档）。底下的数据还分两种状态：archived（以前点「归档」的）和 trashed（以前「移入回收站」的），一条不丢，两种都列在「归档」页签里；永久删除只在归档里做。 |
| `STATUS_TABS` | 常量 | 21 | 筛选页签：待处理、已派活、归档（归档页签同时列 archived 和 trashed 两种）。 |
| `statusesOfTab(tab)` | 函数 | 24 | 一个页签要向后端要哪几种状态：归档页签要两种。 |
| `tabCount(tab, counts)` | 函数 | 29 | 页签上的件数：归档页签是两种加起来。 |
| `mergeNewestFirst(lists)` | 函数 | 34 | 两种状态分别要回来的清单并成一份：照后端的先后（新记的在前），同一条只留一份。 |
| `timeText(at, now)` | 函数 | 48 | 时间一行：全软件同一种「什么时候」写法（@host 的 whenText），这里不再自己写一套。 |
| `sourceText(entry)` | 函数 | 53 | 来源一行：「程序名 · 窗口标题」，缺哪样省哪样；都没有回空串。 |
| `toggled(selected, id)` | 函数 | 60 | 勾一条或取消一条。 |
| `keepVisible(selected, entries)` | 函数 | 68 | 列表换了（筛选、刷新）以后，只留还在列表里的勾选。 |
| `toggledAll(selected, entries)` | 函数 | 77 | 全选按钮：当前列表全勾上了就全取消，否则全勾上。 |
| `selectedInOrder(entries, selected)` | 函数 | 86 | 按勾选顺序取条目：汇总编号照列表上的先后排。 |
| `BulkAction` | 类型 | 93 |  |
| `bulkActionsOf(status)` | 函数 | 99 | 某个页签下批量操作条给哪几样：归档页签能汇总、转任务、放回待处理、彻底删除；别的页签汇总、转任务、归档。删除统一先归档，永久删除只在归档里做。 |
| `rowStatusAction(status)` | 函数 | 110 | 单条行尾操作：归档里的（两种）和已派活的放回待处理；其余可归档。 |
| `needTrashBeforePurge(entries, ids)` | 函数 | 123 | 彻底删除前要先挪进 trashed 的那几条：后端只删 trashed 的（删除语义不变），归档页签里以前点「归档」的（archived）先挪过去再删。 |
| `projectOptions(choices)` | 函数 | 134 | 项目下拉的候选：登记的在前、历史标签在后，去重；没有项目工作台时只剩历史标签。 |
| `removedText(removed)` | 函数 | 143 | 汇总去掉了几样东西的那句提示；什么都没去掉回空串。 |
| `PREVIEW_MAX_CHARS` | 常量 | 158 | 正文太长时列表里只露前几行，点开编辑看全文。 |
| `previewOf(text)` | 函数 | 160 |  |
| `emptyText(status, filtering)` | 函数 | 167 | 空状态那句：按页签和有没有在筛选说不同的话。 |

### `client/ui/QuickMemoPage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `QuickMemoPage()` | 函数 | 681 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `thumbnailPathOf(absolute)` | 函数 | 36 | 缩略图文件名：外壳存图时另存一张「原名-thumb.png」，起名规矩只在 contracts 的 quickMemoThumbnailName。 |
| `errorTextOf(error)` | 函数 | 62 | 出错文案：中文人话原样带回；英文异常、错误码换成日常提示。 |
| `optionalService(ctx, name)` | 函数 | 71 | 可选服务：直接取属性会抛就走 reflect，取不到返回 null。每次用时现取，晚装上的也认得。 |
| `registryProjectNames(service)` | 函数 | 90 | 项目工作台登记的项目名：只取名字，不碰路径；服务没有、抛错、返回不像清单都当空清单。 |
| `publishRequestId(ids, title, goal)` | 函数 | 121 | 发布的请求号：同几条、同标题、同补充说明算出同一个号。任务中心按请求号去重，发出去了却没收到回话（写盘失败、界面等超时）再点一次，只会是同一件；改了内容才是新的一件。 |
| `default(ctx, resources)` | 函数 | 140 |  |

### `server/store.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMO_DIR` | 常量 | 17 |  |
| `ENTRIES_FILE` | 常量 | 18 |  |
| `ATTACHMENT_DIR` | 常量 | 19 |  |
| `STORE_VERSION` | 常量 | 20 |  |
| `STATUSES` | 常量 | 22 |  |
| `MAX_TEXT_LENGTH` | 常量 | 23 |  |
| `MAX_ATTACHMENTS` | 常量 | 24 |  |
| `MAX_PROJECT_LENGTH` | 常量 | 25 |  |
| `SOURCE_TITLE_MAX` | 常量 | 26 |  |
| `SOURCE_APP_MAX` | 常量 | 27 |  |
| `EMPTY_TEXT` | 常量 | 29 | 正文和图都没有时的提示，和外壳速记小框说的一样。 |
| `MAX_BATCH` | 常量 | 31 | 一次批量改状态、汇总最多带多少条：再多界面也勾不过来，防误传整库。 |
| `attachmentPathOf(value)` | 函数 | 54 | 附件路径合规就原样返回，否则 null；反斜杠一律换成斜杠再判。 |
| `sourceOf(value)` | 函数 | 61 | 来源提示：只留标题和程序名两样文字，都空就当没有。 |
| `projectOf(value)` | 函数 | 69 | 项目标签：去首尾空白、压成一行、最多 40 个字。 |
| `entryOf(value)` | 函数 | 74 | 磁盘上读回的一条：缺 id、正文不是字符串的丢掉，其余字段不合格就按默认补。 |
| `parseEntries(text)` | 函数 | 102 | 解析整份 条目.json；格式不对抛错，由调用方决定先备份再重来。 |
| `serializeEntries(entries)` | 函数 | 116 |  |
| `filterEntries(entries, filter)` | 函数 | 126 | 列表筛选：状态、项目标签、关键词（正文、来源、项目都搜，不分大小写）。 |
| `historyProjects(entries)` | 函数 | 150 | 历史上用过的项目标签：按最近一次用的时间排，重名只留一个。 |
| `countByStatus(entries)` | 函数 | 161 | 每种状态有几条，界面筛选页签上的数字。 |
| `createMemoStore({…})` | 函数 | 181 | 建一个随手记存储：fs 是 ScopedFs，root 是本插件数据文件夹；now、randomId 单测注入。第一次用到时读盘，之后以内存为准；只有本插件写这份文件，外壳只往「附件/」放图。 |

### `server/summary.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TASK_TITLE_MAX` | 常量 | 9 | 任务中心标题上限，和任务中心界面一致。 |
| `PLACEHOLDER` | 常量 | 13 |  |
| `redactText(text, privateTitles)` | 函数 | 49 | 一段文字脱敏，返回干净的文字和各类去掉了几处。 privateTitles 是这条随手记记下的来源窗口标题和程序名：正文里原样出现就换成占位。 |
| `buildSummary(entries)` | 函数 | 111 | 选中的几条变成编号清单：只有正文和项目标签，时间、来源窗口、截图一概不带。多行正文续行缩进三格，粘到哪里编号都对得上。 |
| `buildTaskDraft(entries)` | 函数 | 139 | 转任务草稿：标题一句话，补充说明是脱敏清单。单条取正文第一行；多条写「处理 N 条随手记」，都属同一项目时把项目名带上。 |
