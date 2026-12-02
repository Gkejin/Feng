# ui

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`apps/ui`（包名 `@feng/ui`）

主窗口界面：React 写的三栏布局，插件的界面在里面占位

## 文件

### `src/App.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `App()` | 函数 |  |

### `src/bridge.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `BridgeEventLike` | 接口 |  |
| `BridgeHostOptions` | 接口 |  |
| `BridgeHost` | 接口 |  |
| `createPluginBridge(options)` | 函数 | 宿主侧桥：只收来自本插件 iframe 的消息，方法白名单、体量、超时与并发都在这里挡。 |

### `src/components/attachment-state.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useAttachmentState()` | 函数 |  |

### `src/components/attachment.aui.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `UserMessageAttachments()` | 函数 |  |
| `ComposerAttachments()` | 函数 |  |
| `ComposerAddAttachment()` | 函数 |  |

### `src/components/collapsible-root.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CollapsibleRoot` | 常量 |  |
| `CollapsibleTrigger({…})` | 函数 |  |
| `CollapsibleContent({…})` | 函数 |  |

### `src/components/DialogCloseX.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DialogCloseX()` | 函数 | 弹窗右上角的 ×：几张独立弹窗（资料库、定时任务、撤回中心）统一这样关，Esc 也能关（挑刺 2026-12-01 第 18 条）。名字就叫「关闭」，读屏和测试按名字都找得到。 |

### `src/components/file.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FileDataKind` | 类型 |  |
| `FileRootProps` | 类型 |  |
| `FilePlayerProps` | 接口 |  |

### `src/components/follow-up-suggestions.aui.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ThreadFollowupSuggestions()` | 函数 |  |

### `src/components/health/HealthCard.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HealthCard({…})` | 函数 |  |

### `src/components/health/HealthStatus.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HealthSettingsSection()` | 函数 | 设置页里的「体检」一块：平时从这里看各成员能不能干活、重新检测。 |
| `HealthStatus()` | 函数 |  |

### `src/components/health/store.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `EMPTY_HEALTH_STATE` | 常量 |  |
| `createHealthStore()` | 函数 |  |
| `beginCheck(state)` | 函数 |  |
| `acceptProgress(state, progress)` | 函数 |  |
| `acceptReport(state, report)` | 函数 |  |
| `failCheck(state, reason)` | 函数 |  |
| `HealthTone` | 类型 |  |
| `toneOf(row)` | 函数 |  |
| `levelOf(row)` | 函数 |  |
| `sortRows(rows)` | 函数 |  |
| `onlyNotInstalled(row)` | 函数 | 这一行有问题只是因为没装：可选的成员没装不算要处理，到设置里当「可添加」看（挑刺 2026-12-01 第 8 条）。 |
| `summaryLine(report)` | 函数 |  |
| `headMeta(state)` | 函数 |  |
| `nextAction(row)` | 函数 | 只给点了真能做成的事：能从这里拉起登录的只有 Claude Code 和 Codex，别家没登录只给重新检测。 |

### `src/components/health/useHealth.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useHealthState()` | 函数 |  |
| `useHealthRun()` | 函数 |  |
| `askButlerText(state)` | 函数 | 「问风怎么处理」填进输入框的话：没跑成说原因，有要处理的逐行列出来，不直接发。 |
| `useHealthCard()` | 函数 | 顶栏浮层和管家对话里的体检卡共用：同一份状态、同一个重查和「问风怎么处理」。 |

### `src/components/href.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `safeHref(url)` | 函数 | `url` when a browser following it runs no script: an `http:`, `https:`, or `mailto:` URL, or one relative to the page. Anything else, including a string that is not a URL at all, is `undefined`. |
| `hostOf(url)` | 函数 | The host `url` points at, without a leading `www.`, or `undefined`. |
| `canPreload(url, origins)` | 函数 | Whether `url` may be fetched without a user action: a URL relative to the page, a `data:` image, audio or video, a `blob:` URL, or an `http:` or `https:` URL whose origin is listed in `origins`. |
| `safeBackgroundImage(value, origins)` | 函数 | `value` when every `url(...)` in this CSS `background-image` value passes `canPreload`, otherwise `undefined`. Escapes, `image-set()`, `var()`, `env()`, `attr()` and `src()` are refused, since they can name a URL without a plain `url(...)`. |

### `src/components/image.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ImageRootProps` | 类型 |  |
| `ImageSourceProps` | 类型 |  |
| `ImageActionsProps` | 类型 |  |

### `src/components/inbox/ActivityInbox.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ActivityInbox({…})` | 函数 |  |

### `src/components/inbox/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ActivityInbox` | 转出 | 从 ./ActivityInbox |
| `startActivity、activityState、markRead、undoRead、requestOpenInbox、formatCount、formatCost、percent、kindOf` | 转出 | 从 ./store |
| `ActivityItem、ActivityState、InboxKind、UsageRow` | 转出 | 从 ./store |
| `UsageCard、UsageStatus、contextLine` | 转出 | 从 ../status/UsageCard |

### `src/components/inbox/store.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `*` | 转出 | 从 ../../host/kit/activity-store |

### `src/components/markdown-text.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MarkdownText` | 常量 |  |

### `src/components/media-player.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `AudioPlayerProps` | 接口 |  |
| `VideoPlayerProps` | 接口 |  |
| `AudioPlayer({…})` | 函数 |  |
| `VideoPlayer({…})` | 函数 |  |

### `src/components/memory/folder-groups.ts`

记忆页左栏把规则、项目资料按所在文件夹分组：插件给的名字是从记忆文件夹算起的相对位置（/ 分隔）。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FolderGroup` | 接口 | 记忆页左栏把规则、项目资料按所在文件夹分组：插件给的名字是从记忆文件夹算起的相对位置（/ 分隔）。 |
| `baseName(name)` | 函数 | 最后一段：「记忆/AI应用专属规则/Claude-Code.md」→「Claude-Code.md」。 |
| `groupByFolder(items)` | 函数 | 按所在文件夹分组；组的先后按第一次出现的先后，组里保持原来的顺序。 |
| `ProjectGroup` | 接口 |  |
| `groupByProject(items, projectsFolder)` | 函数 | 项目资料按项目分组：「项目/风/方案/总体.md」归「风」，显示「方案/总体.md」。 |

### `src/components/memory/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 | 面板由宿主从命令面板打开；这里只登记插件身份，不重复挂设置页或左栏。 |

### `src/components/memory/memory-hash.ts`

记忆页的深链：#/memory/<种类>/<编码过的值>，可带 /L<行号>；值编码过，里面不会有裸斜杠。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemoryPageTarget` | 接口 | 记忆页的深链：#/memory/<种类>/<编码过的值>，可带 /L<行号>；值编码过，里面不会有裸斜杠。 |
| `memoryHash(kind, value, line)` | 函数 |  |
| `parseMemoryHash(hash)` | 函数 |  |
| `lineRange(text, line)` | 函数 | 第几行在整段文字里从哪到哪；行号超出就落到最后一行。 |

### `src/components/memory/MemoryHomeChoice.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemoryHomeChoiceDialog({…})` | 函数 | 第一次打开不再拦着先选记忆：「我的」是空的、规则路径也没设过时，后台直接新建一份空白的，再在中栏顶上出一张可关的小卡，说清记在哪、以前用过别的记忆文件夹也能换。关掉记在本机，不再出现。依据：项目/风/调研/界面参考/首次打开.md「定下的做法」第 4 条。 |

### `src/components/memory/MemoryPage.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `lineRange、memoryHash、parseMemoryHash` | 转出 | 从 ./memory-hash |
| `MemoryPageTarget` | 转出 | 从 ./memory-hash |
| `MemoryPage({…})` | 函数 | 独立记忆管理页：三栏同屏，便签、规则、项目资料都在这里读、改、搜。纸面头三个动作：「同步」展开同步到哪些 AI 客户端和远程仓库，「检查」展开规则体检、对话复查和 Magpie 建议，「提交」把手上的改动写回去；没有改动时「提交」按不下去。 |

### `src/components/memory/MemorySyncClients.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemorySyncClientsProps` | 接口 |  |
| `MemorySyncClients({…})` | 函数 | 成员状态页只展示记忆插件回包的同一份客户端检测与同步结果。 |

### `src/components/memory/MemoryTools.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemoryCheckTools({…})` | 函数 | 「检查」展开的结果：规则体检（每处能定位到原文那一行）、对话复查（几个对话反复说的结论，点了才记）、 Magpie 的待确认建议（只读，点了才记）。三样都不自动改记忆。 |
| `MemorySyncTools({…})` | 函数 | 「同步」展开的：同步到哪些 AI 客户端、上次同步每一步的结果、远程仓库。 |

### `src/components/memory/model.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemoryHealthReport` | 类型 |  |
| `MemorySyncResult` | 类型 |  |
| `MemorySessionReview` | 类型 |  |
| `MemoryMagpieCandidate` | 类型 |  |
| `MemoryClientStatus` | 类型 |  |
| `MemoryRemoteSyncResult` | 类型 |  |

### `src/components/memory/RemoteSync.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RemoteSyncPanelProps` | 接口 |  |
| `RemoteSyncPanel({…})` | 函数 | 远程 Git 同步：地址与自动推开关存设置；失败时按六步列出哪一步卡住、怎么修。 |

### `src/components/memory/session.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemoryUiState` | 接口 | 记忆页「检查」「同步」两块要的状态：规则体检、对话复查、Magpie 建议、同步到哪些客户端、同步结果和远程仓库。便签和文档的读写在记忆页自己，不经这里。 |
| `MemoryBridge` | 接口 |  |
| `useMemory(bridge)` | 函数 |  |
| `refreshHealth()` | 函数 |  |
| `refreshSessions()` | 函数 |  |
| `refreshClients()` | 函数 |  |
| `refreshMagpie()` | 函数 |  |
| `setRemoteDraft(url, auto)` | 函数 |  |
| `saveRemoteSettings()` | 函数 | 只存设置，不上传；上传按钮会把当前输入一并存好再推。 |
| `pushRemoteNow()` | 函数 | 手动上传：先存当前地址与开关，再跑一次远程同步。 |

### `src/components/plugin-page/PluginPage.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PluginPage({…})` | 函数 |  |

### `src/components/PluginFrame.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PLUGIN_FRAME_TIMEOUT_MS` | 常量 |  |
| `FrameAttributes` | 接口 |  |
| `frameAttributes(declaration)` | 函数 |  |
| `PluginFrame({…})` | 函数 | 一个落点面板 = 一个独立 origin 的 iframe；宿主能力不进这个文档。 |

### `src/components/preview/overlay-layers.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `overlayLayers()` | 函数 |  |
| `isOverlayOpen()` | 函数 |  |
| `pushOverlayLayer()` | 函数 | 一层浮层开了：计数加一，预览开始让位。 |
| `popOverlayLayer()` | 函数 | 一层浮层关了：计数减一，减到零预览回来。多算了一层也不会变成负数。 |
| `subscribeOverlayLayers(listener)` | 函数 |  |
| `useOverlayLayer(open)` | 函数 | 浮层组件用：这一层开着时占一层，卸载或关上就退掉（含 React 严格模式下的重复挂载）。 |
| `useOverlayOpen()` | 函数 | 预览窗格用：现在有没有浮层压在上面。用 useSyncExternalStore 读：从命令面板打开预览时，窗格挂上和面板关上在同一次提交里，面板退层的通知发在窗格订阅之前；先读后订阅的写法会漏掉这次通知，窗格一直以为有浮层，原生视图藏着不放回来（S26c6c 查明）。它订阅后会再读一次当前值，不会漏。 |
| `resetOverlayLayers()` | 函数 | 单测收尾用：把计数和订阅清干净。 |

### `src/components/preview/overlay.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `Popover` | 常量 |  |
| `Dialog` | 常量 |  |

### `src/components/preview/PreviewPane.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PreviewPane({…})` | 函数 |  |

### `src/components/preview/store.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PreviewKind` | 类型 |  |
| `PreviewSource` | 接口 |  |
| `PreviewFailureView` | 接口 |  |
| `PreviewStatus` | 类型 |  |
| `PreviewState` | 接口 |  |
| `RECENTS_LIMIT` | 常量 | 最近看过的留十个，同一个来源只留最近一次（换回来不下移新条目）。 |
| `extensionOf(filePath)` | 函数 |  |
| `previewKindOf(filePath)` | 函数 |  |
| `previewNameOf(filePath)` | 函数 | 名字取文件名，路径原样交给悬停提示；两处都只做展示，不改来源。 |
| `middleEllipsis(value, limit)` | 函数 | 中间省略：头尾留着，中间换省略号，窄档也看得清是哪个文件。 |
| `middleEllipsisKeepTail(value, limit)` | 函数 | 路径与原因行中间省略：尾段保住整个文件名，不把名字或数字拆到两行。 |
| `applyPreviewState(view)` | 函数 | 主进程推来的状态就是唯一真源：界面照抄，顺手把最近看过的排好。 |
| `localAppUrlOf(raw)` | 函数 | 本机应用地址：和主进程同一个判断（contracts），成员链接与命令面板填地址都走它。 |
| `isLocalAppUrl(raw)` | 函数 |  |
| `openPreview(filePath)` | 函数 | 从一个本机路径打开预览：能预览的类型才开，返回 false 时调用方照旧交默认程序。换源只换这一个窗格的来源，不新建窗格、不新建原生视图。 |
| `openPreviewUrl(raw)` | 函数 | 打开一个本机地址：先在门口判定，不是本机地址就不碰预览（不开窗格、不建原生视图），回那一句给填地址的地方显示；能开就换源打开，回 ''。没写协议的按 http 补上。 |
| `closePreview()` | 函数 | 关上预览：原生视图只是藏起来，再打开还是同一个实例。 |
| `refreshPreview()` | 函数 |  |
| `isAbsoluteLocalPath(filePath)` | 函数 | 只认完整路径（盘符开头或网络共享）：成员给的相对路径不知道相对谁，不拿去开。和主进程同一条规则。 |
| `openWithDefaultApp(filePath)` | 函数 | 交系统默认程序；能直接执行的类型主进程不开，只在文件夹里显示。 |
| `openLocalPath(filePath)` | 函数 | 单击本机路径：能预览的进预览，别的交默认程序。 |
| `revealLocalPath(filePath)` | 函数 |  |
| `openPreviewWithDefaultApp()` | 函数 |  |
| `reportPreviewBounds(bounds, visible)` | 函数 | 上报原生视图该占多大：界面的占位格量出矩形，主进程照这个摆（View 没有 setAutoResize）。 |
| `capturePreviewSnapshot()` | 函数 |  |
| `startPreview()` | 函数 | 只在应用起来时调一次：主进程每换一次源、改一次状态都推到这里。 |
| `usePreview(selector)` | 函数 |  |
| `previewState()` | 函数 |  |
| `resetPreview()` | 函数 |  |

### `src/components/quick-ask/useQuickAskShortcut.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useQuickAskShortcut()` | 函数 | 随手问快捷键：按下时聚焦对话输入框；注册失败（被别的软件占了）时给出提示文字。界面晚于外壳注册加载，所以先主动取一次结果，再听后续推送。 |

### `src/components/reading/reading.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `init()` | 函数 | 由 UI 入口调用；模块导入时只加载代码，不摸浏览器宿主。 |

### `src/components/reasoning.aui.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ReasoningRootProps` | 转出 | 从 ./reasoning |

### `src/components/reasoning.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ANIMATION_DURATION` | 常量 |  |
| `ReasoningRootProps` | 类型 |  |

### `src/components/recovery/recovery-state.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RecoveryView` | 接口 |  |
| `formatSwitchTime(at)` | 函数 | epoch 毫秒 → 'MM-DD HH:mm'（本地时区，两位补零）；非法值不制造假时间。 |
| `formatConfigTime(iso)` | 函数 | ISO 字符串 → 'MM-DD HH:mm'；非法或空串返回 ''。 |
| `skippedSummary(count)` | 函数 | 右栏汇总句：0 条 → '这次没有跳过的插件'；n 条 → '{n} 个，清单在下面'。 |
| `isSafeModeLayout(view)` | 函数 | 安全模式才出安全三栏；上次可用配置档保留正常三栏，只多一条横幅。 |
| `toRecoveryView(status)` | 函数 | 正常档返回 null：所有恢复组件只用这一处判断是否出现。 |
| `useRecoveryView()` | 函数 | 窗口内所有 recovery 组件共用一份状态；初始未拉到或正常档都返回 null。 |

### `src/components/recovery/RecoveryBanner.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RecoveryBanner({…})` | 函数 |  |

### `src/components/recovery/SafeModeLayout.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SafeModeLeftNav({…})` | 函数 | 安全模式左栏只做导航：点击改哈希，中栏仍由插件 Slot 渲染。设置插件不在当前档位的加载清单里时，不给出进不了的「设置」行。 |
| `SafeModeCenter({…})` | 函数 | 安全模式中栏：体检卡在上，管家小对话在下。管家客户端当前是空壳、没有可挂的面板，按规格只出兜底句，避免整块空白。 |
| `SafeModeSkippedList({…})` | 函数 | 右栏在插件清单之后追加：只在退档档显示，空清单不造空行。 |
| `SafeModeStatusChip({…})` | 函数 | 状态栏只报当前档位；窄窗口用短写，避免挤掉连接和体检信息。 |

### `src/components/schedule/cron-text.ts`

定时任务的 cron 写法翻成一句人话：只认常见的几种，认不出的原样给出，不猜。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CRON_PRESETS` | 常量 | 新建表单里点一下就填好的几种常用时间。 |
| `nextRunLabel(at, now)` | 函数 | 下一次什么时候跑：今天、明天直接说，再往后写「12月2日 周二」，都带 24 小时制的钟点。系统的 toLocaleString 写出来是「11/30周一 18:30」，日期和星期挤在一起。 |
| `cronText(cron)` | 函数 |  |

### `src/components/schedule/ScheduleCenter.tsx`

定时任务中心：到点自动把一件活派给选定的成员。条目由派活后端存，这里只发命令、看状态。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ScheduleCenter()` | 函数 |  |

### `src/components/settings/DesignPanel.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DESIGN_PANEL_KEYS` | 常量 | 外观三项：打开面板时记下它们，「取消改动」原样写回。 |
| `DesignPanelProps` | 接口 |  |
| `DesignPanel({…})` | 函数 | 边看边改：贴在窗口一侧的浮动面板，不挡另一侧，也不拦别的页面，开着就能去各页看效果。每一下改动马上存进设置、用到整个窗口和插件面板；「取消改动」回到打开面板前，「完成」留下。 |

### `src/components/settings/DispatchMembers.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DispatchMembers({…})` | 函数 | 成员注册表与并发设置都读写派活配置.json，应用不另存一份。 |

### `src/components/settings/DispatchRules.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DispatchRules()` | 函数 |  |

### `src/components/settings/feng-rules.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MINE_SECTION` | 常量 | 风的固定规矩（规格 07「风的固定规矩」）：风根目录「系统提示词.json」清单里「派活固定规矩」那段算「你加的」，设置页能改、能和默认比、能恢复默认；其余各段算内置，这里只给看：它写的是风自己的机制（请求上限、run_code 怎么用），和代码绑在一起，改了只会让提示词和风实际的做法对不上。风新开对话发的整份 = 各段非空正文按清单顺序，技能索引接在最后，段间空一行（契约包 feng-prompt 的拼法）。 |
| `FengRulesState` | 类型 |  |
| `normalizeRules` | 常量 | 和插件、风拼提示词同一个口径：去 BOM，换行统一成 LF，去首尾空白。 |
| `fengRulesFrom(sections, preview)` | 函数 | 插件读回来的各段 → 设置页要的样子；缺段、文件不在都算读不到，原因写成一句人话。 |
| `mergedRules(order, mineName, draft, skillIndex)` | 函数 | 最后发给风的样子：你加的那段换成正在改的稿子，按清单顺序拼，再接上技能索引。 |
| `DiffLine` | 接口 |  |
| `lineDiff(before, after)` | 函数 | 逐行比：照原来的顺序列出没变的、少了的、多了的；改了一行算少一行、多一行。 |
| `lineChange(before, after)` | 函数 | 按行比：多了几行、少了几行。 |
| `changeText(change)` | 函数 | 底栏左边那句：改过写多几行少几行，没改写什么时候生效。 |
| `changedStamp(iso)` | 函数 | 「11-24 14:20 改过」里的时刻：本地时间，月日加时分。 |

### `src/components/settings/FengMagpie.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FengMagpie({…})` | 函数 | 成员组风那一块里的「用 Magpie 换模型」：风自动写好一个插件文件夹，用户在 Magpie 的 Plugins → Add a plugin 里选它，风就出现在 Magpie 的 Agents 页，能在那里给风换模型。文件夹由壳按风现在的家现写（受控来源「Magpie插件」），界面只要位置。 |

### `src/components/settings/FengMcp.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FengMcp({…})` | 函数 | 成员组风那一块里的「外部工具」：风根目录 MCP服务器.json 里列的每一台一个开关，打开的风才会接上用；改了写回那份文件，从下一次派活起生效。读写都经风成员插件。 |

### `src/components/settings/FengRules.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FengRules({…})` | 函数 | 成员组风那一块最后一项（规格 07「风的固定规矩」）。 |

### `src/components/settings/LoginItemRow.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `LoginItemRow()` | 函数 | 关于与更新里的「开机启动」一行：打开前当场说清会发生什么，再点一次才真的写进系统；关掉不用确认。状态每次都从系统读回，界面不自己记。 |

### `src/components/settings/main-session.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `BUTLER_SESSION` | 常量 | 没在派活规则里选过主会话时，由风的管家当。 |
| `mainSessionFrom(rules)` | 函数 | 从派活规则的一帧状态里取主会话；这帧没带规则就返回 null，调用方保持原值。 |
| `useMainSession()` | 函数 | 现在谁当主会话：跟着派活规则里的设置走，成员列表据此标「主会话」。 |
| `BUTLER_MEMBER_ID` | 常量 | 管家由风这个成员来当：主会话选「风的管家」时，主会话标在风身上。 |
| `memberRoleText(memberId, baseRole, mainSession)` | 函数 | 成员名后面那个身份词：本来的身份（比如风是管家）加上「主会话」标记。 |

### `src/components/settings/member-registry.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RegistryMember` | 接口 |  |
| `TIER_TITLE` | 常量 | 分组在界面上的叫法：内部值沿用旧名（存在派活配置里），给人看的用大白话（挑刺 2026-12-01 第 4 条）。 |
| `REGISTRY_MEMBERS` | 常量 | 顺序是规格定下的，不随体检结果或配置顺序改变。 |
| `healthRowOf(report, member)` | 函数 |  |
| `installedState(row)` | 函数 |  |
| `memberDescription(member, row)` | 函数 |  |
| `dispatchSaveFailureMessage(reason)` | 函数 | 写入失败只给用户后果话；原始错误由调用方 console.error 留日志。 |
| `needsLogin(row)` | 函数 |  |

### `src/components/settings/ModelServices.tsx`

设置页「模型服务」一节：像同类桌面 AI 产品一样，用户自己接入 Anthropic、OpenAI 兼容的服务，填密钥、测连通、勾模型，再给管家和风选用。密钥只经壳的主进程加密保存，界面拿不到明文。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `listViewFrom(value)` | 函数 | 壳回来的清单按契约再过一遍，坏数据不进界面。 |
| `keyStateText(key)` | 函数 |  |
| `ModelServices()` | 函数 |  |

### `src/components/settings/plugin-deps.ts`

插件之间的硬依赖：关一个插件前算出哪些会跟着停，开一个前算出要先开哪些。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PluginDepEntry` | 接口 | 插件之间的硬依赖：关一个插件前算出哪些会跟着停，开一个前算出要先开哪些。 |
| `pluginsStoppedBy(catalog, disabled, pluginId)` | 函数 | 关掉 pluginId 后会跟着停的插件：现在开着、直接或隔几层靠它的。 |
| `pluginsNeededBy(catalog, disabled, pluginId)` | 函数 | 打开 pluginId 前要先打开的插件：它直接或隔几层靠着、现在关着的。 |
| `joinTitles(entries)` | 函数 | 「派活」「群聊」这样串起来；三个以上只写前两个加个数，免得一行写不下。 |

### `src/components/settings/PluginSwitches.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PluginSwitches({…})` | 函数 | 设置「插件」里的开关列表。规格见记忆仓库 项目/风/调研/界面参考/设置插件开关.md「定下的做法」：没有连带的直接翻面；关一个而开着的插件里有靠它的、或开一个而它靠的关着，先在这一行下面说清连带哪些，点「一起关掉 N 个」「一起打开 N 个」才改。 |

### `src/components/settings/settings-changes.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `isSettingModified(key, value)` | 函数 | 和出厂值不同的项才算「已改」；值还没读到时不算，免得加载中满屏标签。 |
| `modifiedSettingKeys(values)` | 函数 |  |

### `src/components/settings/SettingsNav.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SETTINGS_CATEGORIES` | 常量 | 目录只露几个大类（挑刺第二轮第 1 条：18 个分类平铺找不着；业内一级大类多在 3～12 个，二级在页内分节，见记忆仓库 项目/风/调研/界面设计/设置页怎么分大类.md）。大类按页面里节的先后把相邻几节归成一组；滚到哪组，那组下面才展开各节。名字由 Antigravity 定。这里没登记的节（插件加的）归进最后一组。 |
| `groupSections(names)` | 函数 | 按先后把相邻的同一大类归成一组；同一大类隔开出现时各成一组，不打乱页面顺序。 |
| `SettingsNav({…})` | 函数 | 设置页左侧的分类目录（挑刺 2026-12-01 第 15 条）：从页面里各节的标题现取，插件加的节也在；点一下滚到那一节，滚动时标出正在看的那节。窗口窄到左边放不下时不显示，靠搜索找。 |

### `src/components/settings/SettingsPage.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SettingsPageProps` | 接口 |  |
| `SettingsPage({…})` | 函数 | S09 设置页骨架：全屏单列、顶部搜索、别名定位、深链直达。渲染器沿用 S08。 |

### `src/components/settings/theme-settings.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ResolvedAppearance` | 接口 |  |
| `ThemeDensity` | 类型 | 间距疏密：标准不写进覆盖，紧凑和宽松按比例缩放当前主题包自己的间距。 |
| `DENSITY_SCALE` | 常量 |  |
| `SPACE_TOKENS` | 常量 | 参与疏密缩放的间距令牌；三套主题包各有自己的取值，这里只按比例放大缩小。 |
| `RADIUS_TOKENS` | 常量 | 跟着圆角一起按比例变的令牌：以 --radius-md 为准，药丸形 --radius-pill 不动。 |
| `COLOR_TOKENS` | 常量 | 能调的三种颜色和它们对应的令牌。 |
| `ThemeColorKey` | 类型 |  |
| `THEME_COLOR_KEYS` | 常量 |  |
| `ThemeColors` | 类型 |  |
| `ALL_THEMES_SCOPE` | 常量 | 旧格式的颜色不分主题包和明暗，读进来记在这一格，对每一套都生效。 |
| `ThemeOverrides` | 接口 |  |
| `themeScope(packageId, mode)` | 函数 | 颜色覆盖存在哪一格：哪套主题包的哪种明暗。 |
| `parseThemeOverrides(value)` | 函数 |  |
| `serializeThemeOverrides(overrides)` | 函数 | 存回设置的文本：什么都没覆盖时存空串，和出厂值一样，设置页不标「已改」。 |
| `colorsFor(overrides, scope)` | 函数 | 这一套主题实际用的覆盖颜色：对每套都生效的旧颜色打底，这一套自己改的盖在上面。 |
| `withColor(overrides, scope, key, value)` | 函数 | 改这一套主题的一种颜色，别的主题和别的颜色不动。 |
| `withDensity(overrides, value)` | 函数 | 换间距疏密：标准就把这一项从覆盖里拿掉，不写「standard」。 |
| `scaleLength(value, factor)` | 函数 | 「0.75rem」「12px」这类长度乘上比例；认不出的长度原样不动。 |
| `pixelsOf(value)` | 函数 | 「10px」读成 10；不是像素写法的给 undefined。 |
| `overrideTokens(overrides, scope, readToken)` | 函数 | 覆盖换算成令牌取值：有值的写上，undefined 的撤掉回到主题包。 readToken 读当前主题包的原值，间距和圆角按它等比缩放；不给就只写 --radius-md，不缩放间距。宿主页面和插件面板共用这一份换算，两边看到的一样。 |
| `cssColorToHex(value)` | 函数 | 把令牌的实际取值换成取色框认的六位十六进制；三位简写和 rgb、rgba 两种函数写法都认，认不出给空串。取色框没改过时显示当前主题包的真实颜色，不在代码里写死某一套的色值。 |
| `contrastRatio(first, second)` | 函数 | 两种颜色的对比度（WCAG 2 的算法，1 到 21）；有一个不是六位十六进制就给 null。 |
| `MIN_TEXT_CONTRAST` | 常量 | 正文字号的对比度底线（WCAG 2 AA）。 |
| `ApplyThemeOverridesOptions` | 接口 |  |
| `applyThemeOverrides(target, value, options)` | 函数 |  |
| `resolveAppearance(modeValue, packageValue, systemDark)` | 函数 | 旧值或坏值都退回默认包与 system；明暗解析不写 DOM，便于单测逐套核对。 |

### `src/components/settings/ThemeSettings.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ThemeSettingsProps` | 接口 |  |
| `ThemeSettings({…})` | 函数 | 外观组保留三段式字段外壳；主题包用卡片展示每套介绍，明暗仍存旧 theme 值。 |

### `src/components/settings/UserPlugins.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useUserPlugins()` | 函数 | 数据文件夹里的插件清单：定时问一次，设置一变也马上问。 |
| `UserPluginList()` | 函数 | 设置「插件」里内置插件下面那一块：数据文件夹里的插件（风改自己）。第一次见到的关着，打开就装上；关掉就卸下。装不了的写清原因，开关点不动。 |
| `useNewUserPluginNotice()` | 函数 | 窗口里的提示：数据文件夹里有新插件等着决定装不装。关掉以后，再来新的才再提示。 |

### `src/components/settings/UserThemes.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useUserThemes(active)` | 函数 | 主题文件夹里的主题：打开时问一次，之后定时再问。 |
| `useUserTheme(selected)` | 函数 | 外观里选了自己的主题：把那份 .css 套到页面上，根元素带上 data-theme-custom，盖在内置主题上面。文件没了、写错了就撤掉，回到内置主题。 |
| `UserThemeField({…})` | 函数 | 外观组里「自己的主题」那一项：不用、或主题文件夹里能用的一份；用不了的列出来说清原因。 |

### `src/components/SettingsForm.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `SETTINGS_ID_PREFIX` | 常量 | 设置页所有 RJSF 表单共用的 id 前缀，避免和聊天区同 id 串台。 |
| `settingTitleOf(key)` | 函数 |  |
| `fixHintFor(key, message)` | 函数 | 后端校验消息说编号，界面按规格页翻成「怎么改」。 |
| `settingValueText(value)` | 函数 |  |
| `SettingsDeclarationLike` | 接口 | 后端 settings 插件给出的一组声明（只取渲染需要的字段，不另造 Schema）。 |
| `schemaFromDeclarations(declarations)` | 函数 | 把后端已有的声明拼成一棵 RJSF Schema：字段、类型、枚举、范围全部照抄声明里的 schema，只补三段式需要的 title（别名首条）与精简后的说明句。 |
| `toFormData(declarations, values)` | 函数 | 把扁平的设置值摊进按组分层的 formData，交给单个 RJSF 表单渲染。 |
| `fromFormData(declarations, formData)` | 函数 | RJSF 的 formData 收回扁平设置值。 |
| `RejectedSetting` | 接口 |  |
| `acceptValidSettings(values)` | 函数 | 逐项过后端校验器：坏值只剔除自己，其余照常生效。 |
| `fileNameOf(path)` | 函数 | 从完整路径里取文件名，兼容 Windows 与 POSIX 分隔符。 |
| `SettingsFieldTemplate({…})` | 函数 | 单项布局：左侧名字与说明只出现一次；右侧控件按内容定宽；多行文字放名字下面占满整行。只有真设置项（路径恰为 [组, 键] 两层）才套这套外壳，根节点与分组由 ObjectFieldTemplate 排版。 |
| `SettingsObjectFieldTemplate({…})` | 函数 | 分组容器：一组一段标题，组内一行一项；三段排版交给 FieldTemplate，这里只管分组。 |
| `SettingsFormProps` | 接口 |  |
| `SettingsForm({…})` | 函数 | 统一 Schema 渲染器：整份声明只用一个 RJSF 表单，所有设置项共用同一套三段式模板。 |

### `src/components/ShellParts.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `TitleBar({…})` | 函数 | 顶栏：应用名和一句全局状态（各插件各说一段）。系统标题栏已去掉，这一条就是拖动窗口的地方；最小化、最大化、关闭由 Windows 画在右侧，颜色跟着主题换。 |
| `SideShortcut` | 接口 | 左栏底的一个入口：独立的几张页（记忆管理、资料库、定时任务、设置）从这里进。 |
| `Regions({…})` | 函数 |  |
| `StatusBar({…})` | 函数 |  |

### `src/components/side-panel/ChangesSection.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CHANGES_SHOWN` | 常量 | 右栏只列最近几条，全部的在撤回中心里看。 |
| `visibleChanges(items)` | 函数 | 还能撤回的改动，新的在前；已合并、已撤销、失效的和标明不可撤回的不算「这次的改动」。 |
| `ChangesSection()` | 函数 | 右栏第四组「改动文件」：成员在工作副本里写下、现在还能撤回的文件，每行写对象和增删行数。点一行打开撤回中心看前后对比、决定撤不撤；这里只看不撤，撤回要过审批，不在 272px 里做。主会话直接改的文件不经工作副本，没有记录，先不列。规格见记忆仓库 项目/风/调研/界面参考/右侧面板.md「定下的做法」。 |

### `src/components/side-panel/ContextSection.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ContextSection()` | 函数 | 右栏第二组「对话容量」：每个成员一张用量卡，和状态栏「用量」浮层是同一个组件、同一份数据。规格见记忆仓库 项目/风/调研/界面参考/右侧面板.md「定下的做法」。 |

### `src/components/side-panel/EnvSection.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `shortPath(cwd)` | 函数 | 工作目录太长时只留最后两层，完整路径放进悬停提示：右栏 272px 放不下整条路径。 |
| `EnvSection()` | 函数 | 右栏第一组「环境」：每个在回话的成员一块，写它在哪个目录干活、用的哪个模型、权限是什么档。数据来自群后端转进 groups/state 的 env（acp-driver 的 session/env）。规格见记忆仓库 项目/风/调研/界面参考/右侧面板.md「定下的做法」。 |

### `src/components/side-panel/SchedulesLine.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `NextSchedule` | 接口 |  |
| `nextSchedule(schedules)` | 函数 | 没暂停、算得出下一次的条目里最先到点的那条；一条都没有返回 null。 |
| `SchedulesLine()` | 函数 | 右栏第五组「后台任务」的末行：定时任务下一次什么时候跑、跑什么；点开定时任务中心。没有在用的定时任务就不占位置：这一行只回答「接下来会自动发生什么」。规格见记忆仓库 项目/风/调研/界面参考/右侧面板.md「定下的做法」。 |

### `src/components/status/command-failure.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `CommandAction` | 类型 |  |
| `CommandFailureView` | 接口 |  |
| `specificFailureMessage(code)` | 函数 | 只有登记过的码才有专门文案；COMMAND_FAILED 这类笼统码交给错误指引。 |
| `failureMessage(code)` | 函数 | 未登记的码也给人话，不把英文码塞进主句。 |
| `toCommandFailure(error, action, pluginId)` | 函数 | 从拒绝出来的错误对象里取码与原始信息；取不到就归到通用失败码。 |

### `src/components/status/CommandFailureBanner.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `butlerSummary(failure, title)` | 函数 | 交给管家的摘要：哪个插件、做什么没成、分到哪一类、脱敏后的原始信息。 |
| `CommandFailureBanner({…})` | 函数 |  |

### `src/components/status/CommandPalette.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PalettePrompt` | 接口 | 要先填一项再执行的命令：填写这一步顶上那行写命令名（就是条目的名字），下面只留一个输入框。 submit 办成回 ''，面板关上；办不成回一句话，显示在输入框下面，改了输入就收起。 |
| `PaletteItem` | 接口 | 面板里的一项：名字与菜单同名，键位真有才写。 |
| `matchCommands(items, query)` | 函数 | 输入即筛：名字开头 > 名字里有 > 别名里有；同一档里保持登记顺序。 |
| `CommandPalette({…})` | 函数 |  |

### `src/components/status/dispatch-commands.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `dispatchPaletteItems(actions)` | 函数 | 规格里的四条固定命令；状态只决定能不能点，不改名字。 |

### `src/components/status/dispatch-copy.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DispatchFailureOperation` | 类型 |  |
| `dispatchFailureLabel(op, value)` | 函数 | 开关没生效：只出规格里的句式，原因由调用方接在后面。 |
| `dispatchNoticeTone(kind)` | 函数 |  |

### `src/components/status/DispatchPause.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `DispatchPauseActions` | 接口 |  |
| `DispatchNotice` | 接口 |  |
| `useDispatchPause()` | 函数 |  |
| `DispatchPauseState({…})` | 函数 | 状态字是文本，不是按钮热区；窄屏收起按钮时它仍留在状态栏外层。 |
| `DispatchReadOnlyState({…})` | 函数 |  |
| `DispatchPauseButton({…})` | 函数 |  |
| `DispatchReadOnlyButton({…})` | 函数 |  |
| `DispatchPauseNotice({…})` | 函数 |  |

### `src/components/status/ErrorNextSteps.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ErrorNextStepHandlers` | 接口 | 报错下面那排「下一步」按钮：顶部横幅和成员执行卡共用这一份。按错误指引给的顺序出按钮；调用方没接上的种类不出，同一种只出第一个。 |
| `NO_BUTLER_HINT` | 常量 | 没有管家对话时的那句话。 |
| `ErrorNextSteps({…})` | 函数 |  |

### `src/components/status/NoPluginPanel.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `NoPluginPanel()` | 函数 | S15 「没有已加载的插件面板」：按错误态呈现，跟命令失败横幅分开。 |

### `src/components/status/NoticeBar.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `NoticeBarProps` | 接口 | 窗口内共用提示条：状态、失败、重试和关闭都只在这一处定义。 |
| `NoticeBar({…})` | 函数 |  |

### `src/components/status/UsageCard.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `contextLine(row, noUsage)` | 函数 |  |
| `UsageCard({…})` | 函数 |  |
| `UsageStatus()` | 函数 | 顶栏状态段里的「用量」按钮：浮层给当前对话全部成员的占用，成员没报的写明。 |

### `src/components/surfaces.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `paper` | 常量 |  |
| `floating` | 常量 |  |
| `field` | 常量 |  |
| `fieldInteractive` | 常量 |  |
| `pressable` | 常量 |  |
| `ghostButton` | 常量 |  |
| `inkButton` | 常量 |  |
| `iconSwap` | 常量 |  |
| `iconSwapIn` | 常量 |  |
| `iconSwapOut` | 常量 |  |
| `labelSwap` | 常量 |  |
| `labelSwapIn` | 常量 |  |
| `labelSwapOut` | 常量 |  |
| `collapsePanel` | 常量 |  |
| `live` | 常量 |  |
| `mono` | 常量 |  |
| `ShimmerLabel({…})` | 函数 |  |
| `codeScroll` | 常量 | Scroll region for content that keeps its own whitespace. `whitespace-pre` in a bounded box clips a long line with no way to reach it, so the rows scroll instead. |
| `codeSurface` | 常量 |  |
| `SwapLabel({…})` | 函数 |  |

### `src/components/thread-list.aui.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ThreadList()` | 函数 |  |
| `ThreadListSearch` | 常量 |  |
| `ThreadListRoot({…})` | 函数 |  |
| `ThreadListItems({…})` | 函数 |  |
| `ThreadListGroup` | 类型 |  |
| `useThreadListGroups(searchQuery)` | 函数 | Filters the thread list by title and buckets the matches by last activity (Today, Yesterday, Earlier). `groups` is null when no thread carries a date or while the local day start is unknown during server render and hydration, in which case `filteredIndices` keeps the runtime order. |
| `ThreadListNew` | 常量 |  |
| `ThreadListItem()` | 函数 |  |

### `src/components/thread.aui.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ThreadGroupPart` | 类型 |  |
| `ThreadComponents` | 类型 | Optional component overrides for the thread. `AssistantMessage` and `Welcome` replace whole sections; the message slots override tool calls, part groups, and the pending indicator. Tool UIs registered by name (toolkit `render`, `useAssistantDataUI`) take precedence over `ToolFallback`. When `TaskGroup` is set, tool calls that carry a nested conversation and have no registered UI render through it instead of the tool group; without it they render like any other tool call. `ComposerExtra` renders in the composer's action row beside the attach button. |
| `ThreadProps` | 类型 |  |
| `Thread({…})` | 函数 |  |

### `src/components/title-bar-colors.ts`

顶栏右侧的三个窗口按钮由 Windows 画；主题一换，把顶栏的底色和字色报给主进程，按钮跟着换。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `reportTitleBarColors(titlebar)` | 函数 |  |
| `watchTitleBarColors(titlebar)` | 函数 | 根元素的属性（主题、深浅色）或 <head> 里的样式表一变就重报；返回停止监听的函数。 |

### `src/components/tool-fallback.aui.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ToolFallbackRootProps` | 类型 |  |

### `src/components/tool-group.aui.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ToolGroupRootProps` | 类型 |  |

### `src/components/tooltip-icon-button.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `TooltipIconButtonProps` | 类型 |  |
| `TooltipIconButton` | 常量 |  |

### `src/components/ui/avatar.tsx`

### `src/components/ui/button.tsx`

### `src/components/ui/dialog.tsx`

### `src/components/ui/input.tsx`

### `src/components/ui/skeleton.tsx`

### `src/components/ui/textarea.tsx`

### `src/components/ui/tooltip.tsx`

### `src/components/update/SelfReleaseRow.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useSelfRelease()` | 函数 | 派活状态里最近一次出新版：风改了自己的源码、改动并回去以后，派活排队出的那一版。 |
| `selfReleaseText(view, now)` | 函数 | 出新版的话：在出、出好了、没出成各一句。 |
| `SelfReleaseRow({…})` | 函数 | 「关于与更新」里出新版那一行：只在风改过自己的源码以后出现。没出成的能看记录、能再出一次；出好了的交给上面「更新」那行备好、换上。 |

### `src/components/update/UpdateNotice.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `UpdateNotice()` | 函数 | 状态栏上的一句：新版备好了、上次更新没成。点了打开「关于与更新」，在那里重启，不在状态栏一点就重启。 |

### `src/components/update/UpdateRows.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `UpdateRows({…})` | 函数 | 设置页「关于与更新」里和更新有关的几行：版本、更新、更新来源、别的版本。 |

### `src/components/update/use-portable-update.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PortableUpdateActions` | 接口 |  |
| `usePortableUpdate()` | 函数 | 「关于与更新」和状态栏共用：主进程是唯一真源，这里只照抄它推过来的状态。 |
| `buildTime(iso)` | 函数 | 打包时间给人看：11-29 19:40；读不出来给空串。 |
| `megabytes(bytes)` | 函数 |  |
| `openUpdateSettings()` | 函数 | 打开设置页，定位到「关于与更新」里的「更新」那一行。 |

### `src/components/useIsomorphicLayoutEffect.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useIsomorphicLayoutEffect` | 常量 |  |

### `src/hooks/use-attachment-src.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useAttachmentSrc()` | 函数 |  |

### `src/hooks/use-copy-to-clipboard.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `UseCopyToClipboardOptions` | 类型 |  |
| `useCopyToClipboard({…})` | 函数 |  |

### `src/host/contracts/activity.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `startActivity、requestOpenInbox` | 转出 | 从 ../kit/activity-store |
| `ActivityItem` | 转出 | 从 ../kit/activity-store |
| `ACTIVITY_JUMP` | 常量 | 群插件提供「跳到这条活动消息」的中性导航能力，宿主据此装配通知。 |

### `src/host/contracts/approvals.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ApprovalStatus` | 类型 |  |
| `ApprovalCard` | 接口 |  |
| `PlanCardData` | 接口 | S22 计划卡：后端 plans 里的一件待点头计划。 |
| `ApprovalData` | 接口 |  |
| `EMPTY_APPROVALS` | 常量 |  |
| `ApprovalQueueService` | 接口 |  |
| `APPROVALS` | 常量 |  |
| `EMPTY_APPROVALS_STORE` | 常量 | 服务没接上时用的空仓库。 |
| `allCards(data)` | 函数 |  |
| `pendingCards(data)` | 函数 | 等你批准的卡：新来的在上面。 |
| `decidedCards(data, limit)` | 函数 | 最近定下来的卡（批了、没批、自动放行、撤回、失效），新的在上面。 |
| `cardFor(data, approvalId)` | 函数 |  |
| `allPlans(data)` | 函数 |  |
| `pendingPlans(data)` | 函数 | 等你点头的计划；「接着改」退回的、重启后失效的不再算待批。 |
| `latestPlanFor(data, taskId)` | 函数 | 这件任务最近的一份计划，不管定没定；一份都没有返回 null。 |
| `planFor(data, taskId)` | 函数 | 时间线里的计划项用 taskId 与后端的计划对齐。 |

### `src/host/contracts/chat-composer.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ChatComposerDraft` | 接口 |  |
| `ChatComposerData` | 接口 |  |
| `EMPTY_CHAT_COMPOSER` | 常量 |  |
| `ChatComposerService` | 接口 |  |
| `CHAT_COMPOSER` | 常量 |  |

### `src/host/contracts/dispatch.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HostCommandUnavailableError` | 类 | 宿主给插件的派活命令通道：只负责转发和保留宿主侧白名单校验，不认 task-board 的测试钩子、不拼业务命令、不写插件文案。 |
| `dispatchCommand(op, payload)` | 函数 | op 单独传，payload 里的同名字段永远盖不掉它。 |

### `src/host/contracts/health.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HealthStatusText` | 类型 |  |
| `HealthLevel` | 类型 |  |
| `HealthCheckName` | 类型 |  |
| `HealthCheckItem` | 接口 |  |
| `HealthRowView` | 接口 |  |
| `HealthProgressView` | 接口 | 后端每查完一行报一次：已查几项、共几项、这一行。 |
| `HealthReportView` | 接口 |  |
| `HealthPhase` | 类型 | 界面阶段：没查过 / 正在查 / 查好了 / 整张卡没跑成。 |
| `HealthUiState` | 接口 |  |
| `HealthService` | 接口 |  |
| `HEALTH` | 常量 |  |

### `src/host/contracts/render-run.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RenderRunSend` | 接口 |  |
| `RENDER_RUN_SEND` | 常量 |  |

### `src/host/contracts/slots.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `REGION_IDS` | 常量 |  |
| `RegionId` | 类型 |  |
| `SlotProps` | 接口 |  |
| `SlotName` | 类型 |  |
| `SLOT_NAMES` | 常量 |  |
| `NavParams` | 接口 |  |
| `NavKind` | 类型 |  |

### `src/host/contracts/templates.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PromptTemplate` | 接口 |  |
| `TemplatesData` | 接口 |  |
| `EMPTY_TEMPLATES` | 常量 |  |
| `TemplatesService` | 接口 |  |
| `TEMPLATES` | 常量 |  |

### `src/host/contracts/timeline.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `TimelineItem` | 接口 | 时间线条目：用户的一句话，或成员一轮里的一段（回复、思考、工具调用、计划、用量、配置、压缩）。 |
| `WorkBlock` | 接口 | 一轮里的工具调用和计划收成的一段，交给执行条画。 |
| `isUserItem(item)` | 函数 |  |

### `src/host/contracts/workspace.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemberOption` | 接口 |  |
| `GroupView` | 接口 |  |
| `SessionView` | 接口 |  |
| `MessageMatch` | 接口 | 全文搜索命中的一句：在哪个对话、哪条消息，命中处前后各留一小段原文。 |
| `TimelineState` | 接口 |  |
| `EMPTY_TIMELINE` | 常量 |  |
| `MemberPause` | 接口 |  |
| `MemberPauseNotice` | 接口 |  |
| `QueuedMessage` | 接口 | 排队等发的一句：成员都回完了按顺序自动发。 |
| `ComposerDraft` | 接口 | 输入框里还没发的话：正文和附件，按对话各存一份，重启后还在。 |
| `EMPTY_DRAFT` | 常量 |  |
| `WorkspaceData` | 接口 |  |
| `EMPTY_WORKSPACE` | 常量 |  |
| `WorkspaceService` | 接口 |  |
| `WORKSPACE` | 常量 |  |
| `EMPTY_WORKSPACE_STORE` | 常量 | 服务没接上时用的空仓库：用法和真仓库一样，永远是空状态。 |
| `currentSessionId(data, groupId)` | 函数 | 群当前的对话：没归档的里面最近有动静的那个；还没说过话就是空串，第一句话会新开一个。 |
| `draftKeyOf(sessionId, groupId)` | 函数 | 草稿的键：有对话号用对话号；还没发第一句的新对话用「new:群编号」，和群后端同一个写法。 |
| `shownSessionId(data)` | 函数 | S24：中栏正在看哪个对话。临时新对话返回空串；否则用显式选中的，没选中就跟随群内最近未归档对话。 |
| `runningInGroup(data, groupId)` | 函数 |  |
| `MemberLook` | 接口 |  |
| `useMemberLook(service)` | 函数 | 成员编号 → 显示名和颜色：名字先看注册表，再看各群名单；颜色按注册表里的先后固定。服务没接上时名字就是编号。 |

### `src/host/define.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `Disposer` | 类型 |  |
| `ServiceRef` | 接口 | 服务引用：编号写成「提供方插件编号.名字」，宿主据此拦下冒名登记；type 只给类型推断用。 |
| `serviceRef(id)` | 函数 |  |
| `RegionMeta` | 接口 | 一栏叫什么：读屏念的区域名、窄屏页签上的字、中宽时右缘抽屉条上的字。 |
| `PageMeta` | 接口 | 整页工作区叫什么：左栏底部入口和页头写 label，命令面板列「打开 label」；id 在插件内唯一。 |
| `Badge` | 接口 | 一栏的件数：窄屏页签和抽屉条上显示，label 给读屏念。 |
| `Contribution` | 接口 |  |
| `AnyContribution` | 类型 |  |
| `CommandDefinition` | 接口 | 一条命令：命令面板照 label 搜、把 shortcut 写在右边，run 干活。 label 与菜单/按钮同名；shortcut 只在真有键位时写，没有就不写（不写占位）。 |
| `PluginHost` | 接口 | 宿主给插件的全部接口；插件拿不到 window.fengApp，也拿不到别的插件。 |
| `UiPluginDefinition` | 接口 |  |
| `definePlugin(definition)` | 函数 |  |

### `src/host/discover.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `discoverPlugins()` | 函数 |  |

### `src/host/frames.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `framePanels(bridge, getJson)` | 函数 |  |

### `src/host/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `definePlugin、serviceRef、Badge、Disposer、PluginHost` | 转出 | 从 ./define |
| `SlotProps` | 转出 | 从 ./contracts/slots |
| `isUserItem、TimelineItem、WorkBlock` | 转出 | 从 ./contracts/timeline |
| `currentSessionId、EMPTY_TIMELINE、EMPTY_WORKSPACE、EMPTY_WORKSPACE_STORE、draftKeyOf、EMPTY_DRAFT、runningInGroup、shownSessionId、useMemberLook、WORKSPACE、ComposerDraft、GroupView、MemberLook、MemberOption、MemberPause、MemberPauseNotice、MessageMatch、QueuedMessage、SessionView、TimelineState、WorkspaceData、WorkspaceService` | 转出 | 从 ./contracts/workspace |
| `allPlans、APPROVAL_KEYS、APPROVALS、cardFor、decidedCards、EMPTY_APPROVALS、EMPTY_APPROVALS_STORE、latestPlanFor、pendingCards、pendingPlans、planFor、ApprovalCard、ApprovalData、ApprovalStatus、PlanCardData、QuestionField` | 转出 | 从 ./contracts/approvals |
| `ACTIVITY_JUMP、requestOpenInbox、startActivity、ActivityItem` | 转出 | 从 ./contracts/activity |
| `RENDER_RUN_SEND、RenderRunSend` | 转出 | 从 ./contracts/render-run |
| `HEALTH、HealthCheckItem、HealthLevel、HealthPhase、HealthProgressView、HealthReportView、HealthRowView、HealthService、HealthStatusText、HealthUiState` | 转出 | 从 ./contracts/health |
| `CHAT_COMPOSER、EMPTY_CHAT_COMPOSER、ChatComposerData、ChatComposerDraft、ChatComposerService` | 转出 | 从 ./contracts/chat-composer |
| `EMPTY_TEMPLATES、TEMPLATES、PromptTemplate、TemplatesData、TemplatesService` | 转出 | 从 ./contracts/templates |
| `NoticeBar、NoticeBarProps` | 转出 | 从 ../components/status/NoticeBar |
| `ErrorNextSteps、NO_BUTLER_HINT、ErrorNextStepHandlers` | 转出 | 从 ../components/status/ErrorNextSteps |
| `HealthCard` | 转出 | 从 ../components/health/HealthCard |
| `HealthSettingsSection、HealthStatus` | 转出 | 从 ../components/health/HealthStatus |
| `useHealthCard` | 转出 | 从 ../components/health/useHealth |
| `acceptProgress、acceptReport、beginCheck、createHealthStore、failCheck、onlyNotInstalled、summaryLine` | 转出 | 从 ../components/health/store |
| `HostCommandUnavailableError` | 转出 | 从 ./contracts/dispatch |
| `asDict、count、list、text、Dict` | 转出 | 从 ./kit/read |
| `createStore、useStore、StoreApi` | 转出 | 从 ./kit/store |
| `baseName、clock、dayLabel、elapsed、memberDisplayName、messageOf、sealText、senderNameParts、shortName、shortPath` | 转出 | 从 ./kit/format |
| `Icon、TOOL_ICONS` | 转出 | 从 ./kit/icons |
| `Markdown` | 转出 | 从 ./kit/Markdown |
| `RevealContext、useDisclosure` | 转出 | 从 ./kit/reveal |
| `openPreview、previewKindOf` | 转出 | 从 ../components/preview/store |
| `useNow` | 转出 | 从 ./kit/now |
| `Slot、useFocusTarget、useHost、usePortableState、useRequiredService、useService` | 转出 | 从 ./react |
| `Dialog、Popover` | 转出 | 从 ../components/preview/overlay |
| `DialogCloseX` | 转出 | 从 ../components/DialogCloseX |
| `PathLink` | 转出 | 从 ./kit/path-link |
| `fileSizeText、pathForFile、splitAttachments、withAttachments、Attachment` | 转出 | 从 ./kit/attachments |
| `useVirtualizer` | 转出 | 从 @tanstack/react-virtual |
| `ControlledFileAction` | 类型 | 受控文件动作：插件只给来源名和文件标识，壳按来源校验过才打开、定位或复制位置。 |
| `controlledFileCommand(source, id, action)` | 函数 |  |
| `getSettings()` | 函数 | 设置读写：插件只给要改的键，具体落在哪份设置文件由外壳定。 |
| `patchSettings(values)` | 函数 |  |
| `pickFolder(title)` | 函数 | 系统选文件夹窗口：选好回路径，取消回空串。 |
| `knowledgeCommand(payload)` | 函数 | 资料库自己的后端命令：图谱、图片搜索都走这一条。 |
| `KnowledgePassage` | 接口 |  |
| `KnowledgeSemanticStatus` | 类型 |  |
| `KnowledgePassagesResult` | 接口 |  |
| `knowledgePassagesCommand(payload)` | 函数 |  |
| `knowledgeRecommendCommand(payload)` | 函数 |  |
| `requestMemoryDraft(text, label)` | 函数 | 往记忆管理送一段草稿：外壳监听这个事件，插件不直接读记忆页。 |
| `SessionExportResult` | 类型 |  |
| `exportSession(sessionId)` | 函数 |  |
| `worktreesCommand(payload)` | 函数 | 撤回中心要用工作副本、记忆两边的撤回引擎，对话组的恢复也走命令：两个引擎留在各自插件，只经这几条调。 |
| `memoryCommand(payload)` | 函数 |  |
| `groupsCommand(payload)` | 函数 |  |
| `onPluginEvent(listener)` | 函数 | 撤回中心同时听工作副本和记忆两边的状态：一个插件只跟一个后端，这里给一条不按后端编号过滤的监听。 |

### `src/host/kit/activity-store.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `InboxKind` | 类型 |  |
| `ActivityItem` | 接口 |  |
| `UsageRow` | 接口 |  |
| `MemberEnv` | 接口 | 成员会话当前的环境：群后端把 acp-driver 的 session/env 转进 groups/state 的 env，按成员记最新一份。 |
| `ActivityState` | 接口 |  |
| `applyActivityEvent(type, event)` | 函数 | 事件落地：真事件和测试事件走同一条路，保证 e2e 造出来的状态和线上一致。 |
| `startActivity(host)` | 函数 | 只在插件装上时调一次；卸下时退订，避免热重载重复接事件。 |
| `kindOf(value)` | 函数 |  |
| `useActivityItems()` | 函数 |  |
| `useActivityUndo()` | 函数 |  |
| `useActivityOpenRequest()` | 函数 |  |
| `useUsageRow(memberId)` | 函数 |  |
| `useNoUsage(memberId)` | 函数 |  |
| `useCompactCount(memberId)` | 函数 |  |
| `useUsageByMember()` | 函数 |  |
| `useMemberEnv()` | 函数 |  |
| `useNoUsageMembers()` | 函数 |  |
| `useGroupNames()` | 函数 |  |
| `activityState()` | 函数 |  |
| `markRead(ids)` | 函数 | 只写本地 read 快照，同时记住这一批 id 给撤销条。 |
| `undoRead()` | 函数 |  |
| `discardUndo()` | 函数 |  |
| `requestOpenInbox()` | 函数 | 命令面板的「通知」：浮层自己订阅这个数，看见涨了就打开。 |
| `formatCount(value)` | 函数 | 一万以上写「12.4 万」，末尾 .0 去掉，跟规格和时间线同一套写法。 |
| `percent(row)` | 函数 |  |
| `formatCost(row)` | 函数 | 金额只在成员真报时出现：前面写明是花费；没报币种就说清，不让人对着一个数字猜。 |

### `src/host/kit/attachments.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `Attachment` | 接口 | 附件跟着这句话走，不上传：正文后面空一行，每个附件一行「[附件:名字:完整路径]」，成员照路径去读；时间线上再拆出来画成芯片。Windows 文件名里没有冒号，路径里的盘符冒号不影响拆。 |
| `withAttachments(body, files)` | 函数 |  |
| `splitAttachments(text)` | 函数 | 从一句话末尾拆出附件行；没有附件时正文原样返回。 |
| `fileSizeText(bytes)` | 函数 | 大小写到 B、KB、MB，数和单位之间空一格。 |
| `pathForFile(file)` | 函数 | 选的、拖进来的文件在本机的完整位置；拿不到回空串，芯片标红、发送按钮说明原因。 |

### `src/host/kit/format.ts`

界面上的时间、时长、路径、成员色、印章字和错误提示：纯函数，单测直接测。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `messageOf(error)` | 函数 | 主进程转过来的错误前面带着通道名，界面只留后面那句人话；没有中文的英文报错先换成人话。 |
| `memberColor(memberId, catalog)` | 函数 | 成员色跟着成员走，不跟着群走：按成员在注册表里的先后取色，同一个成员在哪个群、哪一栏都是同一个颜色；注册表里没有的（比如老消息里的成员）按编号散列取色。 |
| `sealText(label)` | 函数 | 印章上的字：中文取第一个字；英文多词取各词首字母（Claude Code → CC），单词取前两个字母。 |
| `shortName(label)` | 函数 | 时间线左栏那一小格放不下长名字：去掉末尾括号里的注释（假成员（M5） → 假成员），全名放在提示里。 |
| `senderNameParts(name)` | 函数 | 时间线左栏名字切段（规格 03 第 44 行）：英文按空格和小写接大写处切成词，词内不断；其余字符一个一段，中文在字间换行。AlexandriaMontgomery → Alexandria、Montgomery。 |
| `memberDisplayName(candidate, memberId)` | 函数 | 成员显示名：名单里查不到（被移走或测试注入的假编号）时写「已移走的成员」，不露内部编号。 |
| `clock(at)` | 函数 | 消息旁边的时刻：14:26。 |
| `dayLabel(at, now)` | 函数 | 列表里的日子：今天写时刻，昨天写「昨天」，今年写月-日，更早写年-月-日。 |
| `elapsed(ms)` | 函数 | 用时：12 秒、2 分 14 秒、1 小时 5 分。 |
| `shortPath(path)` | 函数 | 路径太长时留最后三段，前面用「…/」代替；完整路径放提示和读屏文案里。 |
| `baseName(path)` | 函数 | 路径的最后一段：工作副本、文件名只显示名字。 |

### `src/host/kit/icons.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `IconName` | 类型 |  |
| `TOOL_ICONS` | 常量 | 工具类别对应的图标：读、改、删、跑、搜、联网各一个，不随场景换。 |
| `Icon({…})` | 函数 |  |

### `src/host/kit/Markdown.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `Markdown({…})` | 函数 | 成员回复按 Markdown 排：段落、列表、代码块、表格；边生成边重排。 |

### `src/host/kit/member-icons.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `memberIcon(memberId)` | 函数 | 成员编号对应的头像地址；编号带后缀的（例如 antigravity-claude）按前缀认。没有就是空串。 |

### `src/host/kit/now.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useNow(active)` | 函数 | 正在跑的东西每秒走一次表：折叠成一行时也看得出它还活着。 |

### `src/host/kit/path-link.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `PathLink({…})` | 函数 | 点得开的本机路径（规格 01 第 92 行）：单击能预览的进预览，别的交默认程序，能直接执行的类型只在文件夹里显示；右键、菜单键或 Shift+F10 出菜单：在预览里看、打开、在文件夹中显示、复制路径。相对路径不知道相对谁，只显示、不能点。 |

### `src/host/kit/read.ts`

从基座推来的事件里逐项读值：读不到就给安全默认值，后端多加字段不影响界面，少了字段界面照常画。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `Dict` | 类型 | 从基座推来的事件里逐项读值：读不到就给安全默认值，后端多加字段不影响界面，少了字段界面照常画。 |
| `asDict(value)` | 函数 |  |
| `text(value, fallback)` | 函数 |  |
| `count(value, fallback)` | 函数 |  |
| `list(value)` | 函数 |  |

### `src/host/kit/reveal.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RevealContext` | 常量 | 把刚展开的内容露出来。时间线里由 Timeline 换成「先让虚拟列表量好这一行，再滚到看得见」；不在时间线里就直接滚到看得见。 |
| `useDisclosure(initial)` | 函数 | 点开、收起的一块。点开时先把内容画出来再滚到看得见：贴着底展开最后一条，不会只露出它的尾巴。由别的状态自动打开（比如某一步没成）时不滚，免得抢走正在读的位置。 |

### `src/host/kit/store.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `createStore` | 转出 | 从 zustand/vanilla |
| `useStore` | 转出 | 从 zustand |
| `useShallow` | 转出 | 从 zustand/react/shallow |
| `ReadonlyStore` | 类型 | 服务对外给的仓库：能读当前值、能订阅变化，改不了。 |

### `src/host/react.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RuntimeProvider({…})` | 函数 |  |
| `useRuntime()` | 函数 |  |
| `useRuntimeState(selector)` | 函数 |  |
| `useRegion(region)` | 函数 |  |
| `useHost()` | 函数 | 插件组件里拿自己的 PluginHost。 |
| `useService(ref)` | 函数 |  |
| `usePortableState()` | 函数 | 停写（移动硬盘断开）状态：从宿主的便携状态接口拿，重连后自动恢复。 |
| `useRequiredService(ref)` | 函数 | 插件定义里 requires 写了的服务：装上时一定有。 |
| `useFocusTarget(prefix)` | 函数 | 等着落焦点的目标里前缀对得上的那个（去掉前缀后的部分）；焦点落好或找不到目标时调 done。 |
| `PageEntry` | 接口 | 整页工作区一页：哪份贡献、叫什么。 |
| `usePages()` | 函数 | 列出插件放进 app.page 的整页工作区；没写 page 的贡献不算，启动失败的也不出入口。 |
| `PageSlot({…})` | 函数 | 只画 app.page 里的那一页；那页的插件卸掉了就什么也不画，由调用方关掉。 |
| `Slot({…})` | 函数 | 插槽：按先后画出各插件放进来的组件；separator 夹在相邻两份中间。 |
| `RegionBadge({…})` | 函数 | 某一栏的件数：由给这一栏起名的插件报；没人报或报的时候出错，就当没有件数。 |
| `RootBoundary` | 类 | 整个界面的最后一道：宿主自己画崩了才到这里，给一个重新加载。 |

### `src/host/runtime.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HostBridge` | 接口 | 宿主用到的预加载接口；单测里换成假的。 |
| `PluginStatus` | 类型 |  |
| `SlotEntry` | 类型 |  |
| `ActiveEntry` | 类型 |  |
| `RegionView` | 接口 |  |
| `CommandView` | 接口 | 命令面板照这份清单列命令：编号、谁登记的、显示什么、右边写哪个键。 |
| `RuntimeState` | 接口 |  |
| `HostRuntime` | 接口 |  |
| `RuntimeOptions` | 接口 |  |
| `fetchJson(url)` | 函数 | 取基座的一个只读地址，按 JSON 读回来。 |
| `createHostRuntime(options)` | 函数 |  |

### `src/layout.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `LayoutMode` | 类型 |  |
| `WIDE_MIN` | 常量 |  |
| `MEDIUM_MIN` | 常量 |  |
| `effectiveLayoutWidth(cssWidth, textScale)` | 函数 | 等效布局宽度只按文字缩放折算，系统 DPI 不进这条公式（规范 3.4）。 |
| `layoutForWidth(cssWidth, textScale)` | 函数 |  |

### `src/lib/utils.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `cn` | 转出 | 从 cn |

### `src/main.tsx`

### `src/panel-lifecycle.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `HiddenPanelRetainer` | 接口 |  |
| `createHiddenPanelRetainer(options)` | 函数 | 面板切走先保活（滚动位置和表单状态还在），超过约定时间才真正销毁。 |

### `src/plugin-sizing.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `ResizeSize` | 接口 |  |
| `resizeParams(w, h)` | 函数 |  |
| `applyResizeHeight(current, params, maxHeight)` | 函数 |  |
| `ResizeReporterOptions` | 接口 |  |
| `createResizeReporter(options)` | 函数 | ResizeObserver 的回调节流：只把最后一次尺寸放进消息，不回读接收方布局。 |

### `src/states.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `EmptyKind` | 类型 |  |
| `ErrorLevel` | 类型 |  |
| `EmptyView` | 接口 |  |
| `ErrorView` | 接口 |  |
| `loadingLabel(elapsedMs)` | 函数 |  |
| `emptyState(kind, keyword)` | 函数 |  |
| `errorLayer(level, code, message)` | 函数 | 界面只显示错误码与一句人话，不显示堆栈（工程约定 02-11）。 |

### `src/theme-injection.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `InjectedTheme` | 类型 |  |
| `themeTokensFor(css, theme, packageId, overrides)` | 函数 | 宿主是令牌的唯一来源：把本主题包的值挑出来换成 --pa-* 交给插件。 overrides 是设置里「实时改设计」的原文，和宿主页面同一份换算，插件面板跟着一起变。 |
| `buildTokenStyle(css, theme, packageId, overrides)` | 函数 | 整份令牌只挂在 :root 上：插件不用先对上 data-theme 之类的属性，收到就生效。 |
| `ThemeReporterOptions` | 接口 |  |
| `createThemeReporter(options)` | 函数 | 切主题只发新消息，不重载 iframe；targetOrigin 永远显式写插件自己的 origin。 |

### `vite.config.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 |  |
