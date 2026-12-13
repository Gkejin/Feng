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
最后核对: 2026-12-07 e8185a6
---

# Marvis 成员与自动确认

> 这份文档讲代码现在怎么跑，不写计划和设想。改了这份文档提到的代码，就顺手改这里并把「最后核对」换成新提交号。
> 每个事实都带 `文件:行`；行号对不上时以代码为准，改文档。

## 一句话

把派活送来的题目经本机调试端口驱动用户自己的 Marvis 界面跑完、取回交回；默认按需自动点确认卡，多方案卡留给本人选，最后一件活结束就停掉自动确认。

## 什么时候触发

- 派活在 `acp/command` 事件里发 start、prompt、cancel、close、pause、resume、ping、probe-alive（`index.mjs:7`、`index.mjs:843-895`），宿主监听并转异常为通知（`server/index.mjs:216-232`）。
- 审批队列在 `approvals/decision` 事件里回通过或拒绝（`index.mjs:897-962`；监听 `server/index.mjs:233-246`）。
- 界面点「用风打开 Marvis」走 `member-marvis/command` 的 open（`server/index.mjs:248-252`；处理 `index.mjs:1109-1136`）。
- 插件装载时向成员注册表登记 marvis（`index.mjs:209-215`；宿主 `server/index.mjs:254-288`）。
- 不从这里进来的路：用户自己在 Marvis 界面开的对话不经 `acp/command`，由定时查看按对话编号直接看卡（`index.mjs:964-967`、`index.mjs:1027-1071`），且只在有派给 Marvis 的活在跑时才看（`index.mjs:1082-1083`）。

## 怎么走

按先后编号，一步一件事；跨驱动与宿主的地方写清两边文件。

### 派活与取回答

1. 宿主 `apply` 建驱动与 service（`server/index.mjs:188-213`），register 把 marvis 写进成员注册表（`index.mjs:209-215`、`server/index.mjs:254-288`）；成员定义带 `startAck: true`，派活要等本插件回一帧确认题目已投进去、没起来当场退回（`index.mjs:199-207`、`index.mjs:204-205`）。
2. start、prompt、cancel、close 等命令从 `acp/command` 进来（`index.mjs:843-895`），宿主把抛出的异常转成一条 `dispatch/notice`（`server/index.mjs:216-232`）。
3. 并发闸：start 用 `activeCount` 比 `concurrency.marvis`（默认 2，`index.mjs:91-94`），超了发 concurrency 通知、再发一帧 aborted attention 让派活把任务放回队里并抛错（`index.mjs:639-661`）。
4. 建会话：建 session（id、空 conversationId、status=running）并发一帧 running（`index.mjs:669-678`），随后 `acquireAutoConfirm` 把这件活挂进 `autoConfirmHolders`（`index.mjs:680`、`index.mjs:309-316`）。
5. 投题：prompt 里 `ensureConnected` 后调 `driver.createConversation` 新建对话拿到 `conv_` 会话号（`index.mjs:738-754`；驱动 `driver.mjs:398-514`），再发一帧带 conversationId 的 running 让派活确认题目真投进去了（`index.mjs:755-760`、`index.mjs:536-553`）。
6. 等跑完：`waitDone` 按 pollMs/pollAttempts 轮询侧栏，`observeDone` 兼容旧版 completed 与新版回到 none（none 要连看 2 次、一次都没见过 running 连看 4 次；requires_action 不算跑完，`index.mjs:104-128`）。宿主把 pollMs 设 2000、pollAttempts 设 1800，最多约一小时（`server/index.mjs:208-210`）。
7. 取交回：`getReply` 后从后往前挑第一条带「状态：」的正文，一条都没有就回固定说明并附最后一段前 200 字（`index.mjs:763-768`、`index.mjs:40-61`）；发 `member/update` 与 completed attention（`index.mjs:769-780`）。
8. 转审批卡：跑完再列一次待确认卡转成审批卡（`index.mjs:781-782`、`index.mjs:684-703`），没有审批卡就 close（`index.mjs:784-786`）。
9. 出错收口：投题、连接或取回答任一步抛错，发 aborted attention 让派活当场记失败并把任务放回队里，再 `closeOut` 清会话（`index.mjs:789-795`、`index.mjs:569-603`、`index.mjs:814-836`）。

### 调试端口驱动

10. 端口常量：调试地址 `127.0.0.1:9222`（`connection.mjs:11`），静默启动参数带 `--remote-debugging-port=9222` 与 `--silent`（`connection.mjs:12-19`）；核心 service 只经七操作驱动接口工作，不访问端口、不查进程（`index.mjs:1`、`index.mjs:17-25`）。
11. 连接决策：`driver.connect` 先看页面在不在，不在就按「端口通 / 有用户进程 / 无进程」交给 `resolveMarvisConnection`——端口通用现成的、端口不通但有用户开的进程就报错不碰、都没有才静默拉起并等端口（`driver.mjs:367-382`、`connection.mjs:67-100`）；等端口最多 waitAttempts×waitMs（默认 60×1000ms，`driver.mjs:297-298`、`driver.mjs:357-365`）。
12. 进程探测：PowerShell 查 Win32_Process 同时拿进程名和命令行，认 Marvis.exe 与 MarvisSvr.exe，每条命令行都带调试端口标志才算 with-port、有一条没带就是 without-port，查不动退回 tasklist 只看名字按没带端口处理（`server/index.mjs:30-37`、`server/index.mjs:79-116`、`server/index.mjs:59-73`）；`hasMarvisProcess` 只在 without-port 返回 true（`server/index.mjs:118-124`）。
13. 拉起：在安装目录里挑版本号最大且带主程序的那份（`connection.mjs:38-65`、`server/index.mjs:16-21`），用 cmd start 静默拉起、工作目录设程序自己所在文件夹、超时 5000ms（`server/index.mjs:126-186`、`server/index.mjs:166-172`）。
14. 界面访问：切会话、填字、点按钮都经 `withUiLock` 串行（`driver.mjs:384-389`），CDP `Runtime.evaluate` 前置一段页面脚本（`driver.mjs:254-273`、`driver.mjs:20-173`），单条命令 60 秒没回应就断开旧连接、下次操作重连（`driver.mjs:222-244`）；焦点仿真只在真点卡时临时开、点完关，好让 `peek` 读到真实焦点（`driver.mjs:616-630`、`driver.mjs:751-760`）。

### 自动确认开与停

15. 默认开关：设置 `autoConfirm.marvis` 不等于 false 就算开，缺省开（`index.mjs:5`、`index.mjs:248-251`）。
16. 开：第一件活的 start→`acquireAutoConfirm` 把引用计数从 0 加到 1 时排上自动确认定时器与查看定时器（`index.mjs:309-316`、`index.mjs:680`）；`scheduleAutoConfirm` 在没有 holder 或没有 running 会话时不排（`index.mjs:287-307`），定时器隔 autoConfirmMs（默认 600ms）跑一轮并 unref（`index.mjs:227`、`index.mjs:299-306`）；`scheduleWatch` 同理要 holders 非空且 watchMs 大于 0（`index.mjs:1080-1094`），宿主把 watchMs 设 1500（`server/index.mjs:211-212`）。
17. 一轮自动确认：单飞跑 `runAutoConfirm`（`index.mjs:377-381`），先 `ensureConnected`，连接失败累计到 maxConnectRetries（默认 3）就 `autoHalted`、清定时器并发通知（`index.mjs:387-406`、`index.mjs:229-230`）；逐个 running 会话 `listPendingCards`（`keepActive` 保住本人正看的会话，`index.mjs:407-419`；驱动 `driver.mjs:590-614`）。
18. 点卡：待确认卡去掉历史、测试、已完成、多方案、禁用后（`index.mjs:253-268`），单卡最多试 maxAutoRetries（默认 3）次调 `clickCard` confirm（`index.mjs:446-460`、`index.mjs:462-466`）；点成就清重试记录、撤回审批队列里对应的卡、记一条 `automatic: true` 审计（`index.mjs:467-485`、`index.mjs:356-375`）；点不成标 unresolved 下一轮再来（`index.mjs:486-489`）。
19. 停：这一轮判完某会话没有待确认卡也没有审批卡，就列侧栏确认它真跑完，置 closed、发 closed 帧、`releaseAutoConfirm`（`index.mjs:496-517`、`index.mjs:508-513`）；最后一件活 `releaseAutoConfirm` 把计数减到 0 时 `stopAutoConfirmNow` 清两个定时器、等正在跑的查看收尾、摘小标、清重试与通知去重记录（`index.mjs:318-343`）。
20. 自己开的对话：`watchOnce` 每 watchMs 用 `peek` 看侧栏，风派的对话按会话号跳过（`index.mjs:1027-1039`）；本人正看着 Marvis 就只点当前对话、在后台才挨个切到 requires_action 的对话去点（`index.mjs:1040-1056`、`index.mjs:984-1025`），且只有真点过卡、本人还在看原会话才切回（`index.mjs:1057-1070`）；开着时补「风在帮你自动确认」小标（`index.mjs:1034-1038`、`driver.mjs:17-18`、`driver.mjs:886-903`）。
21. 暂停与恢复：pause 立刻清两个定时器，resume 清失败计数并只在还有 holder 时重排（`index.mjs:862-876`）；界面点「用风打开 Marvis」后看一眼，没有在跑的活就摘小标（`index.mjs:1109-1136`）。

### 多方案卡

22. 判定：卡上方案数大于 1 就标成要本人选（needsHumanChoice，`index.mjs:134-147`），这类卡被 `eligibleAutoCard` 排除、也会被单独挑出来（`index.mjs:253-268`、`index.mjs:437-445`）。
23. 通知：多方案卡一张都不点、标 unresolved，`notifyHumanChoice` 按「会话加卡片编号」去重后转一张带原文和全部选项的审批卡进队列，并发一帧 waiting_answer attention（`index.mjs:437-445`、`index.mjs:605-627`、`index.mjs:149-164`、`index.mjs:684-703`）。
24. 驱动兜底：点卡走到选选项时若重查到两个以上方案，写 needs_human 进度、抛 `needs_human_options` 错误带选项列表（`driver.mjs:684-722`、`driver.mjs:689-719`）；`handleApprovalDecision` 收到这个错误不删审批卡、发 attention 请本人到 Marvis 界面挑（`index.mjs:897-930`、`index.mjs:913-929`）。
25. 重启恢复：启动时 `recoverProgress` 读进度文件（`marvis-confirm-progress.json`，`driver.mjs:301-306`），needs_human 记录卡还在就保留、不再重复叫、本人挑过卡不在了才清（`driver.mjs:763-850`、`driver.mjs:817-821`）；无论哪种都摘掉残留小标（`driver.mjs:848`、`index.mjs:1096-1100`）。

自动确认的开关状态随活的有无和失败计数变化：

```mermaid
stateDiagram-v2
  [*] --> 空闲: 插件装载，无 holder（index.mjs:244-246）
  空闲 --> 开: 第一件活 acquireAutoConfirm（index.mjs:309-316、680）
  开 --> 开: runAutoConfirm 点卡或重试（index.mjs:377-525）
  开 --> 空闲: 最后一件活 releaseAutoConfirm 到 stopAutoConfirmNow（index.mjs:318-343）
  开 --> 本轮停止: 连接失败达 maxConnectRetries（index.mjs:394-404）
  开 --> 空闲: pause 清定时器（index.mjs:862-867）
  本轮停止 --> 开: 重新 start 清 autoHalted（index.mjs:640）
  本轮停止 --> 空闲: 最后一件活结束（index.mjs:318-343）
  空闲 --> 开: resume 且还有 holder（index.mjs:868-876）
  空闲 --> [*]: dispose（index.mjs:1138-1161）
```

| 状态         | 谁写进去                                 | 存在哪                     | 文件:行                                          |
| ------------ | ---------------------------------------- | -------------------------- | ------------------------------------------------ |
| holder 计数  | `acquireAutoConfirm` / `releaseAutoConfirm` | 内存 Map `autoConfirmHolders` | `index.mjs:244-246`、`:309-329`                 |
| 自动确认在跑 | `scheduleAutoConfirm` 写 `autoTimer`       | 内存定时器                 | `index.mjs:287-307`                             |
| 查看在跑     | `scheduleWatch` 写 `watchTimer`            | 内存定时器                 | `index.mjs:1080-1094`                           |
| 本轮停止     | `runAutoConfirm` 写 `autoHalted`           | 内存布尔                   | `index.mjs:243`、`:394-404`                     |
| 小标开着     | `setBadge` 写 `badgeOn` 并调 showBadge     | 内存布尔 + Marvis 页面元素 | `index.mjs:977-982`；`driver.mjs:886-903`      |
| 确认进度     | `writeProgress` 写临时文件再改名           | 插件数据目录 JSON 文件     | `driver.mjs:301-306`、`:325-334`                |

## 数据

| 读写什么                            | 在哪                                        | 谁写                                                                       | 谁读                                                   |
| ----------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------ |
| `autoConfirm.marvis`               | 设置值 `settingValues`（`index.mjs:5`）    | 用户在设置里改（定义见契约设置项）                                         | `autoConfirmEnabled`（`index.mjs:248-251`）           |
| `concurrency.marvis`               | 设置值（`index.mjs:92`）                    | 用户在设置里改                                                             | `limitOf`（`index.mjs:91-94`）                        |
| `sessions`                         | 插件进程内存 Map（`index.mjs:231`）         | start/prompt/closeOut（`index.mjs:669-678`、`:814-836`）                    | 自动确认、查看、活跃探测（`index.mjs:407`、`:887-893`） |
| `approvals` / `decidingApprovals` | 内存 Map 与 Set（`index.mjs:232-233`）      | `enqueueCards`、审批处理（`index.mjs:684-703`、`:897-962`）                | `autoApprovalBeingDecided`（`index.mjs:345-354`）     |
| `autoConfirmHolders`               | 内存 Map，引用计数（`index.mjs:246`）       | `acquireAutoConfirm` / `releaseAutoConfirm`（`index.mjs:309-329`）        | `scheduleAutoConfirm` / `scheduleWatch`（`index.mjs:294`、`:1083`） |
| `autoRetries` / `humanNotified`   | 内存 Map 与 Set（`index.mjs:234`、`:236`）  | 点卡与通知去重（`index.mjs:460`、`:491-495`、`:609-613`）                   | 下一轮点卡（`index.mjs:456`、`:997`）                   |
| `marvis-confirm-progress.json`     | 插件数据目录（`driver.mjs:306`）            | `writeProgress`（`driver.mjs:325-334`）                                   | `recoverProgress`（`driver.mjs:768-850`）             |
| 小标 `#feng-auto-confirm-badge`     | Marvis 页面 DOM（`driver.mjs:891`）        | `showBadge`（`driver.mjs:886-903`）                                       | 无，给人看                                             |
| CDP 页面连接 `page`                | 插件进程内存（`driver.mjs:313`）            | `connect` / `CdpPage.open`（`driver.mjs:367-382`、`:203-219`）            | 七操作、`peek`（`driver.mjs:928-953`）                  |

## 数值

| 项                      | 值                        | 定在哪                                                   | 为什么                                                 |
| ----------------------- | ------------------------- | -------------------------------------------------------- | ------------------------------------------------------ |
| 调试端口                | 9222                      | `connection.mjs:11`、`:13`                             | 固定端口才能找到用户开的那个 Marvis 调试通道           |
| 默认并发上限            | 2                         | `index.mjs:91-94`                                       | 不让 Marvis 被占满；设置可改                           |
| 自动确认轮询间隔        | 默认 600ms，宿主未改       | `index.mjs:227`                                         | 空闲不轮询，有活才隔这么久点一轮                       |
| 单卡自动重试上限        | 3                         | `index.mjs:228`                                         | 点不上就跳过，别无限重试卡住一轮                       |
| 连接失败上限            | 3                         | `index.mjs:229-230`                                     | 连不上就停本轮、发通知，恢复连接后重新派活再启         |
| 自己对话查看间隔        | 1500ms（服务默认 0，即关） | `server/index.mjs:211-212`；`index.mjs:968`             | 有活在跑时才每 1.5 秒看一眼，空闲不留定时器            |
| 等侧栏跑完              | 2000ms × 1800 次（约 1 小时） | `server/index.mjs:208-210`                           | 回复慢也不能过早收尾；旧值 10ms×30 次太短            |
| 等调试端口              | 1000ms × 60 次（60 秒）    | `driver.mjs:297-298`、`:357-365`                        | 给静默拉起留够时间，超时才报端口没通                   |
| CDP 单命令超时          | 60 秒                     | `driver.mjs:227-237`                                    | 卡住时断开旧连接，下一次操作重连                       |
| 空闲判定连看次数        | 2 次 / 没见过 running 4 次 | `index.mjs:105`、`:107`                               | 点完卡、刚建对话会短暂没在跑，别急着判跑完             |
| 交回预览字数            | 200 字                    | `index.mjs:45`                                          | 没写状态行时带一段正文，够定位又不灌满思考段           |
| 启动器 / 进程查询超时   | 5000ms                    | `server/index.mjs:171`、`:190`                         | 拉起和查进程都要有上限，别挂住宿主                     |
| 多方案阈值              | 大于 1 个方案             | `index.mjs:143-147`；`driver.mjs:689`                  | 两个及以上就不替人选                                   |

## 出岔子怎么办

| 情况                | 怎么处理                                                                 | 用户看到什么                                   | 文件:行                                                   |
| ------------------- | ------------------------------------------------------------------------ | ---------------------------------------------- | --------------------------------------------------------- |
| 正常                | 取带「状态：」的交回、发 member/update 与 completed、转审批或关会话       | 成员栏收到交回，审批用完即清                   | `index.mjs:763-786`                                      |
| 没启动或连不上      | 发 aborted attention，派活记失败并把任务放回队里，closeOut 收口          | 「Marvis 起不来（没启动或连不上）」             | `index.mjs:569-603`、`:789-795`                         |
| 端口没通但用户开着  | 不碰用户进程、不重复拉起，提示先退出再用风打开，并发通知                 | 退出 Marvis 再点「用风打开 Marvis」的提示       | `connection.mjs:88-90`；`index.mjs:33-36`、`:594-602` |
| 9222 被别的程序占着 | `probeMarvisPort` 看 `/json/version` 的 Browser 和 `/json/list` 的页面，都不像 Marvis 就算被占：不拉起、不等端口，直接报 `marvis_port_occupied` | 「调试端口 9222 被别的程序占着」加先关掉占着它的程序的提示 | `connection.mjs:76`；`driver.mjs:405`；`index.mjs:46-50` |
| 拉起后端口一直不通  | 等端口时第一次没通就发一条「正在等 Marvis 调试端口 9222 打开（最多等 N 秒）」，等满 waitAttempts×waitMs 才报 `marvis_port_down` | 先看到在等，等满后看到端口一直没通 | `driver.mjs:376-405`；`index.mjs:806` |
| 卡在 Marvis 里被处理了 | 下一轮列待确认卡时卡不见了，就把风这边对应的审批卡撤回，理由「已在 Marvis 中处理」；正在决定中的卡不撤 | 审批队列里那张卡变成已撤回 | `index.mjs:580`、`:676`、`:1327` |
| 同一张卡重复进队    | Marvis 侧按卡号跳过已在队里的卡；审批侧同号卡还在待批就原样返回、不记审计不提醒，已撤回或过期的同号卡重新打开 | 不会出现两张一样的卡、两条一样的提醒 | `index.mjs:982`；`approvals/state.mjs:151-162`；`approvals/server/index.mjs:174` |
| 连接失败达上限      | `autoHalted`、清定时器、发 marvis_problem 通知，恢复连接后重新派活再启 | 一条自动确认已停止的说明                       | `index.mjs:391-404`、`:420-435`                         |
| 单卡点不上          | 记 unresolved，同一卡到重试上限后跳过，连接级失败另按连接上限算          | 该卡下一轮再点，不必人工干预                   | `index.mjs:456-460`、`:486-495`                         |
| 多方案卡            | 一张都不点，转带选项的审批卡并发 attention，请本人到 Marvis 界面挑       | 「Marvis 有张卡要挑方案」加编号选项            | `index.mjs:437-445`、`:605-627`；`driver.mjs:701-720`  |
| 撞车（两件同时来）  | UI 操作经 `withUiLock` 串行，`autoRunning` 单飞，审批决策用 Set 去重 | 不会同时抢输入框、不会重复点同一张卡           | `driver.mjs:384-389`；`index.mjs:377-381`、`:345-354`  |
| 重启后              | `recoverProgress` 重查卡片现状，清残留小标，needs_human 卡保留记录      | 不会留下半个确认事务或一直挂着的小标           | `driver.mjs:763-850`；`index.mjs:1096-1100`             |
| 暂停 / 恢复         | pause 清两个定时器，resume 清失败计数并只在还有 holder 时重排            | 全局暂停时立刻停手，恢复后从头正常跑           | `index.mjs:862-876`                                      |

## 边界

- 核心 service 只经七操作驱动接口工作，不访问端口、不查进程、不直接碰 Marvis 界面（`index.mjs:1`、`index.mjs:17-25`）；端口、进程和界面访问只在驱动与宿主里（`driver.mjs:367-382`、`server/index.mjs:79-124`）。
- 用户自己开的 Marvis 一律不碰：不杀进程、不关窗口，端口不通但进程在就只提示先退出（`server/index.mjs:75-78`、`server/index.mjs:118-124`）。
- 自动确认只在有派给 Marvis 的活在跑时开，空闲不常驻轮询也不留定时器（`index.mjs:244-246`、`index.mjs:287-295`、`index.mjs:1080-1083`）。
- 多方案卡绝不替人选，连审批里点通过也会被驱动挡回来（`index.mjs:143-147`、`driver.mjs:684-720`）。
- 只从带「状态：」的正文取交回，不把排在后面的思考段当结果（`index.mjs:40-61`）。
- 真机运行要先经用户同意，驱动 import 时不连端口、不查进程、不启动 Marvis（`driver.mjs:5`、`server/index.mjs:1`）。

## 怎么验

- 单测：`npx vitest run --config config/vitest.config.ts tests/unit/member-marvis-auto-confirm.test.ts tests/unit/marvis-auto-confirm-ondemand.test.ts tests/unit/member-marvis-process-detect.test.ts tests/unit/member-marvis-start-fail.test.ts tests/unit/member-marvis-reply.test.ts tests/unit/member-marvis-prompt-error.test.ts tests/unit/m12-marvis.test.ts tests/unit/dispatch-task-center-marvis.test.ts tests/unit/marvis-launch-port-fail.test.ts tests/unit/marvis-approval-sync.test.ts --coverage=false`
- 端到端：`npx playwright test --config config/playwright.config.ts tests/e2e/marvis.spec.ts`（用 `FENG_E2E_FAKE_MEMBERS=1` 走假驱动，`server/index.mjs:191-197`）
- 手查：派一件给 Marvis 的活，确认窗口顶出现小标、确认卡被自动点掉、审批队列对应卡被撤回；活结束或小标消失后停止轮询；造一张两方案卡，确认一张都不点、发「要挑方案」通知且审批卡带全部选项。

## 已知问题和改进候选

- `MARVIS_LIMIT_MESSAGE` 把上限写死成 2（`index.mjs:27-28`），但实际取的是 `concurrency.marvis`（`index.mjs:91-94`），用户调高后提示里的数字仍是 2。改进候选：让提示取 `limitOf(settings)` —— 会动到 `index.mjs` 的 start 与常量，`member-marvis-start-fail` 单测跟着改。
- 自己对话的 1.5 秒查看只在还有派给 Marvis 的活在跑时排（`index.mjs:1082-1083`），空闲时即使 Marvis 带端口开着也不看，只有点「用风打开 Marvis」那一次会看一眼（`index.mjs:1120`）。改进候选：若要空闲也持续看，得改 `scheduleWatch` 的 holders 门槛并重新定义「空闲不常驻」—— 会动到 `index.mjs` 定时器与回收逻辑。
- 交回只认带「状态：」的正文（`index.mjs:51-61`），没写就回固定说明，可能丢掉本轮真实结果。改进候选：放宽判定或取最后一段 —— 会动到 `pickStatusReply` 与 `member-marvis-reply` 单测。
- 新版跑完回到 none 靠连看次数判定（`index.mjs:104-128`），很慢的回复可能在两次轮询之间被误判跑完。改进候选：结合驱动侧已完成状态一起判 —— 会动到 `observeDone` 与 `m12-marvis` 单测。

## 相关

- 上下游机制：派活 —— [派出和领](../派活/派出和领.md)、[交回和验收](../派活/交回和验收.md)、[起会话和判卡住](../派活/起会话和判卡住.md)；任务中心 —— [状态机](../任务中心/状态机.md)。
- 代码地图：[member-marvis](../../代码结构/插件/member-marvis.md)
- 插件说明书：[member-marvis](../../../plugins/member-marvis/README.md)
- 契约与设置项：`autoConfirm.marvis`（`index.mjs:5`）、`concurrency.marvis`（`index.mjs:92`）；七操作名单 `MARVIS_DRIVER_OPERATIONS`（`index.mjs:17-25`）。
