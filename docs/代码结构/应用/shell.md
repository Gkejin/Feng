# shell

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`apps/shell`（包名 `@feng/shell`）

Electron 主进程：开窗口和托盘、拉起基座，把界面发来的命令按白名单转给插件

## 功能

出处：[docs/功能/shell.json](../../功能/shell.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 随手问全局快捷键：在系统任意处按下快捷键将风唤到前台并直接聚焦对话输入框，被占用时顶部提示；能单独关掉（关了不占这个键），设置里按键录入换键 | 全局快捷键（在设置页「通用」开关和录键） | 无 | 无 |
| 系统通知与免打扰设置：配置提醒时机、提示音、免打扰时段，试发一条提醒与一键补放开始菜单快捷方式 | 设置页「通知」一节 | `notify.spec.ts` | 无 |
| 防睡眠唤醒锁、关窗托盘常驻与后台异常重启自动重连 | 设置页「通用」一节、系统托盘 | `wake.spec.ts`、`wake-lock.spec.ts`、`smoke.spec.ts` | 无 |
| 托盘菜单：顶上两行写风在不在干活、几件任务在跑、几个对话在回话、有没有新回复和等你回话（鼠标停在图标上也能看到）；常用入口打开风、新对话、随手记（旁边写它的快捷键）、全部暂停或全部继续；「关闭窗口（后台继续干活）」和「彻底退出（后台一起停）」写清差别；左键点图标把窗口调到最前 | 系统托盘图标（左键、右键） | 无 | 无 |
| 开机自启开关：配置风随 Windows 开机自动启动 | 设置页「关于与更新」一节开机自启行 | 无 | 无 |
| 窗口安全：app:// 只给首页、静态资源和插件客户端，页面内跳转与新窗口被拦，没有 CSP 违规；基座和插件端口只听本机 | 主窗口（自动生效） | `security-app-protocol.spec.ts`、`security-navigation.spec.ts`、`loopback-listen.spec.ts` | 无 |
| 窗口打开即最大化，F11 进出全屏 | 启动风、键盘 F11 | 无 | M-最大化F11 |

## 计划开发

暂无。

## 文件

### `main.ts`

### `preload.ts`

### `quick-memo-preload.ts`

### `src/app-info.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `AppInfo` | 接口 | 1 |  |
| `getAppInfo()` | 函数 | 5 |  |

### `src/base-events.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HOST_CONNECTION_CHANNEL` | 常量 | 16 |  |
| `HOST_PLUGINS_CHANNEL` | 常量 | 17 |  |
| `HOST_PLUGIN_CONTROL_CHANNEL` | 常量 | 18 |  |
| `HOST_PLUGIN_ERROR_CHANNEL` | 常量 | 20 | S15：插件命令失败按 requestId 回包后，单独推给界面出顶部横幅。 |
| `PluginCommandErrorView` | 接口 | 22 |  |
| `HOST_PLUGIN_HMR_CHANNEL` | 常量 | 29 |  |
| `HOST_SETTINGS_CHANNEL` | 常量 | 30 |  |
| `PluginControlAction` | 类型 | 31 |  |
| `ShellCommand` | 类型 | 32 |  |
| `BASE_MESSAGE_MAX_BYTES` | 常量 | 43 | 基座收单条消息的上限（apps/base/src/request-guard.ts 的 MAX_WS_PAYLOAD_BYTES）：超了基座按协议断开整条连接，所有插件跟着掉线、在等的命令全部超时。壳这边发之前先量，超了当场报错不发。 |
| `tooLargeText(bytes)` | 函数 | 46 | 超了上限时给界面的话：说清多大、上限多少，连接没断。 |
| `toCommandError(error)` | 函数 | 51 |  |
| `BaseEventController` | 接口 | 76 |  |
| `connectBaseEvents(port, token, onChange, onPlugins, onEvent, onSettings, onCommandError)` | 函数 | 85 |  |

### `src/butler-secret-push.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ButlerSecretPushClientOptions` | 接口 | 9 |  |
| `ButlerSecretPushOutcome` | 类型 | 14 |  |
| `createButlerSecretPushClient(options)` | 函数 | 18 | 外壳把一次性明文推给基座；失败只回类别，不把明文丢进日志或错误对象。 |

### `src/butler-secrets.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SECRETS_DIR_NAME` | 常量 | 15 |  |
| `SECRETS_FILE_NAME` | 常量 | 16 |  |
| `resolveButlerSecretsPath(appDataDir)` | 函数 | 19 | 密文文件只放在外壳算好的目录下（数据文件夹的「设置」里，删了回不来，不放「缓存」）。 |
| `ButlerSecretRecord` | 接口 | 24 | 一条记录只存密文、时间、服务商类型和掩码；掩码最多露末尾 4 位。 |
| `ButlerSecretsFile` | 接口 | 31 |  |
| `ButlerSecretFs` | 接口 | 37 | 文件操作做成可注入，单测用内存文件系统验证原子写与失败清理。 |
| `ButlerSecretStore` | 接口 | 131 |  |
| `ButlerSecretStoreOptions` | 接口 | 138 |  |
| `createButlerSecretStore(options)` | 函数 | 143 |  |
| `ButlerSecretManager` | 接口 | 165 |  |
| `ButlerSecretManagerOptions` | 接口 | 172 |  |
| `createButlerSecretManager(options)` | 函数 | 179 | 三个 IPC 的实现都在这里；明文只走进加密器，状态只返回掩码与时间。 |

### `src/canvas-export.ts`

画布导出的宿主底座：外壳弹选文件夹、把图片按安全文件名写进去、写完打开那个文件夹。插件只给文件名和 base64；路径穿越、非法文件名、超量超大都在这一层挡掉。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAX_CANVAS_EXPORT_FILES` | 常量 | 16 | 一次最多写 200 张；单张解码后上限 100 MiB。 |
| `MAX_CANVAS_EXPORT_BYTES` | 常量 | 17 |  |
| `canvasExportFileNameError(name)` | 函数 | 49 | 文件名不合法时给原因，合法回 null。只认 文件名.png/.jpg/.jpeg/.webp。 |
| `CanvasExportDialogOpenResult` | 接口 | 66 |  |
| `CanvasExportDialog` | 接口 | 71 |  |
| `CanvasExportFs` | 接口 | 78 |  |
| `CanvasExportHostDeps` | 接口 | 84 |  |
| `CanvasExportHost` | 接口 | 90 |  |
| `createCanvasExportHost(deps)` | 函数 | 132 |  |

### `src/canvas-import.ts`

画布导入的宿主底座：外壳弹选图对话框、按数据文件夹算出素材目录、拷文件、读宽高。插件只给画布名；绝对路径、符号链接、大小和张数上限都由这里挡掉。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAX_CANVAS_IMPORT_FILES` | 常量 | 17 | 一次最多拷 20 张；单张上限 50 MiB。 |
| `MAX_CANVAS_IMPORT_BYTES` | 常量 | 18 |  |
| `canvasNameError(name)` | 函数 | 52 | 不合法时给原因（照 store.mjs 的 canvasNameValid 那套），合法回 null。 |
| `canvasNameValid(name)` | 函数 | 64 |  |
| `safeAssetName(name)` | 函数 | 69 | Windows 文件名不认的字符换成 -；只取路径最后一段，结尾的空格和点也去掉。 |
| `CanvasImportOpenResult` | 接口 | 80 |  |
| `CanvasImportDialog` | 接口 | 85 |  |
| `CanvasImportFs` | 接口 | 95 |  |
| `CanvasImportNativeImage` | 接口 | 106 |  |
| `CanvasImportHostDeps` | 接口 | 112 |  |
| `CanvasPutAssetFile` | 接口 | 122 | putAssets 放进画布的那一份：原文件名 + 相对路径 + 宽高（svg 往往读不到宽高就不给）。 |
| `CanvasPutAssetResult` | 接口 | 129 | putAssets 的返回：放进去的逐张列出，没放的带原因，和 canvas.import 的路数一致。 |
| `CanvasImportHost` | 接口 | 134 |  |
| `PICK_MEMORY_FILE` | 常量 | 148 | 选图窗起始目录记在画布根目录旁边这份文件里：picked 是上次选图的文件夹，placed 是上次放进画布那张图的文件夹。 |
| `PICK_DIALOG_TITLE` | 常量 | 151 | 选图窗标题：说清只收图片，网页和文档要先导出。 |
| `isCanvasImagePath(path)` | 函数 | 154 | 扩展名是不是画布认的图片。 |
| `pickStartDir(memory)` | 函数 | 168 | 选图窗起始目录：上次选过图的文件夹 → 最近一次放进画布那张图的文件夹 → 不给（系统默认）。 |
| `createCanvasImportHost(deps)` | 函数 | 221 |  |

### `src/daemon.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STARTUP_FAILURE_FILE_NAME` | 常量 | 33 | 基座握手之后出错的失败记录：与 apps/base/src/startup-failure.ts 的同一个名字同值。 |
| `DaemonState` | 接口 | 35 |  |
| `ForkBase` | 类型 | 41 |  |
| `SOURCE_CLIENT_ENV_KEY` | 常量 | 44 | 基座读这个环境变量决定要不要从插件源码目录回落；只由窗口壳按打包与否显式给。 |
| `BUNDLE_ROOT_ENV_KEY` | 常量 | 47 | 基座读这个环境变量决定装 build/bundle 里的打包产物；只由窗口壳按打包与否显式给。 |
| `APP_VERSION_ENV_KEY` | 常量 | 50 | 外壳把自己认的版本放进这个变量给基座：发布版里基座在 asar 里读不到根 package.json，靠它报真实版本。 |
| `COMPILE_CACHE_ENV_KEY` | 常量 | 53 | 基座和它拉起的插件后端读这两个环境变量，用发布包里预生成的 Node 编译缓存。 |
| `COMPILE_CACHE_PORTABLE_ENV_KEY` | 常量 | 54 |  |
| `bundleRootOf(shellDir, isPackaged)` | 函数 | 60 | 打包版产物在 asar 的 build/bundle：壳源码在 <asar>/apps/shell/dist，往上三级到 asar 根再拼。开发版返回空串，由 baseForkEnv 统一不写这个变量。 |
| `baseForkEnv(allowSourceClientFallback, inheritedEnv, bundleRoot)` | 函数 | 65 | 继承的环境原样带下去，但源码回落和打包产物这两项必须被壳覆盖，不能让外部变量在生产态打开。 |
| `runningBaseAddressFile(dataRoot)` | 函数 | 97 | 数据文件夹/运行/基座地址.json：基座单独跑起来后写下的地址，窗口照它先找已经在跑的后台。 |
| `RunningBaseAddress` | 接口 | 102 | 地址文件里那份记录；契约里的 BasePipeAddress 还没有程序目录，这里连它一起读。 |
| `readRunningBaseAddress(dataRoot)` | 函数 | 124 | 同步读地址文件：这一帧里就要定下是连旧后台还是起新的，读文件不能异步。文件不在、写了一半、字段不全都当没有。 |
| `normalizeProgramRoot(value)` | 函数 | 162 | 程序目录按基座写进地址文件的格式比：正斜杠、小写盘符。 |
| `RunningBaseMatch` | 类型 | 169 | 地址文件里那个基座：能直接连、是旧的要先停、或者根本没有。 |
| `RunningBaseExpectation` | 接口 | 175 | 这一趟的壳认的版本和程序目录；版本认不出来（单测里没有 Electron app）时就不比版本。 |
| `matchRunningBase(dataRoot, expected)` | 函数 | 184 | 地址文件里的基座 pid 还活着、版本和程序目录又都和这一趟的壳对得上，就直接连它，不再起新的；对不上就是旧后台，交给调用方请它退出。 |
| `RETIRE_RUNNING_BASE_TIMEOUT_MS` | 常量 | 209 |  |
| `RETIRE_RUNNING_BASE_POLL_MS` | 常量 | 210 |  |
| `DETACHED_BASE_START_TIMEOUT_MS` | 常量 | 213 | 脱离窗口起的基座限时写地址文件；窗口拿不到地址就没法连，报错交给守护重拉。 |
| `DETACHED_BASE_START_POLL_MS` | 常量 | 214 |  |
| `DETACHED_BASE_UPDATE_TIMEOUT_MS` | 常量 | 216 | 换版后第一次（带 --更新完成）起后台：和启动器等「启动成功」同一个口径，默认 300 秒。 |
| `LAUNCHER_HEALTH_SECONDS_ENV_KEY` | 常量 | 217 |  |
| `RUN_AS_NODE_ENV_KEY` | 常量 | 218 |  |
| `FENG_DATA_DIR_ENV_KEY` | 常量 | 219 |  |
| `updateStartAddressTimeoutMs(env)` | 函数 | 222 | 换版后第一次启动时等地址的时限：认启动器那个环境变量，没设或不合法就 300 秒。 |
| `WaitForDetachedBaseOptions` | 接口 | 238 | 等基座地址文件可用。不能只看文件在不在：旧进程留下的死地址也要跳过，不然窗口会连上一个已经没了的后台。 |
| `waitForDetachedBaseAddress(dataRoot, options)` | 函数 | 246 |  |
| `buildStandaloneBaseSpawnPlan(shellDir, dirs, options)` | 函数 | 284 | 窗口自己起后台改成脱离窗口的独立进程：process.execPath + ELECTRON_RUN_AS_NODE 跑基座入口。入口路径照旧沿用 buildBaseForkArgs 的算法，打包前后都对。 |
| `SpawnBase` | 类型 | 311 |  |
| `RetireRunningBaseOptions` | 接口 | 321 |  |
| `retireRunningBase(pid, options)` | 函数 | 373 | 请已经在跑的旧基座退出，等它真的退了。Windows 上 SIGTERM 等于强杀，所以先走 HTTP /shutdown 请基座自己卸插件、关内核、关库、删锁，再等 pid；失败或超时才发信号兜底。等不到也照样返回，由新基座照单实例锁自己判断，别把窗口卡死在这里。 |
| `BaseForkOptions` | 接口 | 432 |  |
| `buildBaseForkArgs(shellDir, dirs, options)` | 函数 | 443 |  |
| `createBaseStderrLog(logsDir, now)` | 函数 | 537 | 基座标准错误另存一份：数据/缓存/日志/基座-stderr-<日期>.log，单文件 20 MB 轮转 3 份。目录由外壳启动时探过并建好（main.ts 的 probeDataDirs），这里只写不建；写不进去就只丢这一份，不抛错。 |
| `forwardBaseStderr(child, write)` | 函数 | 573 | 基座的标准错误转到壳的标准错误：开发和测试时照常看得到；双击打开时壳的标准错误只是空写入，丢掉也不崩。 |
| `consumeHandshakeMessage(message, state)` | 函数 | 582 |  |
| `BaseHooks` | 接口 | 591 | 基座除握手之外报给壳的事，和随启动参数带下去的程序文件夹。 |
| `startBase(shellDir, dirs, forkBase, onHandshake, allowSourceClientFallback, startMode, hooks)` | 函数 | 597 |  |
| `RETRY_BASE_MS` | 常量 | 642 |  |
| `RETRY_MAX_MS` | 常量 | 643 |  |
| `MAX_RESTART_ATTEMPTS` | 常量 | 644 |  |
| `SHUTDOWN_TIMEOUT_MS` | 常量 | 645 |  |
| `STOP_WAIT_TIMEOUT_MS` | 常量 | 647 | 「含后台」退出时等基座真退的总预算；到点强杀，不让外壳挂在退出链上。 |
| `ADOPTED_BASE_PROBE_MS` | 常量 | 649 | 接管外部基座后按这个间隔探活：它没有子进程 exit 可挂，只能自己看 pid 还在不在。 |
| `stopChild(child, timeoutMs)` | 函数 | 655 | 先经 parentPort 请基座优雅关闭，等不到退出再强杀。 Windows 上 kill() 走 TerminateProcess，所以必须留这条软关停通路。 |
| `SupervisedDaemon` | 接口 | 679 |  |
| `BaseStartFailureReport` | 接口 | 691 | 一趟没连上的明细：只用来写日志，不参与退避和降档判断。 |
| `SupervisedDaemonOptions` | 接口 | 701 |  |
| `startSupervisedBase(shellDir, dirs, onHandshake, forkBase, onStatus, allowSourceClientFallback, options)` | 函数 | 742 |  |

### `src/data-blocker-page.ts`

数据目录写不进去时的挡板：三栏不出，窗口中间一块，照「首次启动」规格的字和三个按钮。这时基座没起，界面取不到，所以由壳自己给这一张页；色值、字号取 tokens.css 的浅色现值。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DataBlock` | 接口 | 6 | 数据目录写不进去时的挡板：三栏不出，窗口中间一块，照「首次启动」规格的字和三个按钮。这时基座没起，界面取不到，所以由壳自己给这一张页；色值、字号取 tokens.css 的浅色现值。 |
| `DATA_BLOCKER_PAGE_CSP` | 常量 | 14 | 和启动页同一条策略：没有任何外部资源，只放行内联样式和脚本。 |
| `dataBlockerPageHtml(block)` | 函数 | 26 |  |

### `src/data-dir.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `dataDirOverride(env)` | 函数 | 5 | 测试用的数据目录覆盖：非空时把窗口壳的 userData 指向临时目录，免得 e2e 在用户真实的 %APPDATA% 里留下缓存与设置库。 |
| `DATA_ROOT_ARG_PREFIX` | 常量 | 14 | 挡板上「换个数据目录」选好后带着这个参数重开应用：只管这一次运行，不落盘。 |
| `dataRootFromArgs(argv)` | 函数 | 16 |  |

### `src/data-root.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PACKAGED_DATA_ROOT_NAME` | 常量 | 6 | 打包后的数据文件夹名：在便携根目录下，和「程序」文件夹并排，跟着应用走。 |
| `DEV_DATA_ROOT_NAME` | 常量 | 8 | 开发时的数据文件夹名：放在仓库根目录下，跟着代码走。 |
| `SETTINGS_DIR_NAME` | 常量 | 15 | 数据文件夹分三块，分法只看「删了能不能再生成」：「我的」放用户自己的东西（规则、记忆、项目资料），程序不往里写；唯一的例外是 Gemini 连接器的回答——按规格默认存 我的/Gemini，它的口令和配对仍留在 设置/插件数据/gemini-bridge；「设置」放程序管着、删了就回不来的：设置和聊天记录的数据库、派活配置、风执行器的配置和会话、密钥、插件数据；「缓存」只放删了能再生成的：界面缓存、日志、崩溃转储、便携状态。 |
| `CACHE_DIR_NAME` | 常量 | 16 |  |
| `DATA_SUBDIR_NAMES` | 常量 | 19 | 两块下面的子目录名，全项目只在这里定一次。 |
| `DataRootOptions` | 接口 | 34 |  |
| `resolveDataRoot(options)` | 函数 | 47 | 数据文件夹只在这一处算：打包后主程序在「程序」文件夹里时，数据在上一级的 数据\，和「程序」并排；主程序不在「程序」里（直接解压出来的一层文件夹）时，数据在 exe 旁边；开发时放在仓库根目录下的 运行数据\。 |
| `DataDirs` | 接口 | 52 |  |
| `resolveDataDirs(folder)` | 函数 | 68 | 数据文件夹下面的各层子目录，名字只在上面这一处定。 |
| `resolveRuntimeDataDirs(env, platform, argv)` | 函数 | 89 | 本次运行实际用的数据目录：设置了 FENG_DATA_DIR（测试与 e2e）时，整个布局压进这一个临时目录，不碰真实的数据文件夹；挡板上换过数据目录时用带进来的那个；否则按打包与否算出数据文件夹，再分出各层子目录。 |

### `src/dispatch-config.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DISPATCH_CONFIG_DESCRIPTION` | 常量 | 30 | 配置文件「说明」字段的口径：谁写、怎么读、并发上限怎么写。 |
| `DEFAULT_DISPATCH_CONFIG_PATH` | 常量 | 33 |  |
| `DISPATCH_MEMBER_NAMES` | 常量 | 35 |  |
| `MEMBER_REGISTRY_NAMES` | 常量 | 36 |  |
| `MEMBER_REGISTRY_KEYS` | 常量 | 43 |  |
| `dispatchConfigPath(env, defaultPath)` | 函数 | 55 |  |
| `nextRestText(first, every, duration, now)` | 函数 | 89 | 下次休息的起止文案，算法与派活名额.cjs 的 restStatus/clockText 一致。 |
| `removedExecutionOf(root)` | 函数 | 153 | 派活配置里「移出辅助蜂群」的编号；推名册和读名额都按这里挡。 |
| `readRemovedExecutions(filePath)` | 函数 | 166 | 从派活配置里读「移出辅助蜂群」；文件不在或读坏了给空集，不让外壳因此起不来。 |
| `readDispatchConfig(filePath, now, health, runningCounts)` | 函数 | 195 | 读配置。文件不在或读坏了返回 error，members 为空，绝不填并发默认值。 |
| `readDispatchQuota(filePath)` | 函数 | 315 | 派活要的名额：每个成员的并发上限和休息时段、谁在岗。文件不在或读坏了给 null，派活照默认上限派，设置页照常写原因；移出辅助蜂群的成员不交，单个成员写坏的那一项按没写处理。 |
| `defaultDispatchConfigText()` | 函数 | 349 | 第一次打开时的派活配置：风和 Marvis 各最多 2 个会话、不设休息、都在岗；之后在设置的成员组里改。 |
| `DispatchWriteFs` | 接口 | 755 |  |
| `writeDispatchSnapshot(filePath, text, deps)` | 函数 | 780 | 临时文件写完后先 fsync 再改名；失败时只清自己刚建的 .tmp。 |
| `ensureDispatchConfig(filePath, deps)` | 函数 | 802 | 默认位置还没有派活配置就照默认建一份（先写临时文件再改名）；已经有的一个字不动。返回这次建没建。 |
| `cleanupDispatchTempFiles(dir)` | 函数 | 812 | 启动时只清本应用留下的派活配置临时文件，不碰别的 .tmp。 |
| `DispatchLockFs` | 接口 | 822 |  |
| `acquireDispatchLock(filePath, deps)` | 函数 | 841 | 跨进程写锁：拿不到就重试一次；仍被占用返回 null，绝不在锁外覆盖。 |
| `releaseDispatchLock(filePath, fd)` | 函数 | 859 |  |
| `patchDispatchMember(filePath, patch, now, health, runningCounts, readForCompare)` | 函数 | 895 | 写前重读比对；外部改过就在最新文本上重做，仍冲突则让人重试。 |

### `src/feng-home.ts`

打包后风执行器的家（FENG_HOME）在数据文件夹的「设置」下（位置由 data-root.ts 定）：程序文件夹里那份在只读的包里，会话记录写不进去、系统提示词改不了；配置和会话删了也回不来，不放「缓存」。开发时不设，风照旧用仓库里的 apps/风/。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `seedFengHome(home, defaultsDir)` | 函数 | 23 | 把随包默认补进风的家：缺哪份补哪份，已有的一律不动（用户改过的设置和系统提示词都留着）。只用逐层 readdirSync、statSync、readFileSync：默认在 app.asar 里，这几个 Electron 都认。返回补进去的相对路径。 |

### `src/first-run.ts`

第一次打开、换了电脑时，应用以自己的名义在管家群里说一句、叫体检跑一遍：这份数据一个群都没有时先建「管家」群（成员只有风）；同一台电脑再打开什么都不说。只经群插件和体检插件现有的命令做事，不碰它们的内部数据。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BUTLER_GROUP_NAME` | 常量 | 10 |  |
| `MAIN_GROUP_NAME` | 常量 | 12 | 群插件第一次打开自动建的那个群叫什么（plugins/groups/state.mjs 的 DEFAULT_GROUP_NAME）。 |
| `BUTLER_MEMBER` | 常量 | 13 |  |
| `APP_SPEAKER` | 常量 | 15 | 应用自己说的话：role 和 memberId 都写 app，界面左列名字写「风」。 |
| `APP_HEALTH_MESSAGE_PREFIX` | 常量 | 17 | 编号以这个开头的应用消息下面贴体检卡（界面取最近一次体检结果）。 |
| `welcomeText(kind)` | 函数 | 19 |  |
| `GroupsSnapshot` | 接口 | 24 |  |
| `readGroupsSnapshot(state)` | 函数 | 44 | 从 groups/state 事件的 state 里取这里要用的几样；格式不对给 null。 |
| `StateWaiter` | 接口 | 65 | 等下一份群状态：壳收到 groups/state 就交给 notify，first-run 拿 next 等。 |
| `createStateWaiter()` | 函数 | 70 |  |
| `FirstRunDeps` | 接口 | 96 |  |
| `FirstRunResult` | 接口 | 106 |  |
| `runFirstOpen(kind, welcomed, deps)` | 函数 | 161 | 这次打开该说什么就说什么： - 还没欢迎过、群插件已经自动建好「主对话」：欢迎和体检发进「主对话」； - 还没欢迎过且一个群都没有：建管家群，说「第一次打开」，跑体检； - 还没欢迎过但只有用户自己的群（老数据）：不建群不说话，只记作欢迎过； - 换了电脑：在管家群说「换了一台电脑」，跑体检； - 同一台电脑：什么都不做。是不是第一次打开只看落盘的欢迎标记（便携状态.json 的 welcomed），不看有没有群：群插件在名单第一次到达时就建好了「主对话」，那时候库里已经有群了。拿不到群状态（群插件没装好）就什么都不做，下次打开再试。 |

### `src/foreground-window.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ForegroundSource` | 接口 | 12 | 来源提示：窗口标题和程序名，两样都只做展示和本地记录。 |
| `ForegroundRunner` | 类型 | 18 | 起一次隐藏进程、拿回标准输出；和 child_process.execFile 的回调写法对齐。 |
| `ForegroundProbeOptions` | 接口 | 24 |  |
| `FOREGROUND_PROBE_TIMEOUT_MS` | 常量 | 36 | 读前台窗口最多等这么久：PowerShell 首次编译那几行 user32 声明要一两秒，再久就算了。 |
| `SOURCE_TITLE_MAX` | 常量 | 38 | 标题和程序名各自最多留这么多字，太长的截断，免得一条来源比正文还长。 |
| `SOURCE_APP_MAX` | 常量 | 39 |  |
| `foregroundScript(skipHandles)` | 函数 | 52 | 读前台窗口的那段 PowerShell。只调 user32 的只读函数：取前台窗口、往下数窗口、读标题、读所属进程。 skip 里是风自己几扇窗的句柄：前台是它们就接着往下找。 |
| `encodePowerShell(script)` | 函数 | 91 | PowerShell 的 -EncodedCommand 要 UTF-16LE 再 base64：脚本里的引号、换行都不用再转义。 |
| `parseForegroundOutput(output, ownProcessNames)` | 函数 | 101 | 把 PowerShell 的输出读成来源；不是那份 JSON、或读到的是风自己，都给 null。 |
| `probeForegroundWindow(skipHandles, options)` | 函数 | 146 | 读一次前台窗口。skipHandles 是风自己几扇窗的句柄（十进制）。永不抛错：读不到就是 null。 |
| `handleToDecimal(buffer)` | 函数 | 173 | BrowserWindow.getNativeWindowHandle() 给的是一段按本机字节序存的句柄，读成十进制字符串。 |

### `src/gemini-extension.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `stableExtensionDir(pluginDataDir)` | 函数 | 15 | Chrome 加载的 Gemini 扩展放在哪儿：风的数据文件夹里（设置/插件数据/gemini-bridge/扩展），便携版的数据跟着风走，扩展不落到 C 盘用户目录；不在「程序」里。换版只替换「程序」，这里的扩展代码按新版刷新，配对文件（src/bootstrap.js）原样留着，扩展不用重装、也不会指回旧版写的端口。 |
| `syncExtension(sourceDir, targetDir)` | 函数 | 26 | 把「程序」里那份扩展代码同步到稳定目录：只覆盖内容变了的同名文件，不删稳定目录里多出来的东西。返回刷新了几个文件。 |
| `extensionSourceDir(isPackaged, appPath)` | 函数 | 60 | 「程序」里扩展代码的源目录：打包后跟着 .unpacked 那份，开发时就是仓库那份。 |
| `bridgePortFromEnv(env)` | 函数 | 65 | 端口和插件后端同一口径：FENG_GEMINI_PORT 合法就用，没给或不对就 18765。 |
| `prepareExtensionDir(sourceDir, pluginDataDir, env)` | 函数 | 78 | 启动/换版时把「程序」里的扩展代码备到稳定目录，并在缺配对文件时按口令补一份：源目录不在只记日志、不拦启动；口令在而 bootstrap 不在时按连接器同格式补写，连接器起来后照旧覆盖它。返回稳定目录。 |

### `src/global-shortcut.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FOCUS_COMPOSER_CHANNEL` | 常量 | 8 |  |
| `SHORTCUT_STATUS_CHANNEL` | 常量 | 9 |  |
| `SHORTCUT_STATUS_GET_CHANNEL` | 常量 | 11 | 界面晚加载时主动来取：注册可能早于建窗，那时界面还没挂监听，推送会丢。 |
| `SHORTCUT_RECORDING_CHANNEL` | 常量 | 13 | 设置页开始（true）、结束（false）录新键：外壳据此先放掉、再占回全局键。 |
| `ShortcutStatus` | 接口 | 15 |  |
| `RECORDING_PAUSE_LIMIT_MS` | 常量 | 34 | 录键最多暂停这么久：界面卡死、没发「录完」时到点自己把键占回来。 |
| `lastShortcutStatus()` | 函数 | 42 |  |
| `ShortcutWindow` | 接口 | 47 | 本模块用到的窗口能力；BrowserWindow 天然满足。 |
| `ShortcutWindowHost` | 接口 | 57 | 主进程交给快捷键的窗口能力：取当前窗，没有就现建并等页面加载完。 |
| `installGlobalShortcut(host, accelerator)` | 函数 | 155 | 启动时按设置里的键注册快捷键；返回是否注册成功。开关关着时只记键位，算成功。 |
| `updateQuickAskShortcut(accelerator)` | 函数 | 179 | 设置里改了快捷键：先注销旧键再注册新键；新键被占就退回旧键并推 ok:false。 |
| `setQuickAskShortcutEnabled(on)` | 函数 | 223 | 设置里随手问快捷键的开关：关掉放掉键，打开按记下的键位重新占。返回键在不在（关着算成功）。 |
| `activeQuickAskAccelerator()` | 函数 | 231 | 当前要显示在菜单、提示里的随手问键位；开关关着、没设键是空字符串。 |
| `QUICK_MEMO_SHORTCUT_STATUS_CHANNEL` | 常量 | 239 |  |
| `QUICK_MEMO_SHORTCUT_STATUS_GET_CHANNEL` | 常量 | 240 |  |
| `QuickMemoShortcutHost` | 接口 | 243 | 随手记快捷键要的外壳能力：按下时呼出速记框，状态推给主窗。 |
| `lastQuickMemoShortcutStatus()` | 函数 | 259 |  |
| `installQuickMemoShortcut(host, accelerator)` | 函数 | 302 | 按设置注册随手记快捷键；空字符串表示不要这个键，算成功。返回是否占上。 |
| `updateQuickMemoShortcut(accelerator)` | 函数 | 311 | 设置里改了随手记快捷键：先放掉旧键再占新键；新键被占就退回旧键，状态按新键失败记。 |
| `setQuickMemoShortcutActive(on)` | 函数 | 355 | 随手记插件装上或关掉：关掉时放掉全局键，装回来按设置里的键位重新占。外壳收到插件装载、卸载事件时调；没变就什么都不做。 |
| `setQuickMemoShortcutEnabled(on)` | 函数 | 366 | 设置里随手记快捷键的开关：关掉放掉键，打开按记下的键位重新占。 |
| `activeQuickMemoAccelerator()` | 函数 | 373 | 托盘「随手记」旁边显示的键位：插件关着、开关关着、没设键都是空字符串，菜单就不写键。 |
| `setShortcutRecording(on, limitMs)` | 函数 | 392 | 设置页开始、结束录新键。开始时两个全局键都先放掉：系统级快捷键会把按键截走，不放掉的话按下现在这组键界面收不到，还会弹出随手记小窗。录完（或到点）按记下的键位全占回来。 |
| `resetShortcutStateForTest()` | 函数 | 409 | 单测用：把模块里记着的开关、键位、录键状态都放回初始值。 |

### `src/host-bridge.ts`

本体替插件代办的那一头：基座已经按清单核过能力，这里只管办和回话。弹窗、写文件、在资源管理器里选中都由外壳注入，单测用假的。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HostBridgeDeps` | 接口 | 35 | 本体替插件代办的那一头：基座已经按清单核过能力，这里只管办和回话。弹窗、写文件、在资源管理器里选中都由外壳注入，单测用假的。 |
| `safeFileName(name, fallback, maxChars)` | 函数 | 158 | 文件名里 Windows 不认的字符换成空格，太长截短；什么都不剩就用备用名。 |
| `handleHostRequest(request, deps)` | 函数 | 447 | 办一件代办并把结果回给发请求的插件；办不成也回，插件那边不会一直等。 |

### `src/host-status.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HOST_STATUS_CHANNEL` | 常量 | 4 |  |
| `DAEMON_STATUS_CHANNEL` | 常量 | 5 |  |
| `HostStatusExtras` | 接口 | 7 |  |
| `buildHostStatus(state, connected, extras)` | 函数 | 14 |  |

### `src/image-analyze.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ImageColor` | 类型 | 3 |  |
| `ImageStyle` | 类型 | 15 |  |
| `ImageAnalysis` | 接口 | 17 |  |
| `analyzeImage(buffer, nativeImage)` | 函数 | 91 | 读原图尺寸，留一份缩略图（PNG data URL），再按缩略图像素的平均 HSV 与饱和度/明度归类。 |

### `src/knowledge-file-validator.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `KnowledgeFileCheckDependencies` | 接口 | 9 |  |
| `KnowledgeFileSource` | 接口 | 14 |  |
| `createKnowledgeFileValidator(source, dependencies)` | 函数 | 27 | 「知识库」来源的受控文件校验：只放行搜索登记过、确实在资料文件夹或统一索引文档目录里、且不是符号链接的文件；其余一律拒绝并说明原因。 |

### `src/knowledge-ipc-forward.ts`

界面三条资料库通道经基座转给 knowledge 插件：发出去带 requestId，回执按 requestId（插件没回显时按 op）从 states['knowledge/state'] 认领， result 原样交回界面，返回形状不动。旧的外壳纯函数路径留到第 7 轮删。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `KNOWLEDGE_FORWARD_TIMEOUT_MS` | 常量 | 17 | 插件里整次搜索的模型预算有 60 秒（KNOWLEDGE_SEARCH_BUDGET_MS）：外壳要等得比它长，否则模型一慢外壳先到点，插件随后送来的字面结果兜底收不到，还错报成插件没开。 |
| `KNOWLEDGE_ASK_TIMEOUT_MS` | 常量 | 19 | 直接回答等主力模型答完，比别的通道长：慢模型答长一点不再报「没等到」，后台还在算。 |
| `KnowledgeIpcOp` | 类型 | 23 |  |
| `KnowledgeSend` | 类型 | 25 |  |
| `forwardKnowledgeIpcCommand(op, payload, send)` | 函数 | 97 | 发一条资料库命令给插件，把插件的 result 原样带回去；插件没开给人话。 |
| `KnowledgeForward` | 接口 | 134 |  |
| `createKnowledgeForward(send, timeoutMs, askTimeoutMs)` | 函数 | 146 | 基座的命令回包里只有插件列表，插件那条 knowledge/state 是随后才到的另一条事件，而且 recentStates 只留同类型最后一条：图谱状态会把推荐状态挤掉，按 op 认就会认错。因此命令里带 requestId、插件原样回显，这里按它认领，等真正的那条回执。 |

### `src/knowledge-mcp-forward.ts`

任务中心 MCP 的资料库命令由外壳经基座转给 knowledge 插件：发出去带 requestId，回执按 requestId 认领；插件没开就报人话。旧的外壳纯函数路径（knowledge-mcp.ts）先留着，第 7 轮删。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `handleKnowledgeMcpViaPlugin(command, send)` | 函数 | 43 |  |

### `src/login-item.ts`

开机启动：登录 Windows 后自动打开风，安静地待在托盘里，不弹主窗口。启动项指向便携根目录的启动器，换版本以后照样能起来；开发版和测试数据目录下不提供，免得往注册表写一条指向 electron.exe 的项。这里只拼参数和读写结果，真正调 Electron 的 setLoginItemSettings 由外壳注入，单测一律用假的。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LOGIN_START_ARG` | 常量 | 8 | 开机拉起时带上这个参数：主窗口不显示，只进托盘。 |
| `LOGIN_BACKGROUND_ARG` | 常量 | 14 | 自启登记里再带一个后台标记：这次启动只把后台连上或拉起来，不建窗口；用户点托盘图标或再打开一次风，才现建窗口。 |
| `LoginItemTarget` | 接口 | 16 |  |
| `LoginItemApi` | 接口 | 21 |  |
| `LoginItemState` | 类型 | 26 |  |
| `LoginItemEnvironment` | 接口 | 30 |  |
| `loginItemTarget(env)` | 函数 | 40 | 能不能设开机启动、设的话指向哪；不能设时给一句人话原因。 |
| `readLoginItem(api, target)` | 函数 | 53 |  |
| `writeLoginItem(api, target, openAtLogin)` | 函数 | 63 | 写完再读一遍，界面显示的是系统里真实的状态，不是想当然的那个。 |
| `LOGIN_ITEM_DEFAULTED_KEY` | 常量 | 74 | 设置里记下「开机启动已按默认设过」的键；值为 true 就再也不自动改开机启动。 |
| `LoginItemDefaultDecision` | 接口 | 76 |  |
| `decideLoginItemDefault(target, alreadyDefaulted, api)` | 函数 | 88 | 发布版第一次运行决定要不要默认打开开机启动：纯判断，不写系统也不写设置。标记已经有了就什么都不做；target 不可用就不写也不记标记；系统里已经开着（用户手动开过）只补记标记，不重复写。 |
| `startedAtLogin(argv)` | 函数 | 105 | 这次是不是开机自动拉起的：是的话主窗口先不显示。 |
| `startedInBackground(argv)` | 函数 | 110 | 这次是不是「只起后台」的那次启动：自启登记带的就是它。 |
| `isLoginStartArg(arg)` | 函数 | 115 | 这两个参数只属于开机自启：用户点出来的重开（换档、再试一次）不带过去。 |
| `relaunchArgs(argv)` | 函数 | 123 | 用户点出来的重开（换数据目录再试一次）要带给新进程的参数：自启那两个参数去掉，其余原样、顺序不变。 --数据目录= 这类参数必须留着，否则新进程会跳回默认目录。 |
| `createsWindowOnStartup(argv)` | 函数 | 131 | 这次启动要不要建窗口：带后台标记就只把后台连上或拉起来，窗口等用户要的时候再建。不带标记（手动打开、开始菜单、固定到任务栏）照旧建窗口。 |

### `src/login-launcher.ts`

「去登录」：开一个终端窗口跑那一家官方程序自己的登录命令，账号和登录文件应用一概不碰。窗口关掉后回调一次，调用方据此叫体检重查。命令只收有官方出处的，查不到出处的成员不给这个按钮。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LoginCommand` | 接口 | 8 | 「去登录」：开一个终端窗口跑那一家官方程序自己的登录命令，账号和登录文件应用一概不碰。窗口关掉后回调一次，调用方据此叫体检重查。命令只收有官方出处的，查不到出处的成员不给这个按钮。 |
| `LOGIN_COMMANDS` | 常量 | 19 | 成员编号对应的官方登录命令： Claude Code 用 `claude auth login`（订阅账号）；Codex 用 `codex login`（ChatGPT 登录）。 |
| `ChildLike` | 接口 | 24 |  |
| `LoginLaunchDeps` | 接口 | 28 |  |
| `buildLoginArgs(comspec, login)` | 函数 | 47 | 拼给 cmd.exe 的参数：外层 cmd 不显示窗口，只负责 `start /wait` 开一个新终端窗口，新窗口 `/k` 跑完登录命令后留着给用户看结果，用户关掉它时外层 cmd 才退出。 |
| `launchLogin(memberId, deps, onClosed)` | 函数 | 51 |  |

### `src/member-health.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createHealthCheckRunner(run, onStart)` | 函数 | 53 | 同一时刻只跑一次体检；首启流程与启动补跑共用同一份在跑 Promise。 |
| `shouldClearHealthOnUnload(reason)` | 函数 | 70 | 体检插件一卸载，旧结论就不再可信；热重载、崩溃退出、基座关闭都要清。 |
| `parseMemberHealthReport(value)` | 函数 | 76 | 体检报告只从已校验的插件事件进内存缓存；坏字段不替成员猜结论。 |

### `src/memory-template.ts`

每个用户一份自己的 Ai-Memory。「我的」里本来就有东西，第一次打开直接接上；不存在或是空的，先问用户：选一个自己已有的记忆文件夹，或用这份空白模板在「我的」生成一份。模板里只有骨架和说明，不含任何人的私人内容；生成以后程序不再往「我的」里写。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMORY_HOME_DIR_NAME` | 常量 | 17 | 每个用户一份自己的 Ai-Memory。「我的」里本来就有东西，第一次打开直接接上；不存在或是空的，先问用户：选一个自己已有的记忆文件夹，或用这份空白模板在「我的」生成一份。模板里只有骨架和说明，不含任何人的私人内容；生成以后程序不再往「我的」里写。 |
| `MEMORY_TEMPLATE_FILES` | 常量 | 104 | 模板里的全部文件：相对「我的」的路径 → 内容。 |
| `MemoryTemplateDeps` | 接口 | 113 |  |
| `MemoryTemplateResult` | 类型 | 122 |  |
| `ensureMemoryHome(dir, deps)` | 函数 | 138 | 「我的」里已经有东西就一个字都不动；不存在或是空的才生成，再试着建历史记录。 |
| `MemoryHomeProbe` | 类型 | 166 | 「我的」现在的样子：existing 里面有用户自己的东西，empty 不存在或是空的。 |
| `probeMemoryHome(dir, readdir)` | 函数 | 168 |  |
| `memoryHomeNeedsChoice(probe, rulesPath)` | 函数 | 180 | 第一次打开要不要问用户怎么接上记忆：「我的」是空的，规则路径也还没设过。用户选过（接了别处的文件夹，或建了空白的）以后这两样总有一样不空，就不再问。 |
| `memoryFolderProblem(entries)` | 函数 | 188 | 选来当记忆的文件夹里至少要有一份 .md（核心记忆在「记忆/通用记忆.md」或最外层的 通用记忆.md）；一份都没有多半是选错了。null 是能用。 |
| `memoryHomeSettings(values, dir, kind, hasCoreMemory)` | 函数 | 203 | 记忆文件夹接进设置：记忆规则和知识目录指过去，记忆页、知识问答、派活读的都是这一份。只填还空着的项，用户自己设过的不动。本来就有内容、又有核心记忆（记忆/通用记忆.md 或最外层的通用记忆.md，比如从 GitHub 下风、带着自己记忆的新用户）的再打开「新对话带上规则」，派活时成员读到的就是这里的规则；空白模板只有骨架，没有核心记忆的文件夹也说不准是不是规则，都不替用户打开，记忆页里随时能勾。 |
| `memoryHomeSwitchSettings(values, autoCreated, dir)` | 函数 | 223 | 「换用已有文件夹」：这两项正指着自动建的那份（autoCreated，自动建时记下的目录）时改成新选的目录。只认值完全等于那份目录的项：用户手动改过的不覆盖。 |
| `hasCoreMemoryFile(entries)` | 函数 | 240 | 记忆文件夹里有没有核心记忆（按名字比，不分大小写）：先认新位置「记忆/通用记忆.md」，再认最外层的通用记忆.md。entries 是记忆文件夹最外层的名字，只到这一层看不到「记忆」里面，所以看见「记忆」这一格就当有——新模板一定把核心记忆放在里面，挪过位置的老用户的也在里面。 |

### `src/model-secret.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ModelServiceKeyStatus` | 接口 | 32 | 一条服务的密钥状态：只有状态与掩码，永远没有明文。 |
| `ModelServicesTestResult` | 类型 | 38 | 测连通的结果：成功给模型名列表；失败给人话原因，不回显服务商原文。 |
| `ModelSecretDeps` | 接口 | 43 | 设密钥要用的外部能力，全部可注入：单测用假的，不碰真密钥文件。 |
| `testModelService(service, fetchImpl)` | 函数 | 66 | 带明文测连通：只 GET 一次模型列表，从不发提示词、不花额度；失败给人话，不回显服务商原文。 |
| `handleModelSecretCommand(payload, deps)` | 函数 | 100 | 设密钥：明文只进外壳密钥库，回给界面的只有状态与掩码。 |
| `FengModelLaunchSyncDeps` | 接口 | 125 | 把启动配置推给基座要用的外部能力，全部可注入。 |
| `FengModelLaunchSyncOutcome` | 类型 | 135 | set：推上去了；cleared：没选或密钥用不了，已清掉，风走默认；failed：基座没收下。 |
| `syncFengModelLaunch(deps)` | 函数 | 184 | 把风的模型启动配置推给基座（只放内存），风这个成员、当管家两位各推一份；算不出来就清掉，走默认。回风这个成员那一位的结果，管家那一位没推上也算 failed。失败只回类别，密钥不进返回值、日志和错误。 |

### `src/model-services-ipc-forward.ts`

界面「模型服务」通道经基座转给 model-services 插件。基座的命令回包里只有插件列表，插件那条 model-services/state 是随后到的另一条事件，所以命令里带 requestId、插件原样回显，这里按它认领回执、把 result 交给界面：界面要的新服务编号、密钥状态都在这一条 result 里，回包里没有。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ModelServicesSend` | 类型 | 16 |  |
| `ModelServicesForward` | 接口 | 24 |  |
| `createModelServicesForward(send, timeoutMs)` | 函数 | 35 |  |

### `src/navigation.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `isAllowedAppUrl(raw)` | 函数 | 9 |  |
| `isAllowedFrameUrl(raw)` | 函数 | 18 |  |
| `openExternalIfAllowed(raw)` | 函数 | 34 |  |
| `NavigationGuardOptions` | 接口 | 47 |  |
| `handOffToSystemBrowser(raw)` | 函数 | 57 | 预览里点到别的网站不在窗格里跳，http/https 交系统浏览器，别的协议只拦。 |
| `installNavigationGuards(options)` | 函数 | 70 |  |

### `src/notify.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NotifyMode` | 类型 | 3 |  |
| `NotifySettings` | 接口 | 5 |  |
| `NotifyContext` | 接口 | 12 |  |
| `NotifyRequest` | 接口 | 18 |  |
| `NotificationOptions` | 接口 | 25 |  |
| `NotificationLike` | 接口 | 31 |  |
| `NotificationFactory` | 类型 | 35 |  |
| `parseQuietHours(value)` | 函数 | 39 |  |
| `isWithinQuietHours(now, quietHours)` | 函数 | 59 |  |
| `settingsFromValues(values)` | 函数 | 70 |  |
| `settingsFromView(view)` | 函数 | 84 |  |
| `shouldNotify(settings, context)` | 函数 | 88 |  |
| `Notifier` | 接口 | 101 |  |
| `createNotifier(factory, initial, now)` | 函数 | 110 | 壳侧通知出口：判定与构造参数都在这里，测试可注入假 Notification，不真弹系统通知。 |

### `src/plain-fs.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `plainFs` | 常量 | 10 |  |

### `src/plugin-command-whitelist.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DISPATCH_RULES_COMMAND_OPS` | 常量 | 7 |  |
| `DispatchRulesCommandOp` | 类型 | 14 |  |
| `isDispatchRulesCommandOp(value)` | 函数 | 16 |  |
| `MEMBER_FENG_COMMAND_OPS` | 常量 | 21 | 风成员插件：读系统提示词、改其中一段、恢复默认、回到上一版；列出 MCP 服务器、开关其中一台。 |
| `isMemberFengCommandOp(value)` | 函数 | 30 |  |
| `MEMBER_MARVIS_COMMAND_OPS` | 常量 | 35 | Marvis 成员插件：只有「用风打开 Marvis」一个动作。 |
| `isMemberMarvisCommandOp(value)` | 函数 | 37 |  |
| `HEALTH_COMMAND_OPS` | 常量 | 44 | 体检插件：runHealthCheck 重查，latest 取壳里存的最近一份。 |
| `HealthCommandOp` | 类型 | 46 |  |
| `isHealthCommandOp(value)` | 函数 | 48 |  |
| `TASK_BOARD_COMMAND_OPS` | 常量 | 56 | 任务清单：界面要快照、任务中心动作（center，具体能做哪些见 TASK_CENTER_USER_ACTIONS）、交接导出和交付文件。排活、定夺、改任务由别的插件和调度发，不从界面直接发（只允许指定调度改任务）。 |
| `TASK_CENTER_USER_ACTIONS` | 常量 | 65 | 任务中心里界面能发的动作：发新任务、取消、放回排队、重新打开、翻看已结束，停住的件接着派、按编号查已结束的件（「自动派给成员」开关已去掉，pause、resume 不再放行），外加看门狗预警时本人处置（继续等、停掉这条命令、停掉会话），以及「工作统计与导出」那三个按钮要的三份报告全文（report 只读，按 kind 现算，不写库）。主进程只转这几个，并且不带身份，身份由后端按 role user 卡。 |
| `TASK_CENTER_REPORT_KINDS` | 常量 | 79 | 工作统计与导出那三个按钮：只读导出三份报告，kind 只认这三种。 |
| `TaskCenterReportKind` | 类型 | 81 |  |
| `TaskCenterUserAction` | 类型 | 94 |  |
| `isTaskCenterUserAction(value)` | 函数 | 96 |  |
| `taskCenterUserInput(action, input)` | 函数 | 101 | 按动作只挑白名单字段，别的字段（memberId、actor、role 这类）一律丢掉。 |
| `TaskBoardCommandOp` | 类型 | 177 |  |
| `isTaskBoardCommandOp(value)` | 函数 | 179 |  |
| `BUTLER_COMMAND_OPS` | 常量 | 184 | 管家插件的三个指令；带密钥的问话仍走 HOST_BUTLER_ASK_CHANNEL，不经过本白名单。 |
| `ButlerCommandOp` | 类型 | 186 |  |
| `isButlerCommandOp(value)` | 函数 | 188 |  |
| `GEMINI_BRIDGE_COMMAND_OPS` | 常量 | 193 | Gemini 桥接：界面问连接状态、改「用完删掉会话」开关；问话与回执只给任务中心 MCP，不对界面开放。 |
| `GeminiBridgeCommandOp` | 类型 | 195 |  |
| `isGeminiBridgeCommandOp(value)` | 函数 | 197 |  |
| `MODEL_SERVICES_COMMAND_OPS` | 常量 | 206 | 模型服务命令白名单：setKey 因带密钥明文只在外壳办，其余七条经基座转给插件。八条都登记在这里，让主进程先按旧口径挡掉不认识的 op，再决定本地办还是转交。 fengLaunch 是重连后外壳叫插件重算风模型启动配置的命令。 |
| `ModelServicesCommandOp` | 类型 | 217 |  |
| `isModelServicesCommandOp(value)` | 函数 | 219 |  |

### `src/plugin-control-input.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_CONTROL_ACTIONS` | 常量 | 2 | preload 沙箱不能引本地模块，这份纯校验与 preload.ts 里的内联副本保持一致。 |
| `PluginControlAction` | 类型 | 4 |  |
| `PLUGIN_ID_PATTERN` | 常量 | 6 |  |
| `MAX_PLUGIN_ID_LENGTH` | 常量 | 7 |  |
| `isValidPluginControlAction(value)` | 函数 | 9 |  |
| `isValidPluginId(value)` | 函数 | 13 |  |

### `src/plugin-scheme.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_SCHEME` | 常量 | 3 |  |
| `pluginOrigin(pluginId)` | 函数 | 6 |  |
| `isPluginOrigin(origin, pluginId)` | 函数 | 10 |  |
| `pluginSchemePrivileges()` | 函数 | 19 |  |
| `parsePluginResourcePath(url, expectedPluginId)` | 函数 | 29 | 把 plugin://<id>/client/... 映射成基座的白名单路径；越界一律拒绝。 |

### `src/portable-layout.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PORTABLE_LAYOUT` | 常量 | 8 | 便携版的摆法：根目录一个几十 KB 的启动器「风.exe」，「程序」文件夹放真正的程序，「数据」放用户的东西；换版本时短暂多出「程序.新」「程序.旧」。启动器（apps/启动器/启动器.cs）、打包脚本（scripts/build-release.mjs）和这里认的是同一套名字，单测逐个对。 |
| `portableRootOf(programRoot)` | 函数 | 40 | 程序文件夹叫「程序」时，上一级就是便携根目录；平铺的旧结构和开发时给 null。 |

### `src/portable-update.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RELEASE_REPOSITORY` | 常量 | 42 | 风在 GitHub 上的仓库：更新来源留空时，从它的最新发布取新版。 |
| `PINNED_FILE` | 常量 | 46 | 退回旧版时写进新拼的「程序」：这一份以前的新版不再自动装，用户点「更新到」照样能装。 |
| `BASE_SHUTDOWN_TIMEOUT_MS` | 常量 | 63 | 交给启动器前请后台收手：等它退出最多这么久，超了照样换版。 |
| `UpdateSource` | 类型 | 74 |  |
| `resolveUpdateSource(raw)` | 函数 | 84 | 设置里的「更新来源」：留空走 GitHub；https:// 开头是清单地址（以 / 结尾当文件夹）；盘符开头是本机文件夹。 |
| `BaseShutdownOptions` | 接口 | 135 | 请后台关停后怎么等它退：默认发 SIGTERM、看 pid 还在不在、每 200 毫秒看一次。 |
| `StartupUpdateSettingsGate` | 接口 | 156 | 命令行更新等设置的那一扇门：等到了就查新版，没等到只报「设置还没到」，由外壳决定挂起或按失败收场。这样第二实例只负责转交，不会在查不到设置时让主实例 process.exit(1)。 |
| `checkWithSettingsGate(gate, manual)` | 函数 | 163 | 查新版前先看设置到没到；没到就只回一句等待，绝不进会按失败退出主实例的流程。 |
| `PortableUpdateDeps` | 接口 | 170 |  |
| `PortableUpdateService` | 接口 | 197 |  |
| `createPortableUpdateService(deps)` | 函数 | 294 |  |
| `refreshLauncher(portableRoot, programRoot)` | 函数 | 1034 | 「程序」里带的启动器和根目录那份不一样，就换上：先写到旁边，再改名顶替；旧的还开着删不掉，下次再删。换了返回 true。 |

### `src/portable.ts`

免安装文件夹版在壳里的那一半：程序文件夹现算、数据目录先探能不能写、记下这份数据上次在哪台电脑、哪个盘打开过，判断这次算第一次打开、换了电脑还是同一台电脑。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `resolveProgramRoot(options)` | 函数 | 11 | 程序文件夹：打包后是 exe 所在文件夹，开发时是仓库根目录。现算，不落盘。 |
| `ProbeFs` | 接口 | 19 |  |
| `ProbeResult` | 类型 | 26 |  |
| `describeWriteError(error)` | 函数 | 30 | 系统错误码翻成一句人话；认不得的原样带上错误信息。 |
| `probeDataDirs(root, dirs, fs, pid)` | 函数 | 58 | 先把各层目录建好，再在数据根目录里真写一个小文件、读回来、删掉：只读盘、没权限、盘满、盘没插好都在这一步暴露，不等到基座开库时才炸。 |
| `PORTABLE_RECORD_FILE` | 常量 | 86 | 记在数据根目录里的打开记录，跟着数据走。 |
| `PortableRecord` | 接口 | 88 |  |
| `OpenFacts` | 接口 | 100 |  |
| `parsePortableRecord(text)` | 函数 | 113 | 读打开记录：没有或坏了都给 null，当作这份数据第一次打开。 |
| `assessOpen(previous, current)` | 函数 | 142 | 只看电脑名判断换没换电脑；盘符变了不算换电脑，单独报出来。 |
| `nextPortableRecord(previous, facts, welcomed, now)` | 函数 | 168 |  |
| `RecordFs` | 接口 | 183 |  |
| `readPortableRecord(root, fs)` | 函数 | 189 |  |
| `writePortableRecord(root, record, fs)` | 函数 | 198 | 先写同目录临时文件再改名替换，拔盘时最多丢这一次，不会留下写了一半的文件。 |

### `src/preview-scheme.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PREVIEW_SCHEME` | 常量 | 7 |  |
| `PREVIEW_HOST` | 常量 | 8 |  |
| `PREVIEW_ORIGIN` | 常量 | 9 |  |
| `PREVIEW_PARTITION` | 常量 | 11 | 预览视图用自己的会话：不与主界面共享 cookie 与缓存，也不与外部网页共享。 |
| `PreviewKind` | 类型 | 13 |  |
| `isPreviewResourcePath(realSourcePath, realRequestedPath, sourceAtRoot)` | 函数 | 38 | 前两个参数应当是 realpath 之后的真实路径；第三个是输入路径是否落在盘根，用来钉住 subst 映射盘：realpath 会把它还原成普通目录，但语义上仍是盘根，只放当前文件。当前文件本身与所在文件夹（含子文件夹）里的资源都放行；符号链接 realpath 指到外面就进不来。 |
| `previewKindOf(filePath)` | 函数 | 92 |  |
| `openableWithDefaultApp(filePath)` | 函数 | 146 |  |
| `isAbsoluteLocalPath(filePath)` | 函数 | 154 | 只认完整路径（盘符开头或网络共享）：成员给的相对路径不知道相对谁，不拿去开。 |
| `contentTypeOf(filePath)` | 函数 | 160 |  |
| `previewSchemePrivileges()` | 函数 | 164 |  |
| `previewUrlForFile(filePath)` | 函数 | 180 | 绝对路径 → preview://local/…：每段单独编码，冒号、空格和中文都不会打坏地址。 Windows 路径 C:/a/b.html 编成 /C%3A/a/b.html；POSIX 绝对路径多留一个前导斜杠写回原位。 |
| `parsePreviewFilePath(raw)` | 函数 | 188 | 地址 → 绝对路径：只认绝对路径，带 . / .. 段、二次编码、反斜杠的一律不认。 |
| `isAllowedPreviewUrl(raw)` | 函数 | 244 | 导航守卫用：预览自己的协议里、解析得出本地绝对路径的地址才放行。 |
| `isPreviewSchemeUrl(raw)` | 函数 | 249 | webRequest 只拦外网地址：preview:// 是自己的读盘协议，不算外网。 |
| `CHROMIUM_PDF_VIEWER_EXTENSION_ID` | 常量 | 258 | Chromium 内置 PDF 查看器扩展：PDF 预览加载后会在扩展子帧里渲染工具栏和按段读取。 |
| `isPdfViewerExtensionUrl(raw)` | 函数 | 261 | 只认 Chromium 内置 PDF 查看器自己的扩展地址，别的扩展和协议一律不认。 |
| `parseLocalAppUrl、parseWebUrl` | 转出 | 273 | 从 @feng/contracts |

### `src/preview-state.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PreviewStatus` | 类型 | 6 |  |
| `PreviewFailureReason` | 类型 | 8 |  |
| `PreviewFailure` | 接口 | 11 |  |
| `PreviewSourceView` | 接口 | 18 |  |
| `PreviewStateView` | 接口 | 24 |  |
| `previewFailure(reason, reference)` | 函数 | 48 | 失败各一句中文：文件不在、没加载出来、地址格式不对、不是本机地址。 |
| `idlePreview()` | 函数 | 78 |  |
| `loadingPreview(source, url)` | 函数 | 82 |  |
| `loadedPreview(source, url)` | 函数 | 86 |  |
| `failedPreview(source, failure, url)` | 函数 | 91 | 失败时把原生视图藏起来：人话画在占位格里，画在原生视图下面等于看不见。 |
| `shownPreview(state)` | 函数 | 99 |  |

### `src/preview-view.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `isPreviewTestMode(env, isPackaged)` | 函数 | 42 | e2e 探针开关只在开发进程生效；正式包无论环境变量怎样都不开。 |
| `PREVIEW_CHANNELS` | 常量 | 46 |  |
| `PreviewBounds` | 接口 | 61 |  |
| `PreviewWebContentsLike` | 接口 | 69 | 控制器只用到视图的这几个方法：单测拿假视图顶替，不引真的 Electron。 |
| `PreviewViewLike` | 接口 | 80 |  |
| `PreviewController` | 接口 | 88 |  |
| `PreviewControllerOptions` | 接口 | 106 |  |
| `previewSession()` | 函数 | 118 | 预览视图的会话：权限请求一律拒绝，权限检查也一律拒绝。 |
| `installPreviewIsolation()` | 函数 | 122 |  |
| `ByteRangeResult` | 类型 | 151 |  |
| `parseByteRange(header, size)` | 函数 | 157 | Chromium 的 PDF 查看器按 Range 分段取字节；不回 206 它就只给一张白板。 |
| `isAllowedPreviewNavigation(raw)` | 函数 | 207 |  |
| `isAllowedPreviewFrameNavigation(raw, isMainFrame)` | 函数 | 222 | Chromium 内置 PDF 查看器在主帧加载完 preview:// PDF 后，会起一个内部扩展子帧来渲染页面与按段读；只在当前确为 PDF 预览且确为子帧（isMainFrame === false）时放行，绝不放行顶层或 HTML 里的扩展帧。 |
| `attachPreviewProtocol()` | 函数 | 266 |  |
| `createPreviewController(options)` | 函数 | 334 |  |
| `PreviewIpcOptions` | 接口 | 754 |  |
| `registerPreviewIpc(controller, options)` | 函数 | 774 |  |

### `src/quick-memo-pages.ts`

随手记速记小窗和桌面悬浮按钮的两张页面。页面由外壳直接给（data: 地址），不经基座：基座还在启动、重连时也能立刻呼出来先打字。 data: 页面是不透明来源，主窗口那套按来源放行的通道它一个也够不着，只能用专属预加载里那几样。颜色只用系统配色关键字（Canvas、CanvasText、Highlight……）并跟随系统明暗，不写死色值、不引字体。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `QUICK_MEMO_PAGE_CSP` | 常量 | 9 | 两张页面的内容安全策略：只放行页面自带的内联脚本和样式，图片只认 data:（缩略图）。 |
| `captureHtml()` | 函数 | 16 | 速记小窗：输入框、截图缩略图、来源提示、一行状态。 |
| `floatButtonHtml()` | 函数 | 177 | 桌面边缘的悬浮小按钮：点一下呼出速记框，按住拖动换位置，松手贴回最近的左右边。 |
| `pageDataUrl(html)` | 函数 | 235 | 页面装成 data: 地址交给 BrowserWindow.loadURL。 |

### `src/quick-memo-window.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `QUICK_MEMO_INVOKE_CHANNEL` | 常量 | 24 | 两张页面共用的专属预加载通道；apps/shell/quick-memo-preload.ts 里照抄同样的名字。 |
| `QUICK_MEMO_FLOAT_CHANNEL` | 常量 | 25 |  |
| `QUICK_MEMO_OPEN_CHANNEL` | 常量 | 26 |  |
| `QUICK_MEMO_SOURCE_CHANNEL` | 常量 | 27 |  |
| `QUICK_MEMO_PINNED_CHANNEL` | 常量 | 29 | 小窗置顶开关变了（图钉按钮点的、设置里改的）：推给小窗，图钉按钮跟着换样子。 |
| `QUICK_MEMO_PLUGIN_ID` | 常量 | 31 |  |
| `MEMO_FOLDER` | 常量 | 33 | 随手记的数据都在插件数据目录的这个文件夹里；附件在它下面的「附件」里，条目里记的是相对随手记文件夹的路径。 |
| `ATTACHMENT_FOLDER` | 常量 | 34 |  |
| `MAX_IMAGES` | 常量 | 37 | 一条最多带几张图（和插件同一份上限）。 |
| `MAX_IMAGE_BYTES` | 常量 | 39 | 一张图最多多大（PNG 编码后）。 |
| `MAX_TEXT_LENGTH` | 常量 | 41 | 正文最多多少字：按字算，和插件、整页同一份上限。 |
| `REPLY_TIMEOUT_MS` | 常量 | 43 | 等插件回执最多等多久。 |
| `CAPTURE_SIZE` | 常量 | 45 |  |
| `FLOAT_SIZE` | 常量 | 46 |  |
| `NOT_ENABLED` | 常量 | 48 |  |
| `TIMED_OUT` | 常量 | 49 |  |
| `EMPTY_TEXT` | 常量 | 50 |  |
| `NO_IMAGE` | 常量 | 51 |  |
| `TOO_MANY_IMAGES` | 常量 | 52 |  |
| `IMAGE_TOO_LARGE` | 常量 | 53 |  |
| `TEXT_TOO_LONG` | 常量 | 54 |  |
| `Rect` | 接口 | 56 |  |
| `QuickMemoWindow` | 接口 | 64 | 本模块用到的窗口能力；BrowserWindow 天然满足。 |
| `ClipboardImage` | 接口 | 86 |  |
| `QuickMemoFs` | 接口 | 92 |  |
| `QuickMemoHostDeps` | 接口 | 98 |  |
| `InvokeResult` | 类型 | 126 |  |
| `QuickMemoHost` | 接口 | 130 |  |
| `thumbnailName` | 常量 | 160 | 缩略图文件名：起名规矩只在 contracts 的 quickMemoThumbnailName。 |
| `attachmentName(now, random)` | 函数 | 194 | 附件文件名：时间戳加随机段，只有数字、字母和连字符，不带用户给的任何东西。 |
| `capturePosition(area)` | 函数 | 201 | 速记小窗摆在光标所在屏幕上方偏中，像系统搜索框那样。 |
| `floatDefaultPosition(area)` | 函数 | 209 | 悬浮按钮第一次出来的位置：主屏右边缘、偏下。 |
| `snapToEdge(position, area)` | 函数 | 217 | 松手时贴回最近的左右边，上下夹在工作区里。 |
| `createQuickMemoHost(deps)` | 函数 | 231 |  |

### `src/recovery.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `START_MODE_FAILURES_ENV_KEY` | 常量 | 5 | e2e 缩短降档节奏用的环境变量：读不到或值不合理就当没设。 |
| `readFailuresPerStepOverride(env)` | 函数 | 8 | 只认 1~5 的整数：别让一个写错的值把降档关掉，也别放大到等不完。 |
| `START_MODE_FAILURES_PER_STEP` | 常量 | 21 | 同一档连续失败这么多次就降一档。 |
| `worstCaseDowngradeDurationMs(failuresPerStep)` | 函数 | 55 | 最坏降档耗时：每个档位最多吃满 failuresPerStep 趟单侧握手超时；每档最多 failuresPerStep 次退避重拉，单趟退避上界取该档最大失败次数对应的延迟。默认 3 档 × 3 趟 × 5000ms + 3 × 2000ms = 51000ms。 |
| `startupHandshakeTimeoutMs(failuresPerStep)` | 函数 | 66 | 启动握手总预算：最坏降档耗时 + 2000ms 余量，再向上取到 5000ms 整。默认 51000ms + 2000ms = 53000ms，取整后 55000ms；改每档失败次数会同步变大。 |
| `STARTUP_HANDSHAKE_TIMEOUT_MS` | 常量 | 74 | 供 apps/shell/main.ts 复用：覆盖降档全过程，而不是拍一个固定秒数。 |
| `nextStartMode(mode)` | 函数 | 77 | 沿着降档顺序往下走一格；已经在最后一档就返回 null，表示无处可降。 |
| `StartModeFailure` | 接口 | 83 |  |
| `StartModeTracker` | 接口 | 96 |  |
| `StartModeTrackerOptions` | 接口 | 109 |  |
| `createStartModeTracker(options)` | 函数 | 118 | 降档账本：只管「现在第几档、这一档连败几次」，不碰进程怎么拉。降档只往一个方向走：握手成功后不自动升回去，下次打开应用从 normal 重来。 |

### `src/release-zip.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ZipEntry` | 接口 | 14 | 读风自己打的更新包（scripts/release-zip.mjs 写的 zip）。只认 zip 规范里很小的一块：不分卷、不加密、不用 zip64、只有存储和 deflate 两种压缩法、文件名是 UTF-8。别的 zip 一律当坏包拒掉，不去兼容：更新包只从风自己的发布来，认得越少越不容易被坏包带偏。 |
| `ExtractedFile` | 接口 | 24 |  |
| `ZipReader` | 接口 | 29 |  |
| `ZipFormatError` | 类 | 40 |  |
| `openZip(path)` | 函数 | 154 |  |

### `src/renderer-events.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HOST_PLUGIN_EVENT_CHANNEL` | 常量 | 9 | 主界面要看的插件事件：群状态与时间线增量、审批队列与决定、执行条的确定性状态、风的系统提示词。界面要等某个插件回状态，那类事件就得登记在这里，不然主进程不转、界面永远等不到。类型和归属插件都必须匹配；别的事件仍只留在主进程（通知、唤醒锁、调试记录）。沙箱化的预加载脚本不能引本地模块，那边镜像同一张表；单测逐项对账。 |
| `RENDERER_EVENT_OWNERS` | 常量 | 11 |  |
| `RENDERER_EVENT_TYPES` | 常量 | 12 |  |
| `isRendererEvent(type, pluginId)` | 函数 | 14 |  |

### `src/safe-storage.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SafeStorageAsync` | 接口 | 5 | 只允许这三个异步接口；同步接口和后端探测接口一律不碰。 |
| `SafeStorageService` | 接口 | 11 |  |
| `SafeStorageUnavailableError` | 类 | 26 |  |
| `SafeStorageServiceOptions` | 接口 | 35 |  |
| `createSafeStorageService(options)` | 函数 | 40 |  |
| `shellSafeStorage` | 常量 | 85 | 外壳主进程共用的实例：所有调用都先过 app.whenReady()。 |

### `src/settings-client.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `getSettings(port, token)` | 函数 | 38 |  |
| `patchSettings(port, token, values)` | 函数 | 48 |  |
| `restoreSettings(port, token, target)` | 函数 | 71 |  |
| `restoreSetting(port, token, key)` | 函数 | 99 |  |
| `restoreSettingsGroup(port, token, group)` | 函数 | 107 |  |
| `AuditRowView` | 接口 | 115 |  |
| `queryAudit(port, token, taskId)` | 函数 | 125 |  |

### `src/shell-log.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SHELL_LOG_PREFIX` | 常量 | 10 | 窗口壳日志文件名前缀，实际写成 窗口壳-<日期>.log。 |
| `createShellLog(logsDir, now, maxBytes, keep)` | 函数 | 56 | 窗口壳日志写出口，签名和 PortableUpdateDeps.log 一致。目录不存在自动建；盘满、只读、没权限时只丢这一份，不把调用方带崩。 |

### `src/start-menu.ts`

开始菜单入口：免安装版没有安装程序替它建，Windows 通知又认「开始菜单里带 AppUserModelID 的快捷方式」，所以只在用户点「放一个」时建一个，AUMID 用固定串：用 exe 路径的话，换了盘符系统就当成另一个应用。换了盘符或挪了文件夹，自己建的那个跟着改指向；不是自己建的不碰。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `APP_USER_MODEL_ID` | 常量 | 11 | 固定串，和打包配置里的 appId 同值；启动时 app.setAppUserModelId 用的也是它。 |
| `START_MENU_SHORTCUT_FILE` | 常量 | 13 |  |
| `ShortcutDetails` | 接口 | 15 |  |
| `StartMenuDeps` | 接口 | 25 |  |
| `startMenuShortcutPath(appDataDir)` | 函数 | 46 |  |
| `inspectStartMenu(deps)` | 函数 | 69 |  |
| `ensureStartMenuShortcut(deps)` | 函数 | 107 | 启动时调（只在打包后的程序里）：没有就建，指向不对或 AUMID 不对就重写，都对就不动。带和 app.setAppUserModelId 同一个 AUMID；程序挪了位置也跟得上。不登记通知激活器、不写注册表：这一期只要程序开着时通知弹得出来、点了能回到窗口。 |
| `placeStartMenuShortcut(deps)` | 函数 | 122 | 用户点「放一个」：没有就建，有但不对就改成对的。 |
| `removeStartMenuShortcut(deps)` | 函数 | 127 | 设置页「开始菜单入口」关掉时调：删进回收站，用户能自己还原。 |

### `src/startup-stage.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `readStartupFailure(filePath)` | 函数 | 5 | 文件不在、读不了、内容不是约定形状，一律按「没有失败」，绝不把壳带崩。 |
| `readStartupStageSince(filePath, sinceMs)` | 函数 | 17 | 这一趟基座走到了哪一步：阶段文件在发起之后写过才算（旧的一趟留下的不算），读出它记的阶段名；没有、是旧的、读不了都回 null。等地址超时时记进窗口日志，看出卡在拿锁之前还是开库、装插件那几步。 |

### `src/task-center-journal.ts`

风没开时主会话经任务中心 MCP 记下的改动（plugins/dispatch/mcp/offline.mjs 写进「设置/任务中心待写.jsonl」），风打开连上基座后按记下的顺序补写进任务中心。一条补成了就从文件里去掉，没补成的留着下次再补；全补完文件删掉，确保风关闭期间的任务记录不丢失、可追溯。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `JournalReplayResult` | 接口 | 38 | 风没开时主会话经任务中心 MCP 记下的改动（plugins/dispatch/mcp/offline.mjs 写进「设置/任务中心待写.jsonl」），风打开连上基座后按记下的顺序补写进任务中心。一条补成了就从文件里去掉，没补成的留着下次再补；全补完文件删掉，确保风关闭期间的任务记录不丢失、可追溯。 |
| `JournalSend` | 类型 | 44 | 往任务中心发命令的通道：连上后台后走后台的插件事件管道。 |
| `TaskCenterJournalApplied` | 接口 | 47 | 任务中心存档里「这个请求已经应用过」的台账；由调用方注入，没给就照旧只看回包。 |
| `JOURNAL_MAX_ATTEMPTS` | 常量 | 53 | 连续这么多次打开风都没补成，就不再挡着后面记下的改动。 |
| `TASK_CENTER_JOURNAL_STUCK_FILE` | 常量 | 66 | 补不进的记录挪到这里，不再反复重放，也不丢。 |
| `JournalWriteFs` | 接口 | 99 | 补写待写清单用到的文件操作；单测里换掉其中几步来模拟断电、文件被别的程序占着。 |
| `replayTaskCenterJournal(settingsDir, send, runId, applied, writeFs)` | 函数 | 278 |  |
| `replayJournalOnStartup(deps)` | 函数 | 352 | 启动时补写待写清单：连上后台就让后台补（用后台那条插件命令通道），连不上才退回窗口直写。连接和两条补写路径都注入，窗口启动时按现状选一条，单测不用起 Electron 就能验。 |

### `src/task-delivery-file-validator.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TaskDeliveryManifest` | 接口 | 5 |  |
| `TaskDeliveryFileDependencies` | 接口 | 10 |  |
| `createTaskDeliveryFileValidator(source)` | 函数 | 26 | 「任务交付」来源的文件校验器：标识是「任务编号:仓库内相对路径」。每次都从外壳自己的任务交付清单查工作目录与文件列表，核对真实路径、清单和符号链接；插件传来的只是一个清单里的相对路径，碰不到绝对路径。 |
| `TaskDeliveryCenter` | 接口 | 67 | 任务中心只读取件的两件事：按编号查（含已结束件）、按页翻已结束件。回执照插件 center.results 的形状。 |
| `centerResultOf(state, requestId)` | 函数 | 93 | 从 task-board/state 的 center.results 里按请求号认领这一条命令的回执。和界面 center-actions 的 centerReplyOf 同一形状：lastResult 会被别的命令换掉，只认编号对应的槽。 |
| `findTaskOf(taskId, center)` | 函数 | 109 | 按编号从任务中心取一件任务：广播里只有未结束的件，所以先走 center 的 lookup（含已结束件），没查到再翻 center 的已结束件页兜底。两条都走同一个只读取件入口，不在外壳另起一套查询。 |
| `manifestOfTask(task)` | 函数 | 133 | 把一件任务拼成交付清单：改动文件和产物路径都算交付，没产物时也交一份空清单给校验器逐文件判。 |
| `taskDeliveryManifestOf(taskId, center)` | 函数 | 155 | 只读任务快照的交付清单：查不到任务返回 null，文件校验器照原样报「没有交付清单」。 |

### `src/task-handoff-host.ts`

任务资料包的宿主底座：文件夹 token 仓、写包/拷文件/打开、读会话、交付文件动作。插件只碰得到一次性 token 和清单相对路径；绝对路径、符号链接和越界目标都由这里挡掉。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TaskHandoffFs` | 接口 | 53 |  |
| `TaskHandoffDialog` | 接口 | 61 |  |
| `TaskHandoffHostDeps` | 接口 | 68 |  |
| `TaskHandoffHost` | 接口 | 86 |  |
| `createTaskHandoffHost(deps)` | 函数 | 176 |  |

### `src/task-mcp-pipe.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `currentTaskMcpPipePath(dataRoot)` | 函数 | 9 | 外壳这边认的管道：给了环境变量就用它，其次照基座地址文件里记的实际管道，都没有才按主机、用户和数据文件夹算。没设 FENG_DATA_DIR 的进程也能连上正在跑的风。端到端测试每次起应用都给一个自己的，免得测试里的风和用户正开着的风抢同一条管道。 |

### `src/title-bar.ts`

风自己画顶栏：系统那条标题栏去掉，只留三个窗口按钮叠在顶栏右侧。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TITLE_BAR_COLORS_CHANNEL` | 常量 | 4 | 页面报顶栏颜色用的通道：主题一换，三个窗口按钮的底色和图标色跟着换。 |
| `TITLE_BAR_HEIGHT` | 常量 | 7 | 和页面 .titlebar 的高度一致。 |
| `TitleBarColors` | 接口 | 9 |  |
| `titleBarColorsOf(payload)` | 函数 | 17 | 只收两个十六进制颜色；别的一概不认，页面传什么都不能让主进程出错。 |

### `src/tray.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TRAY_ICON_PATH` | 常量 | 11 | 托盘图标：tray.png 是 100% 缩放的 16 像素图，同目录带 |
| `APP_ICON_PATH` | 常量 | 12 |  |
| `TrayCommand` | 类型 | 15 | 托盘留给界面的事：现在只有「新对话」。 |
| `TRAY_COMMAND_CHANNEL` | 常量 | 17 | 外壳通知界面「托盘留了事，来取」；载荷是空的，界面收到就去取。 |
| `TRAY_COMMAND_TAKE_CHANNEL` | 常量 | 19 | 界面来取托盘留下的事：取走就清，界面晚加载时也靠这一下补上。 |
| `TRAY_HIDE_NOTICE_SETTING_KEY` | 常量 | 22 | 第一次缩到托盘的提示记进设置，之后不再弹。 |
| `TRAY_HIDE_NOTICE_MESSAGE` | 常量 | 23 |  |
| `TrayWindowCloseEvent` | 接口 | 25 |  |
| `TrayHideTarget` | 接口 | 29 |  |
| `WindowCloseHandlers` | 接口 | 33 |  |
| `handleWindowClose(event, window, handlers)` | 函数 | 41 | 窗口 close：没在退出流程里就拦下、藏起来；正在退出就放行。 |
| `TrayHideNoticeDeps` | 接口 | 52 |  |
| `notifyTrayHideOnce(deps)` | 函数 | 62 | 第一次缩到右下角弹一次系统通知，之后看设置里的标记不再弹。 |
| `TrayActivity` | 接口 | 73 | 托盘上显示的风现在的样子，外壳从后台事件里攒出来：派活的「任务」和对话里「在回话的成员」分开数，新回复、等你回话只数主窗口没在前台时来的。 |
| `trayBusyText(activity)` | 函数 | 89 | 「在不在忙、几件在跑」那一句。 |
| `trayReplyText(activity)` | 函数 | 102 | 「有没有新回复」那一句；没有就是空字符串，菜单不出这一行。 |
| `trayTooltip(activity)` | 函数 | 111 | 鼠标停在托盘图标上显示的字：风 · 在不在忙 · 有没有新回复；还没收到后台消息时只写「风」。 |
| `TrayDispatchSlice` | 接口 | 119 | 托盘攒状态要的派活状态切片：只看暂停没有、哪些会话还没收尾。 |
| `TrayAttentionSlice` | 接口 | 125 | 托盘关心的成员提醒：回完话算新回复，要批准、要回答算等你回话，被停下不算。 |
| `TrayActivityTracker` | 接口 | 132 |  |
| `createTrayActivityTracker()` | 函数 | 153 | 从后台事件里攒托盘要显示的样子。每个入口返回这次有没有变，变了外壳才重建菜单。新回复、等你回话按「对话 + 成员」去重：同一个成员连着发几次提醒只算一处。 |
| `TrayHandlers` | 接口 | 238 |  |
| `TRAY_CLOSE_WINDOW_LABEL` | 常量 | 267 | 托盘菜单上两项退出的字：差别写在名字里，不用点开猜。 |
| `TRAY_QUIT_LABEL` | 常量 | 268 |  |
| `buildTrayMenuTemplate(handlers)` | 函数 | 276 | 菜单从上到下：风现在在不在忙、有没有新回复（只读的两行），然后是常用入口打开风、新对话、随手记（旁边写快捷键）、全部暂停或全部继续，最后两项退出。「用上次能用的配置启动」「安全模式启动」不放入托盘菜单，避免给普通用户增加干扰；启动出错时应用自己退回上次能用的配置、界面顶上给提示。只有正处在非正常档时多一项「回到正常启动」，免得困在里面。 |
| `ShellQuitTrigger` | 类型 | 340 | 哪个出口退到哪一层。 |
| `ShellQuitScope` | 类型 | 343 |  |
| `quitScopeOf(trigger)` | 函数 | 349 | 关窗口、Alt+F4、before-quit（app.quit()、换版本交接）只退界面：基座留着继续跑，下次打开风直接连上；托盘「彻底退出（后台一起停）」和系统关机、注销要连基座一起退，先让基座把手里的话收干净。 |
| `ShellQuitDeps` | 接口 | 353 |  |
| `SHELL_QUIT_WATCHDOG_MS` | 常量 | 369 | 「含后台」退出链的整体兜底：喊收手、停基座、关界面三步有一处挂着，到点就自己退。 |
| `createShellQuitter(deps)` | 函数 | 375 | 各退出入口统一走这里：按入口定范围，「含后台」先等基座收手再关停。重复进来（连点托盘、关到一半系统又关机）只走一趟，免得收手和关停交织。 |
| `setTrayMode(tray, handlers, mode)` | 函数 | 418 | 启动档变了就按新档重建菜单：降到安全档、上次可用档时多出「回到正常启动」，经守护换回正常档后这一项要消失，免得再点一次又把刚换好的基座重启一遍。 |
| `refreshTray(tray, handlers)` | 函数 | 425 | 风的样子、随手记的键变了：按最新的重建菜单、换悬停字。 |
| `createTray(handlers)` | 函数 | 430 |  |

### `src/ui-protocol.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `APP_SCHEME` | 常量 | 7 |  |
| `APP_HOST` | 常量 | 8 |  |
| `APP_ORIGIN` | 常量 | 9 |  |
| `toLocalReadonlyRequestUrl(requestUrl, port)` | 函数 | 16 |  |
| `isAllowedOrigin(origin)` | 函数 | 79 |  |
| `toBaseRequestUrl(requestUrl, port)` | 函数 | 83 |  |
| `registerAppScheme()` | 函数 | 197 |  |
| `attachUiProtocol(getPort, getToken, getDataBlock, onStartupPage)` | 函数 | 209 |  |
| `attachPluginProtocol(getPort, getToken)` | 函数 | 254 | 插件 iframe 只能取自己插件目录下的资源；口令仍由主进程补上，iframe 里拿不到。 |

### `src/user-extensions.ts`

风改自己，没有源码的那一半：数据文件夹里的插件和主题。插件由基座扫、装、卸，这里只把基座的清单转给界面；主题是普通 .css，壳读出来交给界面套上。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `getUserPlugins(port, token)` | 函数 | 18 | 基座手里数据文件夹插件的清单和状态。口令只在主进程用，不进渲染进程。 |
| `ThemeFileDeps` | 接口 | 31 |  |
| `listUserThemes(dir, deps)` | 函数 | 47 | 主题文件夹里的每份 .css：能用的带上整份样式，用不了的说清原因。文件夹不在就当一份都没有；按名字排，界面照这个顺序列。 |

### `src/wake-lock.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PowerSaveBlockerType` | 类型 | 2 | 只挡系统空闲睡眠，不挡熄屏与锁屏；Electron 的 start 类型就是 prevent-app-suspension。 |
| `PowerSaveBlockerLike` | 接口 | 4 |  |
| `WakeLockStatus` | 接口 | 10 |  |
| `WakeLockController` | 接口 | 16 |  |
| `createWakeLockController(blocker)` | 函数 | 28 | 全程只申请一个 blocker id；重复申请先查已有，最后一个忙碌成员空闲或开关关闭即释放。注入 blocker 便于单测断言 id 生命周期，主进程传真的 powerSaveBlocker。 |

### `src/window-placement.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Rect` | 接口 | 7 |  |
| `WindowPlacement` | 接口 | 14 |  |
| `WINDOW_PLACEMENT_FILE` | 常量 | 19 | 放在数据文件夹「设置」里，跟着数据走，换电脑也带过去。 |
| `parsePlacement(value)` | 函数 | 29 |  |
| `placementOnScreen(saved, workAreas)` | 函数 | 55 | 上次的位置还落在哪块屏幕上：露出的部分够大才认，并把大小收进那块屏幕的可用区域；一块都落不上（屏幕拔了、分辨率变了）返回 null，调用方按首启摆。 |
| `readPlacement(file, workAreas, read)` | 函数 | 78 |  |
| `writePlacement(file, placement, io)` | 函数 | 95 | 先写同目录临时文件再改名替换：关窗时断电也只会留下上一次完整的那份。 |
| `isFullScreenToggle(input)` | 函数 | 112 | 键盘事件里认 F11：按下那一下、不带 Ctrl/Alt/Shift/Win，进出全屏。 |
