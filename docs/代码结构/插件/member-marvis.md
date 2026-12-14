# member-marvis

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-marvis`（包名 `@feng/member-marvis`）

只经驱动接口用本机调试端口驱动用户自己开的 Marvis 界面完成派活、取回答和确认；成员本身没有独立界面，成员状态、确认卡和通知都走基座成员栏、审批队列与通知中心。

## 功能

出处：[docs/功能/member-marvis.json](../../功能/member-marvis.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| Marvis 成员接入与确认卡处理：将 Marvis 作为成员派活并处理其确认卡的批准与拒绝 | 设置页「成员」中的 Marvis、任务中心与审批卡 | `m12-members.spec.ts` | M-派活给Marvis |
| Marvis 窗口自动确认与「用风打开 Marvis」：以风可连接方式启动 Marvis，并在风开启时自动点掉 Marvis 窗口中的确认卡 | 设置页「成员」中「用风打开 Marvis」按钮与 Marvis 窗口顶栏提示 | 无 | 无 |

## 要点

- | 功能 | 现状与为什么 |
- | --- | --- |
- | 本机调试端口连接 | 通过本机 9222 调试端口连 Marvis，端口已经开着就直接用、端口不通且没有 Marvis 进程才静默拉起一个带调试端口的、端口不通但用户自己开着 Marvis 就绝不碰它只提示先退出，为的是不打断用户手头正在用的窗口。 | 9222 上应答的不是 Marvis（别的浏览器或调试工具占着）就直接说「被别的程序占着」并提示先关掉它，不再干等；拉起后等端口时先发一条「正在等」的通知，最多等一分钟，等满才说端口一直没通。
- | 找到并拉起 Marvis | 在安装目录里挑版本号最大且带主程序的那份，用系统命令静默拉起、把工作目录设在它自己所在文件夹，不等待交互也不在结束时关掉它，为的是风退出后 Marvis 不占着目录导致下次换版报「另一个进程正在使用此文件」。 |
- | 用风打开 Marvis | 界面上点「用风打开 Marvis」就带调试端口开一个看得见的窗口，已经是风开的直接说明、用户自己开的风连不上也不替用户关只讲怎么退出，为的是让用户能自己把自动确认开起来又不误伤他的窗口。 |
- | 派活与取回答 | 派活时新建对话把话送进去，每 2 秒看一次侧栏最多等一小时，兼容新旧版跑完的判定（回到空闲要连看几次、等确认不算跑完），跑完取回回答；只从后往前挑带「状态：」的那段当交回，一条都没有就回固定说明并附最后一段前 200 字，为的是不把 Marvis 排在后面的思考段当成结果。 |
- | 并发上限与活跃探测 | 默认最多 2 个对话在跑、超了发通知让等或去设置调高；派活问「对话还在吗」时把自己还开着的会话照原样报一次状态、没有的不出声让派活按失联收口，为的是不让 Marvis 被占满、也不让失联的会话一直挂着。 |
- | 自动确认 | 按需开启：有派给 Marvis 的活在跑，或调试端口能连上的 Marvis 开着（设置 autoConfirm.marvis 关掉时不算）就开着，最后一个持有者结束、取消、失败或离线时立刻停掉轮询、清掉定时器并摘掉小标。风派的对话默认自动点确认（设置里可关），只点没处理过、非历史非测试的卡、单卡最多重试 3 次，点完把审批队列里对应的卡撤回并记审计；连接失败 3 次就停本轮自动确认并发通知、恢复连接后重新派活可再启，为的是不用人一直守着点确认，又不会卡死或重复点。 |
- | 多方案卡不替人选 | 卡上有两个及以上方案时一张都不点，发通知「Marvis 有张卡要挑方案」并在审批队列留一张带原文和全部选项的卡，同一张卡轮询多少轮都只通知一次；审批里点了也会被驱动挡回来请本人到 Marvis 界面挑，为的是不替人做主选错方案。 |
- | 用户自己开的对话也自动确认 | Marvis 调试端口一通就每隔 1.5 秒看一眼，不管有没有派给 Marvis 的活（设置 autoConfirm.marvis 关掉或端口断开就不看，不常驻），用户正看着 Marvis 就只点眼前这个对话的卡不切走、在后台才挨个切到待确认对话去点、点完切回原会话（且只有真点过卡、本人还在看原会话才切回），风派的对话跳过、Marvis 没开或没带端口什么都不做；窗口顶上挂「风在帮你自动确认」小标、刷新页面后下一轮补上，为的是连用户手动开的对话也省心又不抢他正在看的界面。 |
- | 启动时收尾未完成确认 | 启动时先重查上次被打断的那张确认卡是已经点了还是仍在等，据此清掉进度记录和残留小标，重查失败就保留记录不影响启动，为的是进程被关后不会留下半个确认事务或一直挂着的小标。 |
- | 审批卡 | 每张待确认卡转成一张带命令、理由、不点会怎样、替代办法和原文的审批卡进队列，用户点通过或拒绝就去点对应的确认或取消并记审计、最后一卡处理完关掉会话，为的是让用户能在风里统一管理 Marvis 的确认。 | 卡在 Marvis 里被人点掉了，下一轮就把风这边的审批卡撤回、写明「已在 Marvis 中处理」；同一张卡重复进队不会重复记审计、重复提醒。
- | 暂停与恢复 | 接到暂停命令就停掉自动确认和定时查看、恢复命令再重新排上并清零失败计数，为的是全局暂停时能立刻停手、恢复后从头正常跑。 |
- | 清理与卸载 | 会话取消或关闭会停掉对话、清掉重试记录和审批卡、最后一个持有者（派活或在线）放开就停掉自动确认和定时查看、清掉定时器；插件卸载时停掉所有监听和在线探测定时器、等正在跑的确认事务收尾、摘掉小标、给所有会话发关闭状态、清掉各类记录并释放调试页面连接，为的是开关和更新不重启应用、关掉不留残留。 |
- | 通知与审计 | 连接失败、拉起失败、并发超限、打开结果、派活异常发派活通知，等本人选方案、完成、停止发成员提醒，自动确认和每次审批决策都记一条审计，为的是出了问题能看见原因、做过的确认有据可查。 |
- | 成员登记与测试模式 | 启动时把自己登记为 Marvis 成员、拿不到注册表就走消息注册；设了测试开关就用假驱动、不碰端口也不启动真 Marvis，真机运行前要先经用户同意，为的是能单独开关、也能在不碰用户客户端的前提下测试。 |

## 计划开发

- 补 Marvis 的登录体检、额度识别和用量上报（目前源码里没有这些检查）。
- 多方案卡挑完后自动回写结果与继续派活的策略（目前标成要本人选后停在审批队列里等人）。

用法与结构详见 [docs/模块/member-marvis.md](../../../docs/模块/member-marvis.md)。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | Marvis 成员 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | `settings:service`、`member-registry:registry` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `dispatch/notice`（`server/index.mjs:147`）
- `event`（`server/index.mjs:218`）

订阅的事件（`ctx.on`）：

- `groups/session-deleted`（`index.mjs:371`）
- `acp/command`（`server/index.mjs:256`）
- `approvals/decision`（`server/index.mjs:273`）
- `member-marvis/command`（`server/index.mjs:288`）
- `plugin/loaded`（`server/index.mjs:322`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default()` | 函数 | 2 | M12 Marvis 没有独立界面；成员状态和确认卡都走基座成员栏与 M7 审批队列。 |

### `connection.mjs`

Marvis 启动策略：不访问端口、不查进程、不拉起程序。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MARVIS_CDP_URL` | 常量 | 11 | Marvis 启动策略：不访问端口、不查进程、不拉起程序。 |
| `MARVIS_SILENT_ARGS` | 常量 | 12 |  |
| `USER_MARVIS_MESSAGE` | 常量 | 20 |  |
| `MARVIS_PORT_STATE` | 常量 | 23 | 调试端口探测的三种结果：是 Marvis、被别的程序占着、一直不通。几条路都引用这三个常量。 |
| `MARVIS_PORT_OCCUPIED_CODE` | 常量 | 30 | 报错带上原因码，index.mjs 按码分开提示，不靠匹配文案。 |
| `MARVIS_PORT_DOWN_CODE` | 常量 | 31 |  |
| `MARVIS_PORT_OCCUPIED_MESSAGE` | 常量 | 32 |  |
| `MARVIS_PORT_DOWN_MESSAGE` | 常量 | 34 |  |
| `marvisPortWaitNotice(totalMs)` | 函数 | 37 | 等端口开始时发给人看的中间提示；超时照驱动的有界等待算，不另加配置项。 |
| `marvisPortError(code, message)` | 函数 | 43 | 带原因码的错误：message 照旧给人看，code 给代码分支用。 |
| `isMarvisVersionInfo(info)` | 函数 | 53 | `/json/version` 的应答是不是 Marvis：Browser 或 User-Agent 里写着 Marvis 就算。只认得出「是」，认不出不等于「不是」：调用方还要看 /json/list 里有没有 Marvis 的页面。 |
| `probeMarvisPort(fetchImpl, baseUrl)` | 函数 | 76 | 只读地探一次调试端口，分三种： - down：连不上或应答不是 2xx； - marvis：`/json/version` 的 Browser / User-Agent 写着 Marvis，或 `/json/list` 里有 Marvis 的页面； - occupied：端口有应答、Browser 写着别的名字，`/json/list` 里也没有 Marvis 的页面，多半是别的浏览器或调试工具占着 9222；应答里读不出 Browser 时不下这个结论，照旧算 marvis。只发 GET，不拉起、不关闭任何程序。 |
| `findMarvisExe(explicitPath, installDir, fs)` | 函数 | 120 | 指定了路径就用指定路径；否则在安装目录里取版本号最大且含 Marvis.exe 的版本。 fs 为注入的 ctx.fs(scope)，只用 list / exists；本函数始终异步，不做内建模块兜底。 |
| `resolveMarvisConnection(options)` | 函数 | 160 | 第一次派活时怎么对待 Marvis： 1. 调试端口通就直接用； 2. 端口不通且没有进程时，交给注入的启动器静默拉起； 3. 端口不通但已有用户开的 Marvis（Marvis.exe / MarvisSvr.exe 都算），绝不碰它，也不重复拉起、不干等端口，直接报「开着但没带调试端口，先退出再用风打开」； 4. 端口有应答但不是 Marvis（portState 为 occupied）：不拉起，报「9222 被别的程序占着」；拉起后一直不通报「端口一直没有通」，两种错误各带原因码。 |

### `driver.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MARVIS_BADGE_TEXT` | 常量 | 29 | 风在 Marvis 窗口顶上挂的小标，告诉你自动确认正开着。 |
| `createMarvisDriver(options)` | 函数 | 300 | 创建真驱动；launcher / hasProcess 必须由调用方注入，真机跑之前要先取得用户同意。 |

### `fake-driver.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createFakeMarvisDriver(options)` | 函数 | 8 |  |

### `index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MARVIS_MEMBER_ID` | 常量 | 7 |  |
| `MARVIS_CONFIRM_APPROVAL_TYPE` | 常量 | 8 |  |
| `MARVIS_AUTO_CONFIRM_SETTING` | 常量 | 9 |  |
| `ACP_COMMAND_EVENT` | 常量 | 11 |  |
| `ACP_STATE_EVENT` | 常量 | 12 |  |
| `MEMBER_UPDATE_EVENT` | 常量 | 13 |  |
| `MEMBER_ATTENTION_EVENT` | 常量 | 14 |  |
| `APPROVAL_COMMAND_EVENT` | 常量 | 15 |  |
| `APPROVAL_DECISION_EVENT` | 常量 | 16 |  |
| `AUDIT_ENTRY_EVENT` | 常量 | 17 |  |
| `DISPATCH_NOTICE_EVENT` | 常量 | 18 |  |
| `PLUGIN_LOADED_EVENT` | 常量 | 19 |  |
| `GROUPS_SESSION_DELETED_EVENT` | 常量 | 20 |  |
| `MARVIS_DRIVER_OPERATIONS` | 常量 | 22 |  |
| `MARVIS_LIMIT_MESSAGE` | 常量 | 32 |  |
| `MARVIS_HANDLED_IN_APP_REASON` | 常量 | 36 | 本人直接在 Marvis 里点掉了卡：风这边撤回审批卡时写的原因。 |
| `buildApprovalCard({…})` | 函数 | 252 | M7 审批卡带齐五样，同时把 Marvis 卡片原文和选项原样写进命令与理由。 |
| `marvisMemberDefinition()` | 函数 | 290 |  |
| `registerMarvisMember(registry)` | 函数 | 300 |  |
| `createMarvisService(options)` | 函数 | 329 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `detectMarvisProcess(exec, platform)` | 函数 | 94 | 看 Marvis 在不在跑、带没带调试端口：'none' 没进程、'with-port' 带着端口、 'without-port' 在跑但没带端口。只查不碰：不杀进程、不关窗口，用户自己开的 Marvis 一律不动。 |
| `hasMarvisProcess(exec, platform)` | 函数 | 137 | 注入给真驱动的探测：在跑但没带调试端口才返回 true，连接层照这个当场报「先退出再用风打开」，不再重复拉起、干等端口。带着端口的不拦它，交给端口探测。 |
| `createLauncher(ctx, resources, fs)` | 函数 | 145 | 注入给真驱动的启动器：静默拉起，不等待用户交互，也不在结束时关闭 Marvis。导出只为单测能直接验拉起参数（工作目录）。 |
| `default(ctx, resources)` | 函数 | 203 |  |

### `sessions.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createMarvisSessionStore(dataDir, openFs)` | 函数 | 40 |  |
| `rememberConversation(dataDir, openFs, sessionId, conversationId)` | 函数 | 126 |  |
| `deleteMarvisSessions(items, options)` | 函数 | 161 | 按群会话号或 Marvis 对话号删对话。逐条回 { id, ok, error }；正在跑的对话由驱动拒绝并写明原因，失败的那条留在落盘记录里下次还能再删。 |
