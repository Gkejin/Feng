# quick-memo

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/quick-memo`（包名 `@feng/plugin-quick-memo`）

任何软件里按快捷键（默认 Alt+Shift+N）、点托盘「随手记」或桌面边缘的小按钮，弹出一个置顶小框记一笔；回头在左栏插件组的「随手记」整页里筛选、编辑、汇总、转成任务。设计与脱敏规则见 [全局随手记](../../docs/方案/全局随手记.md)。

## 功能

出处：[docs/功能/quick-memo.json](../../功能/quick-memo.json)。

还没登记功能。

## 要点

- | 功能           | 现状与为什么                                                                                                                                                                                  |
- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
- | 呼出速记小窗   | 由外壳 `apps/shell/src/quick-memo-window.ts` 提供：快捷键、托盘项、悬浮按钮三种入口；小窗自动聚焦，Enter 保存并收起，Shift+Enter 换行，Esc 取消；点到别处不会自动收起，没写完的字还在。                 |
- | 来源提示       | 呼出瞬间外壳读当时的前台程序名和窗口标题，显示在小框里，可点 × 不带；取不到就留空，不弹窗、不挡呼出。                                                                                       |
- | 粘贴截图       | 小框里 Ctrl+V 粘贴剪贴板图片，最多 6 张、单张 20 MB 以内；按 Enter 时外壳直接写进「随手记/附件/」，绕开基座命令通道 64 KB 上限，取消就不落盘。                                              |
- | 条目存储       | `server/store.mjs` 把条目存进风私有数据目录「随手记/条目.json」，写入排队、先写临时文件再改名；坏文件先另存再从空开始；附件路径只认「附件/」下一层的图片。                                 |
- | 整页清单       | `client/ui/QuickMemoPage.tsx`：顶部直接写一条；按待处理 / 已派活 / 已归档 / 回收站筛，按项目标签筛，关键词搜正文、来源和项目；每条显示正文、时间、来源和截图缩略图，长正文可展开。        |
- | 单条操作       | 编辑正文和项目标签、归档或放回待处理、移入回收站、从回收站还原；空、加载中、出错、长内容四种状态都有画法。                                                                                  |
- | 多选与闭环     | 勾选后底部浮出操作条：复制脱敏汇总（`server/summary.mjs` 去掉截图、本机路径、窗口标题、邮箱、密钥）、转任务草稿、批量归档、移入回收站、在回收站里彻底删除（附件进系统回收站）。            |
- | 任务中心联动   | 任务中心开着时草稿可以直接「发到任务中心」，按用户身份发布并把条目标为已派活；没开就只能复制草稿，不报错。                                                                                  |
- | 项目工作台联动 | 可选依赖 `projects:registry`：读已登记项目名作为下拉候选，只取名字不取路径；没装或关着时退回到自由输入和以前用过的标签。                                                                    |
- | 只读服务       | `quick-memo:service` 给本机主会话或资料库读「待处理」清单与脱敏汇总；返回拷贝，插件关闭时随之撤下，命令监听一并释放。                                                                       |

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

- `plugin/log`（`server/index.mjs:40`）
- `quick-memo/state`（`server/index.mjs:44`）

订阅的事件（`ctx.on`）：

- `quick-memo/command`（`server/index.mjs:261`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | iframe 入口留空：随手记是进程内界面插件，在 client/ui/。 |

### `client/ui/api.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STATE_EVENT` | 常量 | 7 |  |
| `REPLY_TIMEOUT_MS` | 常量 | 9 | 读写本机一个小文件，正常一两百毫秒内就回；任务中心收草稿也很快。 |
| `MemoStatus` | 类型 | 11 |  |
| `STATUSES` | 常量 | 12 |  |
| `MemoSource` | 接口 | 14 |  |
| `MemoEntry` | 接口 | 19 |  |
| `StatusCounts` | 类型 | 30 |  |
| `EMPTY_COUNTS` | 常量 | 31 |  |
| `ProjectChoices` | 接口 | 33 |  |
| `NO_PROJECTS` | 常量 | 42 |  |
| `Reply` | 类型 | 49 |  |
| `TIMEOUT_TEXT` | 常量 | 67 |  |
| `NOT_READY_TEXT` | 常量 | 68 |  |
| `replyOf(event, requestId)` | 函数 | 71 | 从 quick-memo/state 事件里认出某个 requestId 的回执；不是这一条返回 null。 |
| `entryOf(value)` | 函数 | 81 | 回执里的一条随手记：只留界面认得的字段，缺 id 或正文的丢掉。 |
| `entriesOf(value)` | 函数 | 108 |  |
| `countsOf(value)` | 函数 | 116 |  |
| `projectsOf(fields)` | 函数 | 126 |  |
| `changesList(event)` | 函数 | 145 | 这条状态事件是不是「列表变了」：成功的改动操作才算，读操作和失败的不算。 |
| `ask(host, op, fields, timeoutMs)` | 函数 | 156 | 发一条命令，等它的回执；超时、发不出去都回 ok:false，不抛。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 6 | 随手记：左栏底部一个入口，打开是一整页随手记清单；速记小窗由外壳管，记下的条目在这里整理。 |

### `client/ui/model.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STATUS_LABELS` | 常量 | 7 |  |
| `STATUS_TABS` | 常量 | 15 | 筛选页签的先后：回收站放最后。 |
| `timeText(at, now)` | 函数 | 25 | 时间一行：今天的只写几点几分，今年的写月日，往年的带年份。汉字和数字之间留半角空格（界面文案规矩）。 |
| `sourceText(entry)` | 函数 | 39 | 来源一行：「程序名 · 窗口标题」，缺哪样省哪样；都没有回空串。 |
| `toggled(selected, id)` | 函数 | 46 | 勾一条或取消一条。 |
| `keepVisible(selected, entries)` | 函数 | 54 | 列表换了（筛选、刷新）以后，只留还在列表里的勾选。 |
| `toggledAll(selected, entries)` | 函数 | 63 | 全选按钮：当前列表全勾上了就全取消，否则全勾上。 |
| `selectedInOrder(entries, selected)` | 函数 | 72 | 按勾选顺序取条目：汇总编号照列表上的先后排。 |
| `BulkAction` | 类型 | 79 |  |
| `bulkActionsOf(status)` | 函数 | 82 | 某个页签下批量操作条给哪几样：回收站里只能还原、彻底删除；别的页签汇总、转任务、归档、移入回收站。 |
| `rowStatusAction(status)` | 函数 | 94 | 单条行尾操作：回收站里的还原；已归档的放回待处理；其余可归档。 |
| `projectOptions(choices)` | 函数 | 105 | 项目下拉的候选：登记的在前、历史标签在后，去重；没有项目工作台时只剩历史标签。 |
| `removedText(removed)` | 函数 | 114 | 汇总去掉了几样东西的那句提示；什么都没去掉回空串。 |
| `PREVIEW_MAX_CHARS` | 常量 | 129 | 正文太长时列表里只露前几行，点开编辑看全文。 |
| `previewOf(text)` | 函数 | 131 |  |
| `emptyText(status, filtering)` | 函数 | 138 | 空状态那句：按页签和有没有在筛选说不同的话。 |

### `client/ui/QuickMemoPage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `QuickMemoPage()` | 函数 | 644 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `errorTextOf(error)` | 函数 | 48 | 出错文案：中文人话原样带回；英文异常、错误码换成日常提示。 |
| `optionalService(ctx, name)` | 函数 | 57 | 可选服务：直接取属性会抛就走 reflect，取不到返回 null。每次用时现取，晚装上的也认得。 |
| `registryProjectNames(service)` | 函数 | 76 | 项目工作台登记的项目名：只取名字，不碰路径；服务没有、抛错、返回不像清单都当空清单。 |
| `default(ctx, resources)` | 函数 | 114 |  |

### `server/store.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMO_DIR` | 常量 | 8 |  |
| `ENTRIES_FILE` | 常量 | 9 |  |
| `ATTACHMENT_DIR` | 常量 | 10 |  |
| `STORE_VERSION` | 常量 | 11 |  |
| `STATUSES` | 常量 | 13 |  |
| `MAX_TEXT_LENGTH` | 常量 | 14 |  |
| `MAX_ATTACHMENTS` | 常量 | 15 |  |
| `MAX_PROJECT_LENGTH` | 常量 | 16 |  |
| `SOURCE_TITLE_MAX` | 常量 | 17 |  |
| `SOURCE_APP_MAX` | 常量 | 18 |  |
| `MAX_BATCH` | 常量 | 20 | 一次批量改状态、汇总最多带多少条：再多界面也勾不过来，防误传整库。 |
| `attachmentPathOf(value)` | 函数 | 43 | 附件路径合规就原样返回，否则 null；反斜杠一律换成斜杠再判。 |
| `sourceOf(value)` | 函数 | 50 | 来源提示：只留标题和程序名两样文字，都空就当没有。 |
| `projectOf(value)` | 函数 | 58 | 项目标签：去首尾空白、压成一行、最多 40 个字。 |
| `entryOf(value)` | 函数 | 63 | 磁盘上读回的一条：缺 id、正文不是字符串的丢掉，其余字段不合格就按默认补。 |
| `parseEntries(text)` | 函数 | 91 | 解析整份 条目.json；格式不对抛错，由调用方决定先备份再重来。 |
| `serializeEntries(entries)` | 函数 | 105 |  |
| `filterEntries(entries, filter)` | 函数 | 115 | 列表筛选：状态、项目标签、关键词（正文、来源、项目都搜，不分大小写）。 |
| `historyProjects(entries)` | 函数 | 139 | 历史上用过的项目标签：按最近一次用的时间排，重名只留一个。 |
| `countByStatus(entries)` | 函数 | 150 | 每种状态有几条，界面筛选页签上的数字。 |
| `createMemoStore({…})` | 函数 | 170 | 建一个随手记存储：fs 是 ScopedFs，root 是本插件数据文件夹；now、randomId 单测注入。第一次用到时读盘，之后以内存为准；只有本插件写这份文件，外壳只往「附件/」放图。 |

### `server/summary.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TASK_TITLE_MAX` | 常量 | 9 | 任务中心标题上限，和任务中心界面一致。 |
| `PLACEHOLDER` | 常量 | 13 |  |
| `redactText(text, privateTitles)` | 函数 | 49 | 一段文字脱敏，返回干净的文字和各类去掉了几处。 privateTitles 是这条随手记记下的来源窗口标题和程序名：正文里原样出现就换成占位。 |
| `buildSummary(entries)` | 函数 | 111 | 选中的几条变成编号清单：只有正文和项目标签，时间、来源窗口、截图一概不带。多行正文续行缩进三格，粘到哪里编号都对得上。 |
| `buildTaskDraft(entries)` | 函数 | 139 | 转任务草稿：标题一句话，补充说明是脱敏清单。单条取正文第一行；多条写「处理 N 条随手记」，都属同一项目时把项目名带上。 |
