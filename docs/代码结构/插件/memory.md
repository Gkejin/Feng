# memory

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/memory`（包名 `@feng/memory`）

记忆管理：便签读写、撤销、容量、首句拼装、引用回链、同步、体检与会话复盘。

为什么这么做、怎么用：[README](../../../plugins/memory/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 记忆管理 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `citations`、`compose` |
| 要用的服务 | `memory:store`、`memory:rules`、`settings:service` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default()` | 函数 | M11 记忆面板只给后端状态留接口，界面阶段再做面板。 |

### `client/ui/folder-groups.ts`

记忆页左栏把规则、项目资料按所在文件夹分组：插件给的名字是从记忆文件夹算起的相对位置（/ 分隔）。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `FolderGroup` | 接口 | 记忆页左栏把规则、项目资料按所在文件夹分组：插件给的名字是从记忆文件夹算起的相对位置（/ 分隔）。 |
| `baseName(name)` | 函数 | 最后一段：「记忆/AI应用专属规则/Claude-Code.md」→「Claude-Code.md」。 |
| `sectionOf(rule)` | 函数 | 一份规则归左栏哪一格：核心记忆（插件标了 isCore）不管挪没挪进「记忆」都归「通用记忆」，别的最外层文件也归它（都返回空串）；其余照第一层文件夹名，比如「记忆」「经验」。 |
| `groupByFolder(items)` | 函数 | 按所在文件夹分组；组的先后按第一次出现的先后，组里保持原来的顺序。 |
| `ProjectGroup` | 接口 |  |
| `groupByProject(items, projectsFolder)` | 函数 | 项目资料按项目分组：「项目/风/方案/总体.md」归「风」，显示「方案/总体.md」。 |

### `client/ui/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 |  |

### `client/ui/memory-hash.ts`

记忆页的深链：#/memory/<种类>/<编码过的值>，可带 /L<行号>；值编码过，里面不会有裸斜杠。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemoryPageTarget` | 接口 | 记忆页的深链：#/memory/<种类>/<编码过的值>，可带 /L<行号>；值编码过，里面不会有裸斜杠。 |
| `memoryHash(kind, value, line)` | 函数 |  |
| `parseMemoryHash(hash)` | 函数 |  |
| `lineRange(text, line)` | 函数 | 第几行在整段文字里从哪到哪；行号超出就落到最后一行。 |

### `client/ui/MemoryHomeChoice.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemoryHomeChoiceDialog({…})` | 函数 | 第一次打开不再拦着先选记忆：「我的」是空的、规则路径也没设过时，后台直接新建一份空白的，再在中栏顶上出一张可关的小卡，说清记在哪、以前用过别的记忆文件夹也能换。关掉记在本机，不再出现。依据：项目/风/调研/界面参考/首次打开/首次打开.md「定下的做法」第 4 条。 |
| `MemoryHomeCard()` | 函数 | 插槽里的这份：连上基座才去问记忆接在哪，连接状态由宿主给。 |

### `client/ui/MemoryOverlay.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `openMemory(target)` | 函数 | 打开记忆页；已经开着就只换开到哪一处，不重记打开前的位置。 |
| `openMemoryDraft(label, content)` | 函数 | 打开记忆页并把递来的那段填进一条新便签；页面填好就清掉，不会重复填。 |
| `openMemoryFromHash(hash)` | 函数 | 深链进来的：#/memory/… 交给记忆页，别的地址不动；地址照原样留着，不改写成去掉行号的样子。 |
| `closeMemory(restoreFocus)` | 函数 | 关页：地址退回打开前的样子，焦点还给打开它的那个按钮；别的页要开时让位，焦点留给新页。 |
| `MemoryOverlay()` | 函数 | 记忆页本体：桥照宿主给的接口搭，页里的命令、事件和设置读写都走它。 |

### `client/ui/MemoryPage.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `lineRange、memoryHash、parseMemoryHash` | 转出 | 从 ./memory-hash |
| `MemoryPageTarget` | 转出 | 从 ./memory-hash |
| `MemoryPage({…})` | 函数 | 独立记忆管理页：三栏同屏，便签、规则、项目资料都在这里读、改、搜。纸面头三个动作：「同步」展开同步到哪些 AI 客户端和远程仓库，「检查」展开规则体检、对话复查和 Magpie 建议，「提交」把手上的改动写回去；没有改动时「提交」按不下去。 |

### `client/ui/MemorySyncBlock.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemorySyncBlock()` | 函数 | 设置页「成员」末尾那块：同步到哪些 AI 客户端、上次同步的结果。数据照旧问记忆插件自己的后端；ready 可能在本块挂载前就发过，所以用 clients 命令补一次当前快照。 |

### `client/ui/MemorySyncClients.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemorySyncClientsProps` | 接口 |  |
| `MemorySyncClients({…})` | 函数 | 成员状态页只展示记忆插件回包的同一份客户端检测与同步结果。 |

### `client/ui/MemoryTools.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemoryCheckTools({…})` | 函数 | 「检查」展开的结果：规则体检（每处能定位到原文那一行）、对话复查（几个对话反复说的结论，点了才记）、 Magpie 的待确认建议（只读，点了才记）。三样都不自动改记忆。 |
| `MemorySyncTools({…})` | 函数 | 「同步」展开的：同步到哪些 AI 客户端、上次同步每一步的结果、远程仓库。 |

### `client/ui/model.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MemoryHealthReport` | 类型 |  |
| `MemorySyncResult` | 类型 |  |
| `MemorySessionReview` | 类型 |  |
| `MemoryMagpieCandidate` | 类型 |  |
| `MemoryClientStatus` | 类型 |  |
| `MemoryRemoteSyncResult` | 类型 |  |

### `client/ui/RemoteSync.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `RemoteSyncPanelProps` | 接口 |  |
| `RemoteSyncPanel({…})` | 函数 | 远程 Git 同步：地址与自动推开关存设置；失败时按六步列出哪一步卡住、怎么修。 |

### `client/ui/search-keys.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `searchesOnKey(key, composing)` | 函数 | 全文搜索框按回车就搜；输入法选字时的回车是选字，不算，免得拿半截拼音去搜。 |
| `searchAllowed(query, busy)` | 函数 | 全文搜索能不能发：写了字、页上没别的事在忙（含正在搜）才发，免得连点发两次。 |

### `client/ui/session.ts`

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

### `ignored-conclusions.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `IGNORED_CONCLUSIONS_FILE` | 常量 |  |
| `parseIgnoredConclusions(text)` | 函数 | 坏文件按空清单处理：忽略记录只是偏好，不能让复查因它崩掉。 |
| `readIgnoredConclusions(fs, dataDir)` | 函数 |  |
| `ignoreConclusions(fs, dataDir, ids)` | 函数 |  |
| `filterIgnoredSuggestions(suggestions, ignoredIds)` | 函数 |  |

### `local-sync.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `detectClients(ctx, settingsValues)` | 函数 |  |
| `disabledSync(directory)` | 函数 |  |
| `buildSyncContent(blocks)` | 函数 | 本机同步文件和远程仓库共用同一份正文，避免两边格式走散。 |
| `syncMemory(ctx, memoryStore, settingsValues)` | 函数 |  |

### `remote-sync.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `REMOTE_FILE_NAME` | 常量 | 远程工作副本里只放这一个文件；文件名与本机同步文件一致，便于用户自己看。 |
| `REMOTE_WORKDIR_NAME` | 常量 | 工作副本放在插件私有数据目录下，不碰用户的同步目录和真实仓库。 |
| `parseRemoteUrl(raw)` | 函数 | 地址校验：只收明确的 Git 地址写法，带用户名、口令或令牌的一律拒绝。返回 code 供体检和界面区分「没填」「带凭据」「写法不认识」。 |
| `hintForGitFailure(text)` | 函数 | 按 git 的报错分诊，界面直接用这句话告诉用户改哪里。 |
| `remoteProblem(message, hint, at)` | 函数 | 插件没拿到受控执行或数据目录时也回同一形状，界面不用分两套。 |
| `syncMemoryToRemote(deps, options)` | 函数 | 跑一次远程同步。所有预期失败都收进 steps 里回包，不抛异常；调用方负责串行调用，避免同一工作副本上并发抢 .git/index.lock。 |

### `rules-health.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `checkRuleDocuments(documents, exists, options)` | 函数 | options.rootEntries：规则文件所在目录第一层的文件和文件夹名，反引号里的相对路径第一段要对得上才查。 |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default(ctx, resources)` | 函数 |  |

### `session-review.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `msUntilHour(hour, now)` | 函数 | 离下一次到这个钟点（整点）还有多久；今天这个钟点已经过了就排到明天。 |
| `reviewOptionsFrom(settingsValues)` | 函数 | 复查的参数：回看几天、几个会话说过算反复；设置里没写或写坏了按默认 7 天、3 个会话。 |
| `REVIEW_FILE_LIMIT` | 常量 | 一次复查最多读几份会话。 |
| `pickRecentSessionFiles(entries, now, lookbackDays, limit)` | 函数 | 挑这次要读的会话文件：只要回看范围里改动过的，最新的排前面，最多 limit 份。 entries：[{ name, modifiedAt }]，modifiedAt 是文件最后改动的时刻（毫秒）。 |
| `reviewSessions(sessions, now, options)` | 函数 |  |

### `state.mjs`

M11 记忆三层纯逻辑：成员设置、便签键、首句拼装与容量阈值。这里不读盘、不执行命令；调用方把规则文本和设置值作为纯数据传进来。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `shareAcrossGroups(settings)` | 函数 |  |
| `loadRules(settings)` | 函数 |  |
| `memoryStorageGroupId(scope, groupId, settings)` | 函数 | group 记忆按群存；member 记忆按设置决定是「成员编号」还是「成员编号+群编号」。 |
| `CITATION_NOTE` | 常量 | M19 引用说明原文：首条消息末尾固定追加，前端只渲染、不改字。 |
| `composeFirstMessage(input)` | 函数 |  |
| `createCitationService(memoryStore)` | 函数 | M19 引用回链服务：只读便签，不删不改。块没了、行号超了、版本变了都不抛错，回包里带能回到的最近版本。 |
| `checkCapacity(text, limitBytes, limitLines)` | 函数 | 写前容量检查：超任一上限直接拒，报错里带超了多少。 |
