# plugin-host

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/plugin-host`（包名 `@feng/plugin-host`）

插件宿主进程：基座把每个插件的后端放进单独的进程里跑，进程被杀时插件开的东西跟着消失

## 功能

出处：[docs/功能/plugin-host.json](../../功能/plugin-host.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 插件中心：按分类浏览与搜索插件、热加载开关插件（有在跑任务或依赖时就地确认）、开后点击「去看看」直达入口 | 左栏必备组「插件中心」、命令面板「打开插件中心」 | `plugin-center-gaps.spec.ts`、`wake.spec.ts`、`plugin-panel.spec.ts` | M-插件开关 |
| 数据文件夹自装插件：发现「数据/设置/插件」里的新插件后在插件中心确认加载，支持改代码后热重载与关闭卸载 | 插件中心、新插件顶部提示条 | `user-extensions.spec.ts`、`hot-reload.spec.ts` | 无 |
| 插件隔离与收尾：面板在真 iframe 里摸不到宿主口令，非法动作在 preload 拦下，装载失败或卸载时端口、定时器交回、基座不倒 | 插件中心开关插件（自动生效） | `plugin-iframe.spec.ts`、`plugin-control-validation.spec.ts`、`plugin-load-failure.spec.ts`、`plugin-resources.spec.ts` | 无 |

## 计划开发

暂无。

## 事件

发出的事件（`ctx.emit`）：

无。

订阅的事件（`ctx.on`）：

无。

## 文件

### `main.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `runTrashForTest(path)` | 函数 | 214 | 单测入口：只走一遍带开关口径的回收站，验宿主这份实现真的认开关、与基座同一口径。 |
