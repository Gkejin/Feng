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
| 提供的服务 | 无 |
| 要用的服务 | `settings:service` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default()` | 函数 | M12 Marvis 没有独立界面；成员状态和确认卡都走基座成员栏与 M7 审批队列。 |

### `connection.mjs`

Marvis 启动策略：不访问端口、不查进程、不拉起程序。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MARVIS_CDP_URL` | 常量 | Marvis 启动策略：不访问端口、不查进程、不拉起程序。 |
| `MARVIS_SILENT_ARGS` | 常量 |  |
| `USER_MARVIS_MESSAGE` | 常量 |  |
| `findMarvisExe(explicitPath, installDir, fs)` | 函数 | 指定了路径就用指定路径；否则在安装目录里取版本号最大且含 Marvis.exe 的版本。 fs 为注入的 ctx.fs(scope)，只用 list / exists；本函数始终异步，不做内建模块兜底。 |
| `resolveMarvisConnection(options)` | 函数 | 第一次派活时怎么对待 Marvis： 1. 调试端口通就直接用； 2. 端口不通且没有进程时，交给注入的启动器静默拉起； 3. 端口不通但已有用户开的 Marvis（Marvis.exe / MarvisSvr.exe 都算），绝不碰它，也不重复拉起、不干等端口，直接报「开着但没带调试端口，先退出再用风打开」。 |

### `driver.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MARVIS_BADGE_TEXT` | 常量 | 风在 Marvis 窗口顶上挂的小标，告诉你自动确认正开着。 |
| `createMarvisDriver(options)` | 函数 | 创建真驱动；launcher / hasProcess 必须由调用方注入，真机跑之前要先取得用户同意。 |

### `fake-driver.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createFakeMarvisDriver(options)` | 函数 |  |

### `index.mjs`

M12 Marvis 插件核心：只经七操作驱动接口工作，不访问端口、不查进程、不直接碰 Marvis 界面。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MARVIS_MEMBER_ID` | 常量 | M12 Marvis 插件核心：只经七操作驱动接口工作，不访问端口、不查进程、不直接碰 Marvis 界面。 |
| `MARVIS_CONFIRM_APPROVAL_TYPE` | 常量 |  |
| `MARVIS_AUTO_CONFIRM_SETTING` | 常量 |  |
| `ACP_COMMAND_EVENT` | 常量 |  |
| `ACP_STATE_EVENT` | 常量 |  |
| `MEMBER_UPDATE_EVENT` | 常量 |  |
| `MEMBER_ATTENTION_EVENT` | 常量 |  |
| `APPROVAL_COMMAND_EVENT` | 常量 |  |
| `APPROVAL_DECISION_EVENT` | 常量 |  |
| `AUDIT_ENTRY_EVENT` | 常量 |  |
| `DISPATCH_NOTICE_EVENT` | 常量 |  |
| `PLUGIN_LOADED_EVENT` | 常量 |  |
| `MARVIS_DRIVER_OPERATIONS` | 常量 |  |
| `MARVIS_LIMIT_MESSAGE` | 常量 |  |
| `buildApprovalCard({…})` | 函数 | M7 审批卡带齐五样，同时把 Marvis 卡片原文和选项原样写进命令与理由。 |
| `marvisMemberDefinition()` | 函数 |  |
| `registerMarvisMember(registry)` | 函数 |  |
| `createMarvisService(options)` | 函数 |  |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `detectMarvisProcess(exec, platform)` | 函数 | 看 Marvis 在不在跑、带没带调试端口：'none' 没进程、'with-port' 带着端口、 'without-port' 在跑但没带端口。只查不碰：不杀进程、不关窗口，用户自己开的 Marvis 一律不动。 |
| `hasMarvisProcess(exec, platform)` | 函数 | 注入给真驱动的探测：在跑但没带调试端口才返回 true，连接层照这个当场报「先退出再用风打开」，不再重复拉起、干等端口。带着端口的不拦它，交给端口探测。 |
| `createLauncher(ctx, resources, fs)` | 函数 | 注入给真驱动的启动器：静默拉起，不等待用户交互，也不在结束时关闭 Marvis。导出只为单测能直接验拉起参数（工作目录）。 |
| `default(ctx, resources)` | 函数 |  |
