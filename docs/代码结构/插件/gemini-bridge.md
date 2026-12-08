# gemini-bridge

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/gemini-bridge`（包名 `@feng/plugin-gemini-bridge`）

装上风自带的 Chrome 扩展后，风就能用你自己的 Gemini 网页版账号帮你提问、做深度研究并取回答案，不花额外的钱，也不用把密码交给风。

为什么这么做、怎么用：[README](../../../plugins/gemini-bridge/README.md)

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

## 事件

发出的事件（`ctx.emit`）：

- `gemini-bridge/state`（`server/index.mjs:147`）

订阅的事件（`ctx.on`）：

- `gemini-bridge/command`（`server/index.mjs:408`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | iframe 入口留空：「Gemini 网页版」是进程内界面插件，在 client/ui/。 |

### `client/ui/client-config.ts`

给别的 AI 客户端的连接器配置：启动配置整份由插件后端给（状态里的 connectorLaunch），这里只排成客户端能直接贴的 JSON 和 TOML，不自己拼路径。纯函数，单测直接引这份。规格见记忆仓库 项目/风/调研/界面参考/Gemini设置接连接器/Gemini设置接连接器.md「配置框里是什么」。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ConnectorLaunch` | 接口 | 8 | 连接器怎么起：风自己的程序当 Node 跑连接器入口，环境变量带风的数据文件夹。 |
| `SERVER_NAME` | 常量 | 15 | 服务名：和风派活给会话挂的那个、已有的配置同名，工具名不变。 |
| `launchOf(value)` | 函数 | 18 | 从状态帧里读启动配置；没带或形状不对（老后端）回 null，界面就不显示这一块。 |
| `jsonConfig(launch)` | 函数 | 38 | Claude Code、Antigravity 这类认的 JSON：mcpServers 下一项；反斜杠由 JSON.stringify 转义。 |
| `tomlString(value)` | 函数 | 47 | TOML 字符串：能用单引号字面量就用（Windows 路径不用转义）；带单引号或换行退回双引号转义写法。 |
| `tomlConfig(launch)` | 函数 | 56 | Codex 认的 TOML：config.toml 里一节 [mcp_servers.gemini]。 |

### `client/ui/connection.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GeminiLink` | 转出 | 18 | 从 ./link |
| `CopiedKind` | 类型 | 21 | 哪个复制按钮刚复制好：扩展页地址、JSON 配置、TOML 配置各管各的「已复制」。 |
| `ConnectionState` | 接口 | 23 |  |
| `EXTENSIONS_PAGE` | 常量 | 55 | Chrome 的扩展程序页：网页打不开 chrome:// 地址，只能让人粘贴进地址栏。 |
| `folderFailureText(raw)` | 函数 | 91 | 没打开扩展文件夹的那句：原因里已经说了怎么办就不再补，没说就请人再点一次那个按钮。 |
| `useConnection()` | 函数 | 103 |  |
| `recheck()` | 函数 | 113 | 问一次插件现在连没连上；扩展断了会自己重连，这里只是重新看一眼。 |
| `copyExtensionsPage()` | 函数 | 138 |  |
| `copyClientConfig(kind)` | 函数 | 143 | 复制给别的 AI 客户端的配置：json 给 Claude Code、Antigravity 这类，toml 给 Codex。 |
| `openExtensionFolder()` | 函数 | 150 |  |
| `startConnection(host)` | 函数 | 161 |  |

### `client/ui/GeminiConnect.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GeminiConnectPanel()` | 函数 | 160 | 设置页里的「Gemini 网页版」：状态一行、装扩展四步、给别的 AI 客户端接上、隐私说明。装扩展四步只在从没连上过时摊开，别的状态收进折叠（还没收到状态时也收着，免得先摊开又塌回去）。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 7 | Gemini 网页版：设置页里的一节，引导装 Chrome 扩展、显示连接状态。 |

### `client/ui/link.ts`

连接状态怎么归类：纯函数，不依赖宿主，单测直接引这份。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GeminiLink` | 类型 | 7 | 每种状态对应设置页一句状态文字；checking 是还没收到插件回话， port-busy 是风要用的本机连接被不是连接器的程序占着。 |
| `linkOf(connection, problem)` | 函数 | 17 | 有问题先报问题（没登录、页面出错、本机连接被占），没问题再按连没连上分。 |

### `client/ui/status-text.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `statusText(state)` | 函数 | 42 | 连上了只说连上；别的 AI 工具带起的连接器连着时补一句，关掉风也不断。出问题时只报问题。占着端口的是旧版连接器时说清是什么、怎么让出来，不只说「端口被占」；风自己的连接器要等旧的退出后重开风才接得上，所以句尾叫人重开风。 |
| `toneOfState(state)` | 函数 | 65 | 状态点的语气：扩展文件夹没备好按警示，其余照连接状态。 |
| `canRecheck(state)` | 函数 | 70 | 断了、本机连接被占、扩展文件夹没备好时给「重新检查」；别的状态扩展自己会报上来。 |

### `connector/bridge.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createBridge(options)` | 函数 | 102 |  |

### `connector/client.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createGateway(options)` | 函数 | 74 | 连接器的门面：能占住端口就用本机 bridge；端口被占就以客户端身份连对方的 /gemini-client 代问。每次调用都先试一次占端口，占端口的一方退出后，下一次调用就换回本机 bridge。 |
| `startGatewayStdio(gateway)` | 函数 | 269 | 工具层：工具名和参数沿用 mcp.mjs 的 TOOLS，接线是异步版——代问要过一次网络。 |

### `connector/config.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DEFAULT_PORT` | 常量 | 8 |  |
| `DEFAULT_MAX_TABS` | 常量 | 9 |  |
| `DEFAULT_SITE` | 常量 | 10 |  |
| `BRIDGE_PATH` | 常量 | 11 |  |
| `REJECT_CLOSE_CODE` | 常量 | 12 |  |
| `TOKEN_BYTES` | 常量 | 13 |  |
| `NOT_CONNECTED_ERROR` | 常量 | 14 |  |
| `SOURCE_EXTENSION_DIR` | 常量 | 18 | 插件自带的扩展代码：同步到稳定目录的源头，换版后由它刷新。 |
| `CONNECTOR_VERSION` | 常量 | 20 | 连接器版本：和 connector/client.mjs 对 MCP 报的版本一致；状态帧据此认出旧连接器。 |
| `DEFAULT_SAVE_DIR` | 常量 | 22 | 找不到风的数据文件夹时，回答和口令/配对才回老地方。 |
| `DATA_MY_DIR_NAME` | 常量 | 24 | 用户自己的东西所在的「我的」：放规则、记忆、项目资料；程序不往里写（唯一例外是 Gemini 回答，见下）。 |
| `MY_GEMINI_DIR_NAME` | 常量 | 26 | 「我的」下面 Gemini 回答的默认目录名。 |
| `PACKAGED_DATA_ROOT_NAME` | 常量 | 28 | 打包后数据文件夹名，和 apps/shell/src/data-root.ts 同一套。 |
| `DEV_DATA_ROOT_NAME` | 常量 | 30 | 开发时数据文件夹名，和 apps/shell/src/data-root.ts 同一套。 |
| `PROGRAM_DIR_NAME` | 常量 | 32 | 便携版「程序」文件夹名，和 apps/shell/src/portable-layout.ts 同一套。 |
| `DATA_SETTINGS_DIR_NAME` | 常量 | 34 | 风的数据文件夹下面的「设置」：和 apps/shell/src/data-root.ts 同一布局。 |
| `DATA_PLUGIN_DIR_NAME` | 常量 | 36 | 「设置」下面的「插件数据」，再下面按插件编号分一层。 |
| `EXTENSION_SUBDIR_NAME` | 常量 | 38 | 插件数据里放扩展的那一层：<数据>/设置/插件数据/gemini-bridge/扩展。 |
| `EXTENSION_PACKAGE_NAME` | 常量 | 39 |  |
| `EXTENSION_HOME_NAME` | 常量 | 41 | 没有风时的回落：扩展目录在口令旁边的这两段下面。 |
| `dataFolderStateDir(dataFolder)` | 函数 | 44 | 风的数据文件夹下面、这个插件自己管的数据层（口令、配对、扩展）：设置/插件数据/gemini-bridge。 |
| `dataFolderExtensionDir(dataFolder)` | 函数 | 52 | 扩展的稳定目录：在风的数据文件夹里，Chrome 加载这一份，配对文件（src/bootstrap.js）也落在这儿。便携版的数据跟着风走，扩展就不落到 C 盘用户目录；换版只换「程序」，碰不到它。 |
| `dataFolderMyGeminiDir(dataFolder)` | 函数 | 60 | 风的用户默认回答目录：我的/Gemini。按规格，Gemini 回答默认落这里；口令和配对仍在 dataFolderStateDir，不跟着进「我的」。 |
| `extensionHomeDir(saveDir)` | 函数 | 65 | 没有风的数据文件夹时的回落：扩展跟口令放同一处。 |
| `dataFolderFromEnv(env)` | 函数 | 70 | 风的数据文件夹：风拉起连接器时随环境带下来；单独跑连接器时没有。 |
| `findDataFolder(env, options)` | 函数 | 81 | 照风找数据文件夹的同一办法补上没带 FENG_DATA_DIR 的那一路：打包后 exe 在「程序」里，数据在上一级的 数据\；平铺版在 exe 旁边的 数据\；开发时在仓库根目录下的 运行数据\（仓库根由连接器自身位置推）。都找不到才回 undefined。 options 只给单测注入，运行时用当前的 exe 和连接器位置。 |
| `defaultSaveDir(env, options)` | 函数 | 98 | 默认回答目录：先找风的数据文件夹，找到就是 我的/Gemini，找不到才用 Documents\Gemini。 |
| `defaultStateDir(env, options)` | 函数 | 104 | 默认口令/配对目录：找到风的数据文件夹就是 设置/插件数据/gemini-bridge，找不到才用 Documents\Gemini。 |
| `parseConfig(argv, env)` | 函数 | 119 |  |
| `tokenPath(stateDir)` | 函数 | 153 |  |
| `loadOrCreateToken(stateDir)` | 函数 | 157 |  |
| `pairedExtensionPath(stateDir)` | 函数 | 173 | 配对记录：和口令放同一个目录，记下首次连上的扩展来源。记录里连口令一起存，换口令后旧记录按 token 失配自动作废，下次连接重新配对。 |
| `loadPairedExtension(stateDir)` | 函数 | 177 |  |
| `savePairedExtension(stateDir, token, extensionId)` | 函数 | 196 |  |
| `writeBootstrap(extensionDir, port, token)` | 函数 | 205 |  |
| `syncExtension(sourceDir, targetDir)` | 函数 | 227 | 把插件自带的扩展代码同步到稳定目录：换版只换「程序」里那份，稳定目录里的代码按新版刷新，配对文件原样留着。只覆盖内容变了的同名文件，不删稳定目录里多出来的东西。 |
| `sanitizeFileNamePart(text)` | 函数 | 253 |  |
| `isSite(value)` | 函数 | 267 |  |
| `siteLabel(site)` | 函数 | 272 | 文件名前缀和 Markdown 标题用的站名。 |
| `markdownPath(saveDir, prompt, now, site)` | 函数 | 276 |  |
| `saveAnswer(saveDir, fields, now)` | 函数 | 290 |  |

### `connector/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `resolveConnectorEnv(env)` | 函数 | 97 | 起连接器用的环境：风拉起连接器时带着 FENG_DATA_DIR，照它；没带就问浏览器实际加载的扩展在哪，认出已装风的数据文件夹就补成 FENG_DATA_DIR 用；都认不出来原样交回去，让 config.mjs 照老规矩回落（开发时的 运行数据、否则 Documents\\Gemini）。 |
| `fallbackNotice(stateDir)` | 函数 | 110 | 没认出已装风的数据文件夹时说一句：这次配对写到了哪儿、怎么改。 |
| `main()` | 函数 | 119 |  |

### `connector/mcp.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TOOLS` | 常量 | 11 | 给模型用的工具表：交题、取编号瞄一眼、盯写完、审深度研究的拟定方案。 |

### `extension/src/ai-mode-content.js`

### `extension/src/content.js`

### `extension/src/service-worker.js`

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GEMINI_BRIDGE_PATH` | 常量 | 22 |  |
| `REJECT_CLOSE_CODE` | 常量 | 23 |  |
| `CONNECTED_FILE` | 常量 | 34 | 「连上过」标记落在插件私有数据目录；相对路径由 ctx.fs 按 dataDir 解析。 |
| `connectorEntryOf(pluginDir)` | 函数 | 45 | 设置页「给 AI 客户端接上连接器」那步要显示的入口：连接器程序的绝对路径。 |
| `extensionDirOf(dataFolder, saveDir)` | 函数 | 79 | 扩展稳定目录：dataFolder 是风的数据文件夹；找不到时回落到口令旁边，和连接器同一口径。 |
| `bootstrapPaths(extensionDir)` | 函数 | 85 | 引导文件位置只留纯计算；写盘由连接器负责，风这边不再改写引导文件。 |
| `default(ctx, resources)` | 函数 | 102 |  |
