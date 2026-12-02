# base

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`apps/base`（包名 `@feng/base`）

基座：装卸插件、在插件之间传消息，给插件提供存档、定时器、受控执行这些共用服务

## 文件

### `src/audit.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `AuditEntry` | 接口 |  |
| `AuditWriter` | 接口 |  |
| `createAuditWriter(store)` | 函数 | 审计唯一写入口：只有这个文件里的 append() 会 INSERT audit。不提供任何改写或移除记录的方法、也不暴露 db，防止插件或路由绕过 append-only。 |

### `src/avatar-store.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createAvatarStore(store, dataDir)` | 函数 | 头像读取接口：库里只存引用，文件落在应用数据目录；没记录就返回默认图标名。 |

### `src/butler-secret-routes.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ButlerSecretRouteOptions` | 接口 |  |
| `isButlerSecretPath(pathname)` | 函数 | 外壳推明文到基座的路由；来源、令牌、限流与设置接口完全同一套。 |
| `handleButlerSecretRequest(request, response, pathname, options)` | 函数 |  |

### `src/butler-secret-vault.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ButlerSecretVaultOptions` | 接口 |  |
| `ButlerSecretVault` | 接口 |  |
| `createButlerSecretVault(options)` | 函数 | 明文只在基座进程内存里活到插件领走那一刻；领走即删，不写日志、不落盘、不进事件。 |

### `src/command-handler.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CommandHandlerDeps` | 接口 |  |
| `toCommandFailure(error)` | 函数 |  |
| `executePluginCommand(command, deps)` | 函数 | 命令无论成败都按 requestId 回一次状态；失败另带脱敏后的码与文案。 |

### `src/data-dir.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `BaseDataDirs` | 接口 | 数据目录由窗口壳算好后随启动参数传进来：基座在 utilityProcess 里拿不到 app.getPath。 |
| `resolveDataDirs(argv)` | 函数 |  |
| `resolveProgramRoot(argv, dataRoot)` | 函数 | 程序文件夹：打包后是 exe 所在文件夹，开发时是仓库根目录，由窗口壳经 --program-root 传下来。外部路径换了盘符要按它所在的盘解析；没传就按壳的布局倒推：基座收到的数据根目录是数据文件夹下的「缓存」，程序文件夹在它上两层。 |

### `src/feng-model-launch.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FengModelLaunchStore` | 接口 | 风这个成员改用用户自己接入的模型时，启动它要的那份配置（含明文密钥）。只放基座内存，不落盘、不进事件和日志；外壳在用户选好模型或改密钥后推一份，没选就清掉。 |
| `createFengModelLaunchStore()` | 函数 |  |
| `isFengModelLaunchPath(pathname)` | 函数 |  |
| `handleFengModelLaunchRequest(request, response, store)` | 函数 | 来源、令牌和限流在基座总入口已经查过；这里只认 PUT 存、DELETE 清，回复里从不带密钥。 |

### `src/handshake.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HandshakeExtras` | 接口 |  |
| `buildHandshakeMessage(port, token, extras)` | 函数 |  |
| `sendHandshake(port, token, extras)` | 函数 | utilityProcess 里没有 stdout 握手：token 只经 parentPort 消息交给窗口壳。 |

### `src/http.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SettingsRouteOptions` | 转出 | 从 ./settings-routes |
| `PluginSource` | 接口 |  |
| `SettingsDeclarationsSource` | 接口 |  |
| `AuditSource` | 接口 |  |
| `AvatarSource` | 接口 |  |
| `BaseServerOptions` | 接口 |  |
| `createBaseServer(token, staticRoot, plugins, settings, slots, options)` | 函数 |  |
| `startBaseServer(token, staticRoot, plugins, settings, slots, options)` | 函数 |  |

### `src/kernel/bundle-start.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `BUNDLE_ROOT_ENV_KEY` | 常量 | 打包版插件产物的根目录：发布脚本和窗口壳在打包版里经这个环境变量传给基座。 |
| `resolveBundleRoot(env)` | 函数 | 读打包版产物根目录：非空才认，空串和没设一样，都按开发版装源码、开热重载。 |
| `HotReloaderStartOptions` | 接口 |  |
| `startHotReloader(options)` | 函数 | 打包版装的是 build/bundle 里的产物，改源码不该动跑着的产物： loader 说不用盯源码（hotReload 为 false）时就不起热重载监听。 |

### `src/kernel/capabilities.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `AppError` | 转出 | 从 @feng/contracts |
| `CAP_ERROR_FS_OUT_OF_SCOPE` | 常量 | 能力边界错误码表：与宿主 RPC 错误码分开，界面按码取文案。 |
| `CAP_ERROR_DB_OUT_OF_SCOPE` | 常量 |  |
| `CAP_ERROR_DB_UNAVAILABLE` | 常量 |  |
| `CAP_ERROR_NET_NOT_ALLOWED` | 常量 |  |
| `CAP_ERROR_FORBIDDEN_IMPORT` | 常量 |  |
| `CAP_FS_READ_LIMIT_BYTES` | 常量 | readBytes 的默认上限：64 MB。一次读整个文件的能力都得有顶，不能把宿主内存读爆。 |
| `CAPABILITY_ERROR_CODES` | 常量 |  |
| `FORBIDDEN_PLUGIN_IMPORTS` | 常量 | 插件服务端不许直接导入的模块；裸名与 node: 名都拦。 |
| `assertCapabilityPath(pluginId, path, roots, what)` | 函数 | 解析并核对路径：相对路径按插件私有数据目录落，绝对路径也必须落在私有目录 / 插件目录 / scope 白名单之一，否则抛带插件名与原因的 AppError。 |
| `resolveReadonlyPaths(pluginId, pluginDir, readonlyPaths, env)` | 函数 | 展开清单里的只读路径： - 裸依赖包名 / `@scope/pkg/path`：从插件目录向上解析 `package.json`； - `%VAR%/suffix`：展开环境变量，变量未设置时跳过并给提示； - 绝对路径原样；其余相对路径按插件目录落。只在基座做解析，插件拿不到环境变量以外的额外权限。 |
| `FsScope` | 接口 |  |
| `ScopedFs` | 接口 |  |
| `DbBackend` | 接口 |  |
| `DbScope` | 接口 |  |
| `ScopedDb` | 接口 |  |
| `NetScope` | 接口 |  |
| `ScopedNet` | 接口 |  |
| `PluginCapabilities` | 接口 |  |
| `CapabilityOptions` | 接口 |  |
| `createPluginCapabilities(pluginId, options)` | 函数 | 生成一插件一套的 scope 能力；插件拿不到这里面的原生句柄。 |
| `installForbiddenImportGuard(pluginId, pluginDir)` | 函数 | 装载前包一层模块解析器：插件目录内的文件 import 禁模块时立即抛 AppError，不对其它模块生效，也不静默降级。进程内只需装一次，guard 按当前装载的插件切换。 |
| `clearForbiddenImportGuard()` | 函数 | 装载结束后撤销 guard，避免影响宿主自己的后续 import。 |

### `src/kernel/error-attribution.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PluginErrorKind` | 类型 |  |
| `PluginErrorHandler` | 类型 |  |
| `currentPluginId()` | 函数 |  |
| `runWithPlugin(pluginId, operation)` | 函数 |  |
| `createUnhandledRejectionHandler(onError)` | 函数 |  |
| `createUncaughtExceptionHandler(onError)` | 函数 |  |
| `installProcessErrorHandlers(onError)` | 函数 |  |
| `RuntimeErrorGuardOptions` | 接口 |  |
| `createRuntimeErrorGuard(options)` | 函数 | 运行期出错只卸出事的那个插件；归因不到插件的错误只记日志，不动别的插件。 |

### `src/kernel/hmr.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HotReloader` | 接口 |  |
| `HotReloadOptions` | 接口 |  |
| `createHotReloader(options)` | 函数 |  |

### `src/kernel/host/in-process-host.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `InProcessHostOptions` | 接口 |  |
| `createInProcessPluginHost(options)` | 函数 | 同进程兜底：插件仍与基座同进程；作为单测路径与 spike 判定不切时的默认实现。 |
| `disposeHostsOrThrow(hosts, log)` | 函数 |  |

### `src/kernel/host/rpc.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HostSend` | 类型 |  |
| `RpcClientOptions` | 接口 |  |
| `RpcClient` | 接口 |  |
| `createRpcClient(options)` | 函数 |  |

### `src/kernel/host/utility-process-host.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HOST_PREPARE_DISPOSE_TIMEOUT_MS` | 常量 | 优雅关停约定时间：prepare-dispose 发出后等这么久，超时直接 kill 并记「未优雅退出」。 |
| `HOST_EXIT_WAIT_TIMEOUT_MS` | 常量 | kill() 发出后等子进程真正退出的上限：dispose() 必须等到 exit 才能返回，否则机器忙时进程还没走完，测试/上层按 PID 探活会数到残留宿主；超时再强杀并记警告。 |
| `UtilityProcessHostOptions` | 接口 |  |
| `ProcessHostState` | 接口 | 供探针与测试观测宿主进程状态。 |
| `UtilityProcessHost` | 接口 |  |
| `createUtilityProcessHost(options)` | 函数 | 每插件一个宿主进程的实现。 |
| `hostFailureToError(failure)` | 函数 | 把宿主侧回传的失败对象还原成 AppError，供调用方按码显示。 |

### `src/kernel/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `Kernel` | 接口 |  |
| `createKernel()` | 函数 |  |

### `src/kernel/loader.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `LoadedPlugin` | 接口 |  |
| `PluginLoader` | 接口 |  |
| `HostFactoryOptions` | 接口 |  |
| `LoaderOptions` | 接口 |  |
| `orderByDependencies(manifests)` | 函数 | 装载顺序：提供服务的插件排在要这个服务的插件前面。清单 provides 里的名字前面加上插件编号就是服务名（member-registry 的 provides: ['registry'] 对应 member-registry:registry）。没有依赖关系的插件保持目录顺序；成环、或要的服务没人提供时也保持原顺序，照旧在装载时报缺服务。 |
| `scanPluginManifests(pluginsDir, onInvalid)` | 函数 |  |
| `createPluginLoader(options)` | 函数 |  |

### `src/kernel/plugin-host.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `*` | 转出 | 从 ./host/in-process-host |

### `src/kernel/resource-ledger.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ResourceKind` | 类型 |  |
| `ResourceCounts` | 类型 |  |
| `NativeEventTarget` | 类型 |  |
| `ReleaseBudget` | 接口 | 一轮回收的时间约束：单项最多 perItemMs，整轮不超过 deadlineAt。 |
| `ResourceLedger` | 接口 |  |
| `createResourceLedger(pluginId, log)` | 函数 |  |
| `createPluginResources(ledger, options)` | 函数 |  |

### `src/kernel/services.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CONTEXT_BUILTIN_SERVICES` | 常量 | Cordis 上下文自带的属性：直接读即可，写进 inject 会让插件永远处于等待状态。 |
| `SlotService` | 接口 |  |
| `createSlotService()` | 函数 |  |
| `KernelServices` | 接口 |  |
| `createKernelServices()` | 函数 | 内核服务只在内核内部传递，不再作为 ctx 服务暴露给插件：插件只能通过内核下发的 resources 入口拿界面元素，归属由内核注入，冒充不了别家。 |

### `src/kernel/with-timeout.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HOST_START_TIMEOUT_MS` | 常量 | 内核统一的超时包装：超时只负责不再等待，被包的promise仍在跑，调用方要自己收尾。 |
| `HOST_CALL_TIMEOUT_MS` | 常量 |  |
| `RESOURCE_RELEASE_TIMEOUT_MS` | 常量 |  |
| `HOST_FIBER_DISPOSE_TIMEOUT_MS` | 常量 |  |
| `HOST_DISPOSE_BUDGET_MS` | 常量 | 单个插件卸载的总预算，必须小于壳侧 SHUTDOWN_TIMEOUT_MS（3 秒强杀），否则等于没预算。 |
| `withTimeout(promise, ms, label)` | 函数 |  |
| `budgetLeft(deadlineAt, cap)` | 函数 | 从总预算里取还能用的毫秒数，取不到就返回 0，调用方据此放弃这一步并留痕。 |

### `src/log.ts`

基座唯一写日志出口。业务代码不许直接 console.*；所有文本先脱敏再写出。默认写到 stderr，既保留纯文本调试日志，又不带口令（口令只走 parentPort）。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `LogWriter` | 类型 | 基座唯一写日志出口。业务代码不许直接 console.*；所有文本先脱敏再写出。默认写到 stderr，既保留纯文本调试日志，又不带口令（口令只走 parentPort）。 |
| `Log` | 接口 |  |
| `redactSecrets(text)` | 函数 | 保留前后各 2 位，其余打码；不留连续 4 位原文，私钥块整块替换。 |
| `createLog(writer)` | 函数 |  |
| `log` | 常量 |  |

### `src/main.ts`

### `src/memory-rules.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RulesFileSystem` | 接口 | 读规则要用到的两样文件操作；测试换成假的。 |
| `readRulesText(path, fs)` | 函数 | 「加载记忆规则」带进新对话的规则文本。设置里的规则路径可以是一份文件，也可以是「我的」这样的记忆文件夹：文件就读它；文件夹读最外层的通用记忆.md（各家 AI 每次开工前读的那份）。读不到给空串，不让对话起不来。 |

### `src/parent-port-shutdown.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ParentPortLike` | 接口 |  |
| `watchParentPortForShutdown(port, onShutdown)` | 函数 |  |

### `src/plugin-disabled-sync.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DisabledPluginAction` | 类型 |  |
| `DisabledPluginFailure` | 接口 |  |
| `DisabledPluginSyncOptions` | 接口 |  |
| `createDisabledPluginSync(options)` | 函数 |  |

### `src/plugins-routes.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PluginRouteOptions` | 接口 |  |
| `resolvePluginClientFile(pluginsDir, pathname, options)` | 函数 |  |
| `pluginClientEntries(manifests)` | 函数 |  |

### `src/rate-limit.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RateLimiter` | 接口 |  |
| `ConnectionRateLimiter` | 接口 |  |
| `createConnectionRateLimiter(options)` | 函数 | 每个 TCP 连接一个固定窗口令牌桶：同一条连接每秒 30 次，第 31 次判否。用 WeakMap 挂连接上，连接关掉桶就跟着走，不需要额外的清理定时器。 |
| `createRateLimiter(options)` | 函数 | 固定窗口限流：每秒 30 次，第 31 次回 429；时钟可注入以便测试。 |

### `src/request-guard.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `LOOPBACK_HOST` | 常量 | 本机接口只认回环：监听地址与请求来源都按这一条判，不靠防火墙规则兜。 |
| `APP_ORIGIN` | 常量 | 窗口壳里页面的来源：Origin 要么空，要么是它。 |
| `RATE_LIMIT_PER_SECOND` | 常量 | 每个连接每秒最多这么多个请求，超了回 429。 |
| `MAX_BODY_BYTES` | 常量 | 请求体上限，超了回 413。 |
| `MAX_WS_PAYLOAD_BYTES` | 常量 | 单条 WS 消息上限，超了按协议断开。 |
| `REQUEST_TIMEOUT_MS` | 常量 | 单个请求最多等这么久，超时就不再等它。 |
| `SourceFailure` | 类型 |  |
| `assertLoopbackAddress(address, code, what)` | 函数 | 监听地址只允许 127.0.0.1：传别的地址直接抛 AppError，进程起不来也不会在公网上开门。返回校验过的地址，调用方直接拿它 listen。 |
| `isLoopbackAddress(address)` | 函数 |  |
| `inspectRequestSource(request)` | 函数 | 每个请求都查来源：Host 必须是 127.0.0.1 且端口是本连接实际监听端口，Origin 为空或 app://local。端口比对用 socket.localPort，挡住把 Host 改成别的端口绕过的情况。 |
| `readJsonObject(request)` | 函数 | 读一个 JSON 对象请求体；超过上限、不是 JSON 或不是对象都给 null，空体当空对象。 |

### `src/settings-change.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SettingsChangeListener` | 类型 |  |
| `createSettingsChangeNotifier(settings, listener)` | 函数 | 包一层设置服务，让所有改设置的人口都回到同一份 SettingsView 通知。 |

### `src/settings-external-paths.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ExternalPathOptions` | 接口 |  |
| `withExternalPaths(service, options)` | 函数 | 给设置服务包一层：存外部路径的项写进库前编成「上次盘符 + 相对路径」两段，读出来时按这台电脑解析回绝对路径。界面、插件、管家看到的永远是这台电脑上的绝对路径，移动硬盘换了盘符不用改任何地方；哪条都找不到时不报错，视图里带上 missing 状态。快照、恢复走库里的原值，不经这一层。 |

### `src/settings-routes.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SETTINGS_PATH` | 常量 |  |
| `SETTINGS_RESTORE_PATH` | 常量 |  |
| `SettingsRouteOptions` | 接口 |  |
| `isSettingsPath(pathname)` | 函数 |  |
| `handleSettingsRequest(request, response, pathname, options)` | 函数 |  |

### `src/shutdown.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createShutdownHandler(server, exit, beforeClose)` | 函数 |  |

### `src/start-mode.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SAFE_MODE_PLUGIN_IDS` | 常量 | 安全模式只装这四号插件：设置、界面框架、体检、管家。界面壳与内核靠它们才能起得来；其余插件文件都留在磁盘上，只是不装载（VS Code --disable-extensions 的做法）。 |
| `LAST_GOOD_CONFIG_FILE_NAME` | 常量 | 「上次可用配置」落在数据目录下的这个文件名里。 |
| `LAST_GOOD_STABLE_MS` | 常量 | 握手成功后还要稳定跑满这么久才记「上次可用」；10 秒，单测注入更短的值。 |
| `TEST_CRASH_EXIT_CODE` | 常量 | e2e 造崩：基座装完插件就按这个退出码退出，壳据此走降档。 |
| `TEST_CRASH_ENV_KEY` | 常量 | 要造崩的档位清单，逗号分隔，比如 `normal,last-good`。 |
| `E2E_HIDDEN_ENV_KEY` | 常量 | e2e 隐藏窗口标记：没有它，造崩变量一律不认。 |
| `LastGoodPluginRecord` | 接口 |  |
| `LastGoodConfig` | 接口 |  |
| `StartModeSelection` | 接口 |  |
| `PluginFingerprint` | 接口 |  |
| `readStartMode(env)` | 函数 | 档位只从环境变量读，不传或不认识按正常档。 |
| `fingerprintPlugin(pluginDir)` | 函数 | 算一个插件的内容指纹：清单文件排第一，server 目录下的文件按相对路径排序后依次喂进去，每段都带上相对路径，免得改名或换位置后哈希不变。 |
| `readLastGoodConfig(configPath)` | 函数 | 没有这份文件、读不了、内容不是这个形状，一律当成「没有上次可用配置」。 |
| `WriteLastGoodOptions` | 接口 |  |
| `writeLastGoodConfig(options)` | 函数 | 先写临时文件再改名，别留半份；改名是原子的，读到一半的配置文件不会出现在数据目录里。 |
| `ScheduleLastGoodOptions` | 接口 |  |
| `scheduleLastGoodWrite(options)` | 函数 | normal 档握手成功后开始计时，稳定跑满 delayMs 才写「上次可用配置」。 last-good 与 safe 档一律不写：那两档装的东西本来就不完整，记下来会把残缺当基线。返回取消函数，基座关停时清掉计时器。 |
| `SelectStartPluginsOptions` | 接口 |  |
| `selectStartPlugins(options)` | 函数 |  |
| `summarizeStartModeReason(selection)` | 函数 | 把一次装载选择压成「原因一句话」：取第一条跳过原因，去掉句尾句号；没有原因时按档位兜底。 |
| `shouldCrashForTest(mode, env)` | 函数 | e2e 造崩开关。只在 FENG_E2E_HIDDEN=1 那次运行里认：正式运行时用户环境里万一残留同名变量，不能让真实应用装完插件就退出，所以必须有隐藏窗口标记双保险。 |
| `lastGoodConfigPath(dataDir)` | 函数 | 配置文件路径按数据目录算，壳与基座用的是同一个数据根。 |

### `src/startup-stage.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `parseErrorLocation(stack)` | 函数 | 先从堆栈里跳过 Node 内部与依赖，取第一处项目自己代码的文件和行。 |
| `writeStartupStage(filePath, stage, error)` | 函数 | 阶段文件小、写入要原子：先写临时文件再改名，壳不会读到半份 JSON。 |
| `clearStartupStage(filePath)` | 函数 |  |

### `src/static.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `resolveStaticPath(root, requestUrl)` | 函数 |  |
| `pipeFileStream(stream, response, contentType)` | 函数 | 把文件流接到响应上并吞掉流中途的错误（如文件被删、读取句柄失效）。头还没发出时回 500；头已发出只能销毁响应，不能再写状态码，否则报文畸形。两条路都不让 error 冒成未捕获异常，避免把基座进程带崩。 |
| `serveFile(request, response, filePath)` | 函数 |  |
| `serveStatic(request, response, root)` | 函数 |  |

### `src/store-fault.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `buildStoreFaultMessage(fault)` | 函数 |  |
| `reportStoreFault(fault, writeLog, parentPort)` | 函数 | 数据盘读写出错、库已停写时，经 parentPort 告诉壳：壳出横幅、让界面把写的按钮关掉，等用户点「重新连上」再重拉基座。先发消息后记日志：日志文件多半也在同一块盘上，可能写不进去。 |

### `src/token.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createToken()` | 函数 |  |

### `src/user-plugins.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `UserPluginEntry` | 接口 | 数据文件夹里的插件（风改自己）：用户或风放进「数据\设置\插件\<编号>\」的，写法和内置插件一样。第一次见到的先不装，用户在设置里点了「装上」才装；装上以后改了代码照样热重载。编号和内置插件撞了、清单写错、文件夹名和编号对不上的，列出来说清原因，不装。 |
| `scanUserPlugins(root, builtinIds)` | 函数 |  |
| `UserPluginFacts` | 接口 |  |
| `userPluginViews(entries, facts)` | 函数 |  |
| `wantedUserPluginIds(entries, approved, disabled)` | 函数 | 该装着的：清单能用、点过装上、不在停用清单里。 |
| `UserPluginChange` | 类型 |  |
| `classifyUserPluginPath(relativePath)` | 函数 | 盯数据文件夹里的插件：加了、删了文件夹或改了 package.json 要重扫；改了 server、client 下的文件和内置插件一样只重载那一个，或只换界面。插件写自己的日志不触发。 |
| `watchUserPlugins(root, onChange)` | 函数 |  |
| `UserPluginLoader` | 接口 |  |
| `UserPluginManagerDeps` | 接口 |  |
| `UserPluginManager` | 接口 |  |
| `createUserPluginManager(deps)` | 函数 |  |

### `src/version.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `BASE_VERSION` | 常量 |  |

### `src/ws.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `BASE_EVENTS_PATH` | 常量 |  |
| `PluginSocketBridge` | 接口 |  |
| `attachWebSocket(server, token, bridge)` | 函数 |  |
| `broadcastPluginState(webSocketServer, plugins, requestId, error)` | 函数 |  |
| `broadcastSettingsChange(webSocketServer, view, requestId)` | 函数 |  |
| `broadcastPluginEvent(webSocketServer, event)` | 函数 |  |
| `closeWebSocketServer(webSocketServer)` | 函数 |  |
