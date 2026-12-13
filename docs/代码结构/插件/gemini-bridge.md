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

- `gemini-bridge/state`（`server/index.mjs:199`）

订阅的事件（`ctx.on`）：

- `gemini-bridge/command`（`server/index.mjs:468`）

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
| `GeminiLink` | 转出 | 29 | 从 ./link |
| `CopiedKind` | 类型 | 32 | 哪个复制按钮刚复制好：扩展页地址、JSON 配置、TOML 配置各管各的「已复制」。 |
| `ConnectionState` | 接口 | 34 |  |
| `EXTENSIONS_PAGE` | 常量 | 70 | Chrome 的扩展程序页：网页打不开 chrome:// 地址，只能让人粘贴进地址栏。 |
| `folderFailureText(raw)` | 函数 | 106 | 没打开扩展文件夹的那句：原因里已经说了怎么办就不再补，没说就请人再点一次那个按钮。 |
| `useConnection()` | 函数 | 120 |  |
| `recheck()` | 函数 | 130 | 问一次插件现在连没连上；扩展断了会自己重连，这里只是重新看一眼。 |
| `copyExtensionsPage()` | 函数 | 159 |  |
| `copyClientConfig(kind)` | 函数 | 164 | 复制给别的 AI 客户端的配置：json 给 Claude Code、Antigravity 这类，toml 给 Codex。 |
| `openExtensionFolder()` | 函数 | 171 |  |
| `setKeepChats(deleteAfterUse)` | 函数 | 189 | 翻「用完删掉 Gemini 里的会话」：先按新值显示并标切换中，等插件回状态帧或失败回执。 |
| `startConnection(host)` | 函数 | 210 |  |

### `client/ui/GeminiConnect.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GeminiPage()` | 函数 | 256 | 左栏「Gemini 网页版」点进来的整页，分四区（参考包 项目/风/调研/界面参考/Gemini网页版 第 3 节）：状态卡（主角，不加小标题）、使用设置、安装扩展、隐私和账号风险。页头「← 回到对话」和页名由外壳的整页外框给。装扩展四步只在从没连上过时摊开，别的状态收进折叠（还没收到状态时也收着，免得先摊开又塌回去）。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 7 | Gemini 网页版：左栏底部一个入口，打开是一整页：连接状态、装 Chrome 扩展、「用完删掉会话」开关。 |

### `client/ui/keep-chats.ts`

「用完删掉 Gemini 里的会话」开关的状态怎么变：纯函数，界面和单测共用。后台的 keepChats 为 true 是留着会话；开关显示的是「用完删掉」，所以开关值 = !keepChats。规格见记忆仓库 项目/风/调研/界面参考/插件中心/插件中心.md 3.4「例：Gemini 网页版的页」。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `KeepChatsState` | 接口 | 7 | 「用完删掉 Gemini 里的会话」开关的状态怎么变：纯函数，界面和单测共用。后台的 keepChats 为 true 是留着会话；开关显示的是「用完删掉」，所以开关值 = !keepChats。规格见记忆仓库 项目/风/调研/界面参考/插件中心/插件中心.md 3.4「例：Gemini 网页版的页」。 |
| `KEEP_CHATS_EMPTY` | 常量 | 18 |  |
| `KEEP_CHATS_TIMEOUT_MS` | 常量 | 26 | 等后台回话最多等多久；过了就当没存上，翻回去。 |
| `keepChatsOfFrame(frame)` | 函数 | 29 | 状态帧里的 keepChats：不是布尔（老后端没带）当 false，也就是默认用完就删。 |
| `applyStatusFrame(state, frame)` | 函数 | 34 | 收到一帧状态（ok:true）：以它为准；是这次请求的回执就收掉「切换中」。 |
| `keepChatsFailureText(error)` | 函数 | 50 | 没存上的那句：后台给的原因已经带「没存上」就照写，没带就补上。 |
| `applyFailure(state, requestId, error)` | 函数 | 57 | 收到这次请求的失败回执（或等超时）：翻回原值，记下原因。 |
| `startToggle(state, deleteAfterUse, requestId)` | 函数 | 72 | 点了开关：先按新值显示并标「切换中」，记下原值；还没读到值或正在存时不动。 |
| `keepSwitchView(state)` | 函数 | 87 | 开关怎么画：开没开、能不能点、旁边写什么。 |

### `client/ui/link.ts`

连接状态怎么归类：纯函数，不依赖宿主，单测直接引这份。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GeminiLink` | 类型 | 7 | 每种状态对应设置页一句状态文字；checking 是还没收到插件回话， port-busy 是风要用的本机连接被不是连接器的程序占着。 |
| `linkOf(connection, problem)` | 函数 | 17 | 有问题先报问题（没登录、页面出错、本机连接被占），没问题再按连没连上分。 |

### `client/ui/side-alert.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SIDE_ALERT_SERVICE` | 常量 | 8 | 左栏「Gemini 网页版」入口上的警示小点：断线、没登录、页面出错、端口被占、扩展文件夹没备好时出，连上了、还在看、还没装过都不出。外壳按「<插件编号>.side-alert」这个服务名来取，形状见 SideAlertSource。 |
| `sideAlertOf(state)` | 函数 | 11 | 入口上那个小点的说法：读屏念成「Gemini 网页版，连接有问题」；没问题是空串。 |
| `SideAlertSource` | 接口 | 16 | 交给外壳的形状：取现在的说法，变了通知一声。 |

### `client/ui/status-text.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `StatusLines` | 接口 | 8 | 状态卡两行：第一行加粗说现象，第二行说原因和要做什么。 |
| `statusLines(state)` | 函数 | 65 | 连上了只说连上；别的 AI 工具带起的连接器连着时补一句，关掉风也不断。出问题时只报问题。占着端口的是旧版连接器时说清是什么、怎么让出来，不只说「端口被占」；风自己的连接器要等旧的退出后重开风才接得上，所以句尾叫人重开风。文字定稿见记忆仓库 项目/风/调研/界面参考/Gemini网页版/Gemini网页版.md 3.2。 |
| `toneOfState(state)` | 函数 | 94 | 状态点的语气：扩展文件夹没备好按警示，其余照连接状态。 |
| `canRecheck(state)` | 函数 | 99 | 断了、本机连接被占、扩展文件夹没备好时给「重新检查」；别的状态扩展自己会报上来。 |

### `connector/bridge.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createBridge(options)` | 函数 | 133 |  |

### `connector/browser.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BROWSER_MARK_FILE` | 常量 | 17 | 记「这个 Chrome 是风起的」的标记文件：连接器换人接班后也认得出该不该由它来关。 |
| `CHROME_BACKGROUND_FLAGS` | 常量 | 23 | 后台起 Chrome 带的开关：后台标签页的定时器不降频、渲染进程不降优先级、被挡住的窗口不当成隐藏。题目页在后台标签页里跑，不带这几条时页面计时器会被压到每秒一次甚至每分钟一次。 |
| `MINIMIZED_NO_ACTIVATE` | 常量 | 30 | WScript.Shell.Run 的窗口样式 7：最小化显示，当前活动窗口保持活动（不抢焦点、不跳到前台）。 |
| `findChromePath(env, exists)` | 函数 | 40 | 找 Chrome：GEMINI_CHROME_PATH 指定的优先，再按三个常见安装位置找。找不到回空串。 |
| `chromeCommandLine(chromePath, flags)` | 函数 | 60 | 交给 WScript.Shell.Run 的整条命令：Chrome 路径带双引号，后面跟开关。 |
| `launchScript(chromePath, flags)` | 函数 | 65 | 用 WScript.Shell.Run 起 Chrome 的 PowerShell 脚本：样式 7 = 最小化且不激活，不等它退出。 |
| `runFile(file, args, timeoutMs)` | 函数 | 75 |  |
| `listChromeProcesses(run)` | 函数 | 95 | 列出 chrome.exe 进程：[{ pid, parentPid, main, created, mine }]。 main = 命令行里没有 --type= 的浏览器主进程；created = 创建时间（Windows 文件时间，十进制串，超出整数精度所以不转数）； mine = 是不是当前 Windows 账户起的（别的账户开着 Chrome，当前用户这边还是没得用）。 |
| `chromeAlive(pid, created, run)` | 函数 | 124 | 这个进程还是不是当初起的那个 Chrome：进程号对上、名字是 chrome.exe，创建时间也要对上。进程号被系统重用给别的程序（或用户自己开的 Chrome）时创建时间对不上，就不会当成风起的去关。回 'alive'（就是那个 Chrome）、'gone'（没了或换成了别的程序）、'unknown'（查询失败，不确定）、 'unverified'（标记里没创建时间，认不准）：后两种都不算风起的，也不能拿它去结束进程。 |
| `createBrowserController(options)` | 函数 | 148 | 真机上的开关：bridge 只用 ensureOpen / isOurs / forget / ensureClosed / markedSync 这五样，单测换成假的，不碰真浏览器。 |

### `connector/client.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createGateway(options)` | 函数 | 91 | 连接器的门面：能占住端口就用本机 bridge；端口被占就以客户端身份连对方的 /gemini-client 代问。每次调用都先试一次占端口，占端口的一方退出后，下一次调用就换回本机 bridge。 |
| `startGatewayStdio(gateway)` | 函数 | 478 | 工具层：工具名和参数沿用 mcp.mjs 的 TOOLS，接线是异步版——代问要过一次网络。 |

### `connector/config.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DEFAULT_PORT` | 常量 | 17 |  |
| `DEFAULT_MAX_TABS` | 常量 | 18 |  |
| `DEFAULT_SITE` | 常量 | 19 |  |
| `BRIDGE_PATH` | 常量 | 20 |  |
| `REJECT_CLOSE_CODE` | 常量 | 21 |  |
| `TOKEN_BYTES` | 常量 | 22 |  |
| `NOT_CONNECTED_ERROR` | 常量 | 23 |  |
| `SOURCE_EXTENSION_DIR` | 常量 | 27 | 插件自带的扩展代码：同步到稳定目录的源头，换版后由它刷新。 |
| `CONNECTOR_VERSION` | 常量 | 29 | 连接器版本：和 connector/client.mjs 对 MCP 报的版本一致；状态帧据此认出旧连接器。 |
| `DEFAULT_SAVE_DIR` | 常量 | 31 | 找不到风的数据文件夹时，回答和口令/配对才回老地方。 |
| `DATA_MY_DIR_NAME` | 常量 | 33 | 用户自己的东西所在的「我的」：放规则、记忆、项目资料；程序不往里写（唯一例外是 Gemini 回答，见下）。 |
| `MY_GEMINI_DIR_NAME` | 常量 | 35 | 「我的」下面 Gemini 回答的默认目录名。 |
| `PACKAGED_DATA_ROOT_NAME` | 常量 | 37 | 打包后数据文件夹名，和 apps/shell/src/data-root.ts 同一套。 |
| `DEV_DATA_ROOT_NAME` | 常量 | 39 | 开发时数据文件夹名，和 apps/shell/src/data-root.ts 同一套。 |
| `PROGRAM_DIR_NAME` | 常量 | 41 | 便携版「程序」文件夹名，和 apps/shell/src/portable-layout.ts 同一套。 |
| `DATA_SETTINGS_DIR_NAME` | 常量 | 43 | 风的数据文件夹下面的「设置」：和 apps/shell/src/data-root.ts 同一布局。 |
| `DATA_PLUGIN_DIR_NAME` | 常量 | 45 | 「设置」下面的「插件数据」，再下面按插件编号分一层。 |
| `EXTENSION_SUBDIR_NAME` | 常量 | 47 | 插件数据里放扩展的那一层：<数据>/设置/插件数据/gemini-bridge/扩展。 |
| `EXTENSION_PACKAGE_NAME` | 常量 | 48 |  |
| `EXTENSION_HOME_NAME` | 常量 | 50 | 没有风时的回落：扩展目录在口令旁边的这两段下面。 |
| `dataFolderStateDir(dataFolder)` | 函数 | 53 | 风的数据文件夹下面、这个插件自己管的数据层（口令、配对、扩展）：设置/插件数据/gemini-bridge。 |
| `dataFolderExtensionDir(dataFolder)` | 函数 | 61 | 扩展的稳定目录：在风的数据文件夹里，Chrome 加载这一份，配对文件（src/bootstrap.js）也落在这儿。便携版的数据跟着风走，扩展就不落到 C 盘用户目录；换版只换「程序」，碰不到它。 |
| `dataFolderMyGeminiDir(dataFolder)` | 函数 | 69 | 风的用户默认回答目录：我的/Gemini。按规格，Gemini 回答默认落这里；口令和配对仍在 dataFolderStateDir，不跟着进「我的」。 |
| `extensionHomeDir(saveDir)` | 函数 | 74 | 没有风的数据文件夹时的回落：扩展跟口令放同一处。 |
| `dataFolderFromEnv(env)` | 函数 | 79 | 风的数据文件夹：风拉起连接器时随环境带下来；单独跑连接器时没有。 |
| `findDataFolder(env, options)` | 函数 | 90 | 照风找数据文件夹的同一办法补上没带 FENG_DATA_DIR 的那一路：打包后 exe 在「程序」里，数据在上一级的 数据\；平铺版在 exe 旁边的 数据\；开发时在仓库根目录下的 运行数据\（仓库根由连接器自身位置推）。都找不到才回 undefined。 options 只给单测注入，运行时用当前的 exe 和连接器位置。 |
| `defaultSaveDir(env, options)` | 函数 | 107 | 默认回答目录：先找风的数据文件夹，找到就是 我的/Gemini，找不到才用 Documents\Gemini。 |
| `defaultStateDir(env, options)` | 函数 | 113 | 默认口令/配对目录：找到风的数据文件夹就是 设置/插件数据/gemini-bridge，找不到才用 Documents\Gemini。 |
| `parseConfig(argv, env)` | 函数 | 128 |  |
| `tokenPath(stateDir)` | 函数 | 170 |  |
| `pluginSettingsPath(stateDir)` | 函数 | 178 | 插件设置（风设置页的开关写，连接器每次交题读）：keepChats 为 true 时用完留着 Gemini 里的会话；默认 false = 用完当即删掉，避免堆积自动化查询会话，需要留存可在设置里开启。 |
| `loadKeepChats(stateDir, env)` | 函数 | 183 | 用完留不留会话：GEMINI_KEEP_CHATS 给了就照它（1/true/yes/on 为留），否则读设置文件，读不到按默认删。 |
| `PORT_FALLBACK_SPAN` | 常量 | 198 | 默认端口被别的程序占着时最多往后试这么多个空端口。 |
| `portRecordPath(stateDir)` | 函数 | 204 | 这份数据在用的端口：默认 18765 被别的程序占着时，连接器自己换到空端口并记在这里，扩展照配对文件、同一台电脑上的其它连接器和风的设置页照这份记录找过来，用户不用设。 |
| `loadRecordedPort(stateDir)` | 函数 | 208 |  |
| `saveRecordedPort(stateDir, port)` | 函数 | 221 |  |
| `loadOrCreateToken(stateDir)` | 函数 | 240 |  |
| `pairedExtensionPath(stateDir)` | 函数 | 256 | 配对记录：和口令放同一个目录，记下首次连上的扩展来源。记录里连口令一起存，换口令后旧记录按 token 失配自动作废，下次连接重新配对。 |
| `loadPairedExtension(stateDir)` | 函数 | 260 |  |
| `savePairedExtension(stateDir, token, extensionId)` | 函数 | 279 |  |
| `writeBootstrap(extensionDir, port, token)` | 函数 | 288 |  |
| `buildStamp(version, fingerprint)` | 函数 | 327 | 握手比对用的代码版本：清单版本加代码指纹，「1.0.0.3+abc123def456」。只比清单版本不够：稳定目录里的清单丢了（被删、写坏），计数就从 1.0.0.1 重数，正好撞上 Chrome 里旧代码当年的版本号，握手会误当成新代码已生效；带上指纹，代码不同就对不上。 |
| `writeBuildFile(extensionDir, build)` | 函数 | 334 | 写稳定目录的 src/build.js：self.FENG_BUILD = '<版本>+<指纹>'。内容没变不重写。 |
| `extensionIdOf(extensionDir)` | 函数 | 344 | 按清单里固定的 key 算扩展编号（Chrome 的算法：公钥 SHA-256 前 32 位十六进制换成 a–p）。 |
| `reloadPageUrl(extensionDir)` | 函数 | 356 | 换新代码页：Chrome 还在跑旧后台代码时，下次后台开 Chrome 拿它当起始页，让扩展重载换新。 |
| `RELOAD_DEFERRED_TYPE` | 常量 | 365 | 扩展手上有题、先不重载时回给连接器的那一帧的类型：连接器记下来，等题收完再补发 reload。扩展的 service-worker.js 是普通脚本、引不了这里，那边同名常量 RELOAD_DEFERRED_TYPE 照这个值写。 |
| `runningBuildPath(stateDir)` | 函数 | 368 | 记下 Chrome 里确实已经在跑的扩展代码版本（握手报上来的，版本加指纹），没跑上新版时下次开浏览器先换新。 |
| `loadRunningBuild(stateDir)` | 函数 | 372 |  |
| `saveRunningBuild(stateDir, version)` | 函数 | 380 |  |
| `extensionFingerprint(sourceDir)` | 函数 | 389 | 扩展代码指纹：源目录里除配对文件外每个文件的相对路径和内容，按路径排好取 SHA-256 前 12 位。 |
| `nextExtensionVersion(sourceVersion, previous, fingerprint)` | 函数 | 425 | 稳定目录里清单的版本：源清单版本后面加一段计数（1.0.0 → 1.0.0.N），代码指纹变了 N 加一。 Chrome 对版本号没变的解包扩展，重开浏览器也一直用注册时缓存的后台脚本（2026-12-09 实测：12-07 加的流水转发到 12-09 还没生效），版本一变才按新代码重新注册。 |
| `syncExtension(sourceDir, targetDir)` | 函数 | 439 | 把插件自带的扩展代码同步到稳定目录：换版只换「程序」里那份，稳定目录里的代码按新版刷新，配对文件原样留着。只覆盖内容变了的同名文件，不删稳定目录里多出来的东西。 |
| `sanitizeFileNamePart(text)` | 函数 | 503 |  |
| `isSite(value)` | 函数 | 517 |  |
| `siteLabel(site)` | 函数 | 522 | 文件名前缀和 Markdown 标题用的站名。 |
| `markdownPath(saveDir, prompt, now, site)` | 函数 | 526 |  |
| `saveAnswer(saveDir, fields, now)` | 函数 | 540 |  |

### `connector/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `resolveConnectorEnv(env)` | 函数 | 137 | 起连接器用的环境：风拉起连接器时带着 FENG_DATA_DIR，照它；没带就问浏览器实际加载的扩展在哪，认出已装风的数据文件夹就补成 FENG_DATA_DIR 用；都认不出来原样交回去，让 config.mjs 照老规矩回落（开发时的 运行数据、否则 Documents\\Gemini）。 |
| `fallbackNotice(stateDir)` | 函数 | 162 | 没认出已装风的数据文件夹时说一句：这次配对写到了哪儿、怎么改。 |
| `main()` | 函数 | 171 |  |

### `connector/mcp.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TOOLS` | 常量 | 11 | 给模型用的工具表：交题、取编号瞄一眼、盯写完、审深度研究的拟定方案。 |

### `extension/src/ai-mode-content.js`

### `extension/src/content.js`

### `extension/src/page-visible.js`

### `extension/src/reload.js`

### `extension/src/service-worker.js`

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GEMINI_BRIDGE_PATH` | 常量 | 24 |  |
| `REJECT_CLOSE_CODE` | 常量 | 25 |  |
| `CONNECTED_FILE` | 常量 | 36 | 「连上过」标记落在插件私有数据目录；相对路径由 ctx.fs 按 dataDir 解析。 |
| `connectorEntryOf(pluginDir)` | 函数 | 47 | 设置页「给 AI 客户端接上连接器」那步要显示的入口：连接器程序的绝对路径。 |
| `extensionDirOf(dataFolder, saveDir)` | 函数 | 81 | 扩展稳定目录：dataFolder 是风的数据文件夹；找不到时回落到口令旁边，和连接器同一口径。 |
| `bootstrapPaths(extensionDir)` | 函数 | 87 | 引导文件位置只留纯计算；写盘由连接器负责，风这边不再改写引导文件。 |
| `default(ctx, resources)` | 函数 | 104 |  |
