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
| 派活命令 | `schedule-list`、`schedule-add`、`schedule-remove`、`schedule-pause`、`schedule-resume` |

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

### `client/ui/ScheduleCenter.tsx`

定时任务中心：到点自动把一件活派给选定的成员。条目由派活后端存，这里只发命令、看状态。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ScheduleCenter()` | 函数 | 66 |  |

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
