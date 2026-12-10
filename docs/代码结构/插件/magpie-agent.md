# magpie-agent

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/magpie-agent`（包名 `@feng/magpie-agent`）

让风出现在 Magpie 的智能体列表里，在 Magpie 里给风换模型。

为什么这么做、怎么用：[README](../../../plugins/magpie-agent/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | Magpie 换模型 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `plugin/log`（`server/index.mjs:16`）：写不进去不挡风打开；设置页点「复制位置」时壳会说文件夹不在。

订阅的事件（`ctx.on`）：

无。

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default()` | 函数 | 2 | Magpie 换模型没有自己的界面：设置页「Magpie 换模型」一节（目录归「插件」）在本插件开着时才出现。 |

### `files.mjs`

让风出现在 Magpie 的「Agents」页：Magpie 支持从本地文件夹导入智能体插件（Plugins → Add a plugin，选文件夹）。文件夹里一份 package.json 指向 feng.agent.js；agent.js 在 Magpie 自己的进程里跑、用不了 Node，所以风设置文件的位置只能写成字面路径：按本机风的家现写一份，家搬了插件下次装载时重写。 Magpie 只在用户给风选了模型时才写 设置.json 模型那一段（模型名、地址、密钥，连同服务和接口），关掉或选回原来的，它按原样还原（官方文档 https://usemagpie.ai/docs/plugins#agents ，2026-12-01 查）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAGPIE_PLUGIN_DIR_NAME` | 常量 | 12 | 插件文件夹放在风的家里，跟着设置走；壳的受控来源「Magpie插件」按同一个名字找。 |
| `magpieAgentPluginFiles(fengHome)` | 函数 | 20 | 两份文件的正文：纯函数，测试直接比。 |
| `ensureMagpieAgentPlugin(fs, fengHome)` | 函数 | 87 | 写好插件文件夹并返回它的位置；内容没变的文件不重写。 fs 是插件拿到的受限文件接口（ctx.fs），只放行风的家。 |

### `icon.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FENG_ICON_DATA_URL` | 常量 | 2 | 风的图标（apps/shell/assets/icons/app-256.png 原样转成 data 地址），给 Magpie 的智能体列表显示。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx)` | 函数 | 10 |  |
