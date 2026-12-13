# schedule

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/schedule`（包名 `@feng/plugin-schedule`）

定时任务：你定好「几点、做什么、派给谁」，到点风就自动把这件事派给那位成员干；电脑关着或睡着了错过的，开机或醒来按你选的规矩补上。

为什么这么做、怎么用：[README](../../../plugins/schedule/README.md)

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
| 派活命令 | `schedule-list`、`schedule-add`、`schedule-remove`、`schedule-pause`、`schedule-resume`、`schedule-set-catchup` |

## 事件

发出的事件（`ctx.emit`）：

- `schedule/notice`（`server/index.mjs:120`）
- `schedule/state`（`server/index.mjs:130`）
- `task-board/command`（`server/index.mjs:144`）

订阅的事件（`ctx.on`）：

- `schedule/command`（`server/index.mjs:669`）
- `task-board/state`（`server/index.mjs:675`）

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
| `CRON_PRESETS` | 常量 | 6 | 新建表单里点一下就填好的几种常用时间。 |
| `nextRunLabel` | 转出 | 18 | 从 @host |
| `cronText(cron)` | 函数 | 24 |  |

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
| `timezoneLabel(zone, locale)` | 函数 | 56 | 时区给人看的叫法：「Asia/Shanghai」这种编号普通用户看不懂，按界面语言取本地名（中国标准时间）；取不到本地名就写偏移（UTC+8），连偏移也取不到才退回编号。 |
| `ScheduleCenter()` | 函数 | 129 |  |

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
| `nextRuns(pattern, {…})` | 函数 | 39 | 算从 from（含该时刻）往后 count 次命中的时间，返回 UTC 的 ISO 8601 字符串数组。 timezone 为 IANA 时区（如 Asia/Shanghai），表达式按该时区的墙上时间解释。 |
| `missedRuns(pattern, {…})` | 函数 | 82 | 算 lastRun 之后、now 之前（不含 now）本该跑但没跑的时间点。 policy 为 'skip' 时全部丢弃；为 'latest' 时只补其中最晚的一次。返回 UTC 的 ISO 8601 字符串数组；没有错过返回空数组。 |

### `schedules.mjs`

M19 D6 第二步：纯逻辑的调度表。只在内存里算运行时间，不接插件、不自行读真实时钟。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SCHEDULE_TICK_MAX_MS` | 常量 | 7 |  |
| `SCHEDULE_TICK_RETRY_MS` | 常量 | 10 |  |
| `createScheduleTable(options)` | 函数 | 169 | 建一张内存调度表。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 50 |  |
