---
标题: Marvis 成员与自动确认
分类: 成员
关键词: [Marvis, 调试端口, 9222, 端口被占, CDP, 七操作驱动, 自动确认, 多方案卡, 审批卡, 小标, 重启恢复]
代码位置:
  - plugins/member-marvis/index.mjs
  - plugins/member-marvis/server/index.mjs
  - plugins/member-marvis/driver.mjs
  - plugins/member-marvis/connection.mjs
测试:
  - tests/unit/m12-marvis.test.ts
  - tests/unit/member-marvis-auto-confirm.test.ts
  - tests/unit/marvis-auto-confirm-ondemand.test.ts
  - tests/unit/member-marvis-process-detect.test.ts
  - tests/unit/member-marvis-prompt-error.test.ts
  - tests/unit/member-marvis-reply.test.ts
  - tests/unit/member-marvis-start-fail.test.ts
  - tests/unit/dispatch-task-center-marvis.test.ts
最后核对: 2026-12-16 2629fce
---

# Marvis 成员与自动确认

> 这份文档讲代码现在怎么跑，不写计划和设想。改了这份文档提到的代码，就顺手改这里并把「最后核对」换成新提交号。
> 每个事实都带 `文件:行`；行号对不上时以代码为准，改文档。

## 一句话

把派活送来的题目经本机调试端口驱动用户自己的 Marvis 界面跑完、取回交回；默认按需自动点确认卡，多方案卡留给本人选，最后一件活结束或 Marvis 离线就停掉自动确认。

## 什么时候触发

- 派活在 `acp/command` 事件里发 start、prompt、cancel、close、pause-member/pause-all、resume-member/resume-all、ping、probe-alive（`index.mjs:11`、`index.mjs:1188-1240`），宿主监听并转异常为通知（`server/index.mjs:255-271`）。
- 审批队列在 `approvals/decision` 事件里回通过或拒绝（`index.mjs:1242-1317`；监听 `server/index.mjs:272-285`）。
- 界面点「用风打开 Marvis」走 `member-marvis/command` 的 open（`server/index.mjs:287-291`；处理 `index.mjs:1465-1494`）。
- 插件装载时向成员注册表登记 marvis（`index.mjs:302-329`；宿主 `server/index.mjs:295-328`）。
- 不从这里进来的路：用户自己在 Marvis 界面开的对话不经 `acp/command`，由定时查看按对话编号直接看卡（`index.mjs:1319-1322`、`index.mjs:1383-1427`），且只在还有持有者（派给 Marvis 的活在跑，或 Marvis 调试端口在线）时才看（`index.mjs:1436-1439`）。

## 怎么走

按先后编号，一步一件事；跨驱动与宿主的地方写清两边文件。

### 派活与取回答

1. 宿主 `apply` 建驱动与 service（`server/index.mjs:203-232`），register 把 marvis 写进成员注册表（`index.mjs:302-329`、`server/index.mjs:295-328`）；成员定义带 `startAck: true`，派活要等本插件回一帧确认题目已投进去、没起来当场退回（`index.mjs:292-300`、`index.mjs:297-298`）。
2. start、prompt、cancel、close 等命令从 `acp/command` 进来（`index.mjs:1188-1240`），宿主把抛出的异常转成一条 `dispatch/notice`（`server/index.mjs:255-271`）。
3. 并发闸：start 用 `activeCount` 比 `concurrency.marvis`（默认 2，`index.mjs:112-115`），超了发 concurrency 通知、再发一帧 aborted attention 让派活把任务放回队里并抛错（`index.mjs:948-970`）。
4. 建会话：建 session（id、空 conversationId、status=running）并发一帧 running（`index.mjs:978-987`），随后 `acquireAutoConfirm` 把这件活挂进 `autoConfirmHolders`（`index.mjs:989`、`index.mjs:490-497`）。
5. 投题：prompt 里 `ensureConnected` 后调 `driver.createConversation` 新建对话拿到 `conv_` 会话号（`index.mjs:1059-1080`；驱动 `driver.mjs:472-588`），再发一帧带 conversationId 的 running 让派活确认题目真投进去了（`index.mjs:1081-1086`、`index.mjs:832-851`）。
6. 等跑完：`waitDone` 按 pollMs/pollAttempts 轮询侧栏，`observeDone` 兼容旧版 completed 与新版回到 none（none 要连看 2 次、一次都没见过 running 连看 4 次；requires_action 不算跑完，`index.mjs:125-154`）。宿主把 pollMs 设 2000、pollAttempts 设 1800，最多约一小时（`server/index.mjs:227-229`）。
7. 取交回：`getReply` 后从后往前挑第一条带「状态：」的正文，一条都没有就回固定说明并附最后一段前 2000 字（`index.mjs:1089-1092`、`index.mjs:61-82`）；发 `member/update` 与 completed attention（`index.mjs:1093-1110`）。
8. 转审批卡：跑完再列一次待确认卡转成审批卡（`index.mjs:1111-1112`、`index.mjs:997-1022`），没有审批卡就 close（`index.mjs:1114-1116`）。
9. 出错收口：投题、连接或取回答任一步抛错，发 aborted attention 让派活当场记失败并把任务放回队里，再 `closeOut` 清会话（`index.mjs:1119-1131`、`index.mjs:869-906`、`index.mjs:1145-1181`）。

### 调试端口驱动

10. 端口常量：调试地址 `127.0.0.1:9222`（`connection.mjs:11`），静默启动参数带 `--remote-debugging-port=9222` 与 `--silent`（`connection.mjs:12-19`）；核心 service 只经七操作驱动接口工作，不访问端口、不查进程（`index.mjs:2`、`index.mjs:22-30`）。
11. 连接决策：`driver.connect` 先看页面在不在，不在就按「端口通且是 Marvis / 被别的程序占着 / 有用户进程 / 无进程」交给 `resolveMarvisConnection`——端口通且是 Marvis 就用现成的、9222 被别的程序占着就报 `marvis_port_occupied`、端口不通但有用户开的进程就报错不碰、都没有才静默拉起并等端口（`driver.mjs:439-456`、`connection.mjs:149-193`）；等端口最多 waitAttempts×waitMs（默认 60×1000ms，`driver.mjs:315-316`、`driver.mjs:391-402`）。
12. 进程探测：PowerShell 查 Win32_Process 同时拿进程名和命令行，认 Marvis.exe 与 MarvisSvr.exe，每条命令行都带调试端口标志才算 with-port、有一条没带就是 without-port，查不动退回 tasklist 只看名字按没带端口处理（`server/index.mjs:45-52`、`server/index.mjs:94-131`、`server/index.mjs:74-88`）；`hasMarvisProcess` 只在 without-port 返回 true（`server/index.mjs:133-139`）。
13. 拉起：在安装目录里挑版本号最大且带主程序的那份（`connection.mjs:120-147`、`server/index.mjs:21-26`），用 cmd start 静默拉起、工作目录设程序自己所在文件夹、超时 5000ms（`server/index.mjs:141-201`、`server/index.mjs:181-187`）。
14. 界面访问：切会话、填字、点按钮都经 `withUiLock` 串行（`driver.mjs:458-463`），CDP `Runtime.evaluate` 前置一段页面脚本（`driver.mjs:265-284`、`driver.mjs:31-184`），单条命令 60 秒没回应就断开旧连接、下次操作重连（`driver.mjs:233-255`）；焦点仿真只在真点卡时临时开、点完关，好让 `peek` 读到真实焦点（`driver.mjs:734-748`、`driver.mjs:869-878`）。

### 自动确认开与停

15. 默认开关：设置 `autoConfirm.marvis` 不等于 false 就算开，缺省开（`index.mjs:9`、`index.mjs:421-424`）。
16. 开：第一件活的 start→`acquireAutoConfirm`，或宿主探到 Marvis 调试端口在线时 `setMarvisOnline` 挂上 `marvis-online` 持有者，把引用计数从 0 加到 1 时排上自动确认定时器与查看定时器（`index.mjs:490-497`、`index.mjs:512-521`、`index.mjs:989`）；`scheduleAutoConfirm` 在没有 holder 时直接返回、没有 running 会话时只排查看定时器（`index.mjs:471-488`），定时器隔 autoConfirmMs（默认 600ms）跑一轮并 unref（`index.mjs:342`、`index.mjs:480-487`）；`scheduleWatch` 同理要 holders 非空且 watchMs 大于 0（`index.mjs:1436-1450`），宿主把 watchMs 设 1500（`server/index.mjs:230-231`）。
17. 一轮自动确认：单飞跑 `runAutoConfirm`（`index.mjs:627-631`），先 `ensureConnected`，连接失败累计到 maxConnectRetries（默认 3）就 `autoHalted`、清定时器并发通知（`index.mjs:637-656`、`index.mjs:344-345`）；逐个 running 会话 `listPendingCards`（`keepActive` 保住本人正看的会话，`index.mjs:657-672`；驱动 `driver.mjs:708-732`）。
18. 点卡：待确认卡去掉历史、测试、已完成、多方案、禁用后（`index.mjs:426-445`），单卡最多试 maxAutoRetries（默认 3）次调 `clickCard` confirm（`index.mjs:700-719`、`index.mjs:721-725`）；点成就清重试记录、撤回审批队列里对应的卡、记一条 `automatic: true` 审计（`index.mjs:726-745`、`index.mjs:562-581`）；点不成标 unresolved 下一轮再来（`index.mjs:746-763`）。
19. 停：这一轮判完某会话没有待确认卡也没有审批卡，就列侧栏确认它真跑完，置 closed、发 closed 帧、`releaseAutoConfirm`（`index.mjs:780-801`、`index.mjs:792-797`）；最后一个持有者 `releaseAutoConfirm` 把计数减到 0 时 `stopAutoConfirmNow` 清两个定时器、等正在跑的查看收尾、摘小标、清重试与通知去重记录（`index.mjs:499-549`）。
20. 自己开的对话：`watchOnce` 每 watchMs 用 `peek` 看侧栏，风派的对话按会话号跳过（`index.mjs:1383-1395`）；本人正看着 Marvis 就只点当前对话、在后台才挨个切到 requires_action 的对话去点（`index.mjs:1396-1412`、`index.mjs:1339-1381`），且只有真点过卡、本人还在看原会话才切回（`index.mjs:1413-1426`）；开着时补「风在帮你自动确认」小标（`index.mjs:1390-1394`、`driver.mjs:28-29`、`driver.mjs:1004-1021`）。
21. 暂停与恢复：pause 立刻清两个定时器，resume 清失败计数与 autoHalted 并只在还有 holder 时重排（`index.mjs:1207-1221`）；界面点「用风打开 Marvis」后看一眼，没有持有者就摘小标（`index.mjs:1465-1494`）。

### 多方案卡

22. 判定：卡上方案数大于 1 就标成要本人选（needsHumanChoice，`index.mjs:160-173`），这类卡被 `eligibleAutoCard` 排除、也会被单独挑出来（`index.mjs:426-445`、`index.mjs:448-452`）。
23. 通知：多方案卡一张都不点、标 unresolved，`notifyHumanChoice` 按「会话加卡片编号」去重后转一张带原文和全部选项的审批卡进队列，并发一帧 waiting_answer attention（`index.mjs:448-452`、`index.mjs:908-936`、`index.mjs:236-251`、`index.mjs:997-1022`）。
24. 驱动兜底：点卡走到选选项时若重查到两个以上方案，写 needs_human 进度、抛 `needs_human_options` 错误带选项列表（`driver.mjs:802-840`、`driver.mjs:807-837`）；`handleApprovalDecision` 收到这个错误不删审批卡、发 attention 请本人到 Marvis 界面挑（`index.mjs:1242-1279`、`index.mjs:1262-1278`）。
25. 重启恢复：启动时 `recoverProgress` 读进度文件（`marvis-confirm-progress.json`，`driver.mjs:319-324`），needs_human 记录卡还在就保留、不再重复叫、本人挑过卡不在了才清（`driver.mjs:881-968`、`driver.mjs:935-939`）；无论哪种都摘掉残留小标（`driver.mjs:966`、`index.mjs:1452-1456`）。

自动确认的开关状态随活的有无和失败计数变化：

```mermaid
stateDiagram-v2
  [*] --> 空闲: 插件装载，无 holder（index.mjs:417-419）
  空闲 --> 开: 第一件活 acquireAutoConfirm 或 Marvis 在线（index.mjs:490-497、512-521、989）
  开 --> 开: runAutoConfirm 点卡或重试（index.mjs:627-809）
  开 --> 空闲: 最后一件活 releaseAutoConfirm 到 stopAutoConfirmNow（index.mjs:499-549）
  开 --> 本轮停止: 连接失败达 maxConnectRetries（index.mjs:644-654）
  开 --> 空闲: pause 清定时器（index.mjs:1207-1212）
  本轮停止 --> 开: 重新 start 清 autoHalted（index.mjs:949）
  本轮停止 --> 空闲: 最后一件活结束（index.mjs:499-549）
  空闲 --> 开: resume 且还有 holder（index.mjs:1213-1221）
  空闲 --> [*]: dispose（index.mjs:1496-1528）
```

| 状态         | 谁写进去                                 | 存在哪                     | 文件:行                                          |
| ------------ | ---------------------------------------- | -------------------------- | ------------------------------------------------ |
| holder 计数  | `acquireAutoConfirm` / `releaseAutoConfirm` | 内存 Map `autoConfirmHolders` | `index.mjs:417-419`、`:490-510`                 |
| 自动确认在跑 | `scheduleAutoConfirm` 写 `autoTimer`       | 内存定时器                 | `index.mjs:471-488`                             |
| 查看在跑     | `scheduleWatch` 写 `watchTimer`            | 内存定时器                 | `index.mjs:1436-1450`                           |
| 本轮停止     | `runAutoConfirm` 写 `autoHalted`           | 内存布尔                   | `index.mjs:416`、`:644-654`                     |
| 小标开着     | `setBadge` 写 `badgeOn` 并调 showBadge     | 内存布尔 + Marvis 页面元素 | `index.mjs:1332-1337`；`driver.mjs:1004-1021`      |
| 确认进度     | `writeProgress` 写临时文件再改名           | 插件数据目录 JSON 文件     | `driver.mjs:319-324`、`:343-352`                |

## 数据

| 读写什么                            | 在哪                                        | 谁写                                                                       | 谁读                                                   |
| ----------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------ |
| `autoConfirm.marvis`               | 设置值 `settingValues`（`index.mjs:9`）    | 用户在设置里改（定义见契约设置项）                                         | `autoConfirmEnabled`（`index.mjs:421-424`）           |
| `concurrency.marvis`               | 设置值（`index.mjs:113`）                    | 用户在设置里改                                                             | `limitOf`（`index.mjs:112-115`）                        |
| `sessions`                         | 插件进程内存 Map（`index.mjs:395`）         | start/prompt/closeOut（`index.mjs:978-987`、`:1145-1181`）                    | 自动确认、查看、活跃探测（`index.mjs:657`、`:1232-1238`） |
| `approvals` / `decidingApprovals` | 内存 Map 与 Set（`index.mjs:396-397`）      | `enqueueCards`、审批处理（`index.mjs:997-1022`、`:1242-1317`）                | `autoApprovalBeingDecided`（`index.mjs:551-560`）     |
| `autoConfirmHolders`               | 内存 Map，引用计数（`index.mjs:419`）       | `acquireAutoConfirm` / `releaseAutoConfirm`（`index.mjs:490-510`）        | `scheduleAutoConfirm` / `scheduleWatch`（`index.mjs:472`、`:1439`） |
| `vanishedRounds`                   | 内存 Map（`index.mjs:402`）                 | `withdrawVanishedApprovals` 数审批卡连着几轮没看到（`index.mjs:603-611`）  | 同一函数，够两轮才撤回（`index.mjs:606-610`）           |
| `autoRetries` / `humanNotified`   | 内存 Map 与 Set（`index.mjs:403`、`:409`）  | 点卡与通知去重（`index.mjs:719`、`:767-771`、`:912-916`）                   | 下一轮点卡（`index.mjs:715`、`:1353`）                   |
| `marvis-confirm-progress.json`     | 插件数据目录（`driver.mjs:324`）            | `writeProgress`（`driver.mjs:343-352`）                                   | `recoverProgress`（`driver.mjs:886-968`）             |
| 小标 `#feng-auto-confirm-badge`     | Marvis 页面 DOM（`driver.mjs:1009`）        | `showBadge`（`driver.mjs:1004-1021`）                                       | 无，给人看                                             |
| CDP 页面连接 `page`                | 插件进程内存（`driver.mjs:331`）            | `connect` / `CdpPage.open`（`driver.mjs:439-456`、`:214-230`）            | 七操作、`peek`（`driver.mjs:1063-1089`）                  |

## 数值

| 项                      | 值                        | 定在哪                                                   | 为什么                                                 |
| ----------------------- | ------------------------- | -------------------------------------------------------- | ------------------------------------------------------ |
| 调试端口                | 9222                      | `connection.mjs:11`、`:13`                             | 固定端口才能找到用户开的那个 Marvis 调试通道           |
| 默认并发上限            | 2                         | `index.mjs:112-115`                                       | 不让 Marvis 被占满；设置可改                           |
| 自动确认轮询间隔        | 默认 600ms，宿主未改       | `index.mjs:342`                                         | 空闲不轮询，有活才隔这么久点一轮                       |
| 单卡自动重试上限        | 3                         | `index.mjs:343`                                         | 点不上就跳过，别无限重试卡住一轮                       |
| 连接失败上限            | 3                         | `index.mjs:344-345`                                     | 连不上就停本轮、发通知，恢复连接后重新派活再启         |
| 自己对话查看间隔        | 1500ms（服务默认 0，即关） | `server/index.mjs:230-231`；`index.mjs:1323`             | 有持有者（有活在跑或 Marvis 在线）时才每 1.5 秒看一眼，都没有不留定时器            |
| 等侧栏跑完              | 2000ms × 1800 次（约 1 小时） | `server/index.mjs:227-229`                           | 回复慢也不能过早收尾；旧值 10ms×30 次太短            |
| 等调试端口              | 1000ms × 60 次（60 秒）    | `driver.mjs:315-316`、`:391-402`                        | 给静默拉起留够时间，超时才报端口没通                   |
| CDP 单命令超时          | 60 秒                     | `driver.mjs:238-248`                                    | 卡住时断开旧连接，下一次操作重连                       |
| 空闲判定连看次数        | 2 次 / 没见过 running 4 次 | `index.mjs:126`、`:128`                               | 点完卡、刚建对话会短暂没在跑，别急着判跑完             |
| 交回预览字数            | 2000 字                   | `index.mjs:66`                                          | 没写状态行时带一段正文，够定位又不灌满思考段           |
| 启动器 / 进程查询超时   | 5000ms                    | `server/index.mjs:186`、`:205`                         | 拉起和查进程都要有上限，别挂住宿主                     |
| 多方案阈值              | 大于 1 个方案             | `index.mjs:169-173`；`driver.mjs:807`                  | 两个及以上就不替人选                                   |

## 出岔子怎么办

| 情况                | 怎么处理                                                                 | 用户看到什么                                   | 文件:行                                                   |
| ------------------- | ------------------------------------------------------------------------ | ---------------------------------------------- | --------------------------------------------------------- |
| 正常                | 取带「状态：」的交回、发 member/update 与 completed、转审批或关会话       | 成员栏收到交回，审批用完即清                   | `index.mjs:1089-1116`                                      |
| 没启动或连不上      | 发 aborted attention，派活记失败并把任务放回队里，closeOut 收口          | 「Marvis 起不来（没启动或连不上）」             | `index.mjs:869-906`、`:1119-1131`                         |
| 端口没通但用户开着  | 不碰用户进程、不重复拉起，提示先退出再用风打开，并发通知                 | 退出 Marvis 再点「用风打开 Marvis」的提示       | `connection.mjs:177-179`；`index.mjs:43-46`、`:897-905` |
| 9222 被别的程序占着 | `probeMarvisPort` 看 `/json/version` 的 Browser 和 `/json/list` 的页面，都不像 Marvis 就算被占：不拉起、不等端口，直接报 `marvis_port_occupied` | 「调试端口 9222 被别的程序占着」加先关掉占着它的程序的提示 | `connection.mjs:76`；`driver.mjs:405`；`index.mjs:48-52` |
| 拉起后端口一直不通  | 等端口时第一次没通就发一条「正在等 Marvis 调试端口 9222 打开（最多等 N 秒）」，等满 waitAttempts×waitMs 才报 `marvis_port_down` | 先看到在等，等满后看到端口一直没通 | `driver.mjs:376-405`；`index.mjs:820` |
| 卡在 Marvis 里被处理了 | 列待确认卡时卡要连着两轮都不见了，才把风这边对应的审批卡撤回，理由「已在 Marvis 中处理」，并清掉这张卡的「要本人选」提醒记号；只一轮读空（消息列表没渲染完、切到别的对话）不撤，中间又看到就重新数；正在决定中的卡不撤 | 审批队列里那张卡变成已撤回；一轮读空不会撤了又重开、重复提醒 | `index.mjs:37-38`、`:588-625`、`:691`、`:1342` |
| 同一张卡重复进队    | Marvis 侧按卡号跳过已在队里的卡；审批侧同号卡还在待批就原样返回、不记审计不提醒，已撤回或过期的同号卡重新打开 | 不会出现两张一样的卡、两条一样的提醒 | `index.mjs:997`；`approvals/state.mjs:151-162`；`approvals/server/index.mjs:174` |
| 连接失败达上限      | `autoHalted`、清定时器、发 marvis_problem 通知，恢复连接后重新派活再启 | 一条自动确认已停止的说明                       | `index.mjs:641-654`、`:673-688`                         |
| 单卡点不上          | 记 unresolved，同一卡到重试上限后跳过，连接级失败另按连接上限算          | 该卡下一轮再点，不必人工干预                   | `index.mjs:715-719`、`:746-771`                         |
| 多方案卡            | 一张都不点，转带选项的审批卡并发 attention，请本人到 Marvis 界面挑       | 「Marvis 有张卡要挑方案」加编号选项            | `index.mjs:448-452`、`:908-936`；`driver.mjs:819-838`  |
| 撞车（两件同时来）  | UI 操作经 `withUiLock` 串行，`autoRunning` 单飞，审批决策用 Set 去重 | 不会同时抢输入框、不会重复点同一张卡           | `driver.mjs:458-463`；`index.mjs:627-631`、`:551-560`  |
| 重启后              | `recoverProgress` 重查卡片现状，清残留小标，needs_human 卡保留记录      | 不会留下半个确认事务或一直挂着的小标           | `driver.mjs:881-968`；`index.mjs:1452-1456`             |
| 暂停 / 恢复         | pause 清两个定时器，resume 清失败计数与 autoHalted 并只在还有 holder 时重排            | 全局暂停时立刻停手，恢复后从头正常跑           | `index.mjs:1207-1221`                                      |

## 边界

- 核心 service 只经七操作驱动接口工作，不访问端口、不查进程、不直接碰 Marvis 界面（`index.mjs:2`、`index.mjs:22-30`）；端口、进程和界面访问只在驱动与宿主里（`driver.mjs:439-456`、`server/index.mjs:94-139`）。
- 用户自己开的 Marvis 一律不碰：不杀进程、不关窗口，端口不通但进程在就只提示先退出（`server/index.mjs:90-93`、`server/index.mjs:133-139`）。
- 自动确认只在有持有者时开：派给 Marvis 的活在跑，或 Marvis 调试端口在线；都没有时不常驻轮询也不留定时器（`index.mjs:417-419`、`index.mjs:512-521`、`index.mjs:1436-1439`）。
- 多方案卡绝不替人选，连审批里点通过也会被驱动挡回来（`index.mjs:169-173`、`driver.mjs:802-838`）。
- 只从带「状态：」的正文取交回，不把排在后面的思考段当结果（`index.mjs:61-82`）。
- 真机运行要先经用户同意，驱动 import 时不连端口、不查进程、不启动 Marvis（`driver.mjs:5`、`server/index.mjs:1`）。

## 怎么验

- 单测：`npx vitest run --config config/vitest.config.ts tests/unit/member-marvis-auto-confirm.test.ts tests/unit/marvis-auto-confirm-ondemand.test.ts tests/unit/member-marvis-process-detect.test.ts tests/unit/member-marvis-start-fail.test.ts tests/unit/member-marvis-reply.test.ts tests/unit/member-marvis-prompt-error.test.ts tests/unit/m12-marvis.test.ts tests/unit/dispatch-task-center-marvis.test.ts tests/unit/marvis-launch-port-fail.test.ts tests/unit/marvis-approval-sync.test.ts --coverage=false`
- 端到端：`npx playwright test --config config/playwright.config.ts tests/e2e/m12-members.spec.ts`（「M12 Marvis 假驱动完成一件活」和「派给 marvis 只到假驱动」两条；用 `FENG_E2E_FAKE_MEMBERS=1` 走假驱动，`server/index.mjs:206-212`）
- 手查：派一件给 Marvis 的活，确认窗口顶出现小标、确认卡被自动点掉、审批队列对应卡被撤回；活结束或小标消失后停止轮询；造一张两方案卡，确认一张都不点、发「要挑方案」通知且审批卡带全部选项。

## 已知问题和改进候选

- `MARVIS_LIMIT_MESSAGE` 把上限写死成 2（`index.mjs:32-33`），但实际取的是 `concurrency.marvis`（`index.mjs:112-115`），用户调高后提示里的数字仍是 2。改进候选：让提示取 `limitOf(settings)` —— 会动到 `index.mjs` 的 start 与常量，`member-marvis-start-fail` 单测跟着改。
- 交回只认带「状态：」的正文（`index.mjs:72-82`），没写就回固定说明，可能丢掉本轮真实结果。改进候选：放宽判定或取最后一段 —— 会动到 `pickStatusReply` 与 `member-marvis-reply` 单测。
- 新版跑完回到 none 靠连看次数判定（`index.mjs:125-154`），很慢的回复可能在两次轮询之间被误判跑完。改进候选：结合驱动侧已完成状态一起判 —— 会动到 `observeDone` 与 `m12-marvis` 单测。

## 相关

- 上下游机制：派活 —— [派出和领](../派活/派出和领.md)、[交回和验收](../派活/交回和验收.md)、[起会话和判卡住](../派活/起会话和判卡住.md)；任务中心 —— [状态机](../任务中心/状态机.md)。
- 代码地图：[member-marvis](../../代码结构/插件/member-marvis.md)
- 插件功能：[member-marvis](../../代码结构/插件/member-marvis.md)
- 契约与设置项：`autoConfirm.marvis`（`index.mjs:9`）、`concurrency.marvis`（`index.mjs:113`）；七操作名单 `MARVIS_DRIVER_OPERATIONS`（`index.mjs:22-30`）。
