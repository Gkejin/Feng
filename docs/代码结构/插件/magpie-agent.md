# magpie-agent

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/magpie-agent`（包名 `@feng/magpie-agent`）

让风出现在 Magpie 的智能体列表里，在 Magpie 里给风换模型。走 Magpie 的「本地导入插件」，不需要 Magpie 官方收录。没装 Magpie 的可以在设置的插件里关掉它。

## 功能

出处：[docs/功能/magpie-agent.json](../../功能/magpie-agent.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| Magpie 换模型接入：生成并复制插件文件夹位置以导入 Magpie，让风出现在 Magpie 智能体列表并借助其换模型与接资料库 | 设置页「Magpie 换模型」一节 | `feng-magpie-gemini.spec.ts` | 无 |

## 要点

- **写插件文件夹**：装载时在风的家里写「Magpie插件」文件夹，里面 `package.json`（`magpie.agent` 指向 `feng.agent.js`）和 `feng.agent.js`（风的设置文件位置、模型写在哪一项、Magpie 网关的地址和密钥填进哪两项）。内容没变不重写；风的家搬了，下次装载按新位置重写。只经受限文件接口写风的家。
- **写进风设置的格式**：Magpie 给风选模型时，`feng.agent.js` 把「模型.接口」写成 `openai-completions`、地址保留 `/v1`（缺了就补），和风自带的设置一致。只有 OpenAI 格式的请求才带 `web_search_options`，Magpie 才会代搜；以前写成 Anthropic 格式、去掉 `/v1`，风在真软件里从没联网成功过。
- **旧设置改过来、改动留日志**：装载时和之后每 30 秒看一次风的 `设置.json`。服务是 Magpie、接口还是旧的 Anthropic 格式时，只改接口和地址两项、别的字段原样留着，并记一行插件日志；风设置的模型一段被外面改过（服务、接口、地址、模型名、联网开关、换了密钥）也记一行，写明改了哪几项，日志里不写密钥。上次看到的样子存在插件数据目录的 `风设置快照.json`，风关着时被改的，下次装载也能看出来。
- **资源库 MCP**：在 Magpie 的「资源库 → MCP 服务器」给风勾上的服务器，会写进风的家里的 `Magpie的MCP.json`，风下一件任务起能用。
- **设置页入口**：风那一块的「Magpie 换模型」点「复制位置」，到 Magpie 的 Plugins → Add a plugin 粘贴。本插件关着时这一行不出现。
- **关掉不删文件**：用户的 Magpie 已经导入了这个文件夹，关掉插件只是不再重写。

## 计划开发

- 在真的 Magpie 里导入验一遍：风出现在 Agents 页，选模型后 `设置.json` 的三项被写对。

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

- `plugin/log`（`server/index.mjs:26`）

订阅的事件（`ctx.on`）：

无。

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default()` | 函数 | 2 | Magpie 换模型没有自己的界面：设置页「Magpie 换模型」一节（目录归「插件」）在本插件开着时才出现。 |

### `feng-settings.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FENG_SETTINGS_FILE` | 常量 | 12 | 风设置文件名：和 apps/风 读的同一份。 |
| `SNAPSHOT_FILE` | 常量 | 14 | 上次看到的模型一段（不含密钥原文）存在插件数据目录，关着风时被改的下次开时也能记一行。 |
| `WATCH_INTERVAL_MS` | 常量 | 16 | 隔多久看一眼设置文件：文件只有几百字，读一次不费事。 |
| `fengSettingsPath(fengHome)` | 函数 | 30 | 风设置文件的位置。 |
| `modelSnapshotOf(text)` | 函数 | 41 | 从设置正文取模型一段的快照；读不懂返回 null。 |
| `describeModelChange(previous, next)` | 函数 | 67 | 两份快照差在哪：一项一句，「接口 A → B」；密钥只说换了。没差返回空数组。 |
| `migratedSettingsText(text)` | 函数 | 83 | 旧版接入插件写出来的样子：服务是 magpie、接口是 Anthropic 格式。改成 OpenAI 格式，地址补上 /v1；别的字段一个不动。不是这个样子就返回 null。 |
| `createFengSettingsGuard({…})` | 函数 | 110 | 看护器：check() 读一次设置，旧格式就改掉，模型一段变了就记一行。 fs 只放行风的家；dataFs 和 snapshotPath 是插件数据目录里的快照（绝对路径），没给就只在内存里比。 |

### `files.mjs`

让风出现在 Magpie 的「Agents」页：Magpie 支持从本地文件夹导入智能体插件（Plugins → Add a plugin，选文件夹）。文件夹里一份 package.json 指向 feng.agent.js；agent.js 在 Magpie 自己的进程里跑、用不了 Node，所以风设置文件的位置只能写成字面路径：按本机风的家现写一份，家搬了插件下次装载时重写。 Magpie 只在用户给风选了模型时才写 设置.json 模型那一段（模型名、地址、密钥，连同服务和接口），关掉或选回原来的，它按原样还原（官方文档 https://usemagpie.ai/docs/plugins#agents ，2026-12-01 查）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAGPIE_PLUGIN_DIR_NAME` | 常量 | 12 | 插件文件夹放在风的家里，跟着设置走；壳的受控来源「Magpie插件」按同一个名字找。 |
| `MAGPIE_FENG_API` | 常量 | 19 | Magpie 给风选模型时写进风设置的接口：OpenAI 兼容格式，地址带 /v1。风只在 OpenAI 兼容格式的请求里带 web_search_options（apps/风/src/cli.ts 的 withWebSearch）， Magpie 认它、替不会自己搜的模型代搜；以前写死 Anthropic 格式、地址去掉 /v1，联网从没生效过。 |
| `magpieAgentPluginFiles(fengHome)` | 函数 | 27 | 两份文件的正文：纯函数，测试直接比。 |
| `ensureMagpieAgentPlugin(fs, fengHome)` | 函数 | 95 | 写好插件文件夹并返回它的位置；内容没变的文件不重写。 fs 是插件拿到的受限文件接口（ctx.fs），只放行风的家。 |

### `icon.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FENG_ICON_DATA_URL` | 常量 | 2 | 风的图标（apps/shell/assets/icons/app-256.png 原样转成 data 地址），给 Magpie 的智能体列表显示。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 22 |  |
