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

## 事件

发出的事件（`ctx.emit`）：

- `memory/state`（`server/index.mjs:1344`）

订阅的事件（`ctx.on`）：

- `memory/command`（`server/index.mjs:1817`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default()` | 函数 | 2 | M11 记忆面板只给后端状态留接口，界面阶段再做面板。 |

### `client/ui/feng-prompt-items.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FENG_PROMPT_GROUP` | 常量 | 11 |  |
| `FENG_PROMPT_PREVIEW` | 常量 | 14 | 「预览整份」那一项的值；宿主那边同名常量 PREVIEW_SECTION 也是这个。 |
| `FengPromptItem` | 接口 | 19 |  |
| `FENG_PROMPT_ITEMS` | 常量 | 24 |  |
| `isEditableFengSection(name)` | 函数 | 30 |  |
| `fengPromptTitle(name)` | 函数 | 35 | 右边标题：一段写段名，预览写整份。 |
| `fengSectionNote(name)` | 函数 | 40 | 右边标题下那行的说明：照左栏那句写；预览写它带了什么。 |
| `MEMORY_SIDE_GROUPS` | 常量 | 46 | 左栏各组从上到下的顺序。 |
| `MemorySideGroup` | 类型 | 57 |  |
| `MEMORY_FOLDER_GROUPS` | 常量 | 60 | 这五格的内容都从记忆文件夹里读：没接文件夹时它们只剩空标题。 |
| `MEMORY_FOLDER_MISSING` | 常量 | 69 | 没接文件夹时，五格换成的那一格。 |
| `sideGroupsShown(folderMissing)` | 函数 | 75 | 左栏按什么顺序出哪几格：没接记忆文件夹、这五格也都没东西时，不再一个个出空标题，在第一格的位置合成一句说明；接上了照旧逐格出。 |

### `client/ui/folder-groups.ts`

记忆页左栏把规则、项目资料按所在文件夹分组：插件给的名字是从记忆文件夹算起的相对位置（/ 分隔）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FolderGroup` | 接口 | 5 | 记忆页左栏把规则、项目资料按所在文件夹分组：插件给的名字是从记忆文件夹算起的相对位置（/ 分隔）。 |
| `baseName(name)` | 函数 | 12 | 最后一段：「记忆/AI应用专属规则/Claude-Code.md」→「Claude-Code.md」。 |
| `sectionOf(rule)` | 函数 | 20 | 一份规则归左栏哪一格：核心记忆（插件标了 isCore）不管挪没挪进「记忆」都归「通用记忆」，别的最外层文件也归它（都返回空串）；其余照第一层文件夹名，比如「记忆」「经验」。 |
| `groupByFolder(items)` | 函数 | 31 | 按所在文件夹分组；组的先后按第一次出现的先后，组里保持原来的顺序。 |
| `ProjectGroup` | 接口 | 44 |  |
| `groupByProject(items, projectsFolder)` | 函数 | 52 | 项目资料按项目分组：「项目/风/方案/总体.md」归「风」，显示「方案/总体.md」。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 49 |  |

### `client/ui/memory-hash.ts`

记忆页的深链：#/memory/<种类>/<编码过的值>，可带 /L<行号>；值编码过，里面不会有裸斜杠。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemoryPageTarget` | 接口 | 3 | 记忆页的深链：#/memory/<种类>/<编码过的值>，可带 /L<行号>；值编码过，里面不会有裸斜杠。 |
| `memoryHash(kind, value, line)` | 函数 | 11 |  |
| `parseMemoryHash(hash)` | 函数 | 15 |  |
| `lineRange(text, line)` | 函数 | 35 | 第几行在整段文字里从哪到哪；行号超出就落到最后一行。 |

### `client/ui/memory-home-choice.ts`

第一次打开时「问记忆接在哪 → 要不要建空白的」：后台刚连上时记忆插件可能还没装好，问不到不算失败，隔几秒再问，几次都问不到才说查不到；只有确实要建（needsChoice）又建不成，才叫人去重选。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `HOME_RETRY_DELAYS_MS` | 常量 | 9 | 问不到状态时隔多久再问：2 秒、5 秒、10 秒，共再问三次。 |
| `HomeOutcome` | 类型 | 11 |  |
| `HomeDeps` | 接口 | 21 |  |
| `settleMemoryHome(deps, delays)` | 函数 | 31 | 走一遍：问到为止（最多再问三次），要建就建。卡片卸了回 null。 |
| `HOME_UNKNOWN_TEXT` | 常量 | 62 | 查不到状态时那句。 |
| `homeCreateFailedText(reason)` | 函数 | 65 | 建不成时那句：记忆的设置在记忆页右上角「设置」里。 |

### `client/ui/memory-sync-text.ts`

记忆页「同步到其他 AI 应用」一块的说明和同步成功那行。勾上的 AI 应用写进通用记忆加这家的专属规则，不依赖记忆同步目录；没设目录时成功结果里的路径是空串，这时成功那行写「已同步到勾上的 AI 应用」，不写空文件名。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SYNC_CLIENTS_EXPLAIN` | 常量 | 8 | 「同步到其他 AI 应用」标题下的说明。 |
| `SYNCED_TO_CLIENTS` | 常量 | 12 | 没设记忆同步目录、只同步了 AI 应用时，成功那行的话。 |
| `SyncedLine` | 类型 | 14 |  |
| `syncedLine(path)` | 函数 | 19 | 同步成功那行写什么：路径是空的写「已同步到勾上的 AI 应用」，有路径照旧写到哪个文件。 |

### `client/ui/MemoryHomeChoice.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemoryHomeChoiceDialog({…})` | 函数 | 18 | 第一次打开不再拦着先选记忆：「我的」是空的、规则路径也没设过时，后台直接新建一份空白的，再在中栏顶上出一张可关的小卡，说清记在哪、以前用过别的记忆文件夹也能换。关掉记在本机，不再出现。依据：项目/风/调研/界面参考/首次打开/首次打开.md「定下的做法」第 4 条。 |
| `MemoryHomeCard()` | 函数 | 154 | 插槽里的这份：连上基座才去问记忆接在哪，连接状态由宿主给。 |

### `client/ui/MemoryOverlay.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `openMemory(target)` | 函数 | 36 | 打开记忆页；已经开着就只换开到哪一处，不重记打开前的位置。 |
| `openMemoryDraft(label, content)` | 函数 | 50 | 打开记忆页并把递来的那段填进一条新便签；页面填好就清掉，不会重复填。 |
| `openMemoryFromHash(hash, previousHash)` | 函数 | 59 | 深链进来的：#/memory/… 交给记忆页，别的地址不动；地址照原样留着，不改写成去掉行号的样子。原来关着的（比如设置里点「去记忆管理」），记下改地址前在哪、焦点在谁身上，关页时退回去。 |
| `closeMemory(restoreFocus)` | 函数 | 71 | 关页：地址退回打开前的样子，焦点还给打开它的那个按钮；别的页要开时让位，焦点留给新页。 |
| `MemoryOverlay()` | 函数 | 84 | 记忆页本体：桥照宿主给的接口搭，页里的命令、事件和设置读写都走它。 |

### `client/ui/MemoryPage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `lineRange、memoryHash、parseMemoryHash` | 转出 | 84 | 从 ./memory-hash |
| `MemoryPageTarget` | 转出 | 85 | 从 ./memory-hash |
| `MemoryPage({…})` | 函数 | 334 |  |

### `client/ui/MemorySyncBlock.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemorySyncBlock()` | 函数 | 15 | 设置页「成员」末尾那块：同步到哪些 AI 客户端、上次同步的结果。数据照旧问记忆插件自己的后端；ready 可能在本块挂载前就发过，所以用 clients 命令补一次当前快照。 |

### `client/ui/MemorySyncClients.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `syncReasonText(raw, empty)` | 函数 | 30 | 记忆插件回的原因可能是几段用「；」连起来的：逐段换成人话，重复的只留一段；空的写 empty。 |
| `MemorySyncClientsProps` | 接口 | 48 |  |
| `MemorySyncClients({…})` | 函数 | 55 | 成员状态页只展示记忆插件回包的同一份客户端检测与同步结果。 |

### `client/ui/MemoryTools.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemoryCheckTools({…})` | 函数 | 76 | 「检查」展开的结果：规则体检（每处能定位到原文那一行）、对话复查（几个对话反复说的结论，点了才记）、 Magpie 的待确认建议（只读，点了才记）。三样都不自动改记忆。 |
| `MemorySyncTools({…})` | 函数 | 284 | 「同步」展开的：同步到哪些 AI 客户端、上次同步每一步的结果、远程仓库。 |

### `client/ui/model.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemoryHealthReport` | 类型 | 5 |  |
| `MemorySyncResult` | 类型 | 6 |  |
| `MemorySessionReview` | 类型 | 7 |  |
| `MemoryMagpieCandidate` | 类型 | 8 |  |
| `MemoryClientStatus` | 类型 | 9 |  |
| `MemoryRemoteSyncResult` | 类型 | 10 |  |
| `MemoryComposeParts` | 类型 | 16 | 「下次新对话会带上」总览：照服务端 compose 回的拆好清单（composeParts）写，不在界面另拼一遍。规格见记忆仓库 项目/风/调研/界面参考/记忆页/记忆页.md 第 4 节①。 |
| `CARRY_TASK_PLACEHOLDER` | 常量 | 19 | 预览第一条时任务正文那段的占位，不发出去。 |
| `CARRY_TASK_LINE` | 常量 | 22 | 展开后最后一行。 |
| `CARRY_ASIDE` | 常量 | 25 | 展开后的灰字：哪些不进第一条消息。 |
| `FENG_PROMPT_ASIDE` | 常量 | 29 | 展开后的灰字：风自己的系统提示词另在一处。 |
| `carrySummary(parts)` | 函数 | 41 | 收起时那一行。 |
| `carryRows(parts)` | 函数 | 59 | 展开后分行列的清单，最后一行是任务正文。 |
| `CarryGroup` | 接口 | 79 |  |
| `defaultCarryPick(groups, activeGroupId)` | 函数 | 85 | 展开时默认选的小组和成员：主窗口当前打开的小组和它的第一个成员，取不到就选第一个。 |
| `SavedKind` | 类型 | 94 | 保存的是哪一类文件：便签、通用记忆（进第一条消息）、别的（经验、项目这类不进第一条）。 |
| `CarryNotice` | 接口 | 96 |  |
| `savedNotice(kind, loadRules)` | 函数 | 103 | 保存后的提示。 |
| `toggledNotice(next)` | 函数 | 117 | 切「新对话带上通用记忆」之后的提示。 |
| `noticeLifetimeMs(notice)` | 函数 | 127 | 提示条几秒后自己收；带「打开」按钮的多留一会儿。 |
| `DiffLine` | 接口 | 136 | 记忆页文件「修改记录」、清空确认和冲突提示的说法与按行对比。规格见记忆仓库 项目/风/调研/界面参考/记忆页/记忆页.md 第 4 节②。按行对比的算法和 apps/ui 设置页那份 lineDiff 同一个做法；插件引不到外壳的代码，这里留一份。 |
| `DiffGap` | 接口 | 142 | 折起来的一段没变的行：只写有几行。 |
| `lineDiff(before, after)` | 函数 | 152 | 逐行比：照原来的顺序列出没变的、少了的、多了的；改了一行算少一行、多一行。 |
| `collapseDiff(lines, context)` | 函数 | 189 | 没变的行只留改动前后各 context 行，中间折成一段「没变的 N 行」，跟撤回中心一样。 |
| `needsClearConfirm(before, after)` | 函数 | 217 | 原来有内容、要存成空的，先确认。 |
| `clearConfirmText(name)` | 函数 | 221 |  |
| `SAVE_CONFLICT_TEXT` | 常量 | 226 | 保存时发现被别处改过（文件和便签一样）。 |
| `RESTORE_VERSION_CONFIRM` | 常量 | 229 | 「回到这一版…」的确认。 |
| `fileVersionSummary(version)` | 函数 | 232 | 修改记录里一版的摘要：几行几字。 |

### `client/ui/note-delete.ts`

记忆页「删除便签」的说法：按钮字、删后提示、冲突和失败时的话。写成纯函数，单测直接引。删了不弹确认框，删后提示条带「撤回」；撤回走撤回中心「记忆」段同一条路（memory 的 undo 命令）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `deleteButtonText(dirty)` | 函数 | 7 | 有没保存的改动时把后果写在按钮上，点之前就看得到。 |
| `deletedNoticeText(label)` | 函数 | 12 | 删掉以后提示条那句。 |
| `DELETE_CONFLICT_TEXT` | 常量 | 18 | 删的时候版本对不上：别处刚改过。 |
| `deleteFailedText(reason)` | 函数 | 21 | 别的原因没删成。 |
| `restoreFailedText(label, reason)` | 函数 | 27 | 撤回删除时没成。 |
| `DeletedNote` | 接口 | 33 | 删掉以后记下的那条：撤回要带删除后的版本号。 |
| `deletedNoteOf(state, blockId, label)` | 函数 | 44 | 从删除命令的回执里认出删掉的那条：版本号先看 block，没有再看 change。 |

### `client/ui/RemoteSync.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RemoteSyncPanelProps` | 接口 | 3 |  |
| `RemoteSyncPanel({…})` | 函数 | 16 | 远程 Git 同步：地址与自动推开关存设置；失败时按六步列出哪一步卡住、怎么修。 |

### `client/ui/search-empty.ts`

记忆页全文搜索的空态和尾行：0 条时说没找到、在哪找的，正好到上限时说只列了前这么多。还没搜过时都不出。写成纯函数，单测直接引。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAX_SEARCH_RESULTS` | 常量 | 7 | 服务端一次最多回这么多条，照 plugins/memory/server/index.mjs 的 MAX_SEARCH_RESULTS 写，两边要一起改。 |
| `SEARCH_SCOPE_TEXT` | 常量 | 10 | 搜索范围那行小字：跟服务端跳过的东西对得上（.git、node_modules、超过 2 MB 的文件）。 |
| `SearchSummary` | 接口 | 12 |  |
| `searchSummaryOf(searched, count)` | 函数 | 20 | searched 是上一次搜的词，没搜过是 null。 |

### `client/ui/search-keys.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `searchesOnKey(key, composing)` | 函数 | 2 | 全文搜索框按回车就搜；输入法选字时的回车是选字，不算，免得拿半截拼音去搜。 |
| `searchAllowed(query, busy)` | 函数 | 7 | 全文搜索能不能发：写了字、页上没别的事在忙（含正在搜）才发，免得连点发两次。 |

### `client/ui/session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemoryUiState` | 接口 | 17 | 记忆页「检查」「同步」两块要的状态：规则体检、对话复查、Magpie 建议、同步到哪些客户端、同步结果和远程仓库。便签和文档的读写在记忆页自己，不经这里。 |
| `MemoryBridge` | 接口 | 79 |  |
| `LocalStore` | 接口 | 86 |  |
| `createLocalStore()` | 函数 | 93 | 单测也直接用：建一份不经 React 的状态仓。 |
| `useMemory(bridge)` | 函数 | 112 |  |
| `refreshHealth()` | 函数 | 141 |  |
| `refreshSessions()` | 函数 | 146 |  |
| `dropSuggestion(id)` | 函数 | 155 | 忽略一条建议后先在界面上拿掉：后端写忽略记录、重扫都要时间，别让那条字还挂着。 |
| `refreshClients()` | 函数 | 170 |  |
| `refreshMagpie()` | 函数 | 174 |  |
| `setRemoteDraft(url, auto)` | 函数 | 197 |  |
| `remoteRejectReason(url, result)` | 函数 | 208 | 地址被设置拒收时写在地址框下的那句；没被拒回空串。设置回包里拒收的那几项不带键名：看地址这一项有没有落进 applied，没落进又有拒收就算被拒。原因按地址本身说：带账号密码、带空格各一句，别的照设置给的原因写。 |
| `saveRemoteSettings()` | 函数 | 234 | 只存设置，不上传；上传按钮会把当前输入一并存好再推。地址被拒就不说已保存，原因写在地址框下。 |
| `pushRemoteNow()` | 函数 | 250 | 手动上传：先存当前地址与开关，再跑一次远程同步；地址被拒就不上传，原因写在地址框下。 |
| `startMemory(store, bridge)` | 函数 | 307 | 接上状态仓和记忆插件；返回收尾函数。单测也直接用。 |

### `ignored-conclusions.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `IGNORED_CONCLUSIONS_FILE` | 常量 | 3 |  |
| `parseIgnoredConclusions(text)` | 函数 | 14 | 坏文件按空清单处理：忽略记录只是偏好，不能让复查因它崩掉。 |
| `readIgnoredConclusions(fs, dataDir)` | 函数 | 24 |  |
| `ignoreConclusions(fs, dataDir, ids)` | 函数 | 34 |  |
| `filterIgnoredSuggestions(suggestions, ignoredIds)` | 函数 | 45 |  |

### `local-sync.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `detectClients(ctx, settingsValues)` | 函数 | 53 |  |
| `disabledSync(directory)` | 函数 | 476 |  |
| `buildSyncContent(blocks)` | 函数 | 481 | 本机同步文件和远程仓库共用同一份正文，避免两边格式走散。 |
| `syncMemory(ctx, memoryStore, settingsValues)` | 函数 | 500 |  |

### `remote-sync.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `REMOTE_FILE_NAME` | 常量 | 9 | 远程工作副本里只放这一个文件；文件名与本机同步文件一致，便于用户自己看。 |
| `REMOTE_WORKDIR_NAME` | 常量 | 11 | 工作副本放在插件私有数据目录下，不碰用户的同步目录和真实仓库。 |
| `parseRemoteUrl(raw)` | 函数 | 59 | 地址校验：只收明确的 Git 地址写法，带用户名、口令或令牌的一律拒绝。返回 code 供体检和界面区分「没填」「带凭据」「写法不认识」。 |
| `hintForGitFailure(text)` | 函数 | 142 | 按 git 的报错分诊，界面直接用这句话告诉用户改哪里。 |
| `remoteProblem(message, hint, at)` | 函数 | 171 | 插件没拿到受控执行或数据目录时也回同一形状，界面不用分两套。 |
| `syncMemoryToRemote(deps, options)` | 函数 | 207 | 跑一次远程同步。所有预期失败都收进 steps 里回包，不抛异常；调用方负责串行调用，避免同一工作副本上并发抢 .git/index.lock。 |

### `rules-health.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `checkRuleDocuments(documents, exists, options)` | 函数 | 464 | options.rootEntries：规则文件所在目录第一层的文件和文件夹名，反引号里的相对路径第一段要对得上才查。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 1037 |  |

### `session-review.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `msUntilHour(hour, now)` | 函数 | 32 | 离下一次到这个钟点（整点）还有多久；今天这个钟点已经过了就排到明天。 |
| `reviewOptionsFrom(settingsValues)` | 函数 | 40 | 复查的参数：回看几天、几个会话说过算反复；设置里没写或写坏了按默认 7 天、3 个会话。 |
| `REVIEW_FILE_LIMIT` | 常量 | 50 | 一次复查最多读几份会话。 |
| `pickRecentSessionFiles(entries, now, lookbackDays, limit)` | 函数 | 56 | 挑这次要读的会话文件：只要回看范围里改动过的，最新的排前面，最多 limit 份。 entries：[{ name, modifiedAt }]，modifiedAt 是文件最后改动的时刻（毫秒）。 |
| `reviewSessions(sessions, now, options)` | 函数 | 67 |  |

### `state.mjs`

M11 记忆三层纯逻辑：成员设置、便签键、首句拼装与容量阈值。这里不读盘、不执行命令；调用方把规则文本和设置值作为纯数据传进来。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `shareAcrossGroups(settings)` | 函数 | 20 |  |
| `loadRules(settings)` | 函数 | 24 |  |
| `memoryStorageGroupId(scope, groupId, settings)` | 函数 | 29 | group 记忆按群存；member 记忆按设置决定是「成员编号」还是「成员编号+群编号」。 |
| `CITATION_NOTE` | 常量 | 44 | M19 引用说明原文：首条消息末尾固定追加，前端只渲染、不改字。 |
| `composeFirstMessage(input)` | 函数 | 56 |  |
| `createCitationService(memoryStore)` | 函数 | 154 | M19 引用回链服务：只读便签，不删不改。块没了、行号超了、版本变了都不抛错，回包里带能回到的最近版本。 |
| `checkCapacity(text, limitBytes, limitLines)` | 函数 | 255 | 写前容量检查：超任一上限直接拒，报错里带超了多少。 |
