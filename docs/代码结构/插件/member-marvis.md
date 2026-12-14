# member-marvis

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-marvis`（包名 `@feng/member-marvis`）

只经驱动接口用本机调试端口驱动用户自己开的 Marvis 界面完成派活、取回答和确认；成员本身没有独立界面，成员状态、确认卡和通知都走基座成员栏、审批队列与通知中心。

为什么这么做、怎么用：[README](../../../plugins/member-marvis/README.md)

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
