# memory

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/memory`（包名 `@feng/memory`）

记忆管理：便签读写、撤销、容量、首句拼装、引用回链、同步、体检与会话复盘。界面由宿主应用的「记忆管理」提供，本插件的 `client/index.mjs` 为空，不重复画控件；它提供 `citations` 服务，并接 `memory/command` 事件。

## 功能

出处：[docs/功能/memory.json](../../功能/memory.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 记忆管理：浏览和编辑核心记忆、规则、经验、项目资料与技能，Markdown 文件打开先按排好版的样子读、点「编辑原文」才露原文（深链带行号时直接进原文选中那行），支持版本回退、冲突保护、按正文搜索跳转和深链定位 | 左栏插件组「记忆管理」、命令面板「打开记忆管理」 | `m11-memory.spec.ts` | M-记忆管理打开 |
| 首次启动记忆文件夹引导：记忆为空时自动建空白记忆并提示选已有目录，自带数据时原样接管不改旧文件 | 首次打开时中栏顶部记忆选择引导卡 | `first-run-memory-choice.spec.ts`、`first-run-own-memory.spec.ts` | 无 |
| 记忆检查：规则体检定位原文、对话复查反复结论按需记为便签或忽略、查看 Magpie 待确认建议 | 记忆管理页「检查」分区 | `m11-memory.spec.ts` | 无 |
| 自动记录要求：按所选频率（关、15 分钟、30 分钟、1 小时、3 小时、每天）在后台跑记忆文件夹里的记录脚本，换档当场生效 | 设置页「记忆」组「自动记录要求」下拉，结果在记忆管理页「检查」分区 | 无 | 无 |
| 记忆与技能同步到外部客户端：将记忆规则与技能实际同步写入 Claude Code、Codex、Antigravity 等客户端 | 记忆管理页「同步」分区与「设置」分区（记忆同步、技能同步） | `memory-sync.spec.ts` | 无 |
| 数据仓库远程 Git 同步：「我的」和「设置」在「数据」这一层同一个私有仓库里，填好私有仓库地址后自动或手动推送，按步骤提示错误 | 记忆管理页「同步」分区与「设置」分区（远程同步） | `memory-sync.spec.ts` | 无 |

## 要点

- 读写与撤销：`write`、`undo`、`read`、`list`、`capacity`、`undoHistory`。每条回包都带回命令里的 `requestId`（收命令处统一加，不靠各命令自己带），界面按它认领回包。写前打码、写后复查库内容，命中密钥就回滚本次写入；每次写入和撤销都在 `memory_changes` 留一条记录，版本对不上直接拒绝并回传库里最新内容
- 容量与共享：按 UTF-8 字节和行数分别计上限，超任一上限拒写并说清超了多少，超过 80% 报 `warn`。群记忆按群存；成员私有记忆按 `memory.shareAcrossGroups` 决定按成员共享还是再按群隔离
- 首句拼装：`compose` 按勾选拼入规则文本、群便签、成员私有便签和任务正文；每段带 `[记忆:编号]` 标号，末尾固定追加引用说明。规则文本由 `memory:rules` 读取 `memory.rulesPath`：给的是文件就读它，给的是「我的」这样的记忆文件夹就读最外层的 `通用记忆.md`；代码不写死记忆仓库路径
- 引用回链：`citations` 服务与 `openCitation` 命令只读便签；认 `[记忆:编号]`、可选 `#L行` 或 `#L起-止`。原文没了、行号超了、版本变了都回包给最近可读版本，不改原文
- 同步：保存/撤销后按设置排队同步：写本机 `风-记忆同步.md`；给勾选且已安装的 Claude Code、Codex 写 CLAUDE.md / AGENTS.md 里的托管块；技能按内容镜像，变化时先写同侧临时目录再整个改名替换。目录或源不能是符号链接，记忆里还有未打码密钥就停止同步；本机同步回传写文件、客户端记忆、客户端技能三步结果；
- 远程 Git 同步：用户数据仓库的根在「数据」这一层，一个私有仓库同时装「我的」和「设置」；`.gitignore` 由契约包 `data-repo` 给出：缓存、运行、临时、`设置/密钥`、`设置/备份`、数据库日志（`*.db-wal` 这类）、锁文件、工作副本和旧记忆工作副本都不进历史，已有的 `.gitignore` 只补缺的行。旧版建在「我的」里的仓库第一次上传时挪到数据这一层，历史都在。用户在界面填自己的私有仓库地址，选「保存后自动推送」或点「立即上传」；不填就不推。地址里带用户名、口令或令牌一律拒收，登录交给系统现有 Git 凭据；直接推到填的地址，不改用户仓库的远程设置。按仓库地址、本地数据仓库、收拢改动、提交、核对远程、推送六步回包：收拢前先把 `settings.db` 的日志并回库文件（库忙就等一下再试一次），嵌着的别的仓库不收，带密钥的文件拦下不提交并列出是哪几份；远程有本地没有的提交时停下不合并，旧版推的记忆同步文件仓库要换一个新建的空私有仓库（`remote-sync.mjs`）。「立即上传」先把地址和自动推开关存一遍再推：设置库原样再存不改那一行（`packages/store/src/settings.ts` 的 UPSERT 只在值或默认值版本变了才写），所以数据没变时第二次点是「已是最新」，不会每点一次多一个只改了时间戳的提交
- 体检：`health` 查容量预警、未打码密钥、重复正文、超过 180 天没更新的记忆，以及规则路径、同步目录的设置错误；按错误、警告、提示分级回包
- 会话复盘：只读指定目录里回看范围内改动过的 `.jsonl`（最新的排前面，最多 100 份），统计工具调用/失败、坏行、没做完的终稿（只认终稿自己报的「状态：没做完」，「」里引的和代码块里的不算），并找几个会话里反复出现的结论作建议，确认后才记成记忆；回看几天、几个会话说过算反复、每天几点复查都在设置「会话复盘」里，默认不开。开启后装好 1 分钟先跑一次（补上关着时错过的），之后每天到点跑；改了每天几点或开关，当场清掉旧定时器照新值重排（设置服务给变更通知就订阅它，不给就每 10 秒现读一次比对），卸载时退订、清掉定时器
- Magpie 候选：设置里开了「接入 Magpie 记忆」才读：从设置或默认本地索引只读 `candidate` 记忆，路径与内容先脱敏，最多 100 条；没开时回 `memory-magpie-off`，界面提示去哪开；不联网、不自动写入记忆
- 客户端与资料：启动时检测 Claude Code、Codex、风；开机那条 `ready` 发在基座接上事件桥之前，到不了界面，只在热重载后有用，界面打开时自己问 `clients`；`clients` 可刷新同一份检测，`list` 也会带回最近快照。`list`/`listFiles` 回带只读的项目资料列表，不读文件正文：记忆文件夹里有「项目」时列它下面各层（隐藏的、链接不列，最多 1000 份，多了标 `filesTruncated`），没有时只列设置目录第一层的普通文件
- 规则列表：`listRules` 列记忆文件夹最外层的 .md（配置指向的那份、`通用记忆.md` 排最前），再接「记忆」子文件夹里各层的 .md，同一层先文件、再子文件夹；名字是相对记忆文件夹的位置，记忆页按文件夹分组。照模板放的用户，细则都在「记忆」里，只列最外层就看不到
- 技能列表：`listSkills` 列规则目录里「技能」文件夹下每个技能的 SKILL.md：名字取文件夹名，说明取开头写的 description；没有 SKILL.md 的、链到外面的不列。记忆页左栏「技能」一节点开就能看和改
- MCP 列表：`listMcp` 列记忆文件夹「MCP」里每份 .json（一个服务器一份）：写对的、关着的、写错的都列，写错的说清原因（不是 JSON、写了密钥、少了 name 这类）；校验和派活起风时用的是同一套，记忆页左栏「MCP」一节照它列
- 风的系统提示词：记忆页左栏「通用记忆」下面一组「风的系统提示词」：风的工作方式、派活固定规矩、指挥规矩三段，组底下「预览整份」在右边打开风新开对话时的整份（带技能索引）。内置两段只读，派活固定规矩能改、能和默认比、恢复默认、回到上一版。正文文件照旧在风的根目录「系统提示词」里，读写经宿主 `memberFengCommand`，编辑块是宿主组件 `FengPromptPane`，本插件只管放在哪。设置「成员 > 风」那一行点「去记忆管理」开到这里
- 别处递来的草稿：资料库「存进记忆」这类经宿主 `requestMemoryDraft` 递来一段话：记忆页打开、填进一条新便签，确认后点「保存」才写；接住时当场回一声，开页等这一拍跑完：递的那边接着收起自己的整页、宿主会请记忆页让位，当场开就被收掉（PR #25 资料库「存进记忆」后记忆页不出）。记忆插件关着时递的那边就地说怎么打开。出处：`client/ui/index.ts`（onDraft）、`client/ui/memory-draft.ts`、`client/ui/MemoryOverlay.tsx`（openMemoryDraft）、`client/ui/MemoryPage.tsx`（draftRequest）
- 技能退役清单：技能源根目录可放 `风-技能同步.json`，格式 `{"retired":["旧技能目录名"]}`。只删目标里明确列出的技能；未列出的目标技能一律保留，即使源目录已经没有它；
- 记忆同步到的 AI 应用：每行右上角不再挂「已安装 · 已勾选 / 未勾选」这类状态小字，装没装、出没出错看下面那行说明，行上的 data-status 照旧给测试和辅助工具读。
- 记忆管理整页：用宿主统一页头（页名只写一次、页动作、最右的关闭），左栏常驻不被盖住，点左栏的对话就回对话。便签清单、几组文件夹没读回来之前出骨架，不说「还没接上记忆文件夹」「文件夹里还没有文件」。
- 记忆同步一节：分组之间留出段间距；每个 AI 应用一行带勾选框，勾上即写设置 `memory.syncClients` 再让后端重算，没装的应用勾选框不能点、写「这台电脑上没装 X，勾不了」；说明写成「勾上后，风的记忆写进 X 每次启动都读的记忆文件」，真实路径放在悬停提示里；风自己那行不再列出（走查 37）
- 便签：新建时正文框直接摆出来、带「在这里写便签正文」占位；Ctrl+S（Mac 上 ⌘S）在编辑区里直接保存；删除按钮只写「删除便签」；开着普通记忆文件时右栏不出篇幅那一块（走查 84）

## 计划开发

- 远程同步只把本机数据推上去，不做自动合并分叉、不从远程拉回、不做多分支选择；换电脑恢复要手动克隆。
- 用模型从会话里抽偏好、纠正、事实和踩坑（调研见记忆仓库「会话精炼怎么抽取」）没做：每天跑会用掉模型额度，要不要做、用哪个模型由你定；现在的复查只按规则找，不调模型。
- 本插件不计划再画一份记忆面板；界面改动统一落在宿主应用的记忆管理组件里。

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

- `plugin/log`（`server/index.mjs:1446`）
- `memory/state`（`server/index.mjs:1455`）

订阅的事件（`ctx.on`）：

- `memory/command`（`server/index.mjs:1937`）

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

### `client/ui/front-matter.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FrontMatterSplit` | 接口 | 5 | 文件开头的信息头（--- 包起来的 name、description 这类）：按排版读时单独拿出来，不然 Markdown 会把信息头最后那行 --- 当成标题下划线，整段排成一个大标题（技能的 SKILL.md 都带）。 |
| `splitFrontMatter(text)` | 函数 | 14 |  |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 50 |  |

### `client/ui/memory-auto-record-text.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `autoRecordLine(status)` | 函数 | 27 | 「检查」里自动记录那一行：关着说在设置里选频率；开着说频率、上次几点新记几条；在跑或上次结果有一句说明（比如缺记忆文件夹）时接在后面。 |

### `client/ui/memory-draft.ts`

别处递来的记忆草稿（资料库「存进记忆」）：当场答应接住，开记忆页放到这一拍跑完以后。递草稿的那边接着会收起自己的整页（layout.show），收整页时宿主会请记忆页让位；当场开页就会被这一下收掉，所以等它跑完再开。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemoryDraftDetail` | 接口 | 8 | 草稿事件里带的两样；类型不对就当没递来。 |
| `memoryDraftListener(open, later)` | 函数 | 23 | 造一个接草稿的监听：认得的就 preventDefault（告诉递草稿的那边有人接了），等当前这一拍跑完再交给 open；认不得的不拦，递的那边照「没人接」告诉人。 |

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
| `lineRange、memoryHash、parseMemoryHash` | 转出 | 101 | 从 ./memory-hash |
| `MemoryPageTarget` | 转出 | 102 | 从 ./memory-hash |
| `isMarkdownPath(path)` | 函数 | 140 | 是不是 Markdown 文件：只有它按排好版的样子读。 |
| `MemoryPage({…})` | 函数 | 370 |  |

### `client/ui/MemorySyncBlock.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemorySyncBlock()` | 函数 | 15 | 设置页「成员」末尾那块：同步到哪些 AI 客户端、上次同步的结果。数据照旧问记忆插件自己的后端；ready 可能在本块挂载前就发过，所以用 clients 命令补一次当前快照。 |

### `client/ui/MemorySyncClients.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `syncReasonText(raw, empty)` | 函数 | 30 | 记忆插件回的原因可能是几段用「；」连起来的：逐段换成人话，重复的只留一段；空的写 empty。 |
| `MemorySyncClientsProps` | 接口 | 38 |  |
| `syncPlaceText(label)` | 函数 | 51 | 勾上以后写到哪：不报程序内部的文件夹名，说是它每次都读的记忆文件，完整位置放悬停（走查 37）。 |
| `MemorySyncClients({…})` | 函数 | 60 | 设置「成员」末尾的「记忆同步到的 AI 应用」（走查 37）：和上面成员卡隔开一段；每个装了的 AI 应用一个勾选框，勾的是设置 memory.syncClients；没装的说没装、不给勾。风自己不用同步（自带记忆），不列进来。状态只用一套说法：没装、同步出错、勾上写到哪。 |

### `client/ui/MemoryTools.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemoryCheckTools({…})` | 函数 | 84 | 「检查」展开的结果：规则体检（每处能定位到原文那一行）、对话复查（几个对话反复说的结论，点了才记）、 Magpie 的待确认建议（只读，点了才记）。三样都不自动改记忆。 |
| `MemorySyncTools({…})` | 函数 | 295 | 「同步」展开的：同步到哪些 AI 客户端、上次同步每一步的结果、远程仓库。 |

### `client/ui/model.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MemoryHealthReport` | 类型 | 5 |  |
| `MemorySyncResult` | 类型 | 6 |  |
| `MemorySessionReview` | 类型 | 7 |  |
| `MemoryMagpieCandidate` | 类型 | 8 |  |
| `MemoryClientStatus` | 类型 | 9 |  |
| `MemoryRemoteSyncResult` | 类型 | 10 |  |
| `MemoryAutoRecordStatus` | 类型 | 11 |  |
| `MemoryComposeParts` | 类型 | 17 | 「下次新对话会带上」总览：照服务端 compose 回的拆好清单（composeParts）写，不在界面另拼一遍。规格见记忆仓库 项目/风/调研/界面参考/记忆页/记忆页.md 第 4 节①。 |
| `CARRY_TASK_PLACEHOLDER` | 常量 | 20 | 预览第一条时任务正文那段的占位，不发出去。 |
| `CARRY_TASK_LINE` | 常量 | 23 | 展开后最后一行。 |
| `CARRY_ASIDE` | 常量 | 26 | 展开后的灰字：哪些不进第一条消息。 |
| `FENG_PROMPT_ASIDE` | 常量 | 30 | 展开后的灰字：风自己的系统提示词另在一处。 |
| `carrySummary(parts)` | 函数 | 42 | 收起时那一行。 |
| `carryRows(parts)` | 函数 | 60 | 展开后分行列的清单，最后一行是任务正文。 |
| `CarryGroup` | 接口 | 80 |  |
| `defaultCarryPick(groups, activeGroupId)` | 函数 | 86 | 展开时默认选的小组和成员：主窗口当前打开的小组和它的第一个成员，取不到就选第一个。 |
| `SavedKind` | 类型 | 95 | 保存的是哪一类文件：便签、通用记忆（进第一条消息）、别的（经验、项目这类不进第一条）。 |
| `CarryNotice` | 接口 | 97 |  |
| `savedNotice(kind, loadRules)` | 函数 | 104 | 保存后的提示。 |
| `toggledNotice(next)` | 函数 | 118 | 切「新对话带上通用记忆」之后的提示。 |
| `noticeLifetimeMs(notice)` | 函数 | 128 | 提示条几秒后自己收；带「打开」按钮的多留一会儿。 |
| `DiffLine` | 接口 | 137 | 记忆页文件「修改记录」、清空确认和冲突提示的说法与按行对比。规格见记忆仓库 项目/风/调研/界面参考/记忆页/记忆页.md 第 4 节②。按行对比的算法和 apps/ui 设置页那份 lineDiff 同一个做法；插件引不到外壳的代码，这里留一份。 |
| `DiffGap` | 接口 | 143 | 折起来的一段没变的行：只写有几行。 |
| `lineDiff(before, after)` | 函数 | 153 | 逐行比：照原来的顺序列出没变的、少了的、多了的；改了一行算少一行、多一行。 |
| `collapseDiff(lines, context)` | 函数 | 190 | 没变的行只留改动前后各 context 行，中间折成一段「没变的 N 行」，跟撤回中心一样。 |
| `needsClearConfirm(before, after)` | 函数 | 218 | 原来有内容、要存成空的，先确认。 |
| `clearConfirmText(name)` | 函数 | 222 |  |
| `SAVE_CONFLICT_TEXT` | 常量 | 227 | 保存时发现被别处改过（文件和便签一样）。 |
| `RESTORE_VERSION_CONFIRM` | 常量 | 230 | 「回到这一版…」的确认。 |
| `fileVersionSummary(version)` | 函数 | 233 | 修改记录里一版的摘要：几行几字。 |
| `FolderListView` | 类型 | 242 | 左栏一组文件夹列表（通用记忆、记忆、经验、技能、外部工具）此刻该画什么：便签那份清单还没回来时不知道记忆文件夹接没接上，按加载中画；接上了但这组还没读回来，也是加载中。 2026-12-14 真机走查：打开先写「还没接上记忆文件夹」「「记忆」文件夹里还没有文件」，十几秒后才列出来（走查第 47 条）。 |
| `folderListView(input)` | 函数 | 244 |  |

### `client/ui/note-delete.ts`

记忆页「删除便签」的说法：按钮字、删后提示、冲突和失败时的话。写成纯函数，单测直接引。删了不弹确认框，删后提示条带「撤回」；撤回走撤回中心「记忆」段同一条路（memory 的 undo 命令）。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `deleteButtonText()` | 函数 | 10 | 按钮就写「删除便签」（走查 84：原来有改动时拖一长串后果）。删了能在提示条和撤回中心找回，找回的是存过的那版，没保存的改动本来就还没存进去。 |
| `deletedNoticeText(label)` | 函数 | 15 | 删掉以后提示条那句。 |
| `DELETE_CONFLICT_TEXT` | 常量 | 21 | 删的时候版本对不上：别处刚改过。 |
| `deleteFailedText(reason)` | 函数 | 24 | 别的原因没删成。 |
| `restoreFailedText(label, reason)` | 函数 | 30 | 撤回删除时没成。 |
| `DeletedNote` | 接口 | 36 | 删掉以后记下的那条：撤回要带删除后的版本号。 |
| `deletedNoteOf(state, blockId, label)` | 函数 | 47 | 从删除命令的回执里认出删掉的那条：版本号先看 block，没有再看 change。 |

### `client/ui/RemoteSync.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RemoteSyncPanelProps` | 接口 | 3 |  |
| `RemoteSyncPanel({…})` | 函数 | 16 | 远程 Git 同步：地址与自动推开关存设置；失败时按六步列出哪一步卡住、怎么修。 |

### `client/ui/save-keys.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `isSaveShortcut(event)` | 函数 | 2 | Ctrl+S 保存（走查 84）：Windows 上 Ctrl+S，Mac 上 ⌘S；带 Shift、Alt 的另作他用，不算。输入法拼字中不算。 |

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
| `MemoryUiState` | 接口 | 18 | 记忆页「检查」「同步」两块要的状态：规则体检、对话复查、Magpie 建议、同步到哪些客户端、同步结果和远程仓库。便签和文档的读写在记忆页自己，不经这里。 |
| `MemoryBridge` | 接口 | 83 |  |
| `LocalStore` | 接口 | 90 |  |
| `createLocalStore()` | 函数 | 97 | 单测也直接用：建一份不经 React 的状态仓。 |
| `useMemory(bridge)` | 函数 | 116 |  |
| `refreshHealth()` | 函数 | 145 |  |
| `refreshSessions()` | 函数 | 150 |  |
| `dropSuggestion(id)` | 函数 | 159 | 忽略一条建议后先在界面上拿掉：后端写忽略记录、重扫都要时间，别让那条字还挂着。 |
| `refreshAutoRecord()` | 函数 | 175 | 「检查」展开时读自动记录的状态（频率、是否在跑、上次结果）。 |
| `refreshClients()` | 函数 | 179 |  |
| `refreshMagpie()` | 函数 | 183 |  |
| `setRemoteDraft(url, auto)` | 函数 | 206 |  |
| `remoteRejectReason(url, result)` | 函数 | 217 | 地址被设置拒收时写在地址框下的那句；没被拒回空串。设置回包里拒收的那几项不带键名：看地址这一项有没有落进 applied，没落进又有拒收就算被拒。原因按地址本身说：带账号密码、带空格各一句，别的照设置给的原因写。 |
| `saveRemoteSettings()` | 函数 | 243 | 只存设置，不上传；上传按钮会把当前输入一并存好再推。地址被拒就不说已保存，原因写在地址框下。 |
| `pushRemoteNow()` | 函数 | 259 | 手动上传：先存当前地址与开关，再跑一次远程同步；地址被拒就不上传，原因写在地址框下。 |
| `startMemory(store, bridge)` | 函数 | 317 | 接上状态仓和记忆插件；返回收尾函数。单测也直接用。 |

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
| `DATA_REPO_TRACKED_PATHS` | 常量 | 14 | 数据仓库装的东西：根上的 .gitignore、「我的」「设置」，和放在根上的私人词表（属于设置）。 |
| `parseRemoteUrl(raw)` | 函数 | 75 | 地址校验：只收明确的 Git 地址写法，带用户名、口令或令牌的一律拒绝。返回 code 供体检和界面区分「没填」「带凭据」「写法不认识」。 |
| `hintForGitFailure(text)` | 函数 | 158 | 按 git 的报错分诊，界面直接用这句话告诉用户改哪里。 |
| `remoteProblem(message, hint, at)` | 函数 | 187 | 插件没拿到受控执行或数据目录时也回同一形状，界面不用分两套。 |
| `syncMemoryToRemote(deps, options)` | 函数 | 232 | 跑一次数据仓库的远程同步。所有预期失败都收进 steps 里回包，不抛异常；调用方负责串行调用，避免同一仓库上并发抢 .git/index.lock。 |

### `rules-health.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `checkRuleDocuments(documents, exists, options)` | 函数 | 464 | options.rootEntries：规则文件所在目录第一层的文件和文件夹名，反引号里的相对路径第一段要对得上才查。 |

### `server/auto-record.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `intervalMsOf(interval)` | 函数 | 37 | 频率档位对应的毫秒数；关着或不认识的档位为 0。 |
| `parseRunOutput(stdout)` | 函数 | 42 | 脚本标准输出的最后一行是一行 JSON；解析不出来返回 null，不抛错。 |
| `createAutoRecord({…})` | 函数 | 71 | 建一份自动记录。 - fs(scope)：基座的受控文件能力（ctx.fs）；timer：resources.timer；exec：resources.exec。 - dataDir：插件私有数据文件夹（存上次成功的时刻）；readSettings() 每次现读设置。 - publish()：状态变了就调用，由 index.mjs 发成记忆状态事件；emitLog(level, message) 写 plugin/log。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 1077 |  |

### `session-review.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `reportsUnfinished(answer)` | 函数 | 27 | 这句话里有没有自己报的「状态：没做完」：代码块里、「」引号里的是引文（复述交回格式、引别人的交回），不算这次会话没做完。和派活插件 delivery.mjs、apps/风 的状态行判断同一个口径。 |
| `msUntilHour(hour, now)` | 函数 | 56 | 离下一次到这个钟点（整点）还有多久；今天这个钟点已经过了就排到明天。 |
| `reviewOptionsFrom(settingsValues)` | 函数 | 64 | 复查的参数：回看几天、几个会话说过算反复；设置里没写或写坏了按默认 7 天、3 个会话。 |
| `REVIEW_FILE_LIMIT` | 常量 | 74 | 一次复查最多读几份会话。 |
| `pickRecentSessionFiles(entries, now, lookbackDays, limit)` | 函数 | 80 | 挑这次要读的会话文件：只要回看范围里改动过的，最新的排前面，最多 limit 份。 entries：[{ name, modifiedAt }]，modifiedAt 是文件最后改动的时刻（毫秒）。 |
| `reviewSessions(sessions, now, options)` | 函数 | 91 |  |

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
