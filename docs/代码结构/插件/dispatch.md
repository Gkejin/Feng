# dispatch

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/dispatch`（包名 `@feng/dispatch`）

主脑派活后端

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 主脑派活后端 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | `member-registry:registry`、`settings:service`、`dispatch:schedules-store`、`worktrees:store` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `center-dispatch.mjs`

任务中心派活：有能领的活、有空位的成员，就替成员领一件、给它备好工作目录、起会话；会话说完就把改动交上去等调度验收，出错就按原因记失败、下回换人换模型；通过了就并回去，再看后面那件能不能接着在同一个会话里做。命中方案规则的活（方案并行稿）：先由几家各出一份方案（只出方案不动手），稿齐了交给整合的那家合成一份，原稿跟着交付留着。只经任务清单的「任务中心」服务读写任务，不碰它的内部数据；起会话、建工作副本、跑 git 都由插件注入。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `classifyFailure(title, body)` | 函数 |  |
| `stuckReasonOf(reply)` | 函数 | 回复里单独一行写「卡住：原因」就当报卡住。弱模型常在前面加列表、引用、加粗记号，或写成「卡住了：」，都认；写「卡住：无」「卡住：没有」的是说没卡住。 |
| `executorPrompt(card, continued)` | 函数 | 交给成员的整段话：任务卡加上规矩。思考能力弱的模型照着也能做。 continued：上一件通过了、这件接着在同一个会话里做，开头先说清上一件已经结束。 |
| `draftPrompt(card)` | 函数 | 交给出稿成员的话：几家各出一份，只出方案不动手。 |
| `integratePrompt(card, drafts)` | 函数 | 交给整合成员的话：几家的方案原样附上，先并排比各自的好处和代价，再取长补短合成一份。 drafts：[{ label, ok, text }]，没出成的那家写明原因，整合时知道少了谁。 |
| `returnPrompt(reason, card)` | 函数 | 退回时连任务卡再给一遍：上下文压缩过的也知道原本要改什么。 |
| `createCenterDispatcher(deps)` | 函数 |  |

### `center-wiring.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `statusEntries(output)` | 函数 | `git status --porcelain=v1 -z` 的输出：每条「两位状态 空格 路径」，用 NUL 隔开；改名、复制的后面再跟一条原来的路径，两条都收，原来那条标 old（文件已经不在那儿了）。 |
| `planDuty(configured, failed)` | 函数 | 任务中心挑成员时的在岗表：外壳交来的在岗表（休息中的已标成不在岗）打底，这件失败过的成员再标成不在岗。 |
| `planRequest(card, task, {…})` | 函数 | 交给派活规则的请求：任务卡全文只用来算字数；打标签只看任务自己写的标题、目标、步骤和补充，不看卡片模板里「步骤：」「怎么验：」这些每张卡都有的固定字样；步骤数照任务的步骤算。 |
| `freeSlotsOf(memberId, {…})` | 函数 | 成员还剩几个空位：在休息的一个都不给，否则上限减去在跑的。 |
| `wireCenterDispatcher(deps)` | 函数 | deps：ctx、resources、startAndPrompt(config, prompt)、emitAcp(op, payload)、emitWorktree(op, payload)、promptCheckpoint({ taskId, memberId, worktreePath })、 dispatchRulesService()、runningCountsByMember()、limitOf(memberId)、duty()、resting(memberId)、paused()、log(text)。 duty() 是外壳交来的在岗表（休息中的也标成不在岗），resting(memberId) 说它此刻在不在休息，labelOf(memberId) 给成员的名字。 |

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `mount()` | 函数 | M9 派活后端阶段不做界面；状态栏、命令面板入口与开关卡片留给前端阶段。 |

### `concurrency.mjs`

M12 派活纯函数：并发计数、提示文案、双方案代价卡，全部不碰进程和存储。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CONCURRENCY_KEYS` | 常量 | M12 派活纯函数：并发计数、提示文案、双方案代价卡，全部不碰进程和存储。 |
| `concurrencyLimit(settings, memberId, fallback)` | 函数 |  |
| `countRunningSessions(sessions, memberId)` | 函数 |  |
| `concurrencyMessage(label, limit)` | 函数 |  |
| `clockText(at, now)` | 函数 | 几点几分；不是今天的前面加上几月几号，免得看不出是哪天。 |
| `restMessage(label, until, now)` | 函数 | 成员在休息时挡下的提示：休到几点、到点自动接着派。 |
| `restBlockedMessage(label, until, now)` | 函数 | 时间线里的休息提示，去改休息走深链。 |
| `concurrencyBlockedMessage(label, limit)` | 函数 | S34：时间线里的挡活提示，去改上限走深链。 |
| `describeChanges(diff)` | 函数 | 把 M10 的 stat/files 投影成「改哪些文件，各增删几行」。 |
| `buildDualPlanOptions({…})` | 函数 | M9 决策门要求三个代价字段，并要求恰好一个推荐项；双方案默认首项推荐。 |

### `delivery.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `collectDelivery({…})` | 函数 | changedFiles：程序从 git 状态／起点差异收来的相对路径。 addedFiles：其中本次新生成的文件；root：这件实际工作目录。 |

### `mcp/core.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SUPPORTED_PROTOCOL_VERSION` | 常量 |  |
| `LEGACY_TOOL_NAMES` | 常量 | 主脑原有的三件：派活、查任务、发群消息。 |
| `SCHEDULER_TOOL_NAMES` | 常量 | 任务中心里调度能做的：发布、改、作废、验收、退回、换人、看全部、暂停领活、接着领活。 |
| `KNOWLEDGE_TOOL_NAMES` | 常量 | 谁都能用的：在用户的知识库里搜笔记、读原文；只读设置里选的知识目录，返回前先打码。 |
| `GEMINI_TOOL_NAMES` | 常量 | 只给主会话的：把题交给用户自己订阅的 Gemini 网页版（能开深度研究），过后按编号取回答。 |
| `EXECUTOR_TOOL_NAMES` | 常量 | 任务中心里辅助蜂群能做的：再看一遍任务卡、报卡住、报一声还在做，加上查知识库；看不到改任务的工具。领和交由派活替它做：说完一轮自动交、改了哪些文件由程序收，不靠模型自己报，弱模型也不会漏交、报错文件。 |
| `BUTLER_TOOL_NAMES` | 常量 |  |
| `TOOL_NAMES` | 常量 | 不给角色时（主脑）列出的全部工具。 |
| `toolNamesFor(role, options)` | 函数 |  |
| `createMcpServer(options)` | 函数 |  |

### `mcp/offline.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `JOURNAL_ACTIONS` | 常量 | 离线时能记下、等风打开再补写的动作；查看走只读库，其余（领、交、报卡住）只有在跑的风能做。 |
| `readTaskCenter(settingsDir)` | 函数 | 只读读出任务中心：库不在、表不在都当空。 |
| `readJournal(settingsDir)` | 函数 | 还没补写进去的那几条（task_list 一起报，免得主会话以为没记上又记一遍）。 |
| `createOfflineBridge(dataDir, now)` | 函数 | 回执照风在线时的形状造（states['task-board/state'].state.center），core.mjs 不用分两套读。 now 可注入，测试用。 |

### `mcp/server.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `commandTimeoutMs(command)` | 函数 | 按命令算该等多久：两处等回复的地方都用它，别各写一份。 |
| `connectPipeBridge(path, onclose)` | 函数 |  |

### `mcp/wait.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `parseArgs(argv)` | 函数 | 命令行参数：<taskId> 加可选的超时、间隔（分钟、秒）。 |
| `taskFromReply(reply, taskId)` | 函数 | 派出去的活记在任务中心（dispatch/state 只记派活回执，没有交回正文）。 query_task 走的是任务清单的旧队列 tasks，这里直接读同一份 state 的 center.tasks。 |
| `waitForTask({…})` | 函数 | 按间隔查一件派活的最终结果。sendCommand 可注入，便于用假管道或假回执测；风没开、管道断了都只当还没交回，接着按间隔重试，绝不报错退出。 |
| `run(argv)` | 函数 | 命令行入口；返回的就是进程退出码：0 交回，1 失败，2 超时或参数错。 |

### `schedule.mjs`

M13 定时派活地基：用 croner 把 cron 表达式展开成后续若干个运行时刻（ISO 8601）。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `nextRuns(pattern, {…})` | 函数 | 算从 from（含该时刻）往后 count 次命中的时间，返回 UTC 的 ISO 8601 字符串数组。 timezone 为 IANA 时区（如 Asia/Shanghai），表达式按该时区的墙上时间解释。 |
| `missedRuns(pattern, {…})` | 函数 | 算 lastRun 之后、now 之前（不含 now）本该跑但没跑的时间点。 policy 为 'skip' 时全部丢弃；为 'latest' 时只补其中最晚的一次。返回 UTC 的 ISO 8601 字符串数组；没有错过返回空数组。 |

### `schedules.mjs`

M19 D6 第二步：纯逻辑的调度表。只在内存里算运行时间，不接插件、不自行读真实时钟。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createScheduleTable(options)` | 函数 | 建一张内存调度表。 |

### `self-release.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RUNNER` | 常量 | 出新版的跑腿程序，经受控执行用风自己带的 Node 起。 |
| `RELEASE_TIMEOUT_MS` | 常量 | 整轮检查加打包一般十几分钟，三个小时还没完就当卡住了。 |
| `STATE_FILE` | 常量 | 插件数据目录里存这一份状态的文件。 |
| `LOG_DIR` | 常量 | 插件数据目录里放每次记录的文件夹。 |
| `isFengSourceManifest(text)` | 函数 | 是不是 Feng 的源码：package.json 叫 feng，而且有出发布那条命令。 |
| `failedStepOf(log)` | 函数 | 从记录里找卡在哪一步，用日常话说：哪个阶段（整轮检查里再细到哪一项）没过；端到端没过的再带上最多三条用例名。找不到就说「没跑起来」，让人看记录。 |
| `logFileName(now)` | 函数 | 记录文件名：出新版-年月日-时分秒.txt，按时间排得开。 |
| `createSelfRelease(deps)` | 函数 | deps： - run(repoPath, logFile) → Promise<{ code, timedOut }>：起跑腿程序，等它跑完； - isFengSource(repoPath) → Promise<boolean>； - readRelease(repoPath) → Promise<{ version, builtAt }>：源码「发布」里更新清单写的版本和打包时间； - readText(path)、writeState(text)、readState() → 记录和状态文件的读写，读不到给空串； - logFile(now) → 这次记录写在哪； - emitNotice(kind, message, details)、note(taskIds, text)、changed()、now()。 |

### `self-release/runner.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `releaseEnv(env)` | 函数 | 交给出发布的环境：照抄本进程的，去掉风自己的那些。 |
| `releaseCommand(platform, comspec)` | 函数 | 出发布的命令：Windows 上 npx 是个 .cmd，要经 cmd 起；整条命令加引号原样交给 cmd，中文脚本名不走样。 |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default(ctx, resources)` | 函数 |  |

### `state.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createDispatchState(options)` | 函数 |  |
| `viewState(state)` | 函数 |  |
| `setToneScript(state, scriptPath)` | 函数 |  |
| `setRunningSessions(state, sessions)` | 函数 |  |
| `upsertRunningSession(state, session)` | 函数 | acp/state 是单会话事件；按 sessionId 合并，不能把同家其他会话冲掉。 |
| `setQueuedTasks(state, tasks)` | 函数 |  |
| `beginPause(state, now)` | 函数 |  |
| `endPause(state, now, options)` | 函数 |  |
| `setReadOnly(state, value)` | 函数 |  |
| `recordOperation(state, payload)` | 函数 |  |
| `recordDispatchPlan(state, payload)` | 函数 | 派活记录：留下这次派给谁、用哪个模型、为什么这么派，供界面以后显示理由。 |
| `recordDispatchFailure(state, payload)` | 函数 |  |
| `recordDecisionRejection(state, message)` | 函数 |  |
| `setMcpServers(state, servers)` | 函数 |  |

### `tone-check.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `configuredScriptPath(options)` | 函数 |  |
| `runScriptCheck(scriptPath, text, deps)` | 函数 | 真脚本用法见脚本头：node 任务卡口吻检查.cjs <任务卡文件>，有问题逐行列出并以 1 退出。临时任务卡的读写与脚本执行都走调用方从基座拿到的受控能力（ctx.fs / resources.exec），本模块不直接导入 node:fs / node:child_process。 |
| `checkToneCard(text, options)` | 函数 |  |
