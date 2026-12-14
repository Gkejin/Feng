# base

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`apps/base`（包名 `@feng/base`）

基座：装卸插件、在插件之间传消息，给插件提供存档、定时器、受控执行这些共用服务

## 功能

出处：[docs/功能/base.json](../../功能/base.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 坏库自动恢复：设置数据库损坏时自动从备份恢复并弹出一次性恢复提示横幅 | 启动时顶部恢复提示横幅 | `t952-db-recovery.spec.ts`、`s29b3-restore-notice-shots.spec.ts` | 无 |

## 计划开发

暂无。

## 文件

### `src/audit.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `AuditEntry` | 接口 | 28 |  |
| `AuditAppendFailure` | 接口 | 55 | append 失败时的结果：写库/链断裂/库损坏都不抛异常，返回这个对象；id 恒为 -1 表示没落库。 |
| `AuditAppendResult` | 类型 | 69 | append 的结果：成功是带 ok:true 的条目，失败是带原因的 AuditAppendFailure。 |
| `AuditWriter` | 接口 | 71 |  |
| `createAuditWriter(store, logger)` | 函数 | 123 | 审计唯一写入口：只有这个文件里的 append() 会 INSERT audit。不提供任何改写或移除记录的方法、也不暴露 db，防止插件或路由绕过 append-only。 |

### `src/avatar-store.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createAvatarStore(store, dataDir)` | 函数 | 45 | 头像读取接口：库里只存引用，文件落在应用数据目录；没记录就返回默认图标名。 |

### `src/backup-schedule.ts`

设置库整份备份的定时触发：启动先查一次（maybeBackup 自己看最新那份到没到档位间隔，到了才真备），之后按档位定期再查。到没到点由 maybeBackup 按同一档位把关，查勤一点是让失败的那次有机会补上。失败只记一行日志，不挡启动、不弹窗。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BACKUP_CHECK_INTERVALS` | 常量 | 11 | 三档各自的查勤间隔：比备份间隔短，失败的那次才有机会补上。 |
| `BACKUP_CHECK_INTERVAL_MS` | 常量 | 18 | 默认档位（每周）的查勤间隔：留给沿用旧常量的调用方。 |
| `BackupScheduleOptions` | 接口 | 20 |  |
| `BackupScheduleHandle` | 接口 | 33 | 定时备份的把手：退出时 stop()，设置里改了档位就 reschedule() 按新档位重设节奏。 |
| `normalizeBackupSchedule(value)` | 函数 | 39 | 档位不认识时按每周走：设置里写坏了也不该把备份停掉。 |
| `checkIntervalOf(schedule)` | 函数 | 44 | 某档位的查勤间隔；档位写坏了按每周，绝不返回 undefined 把定时器停掉。 |
| `startBackupSchedule(db, dir, options)` | 函数 | 49 | 启动先查一次，再按档位定期查；返回 stop/reschedule 两个把手。 |

### `src/butler-secret-routes.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ButlerSecretRouteOptions` | 接口 | 12 |  |
| `isButlerSecretPath(pathname)` | 函数 | 65 | 外壳推明文到基座的路由；来源、令牌、限流与设置接口完全同一套。 |
| `handleButlerSecretRequest(request, response, pathname, options)` | 函数 | 69 |  |

### `src/butler-secret-vault.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ButlerSecretVaultOptions` | 接口 | 19 |  |
| `ButlerSecretPublishFailure` | 类型 | 25 |  |
| `ButlerSecretVault` | 接口 | 27 |  |
| `DEFAULT_BUTLER_SECRET_TARGET` | 常量 | 50 | 发布方没点名时，明文只给管家插件。 |
| `createButlerSecretVault(options)` | 函数 | 53 | 明文只在基座进程内存里活到插件领走那一刻；领走即删，不写日志、不落盘、不进事件。 |

### `src/command-handler.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CommandHandlerDeps` | 接口 | 11 |  |
| `toCommandFailure(error)` | 函数 | 81 |  |
| `executePluginCommand(command, deps)` | 函数 | 102 | 命令无论成败都按 requestId 回一次状态；失败另带脱敏后的码与文案。 |

### `src/data-dir.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RUNTIME_DIR_NAME` | 常量 | 11 | 运行时文件所在的子目录；放在数据根目录下，按数据文件夹隔离。 |
| `RUNTIME_ADDRESS_FILE_NAME` | 常量 | 13 | 基座地址文件名：别的进程照它找到这一趟起的基座。 |
| `isStandaloneLaunch(argv)` | 函数 | 19 | 独立启动：没有窗口壳经 parentPort 收握手，基座自己起服务、把端口和令牌写进运行时文件。只在命令行里认这个开关，值不跟在后面。 |
| `runtimeAddressPath(dataRoot)` | 函数 | 24 | 运行时地址文件：数据文件夹/运行/基座地址.json。 |
| `BaseDataDirs` | 接口 | 29 | 数据目录由窗口壳算好后随启动参数传进来：基座在 utilityProcess 里拿不到 app.getPath。 |
| `resolveDataDirs(argv)` | 函数 | 61 |  |
| `baseDataFolder(argv, env)` | 函数 | 78 | 基座对外认的「数据文件夹」：FENG_DATA_DIR 是用户看到的那层（生产态比 --data-dir 高一层「缓存」），没给就退回 --data-dir。管道名和给客户端的地址文件都按它算，和 MCP、命令行同一口径。 |
| `resolveProgramRoot(argv, dataRoot)` | 函数 | 88 | 程序文件夹：打包后是 exe 所在文件夹，开发时是仓库根目录，由窗口壳经 --program-root 传下来。外部路径换了盘符要按它所在的盘解析；没传就按壳的布局倒推：基座收到的数据根目录是数据文件夹下的「缓存」，程序文件夹在它上两层。 |

### `src/default-disabled.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DEFAULT_DISABLED_PLUGIN_IDS` | 常量 | 26 | 新装默认关着的插件：工作台四个（记忆管理、资料库、画布、定时任务）、接外部服务的两个（Gemini 网页版、Magpie 换模型）、清理帮手对话、两个开发用（卸载检查、示例面板）。成员插件和基础插件不进这张表。 |
| `SKIP_DEFAULT_DISABLED_ENV` | 常量 | 39 | 测试专用开关：设成 1 时基座不写默认停用表，端到端起的新数据目录照旧所有插件开着。 |
| `skipsDefaultDisabled(env)` | 函数 | 41 |  |
| `hasLocalSettings(view)` | 函数 | 46 | 设置库里有没有用户改过的设置（来源 local）。会话级覆盖不写库，不算。 |
| `pluginIdOfOrderEntry(entry)` | 函数 | 55 | 左栏顺序里记的是入口编号：插件带来的页写成 page:<插件编号>，换回插件编号去查停用清单。 |
| `firstPluginOrder(disabledPluginIds)` | 函数 | 60 | 老用户第一次打开新版时写进 sidebar.pluginOrder 的顺序：默认顺序里开着的那些，关着的不写。 |
| `FirstRunDefaultPlan` | 接口 | 66 |  |
| `planFirstRunDefaults(view, env)` | 函数 | 77 | 这次启动该写哪些首次默认值，只看设置库的现状和测试开关，不写库。停用表只在真新装时写一次；左栏顺序只在老用户还没排过顺序时补一次。 |
| `FirstRunDefaultResult` | 接口 | 96 |  |
| `applyFirstRunDefaults(settings, env)` | 函数 | 104 | 照计划把首次默认值写进设置库；两个键都写进库以后再启动就不再碰。 |

### `src/feng-model-launch.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FengModelLaunchStore` | 接口 | 15 | 风这个成员改用用户自己接入的模型时，启动它要的那份配置（含明文密钥）。只放基座内存，不落盘、不进事件和日志；外壳在用户选好模型或改密钥后推一份，没选就清掉。 |
| `createFengModelLaunchStore()` | 函数 | 21 |  |
| `isFengModelLaunchPath(pathname)` | 函数 | 38 |  |
| `handleFengModelLaunchRequest(request, response, store)` | 函数 | 48 | 来源、令牌和限流在基座总入口已经查过；这里只认 PUT 存、DELETE 清，回复里从不带密钥。 |

### `src/handshake.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HandshakeExtras` | 接口 | 11 |  |
| `buildHandshakeMessage(port, token, extras)` | 函数 | 24 |  |
| `buildRuntimeAddress(port, token, programRoot, pipe, extras)` | 函数 | 45 | 运行时地址：单独跑的基座没有 parentPort，端口和令牌只在这份文件里。 |
| `removeRuntimeAddress、writeRuntimeAddress` | 转出 | 71 | 从 ./runtime-address |
| `sendHandshake(port, token, extras)` | 函数 | 78 | utilityProcess 里没有 stdout 握手：token 只经 parentPort 消息交给窗口壳。 |

### `src/http.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SettingsRouteOptions` | 转出 | 41 | 从 ./settings-routes |
| `SHUTDOWN_PREPARE_EVENT` | 常量 | 47 | 关停前准备：经本机进程事件广播给插件，插件收手后回还在跑的派活会话数。事件名两边都写死，派活插件（.mjs）不依赖基座的 TypeScript 模块。 |
| `SHUTDOWN_RUNNING_EVENT` | 常量 | 48 |  |
| `SHUTDOWN_PREPARE_REPLY_MS` | 常量 | 53 | 等插件回准备关停帧的上限，落在关停总时限（shutdown.ts 的 SHUTDOWN_SETTLE_TIMEOUT_MS）之内。收齐在听的插件回帧就提前算，只有插件迟迟不回才等到这个上限；没有插件在听时一帧都不等。 |
| `ShutdownRunningPayload` | 接口 | 55 |  |
| `prepareForBaseShutdown(replyMs)` | 函数 | 73 | 广播准备关停，等在听的插件都回了帧（或到上限）再给在跑的派活会话数。没人听准备关停事件就立刻返回 0，不拖慢关停；有 N 家听就等 N 帧，收齐提前算，回得慢或干脆不回则到 SHUTDOWN_PREPARE_REPLY_MS 为止，按此前收到的帧算。 |
| `waitForBaseShutdownIdle(timeoutMs, remaining)` | 函数 | 133 | 等在跑的会话结束；收到 0 或到点都返回，调用方照常往下关。 |
| `PluginSource` | 接口 | 144 |  |
| `SettingsDeclarationsSource` | 接口 | 159 |  |
| `AuditSource` | 接口 | 163 |  |
| `AvatarSource` | 接口 | 168 |  |
| `BaseServerOptions` | 接口 | 173 |  |
| `createBaseServer(token, staticRoot, plugins, settings, slots, options)` | 函数 | 199 |  |
| `startBaseServer(token, staticRoot, plugins, settings, slots, options)` | 函数 | 366 |  |

### `src/kernel/bundle-start.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BUNDLE_ROOT_ENV_KEY` | 常量 | 4 | 打包版插件产物的根目录：发布脚本和窗口壳在打包版里经这个环境变量传给基座。 |
| `resolveBundleRoot(env)` | 函数 | 9 | 读打包版产物根目录：非空才认，空串和没设一样，都按开发版装源码、开热重载。 |
| `HotReloaderStartOptions` | 接口 | 18 |  |
| `startHotReloader(options)` | 函数 | 27 | 打包版装的是 build/bundle 里的产物，改源码不该动跑着的产物： loader 说不用盯源码（hotReload 为 false）时就不起热重载监听。 |

### `src/kernel/capabilities.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `AppError` | 转出 | 39 | 从 @feng/contracts |
| `CAP_ERROR_FS_OUT_OF_SCOPE` | 常量 | 42 | 能力边界错误码表：与宿主 RPC 错误码分开，界面按码取文案。 |
| `CAP_ERROR_FS_TRASH_UNAVAILABLE` | 常量 | 43 |  |
| `CAP_ERROR_DB_OUT_OF_SCOPE` | 常量 | 44 |  |
| `CAP_ERROR_DB_UNAVAILABLE` | 常量 | 45 |  |
| `CAP_ERROR_NET_NOT_ALLOWED` | 常量 | 46 |  |
| `CAP_ERROR_FORBIDDEN_IMPORT` | 常量 | 47 |  |
| `CAP_FS_READ_LIMIT_BYTES` | 常量 | 50 | readBytes 的默认上限：64 MB。一次读整个文件的能力都得有顶，不能把宿主内存读爆。 |
| `CAPABILITY_ERROR_CODES` | 常量 | 52 |  |
| `FORBIDDEN_PLUGIN_IMPORTS` | 常量 | 62 | 插件服务端不许直接导入的模块；裸名与 node: 名都拦。 |
| `assertCapabilityPath(pluginId, path, roots, what)` | 函数 | 96 | 解析并核对路径：相对路径按插件私有数据目录落，绝对路径也必须落在私有目录 / 插件目录 / scope 白名单之一，否则抛带插件名与原因的 AppError。 |
| `resolveReadonlyPaths(pluginId, pluginDir, readonlyPaths, env)` | 函数 | 120 | 展开清单里的只读路径： - 裸依赖包名 / `@scope/pkg/path`：从插件目录向上解析 `package.json`； - `%VAR%/suffix`：展开环境变量，变量未设置时跳过并给提示； - 绝对路径原样；其余相对路径按插件目录落。只在基座做解析，插件拿不到环境变量以外的额外权限。 |
| `FsScope` | 接口 | 170 |  |
| `ScopedFs` | 接口 | 177 |  |
| `DbBackend` | 接口 | 227 |  |
| `DbScope` | 接口 | 232 |  |
| `ScopedDb` | 接口 | 237 |  |
| `NetScope` | 接口 | 243 |  |
| `ScopedNet` | 接口 | 248 |  |
| `PluginCapabilities` | 接口 | 252 |  |
| `TrashFn` | 类型 | 259 | 送回收站的实现签名；可注入，测试用假的，真实现见 trashToRecycleBin。 |
| `TEST_TRASH_DIR_ENV_KEY` | 常量 | 265 | 测试专用的改道开关：设了绝对路径时，默认回收站实现把这个路径移进该目录，不碰系统回收站；端到端造出来的会话文件因此不会落进用户真的回收站。没设、空串或相对路径一律当没设。 |
| `moveIntoTestTrashDir(path, trashDir)` | 函数 | 277 | 移进测试目录：文件名、目录名都保留（端到端靠文件名认是哪条会话），重名依次加 .1、.2 后缀，绝不覆盖已有东西；目标目录不存在时先建出来。名字被占满（极少见）才抛 AppError，原文件留着不删。 |
| `trashToRecycleBin(path)` | 函数 | 318 | 默认回收站实现（基座进程与插件宿主进程共用同一份口径）：测试设了 FENG_TEST_TRASH_DIR（绝对路径）时，文件或目录移进这个目录，不碰系统回收站；否则 Windows 调 PowerShell 的 Microsoft.VisualBasic.FileIO.FileSystem，把文件/目录经 SendToRecycleBin 送进系统回收站，用户能自己还原。非 Windows 没有系统回收站、或 PowerShell 送不进去时抛 AppError 写明原因，文件原样保留，绝不悄悄永久删除。 |
| `CapabilityOptions` | 接口 | 359 |  |
| `createPluginCapabilities(pluginId, options)` | 函数 | 373 | 生成一插件一套的 scope 能力；插件拿不到这里面的原生句柄。 |
| `installForbiddenImportGuard(pluginId, pluginDir)` | 函数 | 738 | 装载前包一层模块解析器：插件目录内的文件 import 禁模块时立即抛 AppError，不对其它模块生效，也不静默降级。进程内只需装一次，guard 按当前装载的插件切换。 |
| `clearForbiddenImportGuard()` | 函数 | 765 | 装载结束后撤销 guard，避免影响宿主自己的后续 import。 |

### `src/kernel/error-attribution.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PluginErrorKind` | 类型 | 3 |  |
| `PluginErrorHandler` | 类型 | 5 |  |
| `currentPluginId()` | 函数 | 13 |  |
| `runWithPlugin(pluginId, operation)` | 函数 | 17 |  |
| `createUnhandledRejectionHandler(onError)` | 函数 | 21 |  |
| `createUncaughtExceptionHandler(onError)` | 函数 | 29 |  |
| `installProcessErrorHandlers(onError)` | 函数 | 37 |  |
| `RuntimeErrorGuardOptions` | 接口 | 48 |  |
| `createRuntimeErrorGuard(options)` | 函数 | 54 | 运行期出错只卸出事的那个插件；归因不到插件的错误只记日志，不动别的插件。 |

### `src/kernel/hmr.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HotReloader` | 接口 | 5 |  |
| `HotReloadOptions` | 接口 | 10 |  |
| `createHotReloader(options)` | 函数 | 36 |  |

### `src/kernel/host/in-process-host.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `InProcessHostOptions` | 接口 | 21 |  |
| `createInProcessPluginHost(options)` | 函数 | 40 | 同进程兜底：插件仍与基座同进程；作为单测路径与 spike 判定不切时的默认实现。 |
| `disposeHostsOrThrow(hosts, log)` | 函数 | 228 |  |

### `src/kernel/host/rpc.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HostSend` | 类型 | 19 |  |
| `RpcClientOptions` | 接口 | 21 |  |
| `RpcClient` | 接口 | 36 |  |
| `createRpcClient(options)` | 函数 | 46 |  |

### `src/kernel/host/utility-process-host.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HOST_PREPARE_DISPOSE_TIMEOUT_MS` | 常量 | 26 | 优雅关停约定时间：prepare-dispose 发出后等这么久，超时直接 kill 并记「未优雅退出」。 |
| `HOST_EXIT_WAIT_TIMEOUT_MS` | 常量 | 31 | kill() 发出后等子进程真正退出的上限：dispose() 必须等到 exit 才能返回，否则机器忙时进程还没走完，测试/上层按 PID 探活会数到残留宿主；超时再强杀并记警告。 |
| `UtilityProcessHostOptions` | 接口 | 35 |  |
| `ProcessHostState` | 接口 | 63 | 供探针与测试观测宿主进程状态。 |
| `UtilityProcessHost` | 接口 | 70 |  |
| `createUtilityProcessHost(options)` | 函数 | 82 | 每插件一个宿主进程的实现。 |
| `hostFailureToError(failure)` | 函数 | 442 | 把宿主侧回传的失败对象还原成 AppError，供调用方按码显示。 |

### `src/kernel/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Kernel` | 接口 | 3 |  |
| `createKernel()` | 函数 | 8 |  |

### `src/kernel/loader.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LoadedPlugin` | 接口 | 40 |  |
| `PluginStatusFailure` | 接口 | 52 |  |
| `PluginStatusSnapshot` | 接口 | 59 |  |
| `BASE_PLUGIN_STATUS_SERVICE` | 常量 | 64 |  |
| `PluginLoader` | 接口 | 66 |  |
| `HostFactoryOptions` | 接口 | 92 |  |
| `LoaderOptions` | 接口 | 111 |  |
| `orderByDependencies(manifests)` | 函数 | 162 | 装载顺序：提供服务的插件排在要这个服务的插件前面。清单 provides 里的名字前面加上插件编号就是服务名（member-registry 的 provides: ['registry'] 对应 member-registry:registry）。没有依赖关系的插件保持目录顺序；成环、或要的服务没人提供时也保持原顺序，照旧在装载时报缺服务。 |
| `HANDSHAKE_REQUIRED_PLUGIN_IDS` | 常量 | 195 | 握手前必须装好的插件：外壳起窗与首屏要用的基础插件（和安全模式同一组），再加任务中心、派活、模型服务。 dispatch 硬依赖 member-registry，由 splitStartupPlugins 的依赖闭包自动补进来，不写死在这里。定时任务也要先装：右栏和定时任务中心一打开就问它要清单，装晚了那一问会落空。 |
| `StartupPluginGroups` | 接口 | 210 |  |
| `splitStartupPlugins(manifests)` | 函数 | 216 | startup: 'eager' 或白名单里的算必需；再把必需插件硬依赖的提供方一起拉进必需组。 |
| `DeferredLoadCallbacks` | 接口 | 256 |  |
| `scheduleDeferredPlugins(loader, manifests, callbacks)` | 函数 | 264 | 握手之后再装延后组：setImmediate 让握手消息先发出去，慢插件不挡壳起窗。 |
| `scanPluginManifests(pluginsDir, onInvalid)` | 函数 | 362 |  |
| `createPluginLoader(options)` | 函数 | 385 |  |

### `src/kernel/plugin-host.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `*` | 转出 | 5 | 从 ./host/in-process-host |

### `src/kernel/resource-ledger.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ResourceKind` | 类型 | 25 |  |
| `ResourceCounts` | 类型 | 26 |  |
| `NativeEventTarget` | 类型 | 27 |  |
| `ReleaseBudget` | 接口 | 188 | 一轮回收的时间约束：单项最多 perItemMs，整轮不超过 deadlineAt。 |
| `ResourceLedger` | 接口 | 193 |  |
| `createResourceLedger(pluginId, log)` | 函数 | 205 |  |
| `createPluginResources(ledger, options)` | 函数 | 290 |  |

### `src/kernel/services.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CONTEXT_BUILTIN_SERVICES` | 常量 | 4 | Cordis 上下文自带的属性：直接读即可，写进 inject 会让插件永远处于等待状态。 |
| `SlotService` | 接口 | 12 |  |
| `createSlotService()` | 函数 | 24 |  |
| `KernelServices` | 接口 | 53 |  |
| `createKernelServices()` | 函数 | 61 | 内核服务只在内核内部传递，不再作为 ctx 服务暴露给插件：插件只能通过内核下发的 resources 入口拿界面元素，归属由内核注入，冒充不了别家。 |

### `src/kernel/with-timeout.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HOST_START_TIMEOUT_MS` | 常量 | 2 | 插件装载超时：只不再等待，被包的 promise 仍在跑，调用方要自己收尾或接管。 |
| `HOST_RETRY_START_TIMEOUT_MS` | 常量 | 4 | 超时插件在其余插件装完后的单次重装预算；比首装宽，给慢机器一次机会。 |
| `HOST_CALL_TIMEOUT_MS` | 常量 | 5 |  |
| `RESOURCE_RELEASE_TIMEOUT_MS` | 常量 | 6 |  |
| `HOST_FIBER_DISPOSE_TIMEOUT_MS` | 常量 | 7 |  |
| `HOST_DISPOSE_BUDGET_MS` | 常量 | 9 | 单个插件卸载的总预算，必须小于壳侧 SHUTDOWN_TIMEOUT_MS（3 秒强杀），否则等于没预算。 |
| `PluginStartTimeoutError` | 类 | 11 |  |
| `isPluginStartTimeout(error)` | 函数 | 18 |  |
| `withTimeout(promise, ms, label)` | 函数 | 22 |  |
| `budgetLeft(deadlineAt, cap)` | 函数 | 37 | 从总预算里取还能用的毫秒数，取不到就返回 0，调用方据此放弃这一步并留痕。 |

### `src/log.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LogWriter` | 类型 | 19 |  |
| `Log` | 接口 | 21 |  |
| `redactSecrets(text)` | 函数 | 65 | 脱敏走 |
| `LogFileOptions` | 接口 | 91 |  |
| `writeLogLine(options, line)` | 函数 | 178 | 追加一行到按日期分的日志文件；目录不存在自动建，写满上限就把当前文件轮转掉。 |
| `createLog(writer)` | 函数 | 242 |  |
| `log` | 常量 | 255 |  |

### `src/main.ts`

### `src/memory-rules.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAX_RULES_BYTES` | 常量 | 6 | 规则文件最多读这么多字节，超过的截断并在正文里注明。 |
| `RulesFileSystem` | 接口 | 9 | 读规则要用到的两样文件操作；测试换成假的。 |
| `RulesTextResult` | 接口 | 20 | 读规则的结果：正文，加上读不到/要转码/被截断时要让用户知道的问题。 |
| `readRulesTextDetailed(path, fs)` | 函数 | 78 | 「加载记忆规则」带进新对话的规则正文，连读取时的问题一起给出。设置里的规则路径可以是一份文件，也可以是「我的」这样的记忆文件夹：文件就读它；文件夹先读「记忆/通用记忆.md」，没有再读最外层的通用记忆.md。超过 256KB 截断并注明；去掉 UTF-8 BOM；认得 UTF-16、GBK/GB18030，转不了就提示另存为 UTF-8；读不到给原因，不静默给空串。 |
| `readRulesText(path, fs)` | 函数 | 103 | 旧接口：只取正文，现有调用方不用改；要看读不到/要转码/截断的原因请用 readRulesTextDetailed。 |

### `src/parent-port-shutdown.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ParentPortLike` | 接口 | 3 |  |
| `watchParentPortForShutdown(port, onShutdown)` | 函数 | 8 |  |

### `src/plugin-disabled-sync.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DisabledPluginAction` | 类型 | 10 |  |
| `DisabledPluginFailure` | 接口 | 12 |  |
| `DisabledPluginSyncOptions` | 接口 | 19 |  |
| `createDisabledPluginSync(options)` | 函数 | 29 |  |

### `src/plugins-routes.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PluginRouteOptions` | 接口 | 7 |  |
| `resolvePluginClientFile(pluginsDir, pathname, options)` | 函数 | 26 |  |
| `pluginCatalog(manifests, installedPluginIds)` | 函数 | 89 | 列出传进来的全部插件（含这次启动档位下关掉的），并算出它们硬依赖的别的插件： requires 每项写成「插件编号:服务名」，冒号前是某个插件的编号、那个插件的 provides 含冒号后的服务名，才算依赖它；optional 不算。传了已装编号集合时，每行带上 installed；清单写了 summary 就带上一句说明，没写就没有 summary 这个键；清单写了 category 就带上分类，没写就没有 category 这个键。 |
| `pluginClientEntries(manifests)` | 函数 | 130 |  |

### `src/rate-limit.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RateLimiter` | 接口 | 4 |  |
| `ConnectionRateLimiter` | 接口 | 10 |  |
| `createConnectionRateLimiter(options)` | 函数 | 18 | 每个 TCP 连接一个固定窗口令牌桶：同一条连接每秒 30 次，第 31 次判否。用 WeakMap 挂连接上，连接关掉桶就跟着走，不需要额外的清理定时器。 |
| `createRateLimiter(options)` | 函数 | 42 | 固定窗口限流：每秒 30 次，第 31 次回 429；时钟可注入以便测试。 |

### `src/request-guard.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LOOPBACK_HOST` | 常量 | 5 | 本机接口只认回环：监听地址与请求来源都按这一条判，不靠防火墙规则兜。 |
| `APP_ORIGIN` | 常量 | 7 | 窗口壳里页面的来源：Origin 要么空，要么是它。 |
| `RATE_LIMIT_PER_SECOND` | 常量 | 9 | 每个连接每秒最多这么多个请求，超了回 429。 |
| `MAX_BODY_BYTES` | 常量 | 11 | 请求体上限，超了回 413。 |
| `BODY_TOO_LARGE` | 常量 | 13 | readJsonObject 遇到请求体超过上限时返回的取值；null 只表示格式不对。 |
| `MAX_WS_PAYLOAD_BYTES` | 常量 | 15 | 单条 WS 消息上限，超了按协议断开。 |
| `REQUEST_TIMEOUT_MS` | 常量 | 17 | 单个请求最多等这么久，超时就不再等它。 |
| `SourceFailure` | 类型 | 19 |  |
| `assertLoopbackAddress(address, code, what)` | 函数 | 25 | 监听地址只允许 127.0.0.1：传别的地址直接抛 AppError，进程起不来也不会在公网上开门。返回校验过的地址，调用方直接拿它 listen。 |
| `isLoopbackAddress(address)` | 函数 | 32 |  |
| `inspectRequestSource(request)` | 函数 | 40 | 每个请求都查来源：Host 必须是 127.0.0.1 且端口是本连接实际监听端口，Origin 为空或 app://local。端口比对用 socket.localPort，挡住把 Host 改成别的端口绕过的情况。 |
| `readJsonObject(request)` | 函数 | 66 | 读一个 JSON 对象请求体；超过上限给 BODY_TOO_LARGE，不是 JSON 或不是对象给 null，空体当空对象。 |

### `src/runtime-address.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `writeRuntimeAddress(file, address)` | 函数 | 66 | 先写同目录临时文件再改名：读的一方要么读到完整一份，要么读不到，不会读到写了一半的 JSON。文件里有令牌，改名前先把临时文件权限收紧，改名后权限跟着过去。目录只读、盘满等写不出去的情况抛带路径和原因的明确错误，由基座的启动失败路径接住。 |
| `removeRuntimeAddress(file)` | 函数 | 89 | 退出时删掉地址文件；删不掉（盘只读、已经被删）也不能挡住关停。 |

### `src/settings-change.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SettingsChangeListener` | 类型 | 4 |  |
| `createSettingsChangeNotifier(settings, listener)` | 函数 | 7 | 包一层设置服务，让所有改设置的人口都回到同一份 SettingsView 通知。 |

### `src/settings-external-paths.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ExternalPathOptions` | 接口 | 10 |  |
| `withExternalPaths(service, options)` | 函数 | 43 | 给设置服务包一层：存外部路径的项写进库前编成「上次盘符 + 相对路径」两段，读出来时按这台电脑解析回绝对路径。界面、插件、管家看到的永远是这台电脑上的绝对路径，移动硬盘换了盘符不用改任何地方；哪条都找不到时不报错，视图里带上 missing 状态。快照、恢复走库里的原值，不经这一层。 |

### `src/settings-routes.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SETTINGS_PATH` | 常量 | 15 |  |
| `SETTINGS_RESTORE_PATH` | 常量 | 16 |  |
| `SettingsRouteOptions` | 接口 | 27 |  |
| `isSettingsPath(pathname)` | 函数 | 34 |  |
| `handleSettingsRequest(request, response, pathname, options)` | 函数 | 64 |  |

### `src/shutdown.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SHUTDOWN_SETTLE_TIMEOUT_MS` | 常量 | 6 | 关停前先让派活插件收手，再给在跑的轮次最多一分钟落盘。 |
| `ShutdownOptions` | 接口 | 8 |  |
| `createShutdownHandler(server, exit, beforeClose, options)` | 函数 | 25 |  |

### `src/single-instance.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `INSTANCE_LOCK_FILE_NAME` | 常量 | 26 | 同一个数据文件夹只起一个基座：两个进程同时开库会互相抢、把库写坏。占位靠一把独占创建的锁文件（放在数据文件夹/运行/，和数据文件夹一一对应），后来者拿不到锁时读地址文件，pid 还活着就把已有实例的地址交回去。 |
| `instanceLockPath(dataRoot)` | 函数 | 29 | 锁文件：数据文件夹/运行/基座.lock。 |
| `InstanceLock` | 接口 | 34 | 锁里记着占位的进程，下一趟启动照 pid 和启动时间判断上一趟是活着还是死着退的。 |
| `SingleInstanceResult` | 类型 | 43 | 拿锁的结果：拿到了（带释放函数），已有实例（带它的地址，地址还没写出来时为空），或者拿不到也接不了管（数据目录不可写、盘满，带原因；release 是空操作，调用方照常收尾）。 |
| `readProcessStartedAt(pid)` | 函数 | 66 | 取进程的启动时间（ISO 字符串），取不到返回 null。取不到时判活照旧只看 pid，不因平台差异把活进程当死锁。 |
| `isProcessAlive(pid, expectedStartedAt, getStartedAt)` | 函数 | 113 | 进程还活着没有：EPERM 说明进程在、只是没权限给它发信号，也算活着。传了 expectedStartedAt 时再比进程实际启动时间：明显晚于锁里记的时刻说明 pid 被复用，旧锁是另一个进程留下的死锁，可以接管；取不到启动时间就照旧只看 pid。 |
| `readRuntimeAddress(file)` | 函数 | 145 | 读运行地址；文件不在、写了一半、字段不全都当没有。 |
| `AcquireSingleInstanceOptions` | 接口 | 296 |  |
| `acquireSingleInstance(dataRoot, options)` | 函数 | 310 | 按数据文件夹拿单实例锁。拿不到锁时读地址文件：pid 还活着就是已有实例，把地址交回去；只有锁里的 pid 确实死了（上一趟崩了、被杀、或 pid 被复用）才清掉旧锁和旧地址再拿一次。锁文件读不出 pid（正在写、坏了）一律按已有实例处理，绝不删别人的锁。数据目录不可写、盘满、接管死锁一直失败时返回明确失败结果，不抛未处理异常。 |
| `requireInstanceLock(result)` | 函数 | 370 | 拿锁的结果交给基座前先过一道：failed（数据目录不可写、盘满、接管死锁多次没成）要变成明确的错误，不能被当成拿到锁继续开库起服务——同一个数据文件夹真有活实例时会双写设置库。 acquired 和 busy 原样返回，由调用方按各自的路径处理。 |

### `src/start-mode.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SAFE_MODE_PLUGIN_IDS` | 常量 | 11 | 安全模式只装这四号插件：设置、基础界面、体检、管家。界面壳与内核靠它们才能起得来；其余插件文件都留在磁盘上，只是不装载（VS Code --disable-extensions 的做法）。 |
| `LAST_GOOD_CONFIG_FILE_NAME` | 常量 | 14 | 「上次可用配置」落在数据目录下的这个文件名里。 |
| `LAST_GOOD_STABLE_MS` | 常量 | 17 | 握手成功后还要稳定跑满这么久才记「上次可用」；10 秒，单测注入更短的值。 |
| `TEST_CRASH_EXIT_CODE` | 常量 | 20 | e2e 造崩：基座装完插件就按这个退出码退出，壳据此走降档。 |
| `TEST_CRASH_ENV_KEY` | 常量 | 22 | 要造崩的档位清单，逗号分隔，比如 `normal,last-good`。 |
| `E2E_HIDDEN_ENV_KEY` | 常量 | 24 | e2e 隐藏窗口标记：没有它，造崩变量一律不认。 |
| `LastGoodPluginRecord` | 接口 | 29 |  |
| `LastGoodConfig` | 接口 | 36 |  |
| `StartModeSelection` | 接口 | 42 |  |
| `PluginFingerprint` | 接口 | 53 |  |
| `readStartMode(env)` | 函数 | 60 | 档位只从环境变量读，不传或不认识按正常档。 |
| `fingerprintPlugin(pluginDir)` | 函数 | 106 | 算一个插件的内容指纹：清单文件排第一，server 目录下的文件按相对路径排序后依次喂进去，每段都带上相对路径，免得改名或换位置后哈希不变。 |
| `readLastGoodConfig(configPath)` | 函数 | 162 | 没有这份文件、读不了、内容不是这个形状，一律当成「没有上次可用配置」。 |
| `WriteLastGoodOptions` | 接口 | 179 |  |
| `writeLastGoodConfig(options)` | 函数 | 188 | 先写临时文件再改名，别留半份；改名是原子的，读到一半的配置文件不会出现在数据目录里。 |
| `ScheduleLastGoodOptions` | 接口 | 207 |  |
| `scheduleLastGoodWrite(options)` | 函数 | 218 | normal 档握手成功后开始计时，稳定跑满 delayMs 才写「上次可用配置」。 last-good 与 safe 档一律不写：那两档装的东西本来就不完整，记下来会把残缺当基线。返回取消函数，基座关停时清掉计时器。 |
| `SelectStartPluginsOptions` | 接口 | 257 |  |
| `selectStartPlugins(options)` | 函数 | 264 |  |
| `summarizeStartModeReason(selection)` | 函数 | 325 | 把一次装载选择压成「原因一句话」：取第一条跳过原因，去掉句尾句号；没有原因时按档位兜底。 |
| `shouldCrashForTest(mode, env)` | 函数 | 342 | e2e 造崩开关。只在 FENG_E2E_HIDDEN=1 那次运行里认：正式运行时用户环境里万一残留同名变量，不能让真实应用装完插件就退出，所以必须有隐藏窗口标记双保险。 |
| `lastGoodConfigPath(dataDir)` | 函数 | 357 | 配置文件路径按数据目录算，壳与基座用的是同一个数据根。 |

### `src/startup-failure.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STARTUP_FAILURE_FILE_NAME` | 常量 | 9 | 握手之后出错的失败记录：放在启动阶段文件同目录（阶段文件那时已经删了，只能另写一份）。壳 apps/shell/src/daemon.ts 按同一个名字读它，两处同值，改一边就得改另一边。 |
| `buildStartupFailure(stage, error)` | 函数 | 12 | 失败详情：哪一步、什么错、出错的文件和行，形状照启动阶段文件里那份（StartupFailure）。 |
| `writeStartupFailure(filePath, stage, error)` | 函数 | 22 | 失败记录小、写入要原子：先写临时文件再改名，壳不会读到半份 JSON；写不成也不能把退出挡掉。 |
| `clearStartupFailure(filePath)` | 函数 | 33 | 删掉旧的失败记录：这一趟已经握手、或下一趟已经起来，就不该留旧原因骗壳。删不掉不挡启动。 |

### `src/startup-stage.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `parseErrorLocation(stack)` | 函数 | 5 | 先从堆栈里跳过 Node 内部与依赖，取第一处项目自己代码的文件和行。 |
| `writeStartupStage(filePath, stage, error)` | 函数 | 47 | 阶段文件小、写入要原子：先写临时文件再改名，壳不会读到半份 JSON。 |
| `clearStartupStage(filePath)` | 函数 | 66 |  |

### `src/static.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `resolveStaticPath(root, requestUrl)` | 函数 | 48 |  |
| `pipeFileStream(stream, response, contentType)` | 函数 | 91 | 把文件流接到响应上并吞掉流中途的错误（如文件被删、读取句柄失效）。头还没发出时回 500；头已发出只能销毁响应，不能再写状态码，否则报文畸形。两条路都不让 error 冒成未捕获异常，避免把基座进程带崩。 |
| `serveFile(request, response, filePath)` | 函数 | 110 |  |
| `serveStatic(request, response, root)` | 函数 | 144 |  |

### `src/stop-request.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `StopRequest` | 接口 | 4 | 关停请求入口：入口还没接上时先记一次，接上后补跑；接上后直接跑，重复请求只跑一次。 |
| `createStopRequest()` | 函数 | 11 |  |

### `src/store-fault.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `buildStoreFaultMessage(fault)` | 函数 | 12 |  |
| `reportStoreFault(fault, writeLog, parentPort)` | 函数 | 20 | 数据盘读写出错、库已停写时，经 parentPort 告诉壳：壳出横幅、让界面把写的按钮关掉，等用户点「重新连上」再重拉基座。先发消息后记日志：日志文件多半也在同一块盘上，可能写不进去。 |

### `src/task-mcp-pipe.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BaseTaskMcpPipe` | 接口 | 47 |  |
| `StartBaseTaskMcpPipeResult` | 类型 | 53 | 起管道的结果：开起来了，或者同一条管道已经有别的后台在用。 |
| `BaseTaskMcpPipeOptions` | 接口 | 57 |  |
| `currentBaseTaskMcpPipePath(dataRoot)` | 函数 | 80 | 管道名默认和外壳、命令行算的是同一个（主机 + 用户名 + 数据文件夹），给了 FENG_MCP_PIPE 就用它。带上数据文件夹：端到端测试的临时数据目录和用户自己的数据目录算出不同的管道名，两边的基座不会抢同一条管道（2026-12-02 查出来的）。 |
| `startTaskMcpPipe(options)` | 函数 | 101 | 基座自己开任务中心管道：后台单独跑（--standalone）时 MCP 连的是这条管道，命令经基座内部的插件事件通道转给任务中心插件，不经过窗口壳。 |

### `src/token.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createToken()` | 函数 | 3 |  |
| `tokensMatch(received, expected)` | 函数 | 11 | 令牌比较走常量时间：长度不同直接 false，长度相同再用 timingSafeEqual 比 Buffer，免得逐字节比到第一个不同的字节就返回，从耗时上漏出长度和前缀。 |

### `src/user-plugins.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `UserPluginEntry` | 接口 | 19 | 数据文件夹里的插件（风改自己）：用户或风放进「数据\设置\插件\<编号>\」的，写法和内置插件一样。第一次见到的先不装，用户在设置里点了「装上」才装；装上以后改了代码照样热重载。编号和内置插件撞了、清单写错、文件夹名和编号对不上的，列出来说清原因，不装。 |
| `scanUserPlugins(root, builtinIds)` | 函数 | 73 |  |
| `UserPluginFacts` | 接口 | 149 |  |
| `userPluginViews(entries, facts)` | 函数 | 165 |  |
| `wantedUserPluginIds(entries, approved, disabled)` | 函数 | 189 | 该装着的：清单能用、点过装上、不在停用清单里。 |
| `UserPluginChange` | 类型 | 200 |  |
| `classifyUserPluginPath(relativePath)` | 函数 | 208 | 盯数据文件夹里的插件：加了、删了文件夹或改了 package.json 要重扫；改了 server、client 下的文件和内置插件一样只重载那一个，或只换界面。插件写自己的日志不触发。 |
| `watchUserPlugins(root, onChange)` | 函数 | 220 |  |
| `UserPluginLoader` | 接口 | 252 |  |
| `UserPluginManagerDeps` | 接口 | 259 |  |
| `UserPluginManager` | 接口 | 279 |  |
| `createUserPluginManager(deps)` | 函数 | 293 |  |

### `src/version.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `APP_VERSION_ENV_KEY` | 常量 | 5 | 外壳起基座时用 electron.app.getVersion() 放进这个变量：发布版里基座在 asar 里，读文件不一定成，版本先问外壳。 |
| `DEV_VERSION` | 常量 | 8 | 一路都找不到版本时的开发占位：不挡启动，但窗口认不出旧后台。 |
| `packagedManifestPath(resourcesPath)` | 函数 | 28 | 发布版里根 package.json 的实际位置：electron-builder 按 build.files 里的 "package.json" 把它放在 asar 根，基座入口是 <resources>/app.asar/apps/base/dist/main.js，而基座进程的 process.resourcesPath 就是 <…>/resources。 |
| `VersionSources` | 接口 | 38 |  |
| `resolveBaseVersion(sources)` | 函数 | 46 | 版本按顺序取：外壳给的 → 发布版 asar 里的 → 仓库里的 → 开发占位。 |
| `BASE_VERSION` | 常量 | 63 |  |

### `src/ws.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BASE_EVENTS_PATH` | 常量 | 17 |  |
| `PluginSocketBridge` | 接口 | 19 |  |
| `attachWebSocket(server, token, bridge)` | 函数 | 24 |  |
| `broadcastPluginState(webSocketServer, plugins, requestId, error)` | 函数 | 77 |  |
| `broadcastSettingsChange(webSocketServer, view, requestId)` | 函数 | 94 |  |
| `broadcastPluginEvent(webSocketServer, event)` | 函数 | 105 |  |
| `closeWebSocketServer(webSocketServer)` | 函数 | 116 |  |
