# schedule

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/schedule`（包名 `@feng/plugin-schedule`）

定时任务：你定好「几点、做什么、派给谁」，到点风就自动把这件事派给那位成员干；电脑关着或睡着了错过的，开机或醒来按你选的规矩补上。到点派活走派活插件的正常路子，先看那位成员忙不忙、额度够不够，不硬塞。

## 功能

出处：[docs/功能/schedule.json](../../功能/schedule.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 打开定时任务页：中栏整页（和任务中心、资料库同一套页头和内容宽度），不再是弹窗；四态齐全：正在读、读不到（带「再读一次」）、还没有（一句话、「新建定时任务」和两个例子）、清单 | 左栏插件组「定时任务」、命令面板「打开定时任务」、插件中心「去看看」 | `schedule-center.spec.ts` | M-定时任务表单 |
| 看清单：一行只放最要紧的——状态点（没跑过、在跑、上次做完、上次没做成、跑过，形状各不同，悬停和读屏念整句）、做什么（有名字用名字）、几点（「每天 9:00」，不写时区名）、派给谁的头像、立即跑一次、启用开关、更多；点开那一条才看下一次、补跑和历次结果 | 定时任务页的清单 | `schedule-center.spec.ts` | 无 |
| 新建定时任务：名字（可空）、到点做什么、派给谁、什么时候（「多久一次 + 几点」，cron 写法收在「高级」里，下面实时翻成人话，按这台电脑的时间）、电脑关着或睡着到点没跑成怎么办（补跑一次或不补），一律按本机时区存 | 定时任务页页头「新建定时任务」、空清单的例子 | `schedule-center.spec.ts`、`m19-schedules.spec.ts` | M-定时任务表单 |
| 改定时任务：名字、做什么、时间、派给谁、补做选项都能改，只发改过的字段，条目编号和历次结果都留着，不删了重建；改坏了表单不关、就地说原因 | 那一条的「更多」→「改…」 | `schedule-center.spec.ts` | 无 |
| 立即跑一次：当场派一次（暂停着的也能跑，跑完仍暂停），跑起来了历次结果多一条「在跑」，没跑成（派活整体暂停、成员忙或额度不够、上一次还没确认）就在那一条下面写后端给的原因，那句旁边的叉能收起 | 那一条的「立即跑一次」 | `schedule-center.spec.ts` | 无 |
| 启用开关：关掉就暂停；暂停后打开就继续，并当场跑一次（状态点变成在跑），这次没跑成时继续照样办成、在那一条下面写一句为什么没跑 | 那一条右边的开关 | `schedule-center.spec.ts`、`m19-schedules.spec.ts` | 无 |
| 历次结果：新的在前，每次一行「什么时候 · 怎么跑起来的（到点、开机或醒来补跑、立即跑一次、继续时）· 成没成」，点开看这次的结果正文（只有正文，没有交回格式），能跳到这次跑的那段对话；一次先列 10 次，多的点「再看 10 次」 | 点那一条的标题展开 | `schedule-center.spec.ts` | 无 |
| 删除定时任务：放进「更多」，确认框写清删了到点不再派活、历次结果一起删、找不回来，默认焦点在「不删」 | 那一条的「更多」→「删除…」 | `schedule-center.spec.ts` | 无 |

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
- 暂停、恢复、删除：`schedule-pause`、`schedule-resume`、`schedule-remove` 三个命令，暂停的不参与到期和补跑；恢复时把恢复时刻记成新锚点；删除先在内存里删再删存档，界面删之前弹确认框
- 存档：条目存在基座提供的调度存档服务 `dispatch:schedules-store`（`schedules` 表，一列一个字段），不直接读写派活插件的文件；每次动作只写改动的那一条；启动时整份读不出来就按空表起并提醒，坏一条就跳过一条、写明是哪个条目为什么跳过
- 派活整体暂停时不动：派活插件整体暂停时不派到点的活，留到恢复之后按各自的补跑规矩处理
- 出错都有话说：派活插件没在跑、存档服务不能写、派活调用抛错、节拍里出错，都经 `schedule/notice` 事件发一条中文提醒（`schedule_error`、`schedule_storage`、`schedule_skipped`、`schedule_running`），界面顶部弹一条黄条，能手动关掉
- 界面：`client/ui/` 拆成小文件：`SchedulePage.tsx`（整页、四态、弹窗开关）、`ScheduleRow.tsx`（一行和点开那块）、`RunHistory.tsx`（历次结果）、`ScheduleEditor.tsx` 和 `WhenField.tsx`（新建、改共用的表单）、`ScheduleDeleteDialog.tsx`、`StatusMark.tsx`（状态点）；纯函数在 `schedule-data.ts`（派活状态里的 schedules 逐字段兜底，坏一条丢一条，运行记录排成新的在前）、`schedule-row.ts`（一行显示什么）、`run-history.ts`（触发方式、成没成的说法和状态点取值）、`editor-draft.ts`（草稿、新建发什么、改只发改过的）；命令成没成在 `command-result.ts` 认：插件回执带 `ok:false` 和原因就是没成（壳解析 `schedule/state` 时留着这两项，界面经 `host.events` 收）、先来定时任务报错提示也是没成、清单里看到效果就是成了（新建多一条、暂停继续变了、立即跑一次多一次运行、改的字段对上了）；一次只等一条命令，半分钟认不出就请人看一眼，不说没成；时区：新建存 `local`，改老条目时改了时间才顺手换成 `local`，界面一处都不写时区名；补做选项用契约 `SCHEDULE_CATCH_UP_LABELS` 的说法，只在改、新建的表单和点开那块出现；报错一律「没能…：原因。再试一次」
- 翻人话：`client/ui/cron-text.ts` 只认常见的几种写法（每天、工作日、每周几、每小时、每几分钟、每月几日），认不出的原样返回，不猜；清单里认不出的写「自定义时间」，原写法放悬停；「下一次」统一说「今天 18:30」「明天 09:05」「12月2日 周三 09:00」
- 入口与热加载：插件贡献一张整页（`app.page`，左栏插件组和命令面板由整页出），另登记 `schedule.open` 命令开这一页（插件中心「去看看」按命令找）；左栏插件组的顺序认旧编号 `schedule` → `page:schedule`，存过的顺序不丢；关插件或热加载时命令、整页、节拍定时器、事件订阅一起收回，定时器走基座登记的 `resources.timer`，泄漏检查也数得到；右栏不放定时任务
- 定时任务的成员下拉不列这台电脑上没装的成员，正在用的那个照样留着显示（走查 27）

## 计划开发

- 新建时选「接着原来那个会话跑」和指定工作副本：后端和存档都认 `sessionMode: 'resume'` 和 `worktree`，界面固定按新会话存，这两项还选不了。
- 对话里显示定时任务派出去的那段原话：现在会话里看不到当时发给成员的内容（走查第 80 条），这次没做。
- 历次结果的「立即跑一次」没跑成时后端还会另发一条「调度条目「编号」…」的运行提示，里面露条目编号；要改成用名字得动 `server/index.mjs` 的 `dispatchScheduledEntry`，留给后端。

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

### `client/ui/command-result.ts`

定时任务的命令成没成：命令通道只回「送到了」，插件随后才写存档、派活。认的办法三条路，哪条先到算哪条： - 插件的回执状态带 ok:false 和原因（立即跑一次没跑成、改的写法不对……）：就是没成，原因照写； - 先来定时任务报错提示：也是没成，原因照提示写； - 清单里看到这条命令的效果（多了一条、暂停了、多了一次运行、字段改过来了）：成了。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ScheduleCommandOp` | 类型 | 11 | 定时任务的命令成没成：命令通道只回「送到了」，插件随后才写存档、派活。认的办法三条路，哪条先到算哪条： - 插件的回执状态带 ok:false 和原因（立即跑一次没跑成、改的写法不对……）：就是没成，原因照写； - 先来定时任务报错提示：也是没成，原因照提示写； - 清单里看到这条命令的效果（多了一条、暂停了、多了一次运行、字段改过来了）：成了。 |
| `SchedulePatch` | 接口 | 20 | 改任务时发的字段，和后端 schedule-update 认的同名；只放改过的。 |
| `PendingCommand` | 接口 | 30 | 发出去、还在等结果的那条命令。 |
| `CommandOutcome` | 类型 | 47 | 成了；或没成，带要写在表单里、那一条下面的整句。 |
| `COMMAND_REPLY_TIMEOUT_MS` | 常量 | 50 | 等结果最多等多久：和命令通道一样等半分钟，到点还没认出来就请人看一眼清单。 |
| `startCommand(op, id, schedules, failText, patch)` | 函数 | 67 |  |
| `failureText(failText, reason)` | 函数 | 87 | 没成那句：「没能保存定时任务：<原因>。再试一次」；原因末尾的句号不重复。 |
| `outcomeFromState(command, schedules)` | 函数 | 104 | 清单推来时：看到这条命令的效果就算成了，没看到就接着等（回 null）。 |
| `isScheduleFailureNotice(kind)` | 函数 | 131 | 定时任务插件报错的两种提示；别的提示（派活暂停、额度之类）跟这条命令无关。 |
| `outcomeFromNotice(command, notice)` | 函数 | 136 | 提示推来时：等着结果的时候来了定时任务报错，就是这条没成，原因照提示写。 |
| `outcomeFromReceipt(command, state)` | 函数 | 149 | 插件的回执状态：带 ok:false 就是这条命令没成，原因照 error 写；不带的是办成了或主动播报，回 null 接着看清单。一次只等一条命令，所以等着的时候来的 ok:false 回执就是它的。 |
| `resumeNoteOf(command, notice)` | 函数 | 164 | 点「继续」时插件当场跑一次；这次没跑成时「继续」本身照样办成，插件只发一条「「…」已继续，…这次没跑」的运行提示。等着「继续」的结果时收到这种提示，记下来写在那一条下面。 |
| `outcomeFromError(command, reason)` | 函数 | 176 | 命令根本没送到（后台没连上、宿主拒了）。 |
| `noReplyOutcome(command)` | 函数 | 181 | 等了半分钟还认不出成没成：不说「没成」，请人看一眼清单再决定要不要重来。 |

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

### `client/ui/editor-draft.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Draft` | 接口 | 13 |  |
| `EMPTY_DRAFT` | 常量 | 24 | 新建的默认：派给风、每天 9:00、错过了醒来补跑一次。 |
| `EXAMPLES` | 常量 | 33 | 空清单时给的几个例子：点一下就带进新建表单，改改再存，不存成真条目。 |
| `draftOf(item)` | 函数 | 57 |  |
| `draftReady(draft)` | 函数 | 68 | 能不能存：「做什么」和时间都得有字。 |
| `addPayloadOf(draft)` | 函数 | 73 | 新建发的字段。 |
| `patchOf(item, draft)` | 函数 | 86 | 改的时候发哪些：只放和原来不一样的；一项没改回空对象。 |
| `stepChoice(options, current, key)` | 函数 | 107 | 单选组里按方向键换选：右、下选下一项，左、上选上一项，到头绕回；Home、End 选头尾。别的键回 null，交给浏览器照常处理（Tab 照样离开这一组）。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 19 | 定时任务：到点自动把一件活派给选定的成员。一张中栏整页；条目由定时任务后端存，这里只发命令、看状态。 |

### `client/ui/run-history.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RUN_TRIGGER_LABELS` | 常量 | 10 | 这次是怎么跑起来的。 |
| `RUN_STATUS_LABELS` | 常量 | 18 | 这次成没成。 |
| `NEVER_RAN_TEXT` | 常量 | 24 |  |
| `runWhen(run, now)` | 函数 | 27 | 一次的时刻：开始时刻，读不出来用计划时刻；都读不出来回空串。 |
| `runSummary(run, now)` | 函数 | 33 | 历次结果里一次的一句话：「今天 09:00 · 到点跑的 · 做完了」；没做成带上原因。 |
| `runBody(run)` | 函数 | 43 | 点开这一次看到的正文：交回的正文；还在跑、没交回、没做成各说一句。 |
| `LastRunKind` | 类型 | 53 | 列表上状态点的几种：没跑过、在跑、上次做完、上次没做成、跑过但结果没记下（老条目只有 lastRun）。 |
| `LastRunState` | 接口 | 55 |  |
| `lastRunState(item, now)` | 函数 | 62 | 状态点取哪种、念什么：有运行记录看最新那次，没有就看老记账 lastRun。 |

### `client/ui/RunHistory.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RUN_PAGE` | 常量 | 12 |  |
| `RunHistory({…})` | 函数 | 14 |  |

### `client/ui/schedule-data.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RunItem` | 接口 | 16 | 一次运行：时刻都换成毫秒，读不出来的是 NaN（只有 finishedAt 可以是 null）。 |
| `ScheduleItem` | 接口 | 31 | 一条定时任务：名字没起是空串，界面退回用「做什么」那句。 |
| `runTime(run)` | 函数 | 66 | 排序用的时刻：开始时刻读不出来就用计划时刻，都读不出来排最后。 |
| `sortRuns(runs)` | 函数 | 72 | 新的在前；同一时刻按编号倒序，排出来每次都一样。 |
| `readRun(raw)` | 函数 | 78 |  |
| `readSchedule(raw)` | 函数 | 98 |  |
| `readSchedules(raw)` | 函数 | 122 | 整份清单：不是数组按空清单，认不出的条目丢掉。 |

### `client/ui/schedule-row.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NO_TEXT_TITLE` | 常量 | 11 |  |
| `RowView` | 接口 | 13 |  |
| `memberName(id)` | 函数 | 29 | 成员名字：名单里查不到（被移走）写「未知成员」，跟界面别处同一个说法，不露内部编号。 |
| `whenOf(cron)` | 函数 | 34 | 行上的时间：认得出的写人话，认不出的写「自定义时间」，原来的写法放悬停。 |
| `nextText(item, now)` | 函数 | 42 | 下一次：暂停着写「已暂停」，排不出来请人看一眼时间写法。 |
| `rowView(item, now)` | 函数 | 48 |  |

### `client/ui/ScheduleDeleteDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ScheduleDeleteDialog({…})` | 函数 | 7 |  |

### `client/ui/ScheduleEditor.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ScheduleEditor({…})` | 函数 | 12 |  |

### `client/ui/SchedulePage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SchedulePage()` | 函数 | 24 |  |

### `client/ui/ScheduleRow.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ScheduleRow({…})` | 函数 | 24 |  |

### `client/ui/StatusMark.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `StatusMark({…})` | 函数 | 18 |  |

### `client/ui/use-schedules.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LIST_TIMEOUT_MS` | 常量 | 26 | 清单多久没来算读不到：和命令通道一样等半分钟。 |
| `RowNote` | 接口 | 29 | 写在那一条下面的一句：没办成是 error，「已继续但这次没跑」这类是 info。 |
| `SendOptions` | 接口 | 35 |  |
| `SchedulesModel` | 接口 | 41 |  |
| `useSchedules()` | 函数 | 63 |  |

### `client/ui/WhenField.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `WhenField({…})` | 函数 | 8 |  |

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
