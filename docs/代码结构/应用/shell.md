# shell

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`apps/shell`（包名 `@feng/shell`）

Electron 主进程：开窗口和托盘、拉起基座，把界面发来的命令按白名单转给插件

## 文件

### `main.ts`

### `preload.ts`

### `src/app-info.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `AppInfo` | 接口 |  |
| `getAppInfo()` | 函数 |  |

### `src/base-events.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HOST_CONNECTION_CHANNEL` | 常量 |  |
| `HOST_PLUGINS_CHANNEL` | 常量 |  |
| `HOST_PLUGIN_CONTROL_CHANNEL` | 常量 |  |
| `HOST_PLUGIN_ERROR_CHANNEL` | 常量 | S15：插件命令失败按 requestId 回包后，单独推给界面出顶部横幅。 |
| `PluginCommandErrorView` | 接口 |  |
| `HOST_PLUGIN_HMR_CHANNEL` | 常量 |  |
| `HOST_SETTINGS_CHANNEL` | 常量 |  |
| `PluginControlAction` | 类型 |  |
| `ShellCommand` | 类型 |  |
| `toCommandError(error)` | 函数 |  |
| `BaseEventController` | 接口 |  |
| `connectBaseEvents(port, token, onChange, onPlugins, onEvent, onSettings, onCommandError)` | 函数 |  |

### `src/butler-secret-push.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ButlerSecretPushClientOptions` | 接口 |  |
| `ButlerSecretPushOutcome` | 类型 |  |
| `createButlerSecretPushClient(options)` | 函数 | 外壳把一次性明文推给基座；失败只回类别，不把明文丢进日志或错误对象。 |

### `src/butler-secrets.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SECRETS_DIR_NAME` | 常量 |  |
| `SECRETS_FILE_NAME` | 常量 |  |
| `resolveButlerSecretsPath(appDataDir)` | 函数 | 密文文件只放在外壳算好的目录下（数据文件夹的「设置」里，删了回不来，不放「缓存」）。 |
| `ButlerSecretRecord` | 接口 | 一条记录只存密文、时间、服务商类型和掩码；掩码最多露末尾 4 位。 |
| `ButlerSecretsFile` | 接口 |  |
| `ButlerSecretFs` | 接口 | 文件操作做成可注入，单测用内存文件系统验证原子写与失败清理。 |
| `ButlerSecretStore` | 接口 |  |
| `ButlerSecretStoreOptions` | 接口 |  |
| `createButlerSecretStore(options)` | 函数 |  |
| `ButlerSecretManager` | 接口 |  |
| `ButlerSecretManagerOptions` | 接口 |  |
| `createButlerSecretManager(options)` | 函数 | 三个 IPC 的实现都在这里；明文只走进加密器，状态只返回掩码与时间。 |

### `src/daemon.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DaemonState` | 接口 |  |
| `ForkBase` | 类型 |  |
| `SOURCE_CLIENT_ENV_KEY` | 常量 | 基座读这个环境变量决定要不要从插件源码目录回落；只由窗口壳按打包与否显式给。 |
| `baseForkEnv(allowSourceClientFallback, inheritedEnv)` | 函数 | 继承的环境原样带下去，但源码回落这一项必须被壳覆盖，不能让外部变量在生产态打开。 |
| `BaseForkOptions` | 接口 |  |
| `buildBaseForkArgs(shellDir, dirs, options)` | 函数 |  |
| `forwardBaseStderr(child, write)` | 函数 | 基座的标准错误转到壳的标准错误：开发和测试时照常看得到；双击打开时壳的标准错误只是空写入，丢掉也不崩。 |
| `consumeHandshakeMessage(message, state)` | 函数 |  |
| `BaseHooks` | 接口 | 基座除握手之外报给壳的事，和随启动参数带下去的程序文件夹。 |
| `startBase(shellDir, dirs, forkBase, onHandshake, allowSourceClientFallback, startMode, hooks)` | 函数 |  |
| `RETRY_BASE_MS` | 常量 |  |
| `RETRY_MAX_MS` | 常量 |  |
| `MAX_RESTART_ATTEMPTS` | 常量 |  |
| `SHUTDOWN_TIMEOUT_MS` | 常量 |  |
| `stopChild(child, timeoutMs)` | 函数 | 先经 parentPort 请基座优雅关闭，等不到退出再强杀。 Windows 上 kill() 走 TerminateProcess，所以必须留这条软关停通路。 |
| `SupervisedDaemon` | 接口 |  |
| `SupervisedDaemonOptions` | 接口 |  |
| `startSupervisedBase(shellDir, dirs, onHandshake, forkBase, onStatus, allowSourceClientFallback, options)` | 函数 |  |

### `src/data-blocker-page.ts`

数据目录写不进去时的挡板：三栏不出，窗口中间一块，照「首次启动」规格的字和三个按钮。这时基座没起，界面取不到，所以由壳自己给这一张页；色值、字号取 tokens.css 的浅色现值。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DataBlock` | 接口 | 数据目录写不进去时的挡板：三栏不出，窗口中间一块，照「首次启动」规格的字和三个按钮。这时基座没起，界面取不到，所以由壳自己给这一张页；色值、字号取 tokens.css 的浅色现值。 |
| `DATA_BLOCKER_PAGE_CSP` | 常量 | 和启动页同一条策略：没有任何外部资源，只放行内联样式和脚本。 |
| `dataBlockerPageHtml(block)` | 函数 |  |

### `src/data-dir.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `dataDirOverride(env)` | 函数 | 测试用的数据目录覆盖：非空时把窗口壳的 userData 指向临时目录，免得 e2e 在用户真实的 %APPDATA% 里留下缓存与设置库。 |
| `DATA_ROOT_ARG_PREFIX` | 常量 | 挡板上「换个数据目录」选好后带着这个参数重开应用：只管这一次运行，不落盘。 |
| `dataRootFromArgs(argv)` | 函数 |  |

### `src/data-root.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PACKAGED_DATA_ROOT_NAME` | 常量 | 打包后的数据文件夹名：在便携根目录下，和「程序」文件夹并排，跟着应用走。 |
| `DEV_DATA_ROOT_NAME` | 常量 | 开发时的数据文件夹名：放在仓库根目录下，跟着代码走。 |
| `SETTINGS_DIR_NAME` | 常量 | 数据文件夹分三块，分法只看「删了能不能再生成」：「我的」放用户自己的东西（规则、记忆、项目资料），程序不往里写；「设置」放程序管着、删了就回不来的：设置和聊天记录的数据库、派活配置、风执行器的配置和会话、密钥、插件数据；「缓存」只放删了能再生成的：界面缓存、日志、崩溃转储、便携状态。 |
| `CACHE_DIR_NAME` | 常量 |  |
| `DATA_SUBDIR_NAMES` | 常量 | 两块下面的子目录名，全项目只在这里定一次。 |
| `DataRootOptions` | 接口 |  |
| `resolveDataRoot(options)` | 函数 | 数据文件夹只在这一处算：打包后主程序在「程序」文件夹里时，数据在上一级的 数据\，和「程序」并排；主程序不在「程序」里（直接解压出来的一层文件夹）时，数据在 exe 旁边；开发时放在仓库根目录下的 运行数据\。 |
| `DataDirs` | 接口 |  |
| `resolveDataDirs(folder)` | 函数 | 数据文件夹下面的各层子目录，名字只在上面这一处定。 |
| `resolveRuntimeDataDirs(env, platform, argv)` | 函数 | 本次运行实际用的数据目录：设置了 FENG_DATA_DIR（测试与 e2e）时，整个布局压进这一个临时目录，不碰真实的数据文件夹；挡板上换过数据目录时用带进来的那个；否则按打包与否算出数据文件夹，再分出各层子目录。 |

### `src/dispatch-config.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DISPATCH_CONFIG_DESCRIPTION` | 常量 | 配置文件「说明」字段的口径：谁写、怎么读、并发上限怎么写。 |
| `DEFAULT_DISPATCH_CONFIG_PATH` | 常量 |  |
| `DISPATCH_MEMBER_NAMES` | 常量 |  |
| `MEMBER_REGISTRY_NAMES` | 常量 |  |
| `MEMBER_REGISTRY_KEYS` | 常量 |  |
| `dispatchConfigPath(env, defaultPath)` | 函数 |  |
| `nextRestText(first, every, duration, now)` | 函数 | 下次休息的起止文案，算法与派活名额.cjs 的 restStatus/clockText 一致。 |
| `readDispatchConfig(filePath, now, health, runningCounts)` | 函数 | 读配置。文件不在或读坏了返回 error，members 为空，绝不填并发默认值。 |
| `readDispatchQuota(filePath)` | 函数 | 派活要的名额：每个成员的并发上限和休息时段、谁在岗。文件不在或读坏了给 null，派活照默认上限派，设置页照常写原因；移出辅助蜂群的成员不交，单个成员写坏的那一项按没写处理。 |
| `defaultDispatchConfigText()` | 函数 | 第一次打开时的派活配置：风和 Marvis 各最多 2 个会话、不设休息、都在岗；之后在设置的成员组里改。 |
| `DispatchWriteFs` | 接口 |  |
| `writeDispatchSnapshot(filePath, text, deps)` | 函数 | 临时文件写完后先 fsync 再改名；失败时只清自己刚建的 .tmp。 |
| `ensureDispatchConfig(filePath, deps)` | 函数 | 默认位置还没有派活配置就照默认建一份（先写临时文件再改名）；已经有的一个字不动。返回这次建没建。 |
| `cleanupDispatchTempFiles(dir)` | 函数 | 启动时只清本应用留下的派活配置临时文件，不碰别的 .tmp。 |
| `DispatchLockFs` | 接口 |  |
| `acquireDispatchLock(filePath, deps)` | 函数 | 跨进程写锁：拿不到就重试一次；仍被占用返回 null，绝不在锁外覆盖。 |
| `releaseDispatchLock(filePath, fd)` | 函数 |  |
| `patchDispatchMember(filePath, patch, now, health, runningCounts, readForCompare)` | 函数 | 写前重读比对；外部改过就在最新文本上重做，仍冲突则让人重试。 |

### `src/feng-home.ts`

打包后风执行器的家（FENG_HOME）在数据文件夹的「设置」下（位置由 data-root.ts 定）：程序文件夹里那份在只读的包里，会话记录写不进去、系统提示词改不了；配置和会话删了也回不来，不放「缓存」。开发时不设，风照旧用仓库里的 apps/风/。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `seedFengHome(home, defaultsDir)` | 函数 | 把随包默认补进风的家：缺哪份补哪份，已有的一律不动（用户改过的设置和系统提示词都留着）。只用逐层 readdirSync、statSync、readFileSync：默认在 app.asar 里，这几个 Electron 都认。返回补进去的相对路径。 |

### `src/feng-model-launch-sync.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FengModelLaunchSyncDeps` | 接口 |  |
| `FengModelLaunchSyncOutcome` | 类型 | set：推上去了；cleared：没选或密钥用不了，已清掉，风走默认；failed：基座没收下。 |
| `resolveFengModelLaunch(deps, role)` | 函数 | 按设置算出这一位要交给风的模型（风这个成员、当管家）；没选、服务关了、模型不在清单里或密钥解不开，都是 null。 |
| `syncFengModelLaunch(deps)` | 函数 | 把风的模型启动配置推给基座（只放内存），风这个成员、当管家两位各推一份；算不出来就清掉，走默认。回风这个成员那一位的结果，管家那一位没推上也算 failed。失败只回类别，密钥不进返回值、日志和错误。 |

### `src/first-run.ts`

第一次打开、换了电脑时，应用以自己的名义在管家群里说一句、叫体检跑一遍：这份数据一个群都没有时先建「管家」群（成员只有风）；同一台电脑再打开什么都不说。只经群插件和体检插件现有的命令做事，不碰它们的内部数据。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `BUTLER_GROUP_NAME` | 常量 |  |
| `BUTLER_MEMBER` | 常量 |  |
| `APP_SPEAKER` | 常量 | 应用自己说的话：role 和 memberId 都写 app，界面左列名字写「风」。 |
| `APP_HEALTH_MESSAGE_PREFIX` | 常量 | 编号以这个开头的应用消息下面贴体检卡（界面取最近一次体检结果）。 |
| `welcomeText(kind)` | 函数 |  |
| `GroupsSnapshot` | 接口 |  |
| `readGroupsSnapshot(state)` | 函数 | 从 groups/state 事件的 state 里取这里要用的几样；格式不对给 null。 |
| `StateWaiter` | 接口 | 等下一份群状态：壳收到 groups/state 就交给 notify，first-run 拿 next 等。 |
| `createStateWaiter()` | 函数 |  |
| `FirstRunDeps` | 接口 |  |
| `FirstRunResult` | 接口 |  |
| `runFirstOpen(kind, welcomed, deps)` | 函数 | 这次打开该说什么就说什么： - 还没欢迎过且一个群都没有：建管家群，说「第一次打开」，跑体检； - 还没欢迎过但已经有群（老数据）：不建群不说话，只记作欢迎过； - 换了电脑：在管家群说「换了一台电脑」，跑体检； - 同一台电脑：什么都不做。拿不到群状态（群插件没装好）就什么都不做，下次打开再试。 |

### `src/gemini-page.ts`

在 Gemini 网页里跑的几段脚本（executeJavaScript 原样送进页面）：只读页面、点按钮，不碰 cookie 和令牌。选择器照成熟开源项目的做法写成多组候选（Yanzi、AIChatMerge，2026-12-01 查），页面改版时先改这里。每段都是一个立即执行的函数表达式，返回可 JSON 化的值。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PROBE` | 常量 | 页面现状：要不要登录、有没有输入框、在不在写、最后一条回答（或深度研究报告）的文字和链接。 |
| `FOCUS_INPUT` | 常量 | 点进输入框并清空原有内容；找不到返回 false。 |
| `INPUT_TEXT` | 常量 | 输入框里现在的文字，核对提示词填进去没有。 |
| `CLICK_SEND` | 常量 | 点发送；按钮还灰着或找不到返回 false，交给回车。 |
| `CLICK_START_RESEARCH` | 常量 | 深度研究的计划出来后，点「开始研究」。 |
| `TOGGLE_DEEP_RESEARCH` | 常量 | 打开深度研究：开关就在输入框边上就直接点；收在「工具」菜单里就先点开菜单，下一次再点菜单项。返回 on（已开着）、clicked（刚点了）、menu（刚点开工具菜单）、missing（找不到）。 |
| `DEEP_RESEARCH_ON` | 常量 | 深度研究开关现在是不是开着（点完核一遍）。 |

### `src/gemini-web.ts`

用用户自己订阅的 Gemini 网页版答题（方案：记忆仓库 项目/风/方案/安全/Gemini网页版怎么接.md）：在风自己的 Gemini 窗口里像人一样填提示词、点发送、等写完再把回答取回来；不调 API，不碰 cookie 和令牌。一次只跑一件，两件之间留间隔；要登录、找不到输入框、页面报错（含限流）就停下说原因，不重试。窗口怎么开、脚本怎么送进页面由 page 给，这里只管步骤和判断，单测拿假页面测。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GeminiPage` | 接口 | 用用户自己订阅的 Gemini 网页版答题（方案：记忆仓库 项目/风/方案/安全/Gemini网页版怎么接.md）：在风自己的 Gemini 窗口里像人一样填提示词、点发送、等写完再把回答取回来；不调 API，不碰 cookie 和令牌。一次只跑一件，两件之间留间隔；要登录、找不到输入框、页面报错（含限流）就停下说原因，不重试。窗口怎么开、脚本怎么送进页面由 page 给，这里只管步骤和判断，单测拿假页面测。 |
| `GeminiProbe` | 接口 |  |
| `GeminiJobStatus` | 类型 |  |
| `GeminiJobView` | 接口 |  |
| `GeminiWebOptions` | 接口 |  |
| `createGeminiWeb(options)` | 函数 |  |
| `GeminiWeb` | 类型 |  |

### `src/gemini-window.ts`

风自己的 Gemini 窗口：单独一份登录分区（persist:gemini），只装谷歌的页面；用户在里面自己登录谷歌账号，风不读、不存、不转发 cookie 和令牌。窗口平时藏着干活，要登录、出错时才摆到用户面前；用户关掉了下次用到再开。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GEMINI_URL` | 常量 | 风自己的 Gemini 窗口：单独一份登录分区（persist:gemini），只装谷歌的页面；用户在里面自己登录谷歌账号，风不读、不存、不转发 cookie 和令牌。窗口平时藏着干活，要登录、出错时才摆到用户面前；用户关掉了下次用到再开。 |
| `isAllowedGeminiUrl(url)` | 函数 |  |
| `plainChromeUserAgent(chromeVersion)` | 函数 | 去掉 Electron 和本应用的标记，只留和 Chrome 一样的那串：谷歌登录页见到 Electron 会给空白页或拒登（ChatALL 踩过，源码 src/bots/google/BardBot.js 有同样处理，2026-12-01 查）。 |
| `isGeminiSession(target)` | 函数 | 这个会话是不是 Gemini 窗口那份（导航守卫按它放行谷歌域名）。 |
| `createGeminiWindowPage(options)` | 函数 |  |

### `src/global-shortcut.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `QUICK_ASK_ACCELERATOR` | 常量 |  |
| `FOCUS_COMPOSER_CHANNEL` | 常量 |  |
| `ShortcutWindow` | 接口 | 本模块用到的窗口能力；BrowserWindow 天然满足。 |
| `installGlobalShortcut(getWindow)` | 函数 | 注册快捷键；返回是否注册成功。 |

### `src/host-bridge.ts`

本体替插件代办的那一头：基座已经按清单核过能力，这里只管办和回话。弹窗、写文件、在资源管理器里选中都由外壳注入，单测用假的。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HostBridgeDeps` | 接口 | 本体替插件代办的那一头：基座已经按清单核过能力，这里只管办和回话。弹窗、写文件、在资源管理器里选中都由外壳注入，单测用假的。 |
| `safeFileName(name, fallback, maxChars)` | 函数 | 文件名里 Windows 不认的字符换成空格，太长截短；什么都不剩就用备用名。 |
| `handleHostRequest(request, deps)` | 函数 | 办一件代办并把结果回给发请求的插件；办不成也回，插件那边不会一直等。 |

### `src/host-status.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HOST_STATUS_CHANNEL` | 常量 |  |
| `DAEMON_STATUS_CHANNEL` | 常量 |  |
| `HostStatusExtras` | 接口 |  |
| `buildHostStatus(state, connected, extras)` | 函数 |  |

### `src/knowledge-embeddings.ts`

知识问答的按意思找：每段笔记交给用户自己接的嵌入模型算一串数字（向量），存在本机缓存；问的时候把问题也算一串，挑最接近的几段。笔记原件不动，向量文件删了能重算。发出去之前先打码，笔记里写着的密钥、令牌不会跟着段落发给服务商。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `EmbeddingTarget` | 接口 | 知识问答的按意思找：每段笔记交给用户自己接的嵌入模型算一串数字（向量），存在本机缓存；问的时候把问题也算一串，挑最接近的几段。笔记原件不动，向量文件删了能重算。发出去之前先打码，笔记里写着的密钥、令牌不会跟着段落发给服务商。 |
| `IndexPassage` | 接口 |  |
| `SemanticStatus` | 类型 |  |
| `passageKey(text)` | 函数 |  |
| `embedTexts(target, texts, fetchImpl, timeoutMs)` | 函数 | 一批段落算向量；失败给人话原因，不回显服务商原文。 |
| `KnowledgeIndexerDeps` | 接口 |  |
| `KnowledgeIndexer` | 接口 |  |
| `createKnowledgeIndexer(deps)` | 函数 |  |
| `mergeByRank(lists, keyOf, k)` | 函数 | 按词找和按意思找各一份排名，合成一份：两边都排得靠前的放最前面（倒数排名相加，k 取 60）。同一段在两份里只留第一次出现的那个对象。 |

### `src/knowledge-mcp.ts`

给各家 AI 的搜索笔记、读原文：经本机管道来，外壳按设置里的知识目录答。只读不写；返回的原文先打码，笔记里写着的密钥、令牌不会跟着发给模型服务商。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `READ_MAX_LINES` | 常量 | 一次最多读多少行、多少字：长笔记分几次读，免得一次塞满对方的上下文。 |
| `READ_MAX_CHARS` | 常量 |  |
| `KnowledgeMcpDeps` | 接口 |  |
| `handleKnowledgeMcp(command, deps)` | 函数 |  |

### `src/knowledge-search.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `KnowledgeDirent` | 接口 |  |
| `KnowledgeSearchDependencies` | 接口 |  |
| `KnowledgeNode` | 接口 |  |
| `KnowledgeLink` | 接口 |  |
| `ImageColor` | 类型 |  |
| `ImageStyle` | 类型 |  |
| `ImageAnalysis` | 接口 |  |
| `KnowledgeFileKind` | 类型 | 结果分两类：位图和 svg 算图片，pdf 与设计源文件算设计稿。 |
| `ImageSearchDependencies` | 接口 |  |
| `ImageSearchResult` | 接口 |  |
| `noteTitle(text, fallback)` | 函数 | 笔记标题：正文里第一个一级标题（代码块里的不算），没有就用文件名。 README.md、说明.md 这类同名文件靠一级标题才分得清。 |
| `scanKnowledgeGraph(directory, dependencies)` | 函数 | 只读扫描 Markdown；节点 id 是相对目录的路径，path 是校验后的真实绝对路径。 |
| `KnowledgeGraph` | 接口 |  |
| `KnowledgeRecommendation` | 接口 |  |
| `KnowledgeRecommendationOptions` | 接口 |  |
| `recommendRelatedNotes(path, options)` | 函数 | 从现成的扫描图里挑相关 Markdown。链接优先；词项按「越少见越有分量」加权后算两篇的相似度，篇幅长短不影响分数；同目录只作轻微加权。路径先做 realpath 校验，且必须能在扫描图里找到，目录外或未索引的笔记一律拒绝。 |
| `KnowledgePassage` | 接口 |  |
| `KnowledgePassageSearchOptions` | 接口 |  |
| `knowledgePassages(graph)` | 函数 | 全部段落（不带词项），按意思找建索引用；和按词找是同一套切法，两边的段落对得上。 |
| `searchPassages(question, options)` | 函数 | 按问题词项检索原文段落；词越少见权重越高，没有任何词项命中的段落不返回。 |
| `searchImages(directory, query, color, style, dependencies)` | 函数 | 递归只读搜图与设计稿；分析器由主进程注入，本模块不依赖 Electron。 |
| `svgDimensions(text)` | 函数 | 从 svg 根元素读宽高：先认 width/height（px 或无单位），没有就用 viewBox。 |
| `IMAGE_INDEX_FILE_NAME` | 常量 | 图片搜索的持久索引：一份 JSON 放在数据文件夹的「缓存/知识索引」下，删了能重建。 |
| `ImageIndexEntry` | 接口 |  |
| `ImageIndexFile` | 接口 |  |
| `ImageIndexStore` | 接口 |  |
| `emptyImageIndex()` | 函数 |  |
| `createFileImageIndexStore(filePath, dependencies)` | 函数 | 用一份 JSON 文件当索引：读坏了或还没有都当空索引，删了能重建。 |
| `KnowledgeFileCheckDependencies` | 接口 |  |
| `KnowledgeFileSource` | 接口 |  |
| `createKnowledgeFileValidator(source, dependencies)` | 函数 | 「知识库」来源的受控文件校验：只放行图片索引里登记过、确实在知识目录里、且不是符号链接的文件；其余一律拒绝并说明原因。 |
| `analyzeImage(buffer, nativeImage)` | 函数 | 读原图尺寸，留一份缩略图（PNG data URL），再按缩略图像素的平均 HSV 与饱和度/明度归类。 |

### `src/login-item.ts`

开机启动：登录 Windows 后自动打开风，安静地待在托盘里，不弹主窗口。启动项指向便携根目录的启动器，换版本以后照样能起来；开发版和测试数据目录下不提供，免得往注册表写一条指向 electron.exe 的项。这里只拼参数和读写结果，真正调 Electron 的 setLoginItemSettings 由外壳注入，单测一律用假的。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `LOGIN_START_ARG` | 常量 | 开机拉起时带上这个参数：主窗口不显示，只进托盘。 |
| `LoginItemTarget` | 接口 |  |
| `LoginItemApi` | 接口 |  |
| `LoginItemState` | 类型 |  |
| `LoginItemEnvironment` | 接口 |  |
| `loginItemTarget(env)` | 函数 | 能不能设开机启动、设的话指向哪；不能设时给一句人话原因。 |
| `readLoginItem(api, target)` | 函数 |  |
| `writeLoginItem(api, target, openAtLogin)` | 函数 | 写完再读一遍，界面显示的是系统里真实的状态，不是想当然的那个。 |
| `startedAtLogin(argv)` | 函数 | 这次是不是开机自动拉起的：是的话主窗口先不显示。 |

### `src/login-launcher.ts`

「去登录」：开一个终端窗口跑那一家官方程序自己的登录命令，账号和登录文件应用一概不碰。窗口关掉后回调一次，调用方据此叫体检重查。命令只收有官方出处的，查不到出处的成员不给这个按钮。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `LoginCommand` | 接口 | 「去登录」：开一个终端窗口跑那一家官方程序自己的登录命令，账号和登录文件应用一概不碰。窗口关掉后回调一次，调用方据此叫体检重查。命令只收有官方出处的，查不到出处的成员不给这个按钮。 |
| `LOGIN_COMMANDS` | 常量 | 成员编号对应的官方登录命令： Claude Code 用 `claude auth login`（订阅账号）；Codex 用 `codex login`（ChatGPT 登录）。 |
| `ChildLike` | 接口 |  |
| `LoginLaunchDeps` | 接口 |  |
| `buildLoginArgs(comspec, login)` | 函数 | 拼给 cmd.exe 的参数：外层 cmd 不显示窗口，只负责 `start /wait` 开一个新终端窗口，新窗口 `/k` 跑完登录命令后留着给用户看结果，用户关掉它时外层 cmd 才退出。 |
| `launchLogin(memberId, deps, onClosed)` | 函数 |  |

### `src/member-health.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createHealthCheckRunner(run, onStart)` | 函数 | 同一时刻只跑一次体检；首启流程与启动补跑共用同一份在跑 Promise。 |
| `shouldClearHealthOnUnload(reason)` | 函数 | 体检插件一卸载，旧结论就不再可信；热重载、崩溃退出、基座关闭都要清。 |
| `parseMemberHealthReport(value)` | 函数 | 体检报告只从已校验的插件事件进内存缓存；坏字段不替成员猜结论。 |

### `src/memory-template.ts`

每个用户一份自己的 Ai-Memory。「我的」里本来就有东西，第一次打开直接接上；不存在或是空的，先问用户：选一个自己已有的记忆文件夹，或用这份空白模板在「我的」生成一份。模板里只有骨架和说明，不含任何人的私人内容；生成以后程序不再往「我的」里写。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MEMORY_HOME_DIR_NAME` | 常量 | 每个用户一份自己的 Ai-Memory。「我的」里本来就有东西，第一次打开直接接上；不存在或是空的，先问用户：选一个自己已有的记忆文件夹，或用这份空白模板在「我的」生成一份。模板里只有骨架和说明，不含任何人的私人内容；生成以后程序不再往「我的」里写。 |
| `MEMORY_TEMPLATE_FILES` | 常量 | 模板里的全部文件：相对「我的」的路径 → 内容。 |
| `MemoryTemplateDeps` | 接口 |  |
| `MemoryTemplateResult` | 类型 |  |
| `ensureMemoryHome(dir, deps)` | 函数 | 「我的」里已经有东西就一个字都不动；不存在或是空的才生成，再试着建历史记录。 |
| `MemoryHomeProbe` | 类型 | 「我的」现在的样子：existing 里面有用户自己的东西，empty 不存在或是空的。 |
| `probeMemoryHome(dir, readdir)` | 函数 |  |
| `memoryHomeNeedsChoice(probe, rulesPath)` | 函数 | 第一次打开要不要问用户怎么接上记忆：「我的」是空的，规则路径也还没设过。用户选过（接了别处的文件夹，或建了空白的）以后这两样总有一样不空，就不再问。 |
| `memoryFolderProblem(entries)` | 函数 | 选来当记忆的文件夹最外层至少要有一份 .md（比如 通用记忆.md）；没有多半是选错了。null 是能用。 |
| `memoryHomeSettings(values, dir, kind, hasCoreMemory)` | 函数 | 记忆文件夹接进设置：记忆规则和知识目录指过去，记忆页、知识问答、派活读的都是这一份。只填还空着的项，用户自己设过的不动。本来就有内容、最外层又有 通用记忆.md 的（比如从 GitHub 下风、带着自己记忆的新用户）再打开「新对话带上规则」，派活时成员读到的就是这里的规则；空白模板只有骨架，没有 通用记忆.md 的文件夹也说不准是不是规则，都不替用户打开，记忆页里随时能勾。 |
| `hasCoreMemoryFile(entries)` | 函数 | 文件夹最外层有没有 通用记忆.md（按名字比，不分大小写）。 |

### `src/model-services.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ModelServiceKeyStatus` | 接口 | 一条服务的密钥状态：只有状态与掩码，永远没有明文。 |
| `ModelServicesView` | 接口 | 界面要的一份模型服务状态：清单、解析问题、每条服务的密钥状态、两处选用。 |
| `ModelServicesTestResult` | 类型 | 测连通的结果：成功给模型名列表；失败给人话原因，不回显服务商原文。 |
| `ModelServicesDeps` | 接口 | 处理命令要用的外部能力，全部可注入：单测用假的，不联网、不碰真密钥文件。 |
| `testModelService(service, fetchImpl)` | 函数 | 测连通：只 GET 一次模型列表，从不发提示词、不花额度；失败给人话，不回显服务商原文。 |
| `handleModelServicesCommand(payload, deps)` | 函数 | 处理界面发来的模型服务命令；每个 op 自己校验参数，坏数据一律拒绝并说明。 |

### `src/navigation.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `isAllowedAppUrl(raw)` | 函数 |  |
| `isAllowedFrameUrl(raw)` | 函数 |  |
| `openExternalIfAllowed(raw)` | 函数 |  |
| `NavigationGuardOptions` | 接口 |  |
| `handOffToSystemBrowser(raw)` | 函数 | 预览里点到别的网站不在窗格里跳，http/https 交系统浏览器，别的协议只拦。 |
| `installNavigationGuards(options)` | 函数 |  |

### `src/notify.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `NotifyMode` | 类型 |  |
| `NotifySettings` | 接口 |  |
| `NotifyContext` | 接口 |  |
| `NotifyRequest` | 接口 |  |
| `NotificationOptions` | 接口 |  |
| `NotificationLike` | 接口 |  |
| `NotificationFactory` | 类型 |  |
| `parseQuietHours(value)` | 函数 |  |
| `isWithinQuietHours(now, quietHours)` | 函数 |  |
| `settingsFromValues(values)` | 函数 |  |
| `settingsFromView(view)` | 函数 |  |
| `shouldNotify(settings, context)` | 函数 |  |
| `Notifier` | 接口 |  |
| `createNotifier(factory, initial, now)` | 函数 | 壳侧通知出口：判定与构造参数都在这里，测试可注入假 Notification，不真弹系统通知。 |

### `src/plain-fs.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `plainFs` | 常量 |  |

### `src/plugin-command-whitelist.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DISPATCH_RULES_COMMAND_OPS` | 常量 |  |
| `DispatchRulesCommandOp` | 类型 |  |
| `isDispatchRulesCommandOp(value)` | 函数 |  |
| `MEMBER_FENG_COMMAND_OPS` | 常量 | 风成员插件：读系统提示词、改其中一段、恢复默认、回到上一版；列出 MCP 服务器、开关其中一台。 |
| `isMemberFengCommandOp(value)` | 函数 |  |
| `MEMBER_MARVIS_COMMAND_OPS` | 常量 | Marvis 成员插件：只有「用风打开 Marvis」一个动作。 |
| `isMemberMarvisCommandOp(value)` | 函数 |  |
| `HEALTH_COMMAND_OPS` | 常量 | 体检插件：runHealthCheck 重查，latest 取壳里存的最近一份。 |
| `HealthCommandOp` | 类型 |  |
| `isHealthCommandOp(value)` | 函数 |  |
| `TASK_BOARD_COMMAND_OPS` | 常量 | 任务清单：界面要快照，再加任务中心里用户能做的两件（暂停领活、接着领活）。排活、定夺、改任务由别的插件和调度发，不从界面直接发（用户 2026-11-28：只有指定的 AI 能改任务）。 |
| `TASK_CENTER_USER_ACTIONS` | 常量 | 任务中心里界面能发的动作；主进程只转这几个，并且不带身份，任务清单一律当用户。 |
| `TaskCenterUserAction` | 类型 |  |
| `isTaskCenterUserAction(value)` | 函数 |  |
| `TaskBoardCommandOp` | 类型 |  |
| `isTaskBoardCommandOp(value)` | 函数 |  |
| `BUTLER_COMMAND_OPS` | 常量 | 管家插件的三个指令；带密钥的问话仍走 HOST_BUTLER_ASK_CHANNEL，不经过本白名单。 |
| `ButlerCommandOp` | 类型 |  |
| `isButlerCommandOp(value)` | 函数 |  |

### `src/plugin-control-input.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PLUGIN_CONTROL_ACTIONS` | 常量 | preload 沙箱不能引本地模块，这份纯校验与 preload.ts 里的内联副本保持一致。 |
| `PluginControlAction` | 类型 |  |
| `PLUGIN_ID_PATTERN` | 常量 |  |
| `MAX_PLUGIN_ID_LENGTH` | 常量 |  |
| `isValidPluginControlAction(value)` | 函数 |  |
| `isValidPluginId(value)` | 函数 |  |

### `src/plugin-scheme.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PLUGIN_SCHEME` | 常量 |  |
| `pluginOrigin(pluginId)` | 函数 |  |
| `isPluginOrigin(origin, pluginId)` | 函数 |  |
| `pluginSchemePrivileges()` | 函数 |  |
| `parsePluginResourcePath(url, expectedPluginId)` | 函数 | 把 plugin://<id>/client/... 映射成基座的白名单路径；越界一律拒绝。 |

### `src/portable-layout.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PORTABLE_LAYOUT` | 常量 | 便携版的摆法：根目录一个几十 KB 的启动器「风.exe」，「程序」文件夹放真正的程序，「数据」放用户的东西；换版本时短暂多出「程序.新」「程序.旧」。启动器（apps/启动器/启动器.cs）、打包脚本（scripts/build-release.mjs）和这里认的是同一套名字，单测逐个对。 |
| `portableRootOf(programRoot)` | 函数 | 程序文件夹叫「程序」时，上一级就是便携根目录；平铺的旧结构和开发时给 null。 |

### `src/portable-update.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RELEASE_REPOSITORY` | 常量 | 风在 GitHub 上的仓库：更新来源留空时，从它的最新发布取新版。 |
| `PINNED_FILE` | 常量 | 退回旧版时写进新拼的「程序」：这一份以前的新版不再自动装，用户点「更新到」照样能装。 |
| `UpdateSource` | 类型 |  |
| `resolveUpdateSource(raw)` | 函数 | 设置里的「更新来源」：留空走 GitHub；https:// 开头是清单地址（以 / 结尾当文件夹）；盘符开头是本机文件夹。 |
| `PortableUpdateDeps` | 接口 |  |
| `PortableUpdateService` | 接口 |  |
| `createPortableUpdateService(deps)` | 函数 |  |
| `refreshLauncher(portableRoot, programRoot)` | 函数 | 「程序」里带的启动器和根目录那份不一样，就换上：先写到旁边，再改名顶替；旧的还开着删不掉，下次再删。换了返回 true。 |

### `src/portable.ts`

免安装文件夹版在壳里的那一半：程序文件夹现算、数据目录先探能不能写、记下这份数据上次在哪台电脑、哪个盘打开过，判断这次算第一次打开、换了电脑还是同一台电脑。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `resolveProgramRoot(options)` | 函数 | 程序文件夹：打包后是 exe 所在文件夹，开发时是仓库根目录。现算，不落盘。 |
| `ProbeFs` | 接口 |  |
| `ProbeResult` | 类型 |  |
| `describeWriteError(error)` | 函数 | 系统错误码翻成一句人话；认不得的原样带上错误信息。 |
| `probeDataDirs(root, dirs, fs, pid)` | 函数 | 先把各层目录建好，再在数据根目录里真写一个小文件、读回来、删掉：只读盘、没权限、盘满、盘没插好都在这一步暴露，不等到基座开库时才炸。 |
| `PORTABLE_RECORD_FILE` | 常量 | 记在数据根目录里的打开记录，跟着数据走。 |
| `PortableRecord` | 接口 |  |
| `OpenFacts` | 接口 |  |
| `parsePortableRecord(text)` | 函数 | 读打开记录：没有或坏了都给 null，当作这份数据第一次打开。 |
| `assessOpen(previous, current)` | 函数 | 只看电脑名判断换没换电脑；盘符变了不算换电脑，单独报出来。 |
| `nextPortableRecord(previous, facts, welcomed, now)` | 函数 |  |
| `RecordFs` | 接口 |  |
| `readPortableRecord(root, fs)` | 函数 |  |
| `writePortableRecord(root, record, fs)` | 函数 | 先写同目录临时文件再改名替换，拔盘时最多丢这一次，不会留下写了一半的文件。 |

### `src/preview-scheme.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PREVIEW_SCHEME` | 常量 |  |
| `PREVIEW_HOST` | 常量 |  |
| `PREVIEW_ORIGIN` | 常量 |  |
| `PREVIEW_PARTITION` | 常量 | 预览视图用自己的会话：不与主界面共享 cookie 与缓存，也不与外部网页共享。 |
| `PreviewKind` | 类型 |  |
| `isPreviewResourcePath(realSourcePath, realRequestedPath, sourceAtRoot)` | 函数 | 前两个参数应当是 realpath 之后的真实路径；第三个是输入路径是否落在盘根，用来钉住 subst 映射盘：realpath 会把它还原成普通目录，但语义上仍是盘根，只放当前文件。当前文件本身与所在文件夹（含子文件夹）里的资源都放行；符号链接 realpath 指到外面就进不来。 |
| `previewKindOf(filePath)` | 函数 |  |
| `openableWithDefaultApp(filePath)` | 函数 |  |
| `isAbsoluteLocalPath(filePath)` | 函数 | 只认完整路径（盘符开头或网络共享）：成员给的相对路径不知道相对谁，不拿去开。 |
| `contentTypeOf(filePath)` | 函数 |  |
| `previewSchemePrivileges()` | 函数 |  |
| `previewUrlForFile(filePath)` | 函数 | 绝对路径 → preview://local/…：每段单独编码，冒号、空格和中文都不会打坏地址。 Windows 路径 C:/a/b.html 编成 /C%3A/a/b.html；POSIX 绝对路径多留一个前导斜杠写回原位。 |
| `parsePreviewFilePath(raw)` | 函数 | 地址 → 绝对路径：只认绝对路径，带 . / .. 段、二次编码、反斜杠的一律不认。 |
| `isAllowedPreviewUrl(raw)` | 函数 | 导航守卫用：预览自己的协议里、解析得出本地绝对路径的地址才放行。 |
| `isPreviewSchemeUrl(raw)` | 函数 | webRequest 只拦外网地址：preview:// 是自己的读盘协议，不算外网。 |
| `parseLocalAppUrl、parseWebUrl` | 转出 | 从 @feng/contracts |

### `src/preview-state.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PreviewStatus` | 类型 |  |
| `PreviewFailureReason` | 类型 |  |
| `PreviewFailure` | 接口 |  |
| `PreviewSourceView` | 接口 |  |
| `PreviewStateView` | 接口 |  |
| `previewFailure(reason, reference)` | 函数 | 失败各一句中文：文件不在、没加载出来、地址格式不对、不是本机地址。 |
| `idlePreview()` | 函数 |  |
| `loadingPreview(source, url)` | 函数 |  |
| `loadedPreview(source, url)` | 函数 |  |
| `failedPreview(source, failure, url)` | 函数 | 失败时把原生视图藏起来：人话画在占位格里，画在原生视图下面等于看不见。 |
| `shownPreview(state)` | 函数 |  |

### `src/preview-view.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `isPreviewTestMode(env, isPackaged)` | 函数 | e2e 探针开关只在开发进程生效；正式包无论环境变量怎样都不开。 |
| `PREVIEW_CHANNELS` | 常量 |  |
| `PreviewBounds` | 接口 |  |
| `PreviewWebContentsLike` | 接口 | 控制器只用到视图的这几个方法：单测拿假视图顶替，不引真的 Electron。 |
| `PreviewViewLike` | 接口 |  |
| `PreviewController` | 接口 |  |
| `PreviewControllerOptions` | 接口 |  |
| `previewSession()` | 函数 | 预览视图的会话：权限请求一律拒绝，权限检查也一律拒绝。 |
| `installPreviewIsolation()` | 函数 |  |
| `ByteRangeResult` | 类型 |  |
| `parseByteRange(header, size)` | 函数 | Chromium 的 PDF 查看器按 Range 分段取字节；不回 206 它就只给一张白板。 |
| `isAllowedPreviewNavigation(raw)` | 函数 |  |
| `attachPreviewProtocol()` | 函数 |  |
| `createPreviewController(options)` | 函数 |  |
| `PreviewIpcOptions` | 接口 |  |
| `registerPreviewIpc(controller, options)` | 函数 |  |

### `src/recovery.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `START_MODE_FAILURES_ENV_KEY` | 常量 | e2e 缩短降档节奏用的环境变量：读不到或值不合理就当没设。 |
| `readFailuresPerStepOverride(env)` | 函数 | 只认 1~5 的整数：别让一个写错的值把降档关掉，也别放大到等不完。 |
| `START_MODE_FAILURES_PER_STEP` | 常量 | 同一档连续失败这么多次就降一档。 |
| `worstCaseDowngradeDurationMs(failuresPerStep)` | 函数 | 最坏降档耗时：每个档位最多吃满 failuresPerStep 趟单侧握手超时；每档最多 failuresPerStep 次退避重拉，单趟退避上界取该档最大失败次数对应的延迟。默认 3 档 × 3 趟 × 5000ms + 3 × 2000ms = 51000ms。 |
| `startupHandshakeTimeoutMs(failuresPerStep)` | 函数 | 启动握手总预算：最坏降档耗时 + 2000ms 余量，再向上取到 5000ms 整。默认 51000ms + 2000ms = 53000ms，取整后 55000ms；改每档失败次数会同步变大。 |
| `STARTUP_HANDSHAKE_TIMEOUT_MS` | 常量 | 供 apps/shell/main.ts 复用：覆盖降档全过程，而不是拍一个固定秒数。 |
| `nextStartMode(mode)` | 函数 | 沿着降档顺序往下走一格；已经在最后一档就返回 null，表示无处可降。 |
| `StartModeFailure` | 接口 |  |
| `StartModeTracker` | 接口 |  |
| `StartModeTrackerOptions` | 接口 |  |
| `createStartModeTracker(options)` | 函数 | 降档账本：只管「现在第几档、这一档连败几次」，不碰进程怎么拉。降档只往一个方向走：握手成功后不自动升回去，下次打开应用从 normal 重来。 |

### `src/release-zip.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ZipEntry` | 接口 | 读风自己打的更新包（scripts/release-zip.mjs 写的 zip）。只认 zip 规范里很小的一块：不分卷、不加密、不用 zip64、只有存储和 deflate 两种压缩法、文件名是 UTF-8。别的 zip 一律当坏包拒掉，不去兼容：更新包只从风自己的发布来，认得越少越不容易被坏包带偏。 |
| `ExtractedFile` | 接口 |  |
| `ZipReader` | 接口 |  |
| `ZipFormatError` | 类 |  |
| `openZip(path)` | 函数 |  |

### `src/renderer-events.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HOST_PLUGIN_EVENT_CHANNEL` | 常量 | 主界面要看的插件事件：群状态与时间线增量、审批队列与决定、执行条的确定性状态、风的系统提示词。界面要等某个插件回状态，那类事件就得登记在这里，不然主进程不转、界面永远等不到。类型和归属插件都必须匹配；别的事件仍只留在主进程（通知、唤醒锁、调试记录）。沙箱化的预加载脚本不能引本地模块，那边镜像同一张表；单测逐项对账。 |
| `RENDERER_EVENT_OWNERS` | 常量 |  |
| `RENDERER_EVENT_TYPES` | 常量 |  |
| `isRendererEvent(type, pluginId)` | 函数 |  |

### `src/safe-storage.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SafeStorageAsync` | 接口 | 只允许这三个异步接口；同步接口和后端探测接口一律不碰。 |
| `SafeStorageService` | 接口 |  |
| `SafeStorageUnavailableError` | 类 |  |
| `SafeStorageServiceOptions` | 接口 |  |
| `createSafeStorageService(options)` | 函数 |  |
| `shellSafeStorage` | 常量 | 外壳主进程共用的实例：所有调用都先过 app.whenReady()。 |

### `src/session-export.ts`

把一个群会话导出成 Markdown：正文由群服务拼（它手上有整段消息），存到哪由你在另存为里选，文件由窗口壳覆盖写。这里只放两件纯逻辑：认领群服务交回的正文、起一个 Windows 认的文件名。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `exportFileName(title)` | 函数 | 文件名里 Windows 不认的字符换成空格，首尾的点和空格去掉，太长截短；什么都不剩就叫「会话导出」。 |
| `exportedMarkdown(groupsState, requestId)` | 函数 | 群服务推回的状态里认领这一次导出：请求编号对得上才算，免得拿到别人刚导的那份。 |

### `src/settings-client.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `getSettings(port, token)` | 函数 |  |
| `patchSettings(port, token, values)` | 函数 |  |
| `restoreSettings(port, token, target)` | 函数 |  |
| `restoreSetting(port, token, key)` | 函数 |  |
| `restoreSettingsGroup(port, token, group)` | 函数 |  |
| `AuditRowView` | 接口 |  |
| `queryAudit(port, token, taskId)` | 函数 |  |

### `src/start-menu.ts`

开始菜单入口：免安装版没有安装程序替它建，Windows 通知又认「开始菜单里带 AppUserModelID 的快捷方式」，所以只在用户点「放一个」时建一个，AUMID 用固定串：用 exe 路径的话，换了盘符系统就当成另一个应用。换了盘符或挪了文件夹，自己建的那个跟着改指向；不是自己建的不碰。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `APP_USER_MODEL_ID` | 常量 | 固定串，和打包配置里的 appId 同值；启动时 app.setAppUserModelId 用的也是它。 |
| `START_MENU_SHORTCUT_FILE` | 常量 |  |
| `ShortcutDetails` | 接口 |  |
| `StartMenuDeps` | 接口 |  |
| `startMenuShortcutPath(appDataDir)` | 函数 |  |
| `inspectStartMenu(deps)` | 函数 |  |
| `ensureStartMenuShortcut(deps)` | 函数 | 启动时调（只在打包后的程序里）：没有就建，指向不对或 AUMID 不对就重写，都对就不动。带和 app.setAppUserModelId 同一个 AUMID；程序挪了位置也跟得上。不登记通知激活器、不写注册表：这一期只要程序开着时通知弹得出来、点了能回到窗口。 |
| `placeStartMenuShortcut(deps)` | 函数 | 用户点「放一个」：没有就建，有但不对就改成对的。 |
| `removeStartMenuShortcut(deps)` | 函数 | 设置页「开始菜单入口」关掉时调：删进回收站，用户能自己还原。 |

### `src/startup-stage.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `readStartupFailure(filePath)` | 函数 | 文件不在、读不了、内容不是约定形状，一律按「没有失败」，绝不把壳带崩。 |

### `src/task-center-journal.ts`

风没开时主会话经任务中心 MCP 记下的改动（plugins/dispatch/mcp/offline.mjs 写进「设置/任务中心待写.jsonl」），风打开连上基座后按记下的顺序补写进任务中心。一条补成了就从文件里去掉，没补成的留着下次再补；全补完文件删掉。用户 2026-12-01：做过的事要留痕，风关着也不能丢。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `JournalReplayResult` | 接口 | 风没开时主会话经任务中心 MCP 记下的改动（plugins/dispatch/mcp/offline.mjs 写进「设置/任务中心待写.jsonl」），风打开连上基座后按记下的顺序补写进任务中心。一条补成了就从文件里去掉，没补成的留着下次再补；全补完文件删掉。用户 2026-12-01：做过的事要留痕，风关着也不能丢。 |
| `replayTaskCenterJournal(settingsDir, send)` | 函数 |  |

### `src/task-delivery-files.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `TaskDeliveryManifest` | 接口 |  |
| `TaskDeliveryFileDependencies` | 接口 |  |
| `createTaskDeliveryFileValidator(source)` | 函数 | 「任务交付」来源：文件标识是「任务编号:仓库内相对路径」。每次操作先向任务中心要清单，再核对清单、真实工作目录和符号链接。 |

### `src/task-handoff.ts`

单件交接包：选一件任务，把任务卡、会话、交付清单、相关记忆和产物副本放进一个文件夹，交给下一个人接着做。这里只拼内容、按清单拷文件；文件读写和选文件夹由外壳注入，单测用假的。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `handoffFolderName(task)` | 函数 | 文件夹名：交接-任务编号-标题，Windows 不认的字符换成短横，太长的截掉。 |
| `taskCardMarkdown(task, now)` | 函数 | 任务卡：要做成什么、怎么做、怎么验、谁做的、交回了什么、验收怎么说。 |
| `HandoffFile` | 接口 |  |
| `deliveryMarkdown(task, files)` | 函数 | 交付清单：改了哪些、新产物有哪些、哪些拷进了这个包、哪些没拷成和为什么。 |
| `RelatedPassage` | 接口 |  |
| `RelatedMemory` | 类型 | 相关记忆：找到的几段原文，或者为什么没找。 |
| `relatedMemoryMarkdown(related)` | 函数 | 相关记忆：按任务标题和要做成什么，去知识目录里找的几段原文，带出处；原文先打码，交出去不带密钥。 |
| `HandoffDeps` | 接口 |  |
| `HandoffResult` | 接口 |  |
| `writeHandoff(parent, input, deps)` | 函数 |  |
| `sessionMarkdown(run, title, now)` | 函数 | 会话：执行条插件给的这一路会话排成 Markdown，排版和群聊导出同一份；什么都没留下就是 null。 |

### `src/task-mcp-pipe.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `TaskMcpPipe` | 接口 |  |
| `currentTaskMcpPipePath()` | 函数 | 管道名默认按主机和用户算，同一台电脑上开着的风都用这一个；给了 FENG_MCP_PIPE 就用它。端到端测试每次起应用都给一个自己的，免得测试里的风和用户正开着的风抢同一个管道，把测试的任务写进用户真的任务中心（2026-12-01 查出来的）。 |
| `startTaskMcpPipe(sendCommand, options)` | 函数 |  |

### `src/title-bar.ts`

风自己画顶栏：系统那条标题栏去掉，只留三个窗口按钮叠在顶栏右侧。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `TITLE_BAR_COLORS_CHANNEL` | 常量 | 页面报顶栏颜色用的通道：主题一换，三个窗口按钮的底色和图标色跟着换。 |
| `TITLE_BAR_HEIGHT` | 常量 | 和页面 .titlebar 的高度一致。 |
| `TitleBarColors` | 接口 |  |
| `titleBarColorsOf(payload)` | 函数 | 只收两个十六进制颜色；别的一概不认，页面传什么都不能让主进程出错。 |

### `src/tray.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `TRAY_ICON_PATH` | 常量 | 托盘图标：tray.png 是 100% 缩放的 16 像素图，同目录带 |
| `APP_ICON_PATH` | 常量 |  |
| `TrayHandlers` | 接口 |  |
| `buildTrayMenuTemplate(handlers)` | 函数 | 菜单只留普通用户用得上的：打开主窗口、退出。「用上次能用的配置启动」「安全模式启动」不放：用户 2026-12-01 说这两项普通用户用不上；启动出错时应用自己退回上次能用的配置、界面顶上给提示。只有正处在非正常档时多一项「回到正常启动」，免得困在里面。 |
| `createTray(handlers)` | 函数 |  |

### `src/ui-protocol.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `APP_SCHEME` | 常量 |  |
| `APP_HOST` | 常量 |  |
| `APP_ORIGIN` | 常量 |  |
| `toLocalReadonlyRequestUrl(requestUrl, port)` | 函数 |  |
| `isAllowedOrigin(origin)` | 函数 |  |
| `toBaseRequestUrl(requestUrl, port)` | 函数 |  |
| `registerAppScheme()` | 函数 |  |
| `attachUiProtocol(getPort, getToken, getDataBlock)` | 函数 |  |
| `attachPluginProtocol(getPort, getToken)` | 函数 | 插件 iframe 只能取自己插件目录下的资源；口令仍由主进程补上，iframe 里拿不到。 |

### `src/user-extensions.ts`

风改自己，没有源码的那一半：数据文件夹里的插件和主题。插件由基座扫、装、卸，这里只把基座的清单转给界面；主题是普通 .css，壳读出来交给界面套上。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `getUserPlugins(port, token)` | 函数 | 基座手里数据文件夹插件的清单和状态。口令只在主进程用，不进渲染进程。 |
| `ThemeFileDeps` | 接口 |  |
| `listUserThemes(dir, deps)` | 函数 | 主题文件夹里的每份 .css：能用的带上整份样式，用不了的说清原因。文件夹不在就当一份都没有；按名字排，界面照这个顺序列。 |

### `src/wake-lock.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PowerSaveBlockerType` | 类型 | 只挡系统空闲睡眠，不挡熄屏与锁屏；Electron 的 start 类型就是 prevent-app-suspension。 |
| `PowerSaveBlockerLike` | 接口 |  |
| `WakeLockStatus` | 接口 |  |
| `WakeLockController` | 接口 |  |
| `createWakeLockController(blocker)` | 函数 | 全程只申请一个 blocker id；重复申请先查已有，最后一个忙碌成员空闲或开关关闭即释放。注入 blocker 便于单测断言 id 生命周期，主进程传真的 powerSaveBlocker。 |

### `src/window-placement.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `Rect` | 接口 |  |
| `WindowPlacement` | 接口 |  |
| `WINDOW_PLACEMENT_FILE` | 常量 | 放在数据文件夹「设置」里，跟着数据走，换电脑也带过去。 |
| `parsePlacement(value)` | 函数 |  |
| `placementOnScreen(saved, workAreas)` | 函数 | 上次的位置还落在哪块屏幕上：露出的部分够大才认，并把大小收进那块屏幕的可用区域；一块都落不上（屏幕拔了、分辨率变了）返回 null，调用方按首启摆。 |
| `readPlacement(file, workAreas, read)` | 函数 |  |
| `writePlacement(file, placement, io)` | 函数 | 先写同目录临时文件再改名替换：关窗时断电也只会留下上一次完整的那份。 |
