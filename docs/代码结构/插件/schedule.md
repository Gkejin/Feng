# schedule

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/schedule`（包名 `@feng/plugin-schedule`）

定时任务：你定好「几点、做什么、派给谁」，到点风就自动把这件事派给那位成员干；电脑关着或睡着了错过的，开机或醒来按你选的规矩补上。到点派活走派活插件的正常路子，先看那位成员忙不忙、额度够不够，不硬塞。

## 功能

出处：[docs/功能/schedule.json](../../功能/schedule.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 定时任务中心：新建定时任务到点自动派给指定成员（时间选「多久一次 + 几点」，列表写「每天 9:00」这类大白话，cron 写法收在「高级」里），支持暂停、继续、删除确认与错过后的补跑策略 | 左栏插件组「定时任务」、命令面板「打开定时任务」 | `schedule-center.spec.ts`、`m19-schedules.spec.ts` | M-定时任务表单 |

## 要点

- 算运行时间：`schedule.mjs` 用 croner 把 cron 表达式按条目的时区展开成后面几次命中的时刻；时区填 `local`（新建不填时就存这个）时每次现取本机时区来算，界面只说「按这台电脑的时间」，不写时区名；老条目存的 IANA 时区名（比如 `Asia/Shanghai`）照旧认，不自动改；时区写错了当场说「填 local（按本机时区）或 IANA 时区名」；表达式错了翻成中文并指明是分、时、日、月、星期哪个字段不合法
- 调度表：`schedules.mjs` 的 `createScheduleTable` 是一张纯内存表：新建、改（`update`）、暂停、恢复、删除、列出、算哪几条到期、记这次真跑过的时间（`lastRun`）；下一次从 `lastRun`、恢复时间、创建时间、补跑锚点里最晚的那个往后算，所以暂停再恢复不会把以前错过的全补一遍；改了时间或时区就把改的那一刻记成新锚点，改之前的时刻不当成漏跑补出来
- 到点派活：`server/index.mjs` 的 `dispatchScheduledEntry` 经派活插件的 `dispatchScheduled` 派一件活，任务编号是 `sched-{条目}-{时刻}`，标题自动写成「定时：…」；成员忙着或额度有问题时派活插件回 `{ok:false, reason}`，这次不记运行时间，同一个时刻只提醒你一次「等成员空闲再派」，不反复吵
- 节拍：不再每 30 秒轮询：按「离最近一条到点还有多少毫秒」挂一个递归定时器，最多等 60 秒；已经到点却没派成的回落到 30 秒重试，免得原地打转；新建、暂停、恢复、删除、补跑之后都立刻重排一次，新条目不用等到下一分钟
- 立即跑一次：`schedule-run-now {id}` 当场按现在的时刻派一次（暂停着的也能跑，跑完仍暂停），再照时间表排下一次；`schedule-resume` 点「继续」时也当场跑一次（带 `runNow:false` 只恢复不跑）；派活整体暂停、上一次刚派出还没确认、成员正忙或额度不够时这次不跑，回执带 `ok:false` 和一句原因，「继续」本身照样办成、只发一条提醒
- 改已有任务：`schedule-update {id, ...要改的字段}` 能改名字（`name`）、做什么（`text`）、时间（`cron`、`timezone`）、派给谁、会话方式、工作副本、结果发回的会话、补做选项；条目编号、创建时间、上次运行、历次运行记录都留着，不删了重建；改坏了（写法不对、没给要改的）整条不动、回执说原因
- 历次运行记录：每派出一次记一条（契约 `ScheduleRunRecord`：哪次触发——到点、补跑、手动、继续，计划时刻、开始、在跑／做完／没成、结束时刻、结果正文、没成的原因），状态里每条带 `runs`（新的在前），每条最多留 50 次；成员交回时记结果，任务中心回帧做完或取消时跟着收尾；存在 `schedule_runs` 表（迁移 022），删条目连记录一起删；老库升级后原有条目一条不丢
- 结果只放正文：记进运行记录的结果用契约 `scheduledResultBody` 去掉交回格式（「状态：做完」这类状态行、「说法提醒」段、思考段），代码块里的原样留着；成员交回后发给派活方（含定时任务填的结果会话）的「做完了」提醒和任务中心的验收备注也照这样只放正文；派活时给成员的任务卡不变，因为判断做没做完要靠那行状态
- 补做选项是契约字段：`SCHEDULE_CATCH_UP_POLICIES`（`latest` 醒来补做最近一次、`skip` 不补）和 `SCHEDULE_CATCH_UP_LABELS`（界面用的说法）；外壳放行的命令以契约 `SCHEDULE_COMMAND_OPS` 为准，单测逐条对上
- 确认收到才算跑过：派出去后等任务中心回一帧含这个任务编号的状态（最多 15 秒）才记 `lastRun`；没回就提醒一句「这次不记运行时间，下次照样补」，免得活被半路丢掉还当作跑过了
- 补跑错过的：每条自己选：醒来补做最近一次（`latest`），或干脆不补等下一次（`skip`）；开机时等任务中心回第一帧状态才补跑（等不到 15 秒后兜底），因为太早派出去的活会没人接；电脑从睡眠醒来时外壳发 `schedule-catch-up`，30 秒内连着醒两次只补一次
- 暂停、恢复、删除：`schedule-pause`、`schedule-resume`、`schedule-remove` 三个命令，暂停的不参与到期和补跑；恢复时把恢复时刻记成新锚点；删除先在内存里删再删存档，界面删之前要再点一次「删除」确认
- 存档：条目存在基座提供的调度存档服务 `dispatch:schedules-store`（`schedules` 表，一列一个字段），不直接读写派活插件的文件；每次动作只写改动的那一条；启动时整份读不出来就按空表起并提醒，坏一条就跳过一条、写明是哪个条目为什么跳过
- 派活整体暂停时不动：派活插件整体暂停时不派到点的活，留到恢复之后按各自的补跑规矩处理
- 出错都有话说：派活插件没在跑、存档服务不能写、派活调用抛错、节拍里出错，都经 `schedule/notice` 事件发一条中文提醒（`schedule_error`、`schedule_storage`、`schedule_skipped`、`schedule_running`），界面顶部弹一条黄条，能手动关掉
- 界面：`client/ui/ScheduleCenter.tsx`：清单里每条写着做什么、什么时候（cron 翻成一句人话）、派给谁（名单里查不到写「未知成员」）、下一次什么时候跑或「已暂停」、上次什么时候跑（派出去的那件还在任务中心就带「看这次结果」），带暂停／继续和删除，删除前就地说清「到点不再派活、删了找不回来」，按钮的读屏名带上这条任务；新建表单填「到点做什么」「派给谁」「什么时候」（平常选「多久一次」（每天、工作日、周末、每周几、每小时）加「几点」；cron 写法收在「高级：自己写定时写法」里，下面实时翻成人话，按这台电脑的时间；「几点」没填完整不改 cron，空着保存会挡下）、「电脑关着或睡着了错过了」两档；空清单时给两个例子，点一下带进表单；报错一律「没能…：原因」
- 翻人话：`client/ui/cron-text.ts` 只认常见的几种写法（每天、工作日、每周几、每小时、每几分钟、每月几日），认不出的原样返回，不猜；清单里认不出的写「自定义时间」，原写法放悬停；「下一次」统一说「今天 18:30」「明天 09:05」「12月2日 周三 09:00」
- 入口与热加载：命令面板和左栏登记一条「打开定时任务」（关键字带定时、计划、每天、每周、自动派活、cron），右栏「后台任务」末行也点得开；关插件或热加载时命令、对话框、节拍定时器、事件订阅一起收回，定时器走基座登记的 `resources.timer`，泄漏检查也数得到
- 定时任务的成员下拉不列这台电脑上没装的成员，正在用的那个照样留着显示（走查 27）

## 计划开发

- 定时任务页面：立即跑一次、改任务、按次打开历次结果、补做选项进编辑这些后端已经有了（见上），界面还没接，由后续界面分支做（云端待办「定时任务页面」）。
- 新建时选「接着原来那个会话跑」和指定工作副本：后端和存档都认 `sessionMode: 'resume'` 和 `worktree`，界面固定按新会话存，这两项还选不了。
- 对话里显示定时任务派出去的那段原话：现在会话里看不到当时发给成员的内容（走查第 80 条），这次没做。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 定时任务 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `dispatch:service`、`dispatch:schedules-store` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | `schedule-list`、`schedule-add`、`schedule-remove`、`schedule-pause`、`schedule-resume`、`schedule-set-catchup`、`schedule-run-now`、`schedule-update` |

## 事件

发出的事件（`ctx.emit`）：

- `schedule/notice`（`server/index.mjs:153`）
- `schedule/state`（`server/index.mjs:163`）
- `task-board/command`（`server/index.mjs:177`）

订阅的事件（`ctx.on`）：

- `schedule/command`（`server/index.mjs:787`）
- `task-board/state`（`server/index.mjs:793`）
- `member/attention`（`server/index.mjs:813`）：成员交回：记这次的结果正文（去掉交回格式），界面按次打开。

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default()` | 函数 | 2 | iframe 入口留空：定时任务是进程内界面插件，在 client/ui/。 |

### `client/ui/catch-up-switch.ts`

定时任务每一条的「错过补跑」档位：列表里怎么说、切换按钮切到哪一档、等切换结果怎么认。两档的叫法和新建表单里的一致：醒来补做最近一次、不补，等下一次。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CatchUp` | 类型 | 9 | 定时任务每一条的「错过补跑」档位：列表里怎么说、切换按钮切到哪一档、等切换结果怎么认。两档的叫法和新建表单里的一致：醒来补做最近一次、不补，等下一次。 |
| `CATCH_UP_LABELS` | 常量 | 12 | 两档的叫法，新建表单和列表共用。 |
| `catchUpText(catchUp)` | 函数 | 18 | 列表那一行里的说法。 |
| `otherCatchUp(catchUp)` | 函数 | 23 | 点一下切到的另一档。 |
| `catchUpSwitchLabel(catchUp)` | 函数 | 28 | 切换按钮上的字：写切过去以后是什么样。 |
| `CatchUpCommand` | 接口 | 33 | 发出去、还在等结果的切换命令。 |
| `CATCH_UP_FAIL_TEXT` | 常量 | 41 |  |
| `startCatchUp(id, current)` | 函数 | 43 |  |
| `catchUpOutcomeFromState(command, schedules)` | 函数 | 54 | 清单推来时：那一条换到了目标档就算成了；条目没了也算没成；还没换接着等（回 null）。 |
| `catchUpOutcomeFromNotice(command, notice)` | 函数 | 66 | 等结果时来了定时任务报错：就是这条没成，原因照提示写。 |
| `CATCH_UP_NO_REPLY_TEXT` | 常量 | 76 | 半分钟还认不出：不说没成，请人看一眼这一条现在写的是哪一档。 |

### `client/ui/command-result.ts`

定时任务的命令成没成：命令通道只回「送到了」，插件随后才写存档。没成时插件先推一条定时任务提示（带原因），再推清单；成了只推清单。所以这里按「等着的那条命令」认：先来定时任务提示就是没成，清单里看到效果就是成了。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ScheduleCommandOp` | 类型 | 9 | 定时任务的命令成没成：命令通道只回「送到了」，插件随后才写存档。没成时插件先推一条定时任务提示（带原因），再推清单；成了只推清单。所以这里按「等着的那条命令」认：先来定时任务提示就是没成，清单里看到效果就是成了。 |
| `PendingCommand` | 接口 | 13 | 发出去、还在等结果的那条命令。 |
| `CommandOutcome` | 类型 | 26 | 成了；或没成，带要写在表单里、那一条下面的整句。 |
| `COMMAND_REPLY_TIMEOUT_MS` | 常量 | 29 | 等结果最多等多久：和命令通道一样等半分钟，到点还没认出来就请人看一眼清单。 |
| `startCommand(op, id, schedules, failText)` | 函数 | 31 |  |
| `failureText(failText, reason)` | 函数 | 43 | 没成那句：「没能保存定时任务：<原因>。再试一次」；原因末尾的句号不重复。 |
| `outcomeFromState(command, schedules)` | 函数 | 49 | 清单推来时：看到这条命令的效果就算成了，没看到就接着等（回 null）。 |
| `isScheduleFailureNotice(kind)` | 函数 | 66 | 定时任务插件报错的两种提示；别的提示（派活暂停、额度之类）跟这条命令无关。 |
| `outcomeFromNotice(command, notice)` | 函数 | 71 | 提示推来时：等着结果的时候来了定时任务报错，就是这条没成，原因照提示写。 |
| `outcomeFromError(command, reason)` | 函数 | 81 | 命令根本没送到（后台没连上、宿主拒了）。 |
| `noReplyOutcome(command)` | 函数 | 86 | 等了半分钟还认不出成没成：不说「没成」，请人看一眼清单再决定要不要重来。 |

### `client/ui/cron-text.ts`

定时任务的 cron 写法翻成一句人话：只认常见的几种，认不出的原样给出，不猜。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DEFAULT_CRON` | 常量 | 6 | 新建表单默认的时间：每天 9:00。 |
| `REPEAT_OPTIONS` | 常量 | 12 | 新建表单「多久一次」的几种：每天、工作日、每周几、每小时整点。值就是 cron 里星期那一格（每小时单列），选好再配上「几点」拼成 cron。 |
| `nextRunLabel` | 转出 | 30 | 从 @host |
| `cronText(cron)` | 函数 | 36 |  |
| `SimpleWhen` | 接口 | 59 | 表单上「多久一次 + 几点」能说清的时间；说不清的（每月几号、每 10 分钟这类）只能在「高级」里写。 |
| `simpleWhenOf(cron)` | 函数 | 66 | 这条 cron 能不能用「多久一次 + 几点」表达：能就回那两项，不能回 null。 |
| `cronOfSimple(when)` | 函数 | 81 | 「多久一次 + 几点」拼回 cron；时间没写好就按 9:00。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 18 | 定时任务中心：到点自动把一件活派给选定的成员。条目由派活后端存，这里只发命令、看状态。 |

### `client/ui/last-run.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `lastRunText(lastRun, now)` | 函数 | 18 | 没跑过（或记下的时刻读不出来）写「还没跑过」；跑过写「上次跑 今天 08:00」。 |
| `lastRunTaskId(entryId, lastRun)` | 函数 | 33 | 上次跑派出去的那件任务的编号：派活时按「sched-条目编号-计划时刻毫秒」起名，lastRun 记的就是那个计划时刻（plugins/schedule/server 的 buildScheduledDispatchPayload 和 markRun）。没跑过或时刻读不出来回空串。 |
| `resultTaskOf(entryId, lastRun, found)` | 函数 | 39 | 「看这次结果」要打开的那件：任务中心里还有这件才给编号，没跑过、已经清掉的回空串，按钮不出。 |

### `client/ui/ScheduleCenter.tsx`

定时任务中心：到点自动把一件活派给选定的成员。条目由派活后端存，这里只发命令、看状态。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `timezoneLabel(rawZone, locale)` | 函数 | 63 | 时区给人看的叫法：「Asia/Shanghai」这种编号普通用户看不懂，按界面语言取本地名（中国标准时间）；取不到本地名就写偏移（UTC+8），连偏移也取不到才退回编号。 |
| `timezoneLabel(zone, locale)` | 函数 | 65 | 时区给人看的叫法：「Asia/Shanghai」这种编号普通用户看不懂，按界面语言取本地名（中国标准时间）；取不到本地名就写偏移（UTC+8），连偏移也取不到才退回编号。 |
| `ScheduleCenter()` | 函数 | 138 |  |

### `client/ui/ScheduleDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `openSchedule()` | 函数 | 15 |  |
| `closeSchedule()` | 函数 | 19 |  |
| `ScheduleDialog()` | 函数 | 24 | 外壳原来在 App 里画的那层挪到插件自己的 app.overlay 贡献里。 |

### `schedule.mjs`

M13 定时派活地基：用 croner 把 cron 表达式展开成后续若干个运行时刻（ISO 8601）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LOCAL_TIMEZONE` | 常量 | 6 | 时区写这个值表示按本机时区算（和契约 SCHEDULE_LOCAL_TIMEZONE 同值）。 |
| `machineTimezone()` | 函数 | 9 | 本机现在的时区名；取不到按 UTC，不让一条任务因为取不到时区就算不出时间。 |
| `resolveTimezone(timezone)` | 函数 | 19 | 'local' 换成本机现在的时区，其余原样返回；每次算时间现取，换了时区跟着换。 |
| `nextRuns(pattern, {…})` | 函数 | 57 | 算从 from（含该时刻）往后 count 次命中的时间，返回 UTC 的 ISO 8601 字符串数组。 timezone 为 IANA 时区（如 Asia/Shanghai），表达式按该时区的墙上时间解释。 |
| `missedRuns(pattern, {…})` | 函数 | 102 | 算 lastRun 之后、now 之前（不含 now）本该跑但没跑的时间点。 policy 为 'skip' 时全部丢弃；为 'latest' 时只补其中最晚的一次。返回 UTC 的 ISO 8601 字符串数组；没有错过返回空数组。 |

### `schedules.mjs`

M19 D6 第二步：纯逻辑的调度表。只在内存里算运行时间，不接插件、不自行读真实时钟。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SCHEDULE_TICK_MAX_MS` | 常量 | 7 |  |
| `SCHEDULE_TICK_RETRY_MS` | 常量 | 10 |  |
| `createScheduleTable(options)` | 函数 | 188 | 建一张内存调度表。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 74 |  |

### `server/run-history.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createRunHistory(options)` | 函数 | 39 |  |
