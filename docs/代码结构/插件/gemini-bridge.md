# gemini-bridge

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/gemini-bridge`（包名 `@feng/plugin-gemini-bridge`）

Gemini 网页版

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | Gemini 网页版 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `mount()` | 函数 | iframe 入口留空：「连接你的 Gemini」是进程内界面插件，在 client/ui/。 |

### `client/ui/connection.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GeminiLink` | 转出 | 从 ./link |
| `ConnectionState` | 接口 |  |
| `EXTENSIONS_PAGE` | 常量 | Chrome 的扩展程序页：网页打不开 chrome:// 地址，只能让人粘贴进地址栏。 |
| `useConnection()` | 函数 |  |
| `recheck()` | 函数 | 问一次插件现在连没连上；扩展断了会自己重连，这里只是重新看一眼。 |
| `copyExtensionsPage()` | 函数 |  |
| `openExtensionFolder()` | 函数 |  |
| `startConnection(host)` | 函数 |  |

### `client/ui/GeminiConnect.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GeminiConnectPanel()` | 函数 | 设置页里的「连接你的 Gemini」：状态一行、安装步骤、隐私说明。连上后步骤收起，要重装时再展开。 |

### `client/ui/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 | 连接你的 Gemini：设置页里的一节，引导装 Chrome 扩展、显示连接状态。 |

### `client/ui/link.ts`

连接状态怎么归类：纯函数，不依赖宿主，单测直接引这份。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GeminiLink` | 类型 | 五种状态各对应设置页一句状态文字；checking 是还没收到插件回话。 |
| `linkOf(connection, problem)` | 函数 | 有问题先报问题（没登录、页面出错），没问题再按连没连上分。 |

### `connector/bridge.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createBridge(options)` | 函数 |  |

### `connector/client.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createGateway(options)` | 函数 | 连接器的门面：能占住端口就用本机 bridge；端口被占就以客户端身份连对方的 /gemini-client 代问。每次调用都先试一次占端口，占端口的一方退出后，下一次调用就换回本机 bridge。 |
| `startGatewayStdio(gateway)` | 函数 | 工具层：工具名和参数沿用 mcp.mjs 的 TOOLS，接线是异步版——代问要过一次网络。 |

### `connector/config.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DEFAULT_PORT` | 常量 |  |
| `DEFAULT_MAX_TABS` | 常量 |  |
| `DEFAULT_SITE` | 常量 |  |
| `BRIDGE_PATH` | 常量 |  |
| `REJECT_CLOSE_CODE` | 常量 |  |
| `TOKEN_BYTES` | 常量 |  |
| `NOT_CONNECTED_ERROR` | 常量 |  |
| `parseConfig(argv, env)` | 函数 |  |
| `tokenPath(saveDir)` | 函数 |  |
| `loadOrCreateToken(saveDir)` | 函数 |  |
| `writeBootstrap(extensionDir, port, token)` | 函数 |  |
| `sanitizeFileNamePart(text)` | 函数 |  |
| `isSite(value)` | 函数 |  |
| `siteLabel(site)` | 函数 | 文件名前缀和 Markdown 标题用的站名。 |
| `markdownPath(saveDir, prompt, now, site)` | 函数 |  |
| `saveAnswer(saveDir, fields, now)` | 函数 |  |

### `connector/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `main()` | 函数 |  |

### `connector/mcp.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `TOOLS` | 常量 |  |

### `extension/src/ai-mode-content.js`

### `extension/src/bootstrap.js`

### `extension/src/content.js`

### `extension/src/service-worker.js`

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GEMINI_BRIDGE_PATH` | 常量 |  |
| `REJECT_CLOSE_CODE` | 常量 |  |
| `CONNECTED_FILE` | 常量 | 「连上过」标记落在插件私有数据目录；相对路径由 ctx.fs 按 dataDir 解析。 |
| `unpackAsarPath(target)` | 函数 | 路径里有 app.asar 这一段（前后是路径分隔符）就换成 app.asar.unpacked，其余原样。 |
| `bootstrapPaths(pluginDir)` | 函数 | 引导文件目录与文件：由基座下发的插件目录拼 extension/src，不按服务端文件位置算—— 打包版服务端是 build/bundle 里的单文件，落在 app.asar 里面，Chrome 加载的扩展在 asar 外面。 |
| `default(ctx, resources)` | 函数 |  |
