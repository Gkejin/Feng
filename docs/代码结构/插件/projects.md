# projects

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/projects`（包名 `@feng/projects`）

左栏底部插件组一个「项目」入口，打开是一整页项目清单：登记电脑上任意位置的「开源项目」和「私人项目」，源码留在原处不搬动，风只记位置、分类和规矩，开源项目可手动跑公开体检查隐私；按路径查分类、给成员附加公开红线和并回前自动挡隐私的接口已备好，派活和工作副本还没接上（见计划）。

## 功能

出处：[docs/功能/projects.json](../../功能/projects.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 项目工作台：登记电脑上已有的项目（选文件夹，只读不搬源码），看项目概况 | 左栏插件组「项目」 | 无 | M-项目页打开 |
| 在这台电脑上找项目：列出常放代码的几处里的版本库，勾上要的、改好开源或私人，一次登记；也能另选一个文件夹从那里找 | 项目页页头「在这台电脑上找项目」，清单为空时空状态里也有 | `projects-discover.spec.ts` | 无 |
| 给右栏「文件」「审阅」看会话工作区：只读地列一层目录、读文件预览、列未提交或相对某分支的改动、看一个文件的差异 | 主窗口右栏「文件」「审阅」分组（命令 projects.files.list、read、changes、diff） | `side-panel-files.spec.ts` | 无 |

## 要点

- 左栏入口与整页：`client/ui/index.ts` 把项目页挂到左栏插件组，和画布、资料库并排；关掉插件入口跟着消失，不动帮手小组和对话。
- 登记已有项目：点「登记项目」，`server/index.mjs` 的 `projects.inspect` 请外壳弹选文件夹，回来时名字按文件夹名填好、看是不是版本库、有没有 `README.md` 和 `AGENTS.md`，并找记忆仓库里的同名资料目录（设置里选了记忆文件夹就先看它的 `项目/`，选的是其中一份文件就看所在文件夹的 `项目/`，再看风数据里默认的 `我的/项目/`）；用户点选开源或私人就能登记（`client/ui/Dialogs.tsx`）。
- 不搬动源码：读项目文件夹只用 `ctx.fs({ readonlyAllow: [项目根] })`，只读不写；整块磁盘和风自己的数据文件夹里的路径不让登记，免得源码进记忆仓库。
- 清单持久化：`server/store.mjs` 把清单存成插件私有数据目录下的 `项目清单.json`，经 ScopedFs 原子写、写入排队；文件坏了先改名留底再从空清单开始，不悄悄盖掉；同一文件夹不许登记两次（Windows 盘符路径不分大小写）。
- 自动发现与远程地址：`projects.discover` 在常放代码的地方（家目录和下面的代码、桌面、文档文件夹，已登记项目的上一层，风数据文件夹的上两层，或用户点选的一个文件夹）往下找两层，列出带 `.git` 的项目和它的远程地址、猜的开源或私人（没有远程算私人，有许可证文件才猜开源），已登记的标出来；依赖、隐藏文件夹、嵌套仓库、工作副本和风自己的数据文件夹不列。一次最多看 4000 个文件夹、最多翻 45 秒，到上限就交回已经看过的、标「没找完」，界面照常出结果并提示另选文件夹，不会等到界面那头两分钟超时。只列候选，登记仍要用户点。远程地址去掉用户名、口令和参数才记，登记、重新定位和每次读清单都从 `.git/config` 刷新，记进清单的 `remoteUrl`，界面不能手改（`server/discover.mjs`、`server/index.mjs`）。
- 增删改查：`projects.add`、`projects.update`、`projects.remove`、`projects.check`、`projects.list` 都在 `server/index.mjs`；编辑能改名字、分类、一句话说明、资料目录、并回前门禁开关和只读保护开关，换分类时门禁开关回到新分类的默认。
- 分类筛选与搜索：`client/ui/model.ts` 按「全部 / 开源 / 私人」筛、按名字、说明和路径搜，标签写着分类名，不只靠颜色。
- 路径有效性检查：每次读清单都查一遍文件夹：找不到、变成文件、没权限分开说；卡片标「路径找不到」并把「重新定位」放到最前，不自动删记录（`projects.relocate`）。
- 移出清单不伤文件：确认框明说「只从风的项目清单移出，不删除电脑上的项目文件夹」，`projects.remove` 只改清单。
- 公开体检：开源项目卡上的「公开体检」跑 `server/gate.mjs` 全仓扫描：密钥令牌、本机用户目录、私人词、聊天原话、用户数据目录和数据库文件、超过 5 MB 的文件，逐条给文件和行号，绝不回显命中的原文；跳过依赖、构建产物、版本库自身、链接和根 `.gitignore` 忽略的路径，最多看 20000 个文件、40 层目录，没走完就不算通过、卡片和结果都写明「没查完」；超过 2 MB 读不了内容的文本文件（图片、压缩包这类按扩展名跳过）报一条「内容没查到」，增量和只查密钥模式也报；结果摘要记进清单显示在卡片上。
- 门禁接口：`server/index.mjs` 提供服务 `projects:registry`：`list()`、`get(id)`、`discover(extra?)`、`findByPath(path)`、`rulesForPath(path)`、`runGate(projectId, files?)`。给了 `files` 就是并回前的增量检查，开了门禁查全套、没开只查密钥；`rulesForPath` 按最深的登记目录给分类、远程地址、门禁档位和派活首句（`server/rules.mjs`），派活插件起成员会话时照它在首句前加上这件活所在项目的规矩。
- 私人词表与忽略清单：私人词默认读风数据文件夹的 `设置/私人词.txt`，环境变量 `FENG_PRIVATE_WORDS` 能指别处；项目根目录可放 `.secrets-allow`，写进去的文件不做密钥检查。
- 命令回执：`client/ui/api.ts` 发命令带 requestId，按同一个 id 认回执；选文件夹等人慢慢选，体检最多等 5 分钟，其余 15 秒不回当超时；清单有变化时后端推一条变更事件，页面自动重读。
- 可选的设置服务：`settings:service` 在清单的 optional 里、基座不 inject，读设置时先直接取、抛了就借 `ctx.reflect` 现取，不再一直读成空设置。
- 整页外框：页名「项目」只在统一页头写一次，「登记项目」在页头右侧；内容同页面统一宽度（--page-content-max），整页一层滚动。
- 找项目弹窗（`client/ui/DiscoverDialog.tsx`、`discover-model.ts`）：打开就发 `projects.discover`（最多等 2 分钟），正在找、出错带重试、一个没找到、找到的全登记过、文件夹太多只找了一部分都有一句话交代；每行一个勾选框（名字是它的标签）、路径和风猜分类的依据，分类下拉按猜的预选、能改；已登记的那行变淡标「已登记」、不能勾；一个都不默认勾。「登记勾选的 N 个」逐个调 `projects.add`，失败的那行写原因、别的照登，成功的在页上提示一句并刷新清单。「另选文件夹找」走 `pick: true`，点了取消就留着上一批结果。项目卡拆到 `client/ui/ProjectCard.tsx`
- 右栏看工作区（`server/workspace-files.mjs`、`server/workspace-git.mjs`，契约 `packages/contracts/src/workspace-files.ts`）：会话绑了哪些工作区只认群插件广播的 `groups/state`（没收到过就请群插件重发一次），界面给的是第几个工作区和相对路径；相对路径拒 `..`、绝对路径、盘符，`.git` 不给看，每个目标再比真实路径，链接跳出工作区的拒；读盘只用 `ctx.fs({ readonlyAllow: [工作区] })`。一层最多回 500 项（再多回「还有 N 项」），被版本库忽略的标出来、依赖这类大目录标重；文本截在 256 KB 的整行上并说明截断，二进制只回类型和大小，图片 5 MB 以内回数据地址。git 只跑只读命令，经基座的 `resources.exec`（不弹黑框），不是 git 仓库时「未提交」「相对分支」回 git:false；回执走 `projects/files`，不进 MCP 回包攒的 /state。

## 计划开发

- 工作副本接线：`plugins/worktrees` 并回前调 `runGate(projectId, files)` 还没改；派活首句已经按 `rulesForPath` 附上项目规矩。
- 项目卡上的「打开对话」「看任务」和待办数：要等任务中心按项目筛选、帮手小组绑定项目落地。
- 「看资料」直达资料目录的 `入口.md`：现在只打开记忆管理并提示资料目录名，记忆插件还没有按路径跳转的深链。
- 公开体检里的「未跟踪文件」和「许可证清单」两项：要跑版本库命令，插件后端不能起子进程，留给外壳代办。
- 清单改存 `settings.db` 的 `projects` 表并纳入定时备份；这一版先放插件私有数据目录。
- 在风里新建项目骨架、帮手小组一项目一主小组、任务中心下拉选项目（方案第二期）。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 项目 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `registry` |
| 要用的服务 | 无 |
| 权限 | `host:pickFolder`、`host:revealPath` |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `plugin/log`（`server/index.mjs:49`）
- `projects/state`（`server/index.mjs:439`）
- `groups/command`（`server/workspace-files.mjs:166`）
- `projects/files`（`server/workspace-files.mjs:557`）

订阅的事件（`ctx.on`）：

- `projects/command`（`server/index.mjs:626`）
- `groups/state`（`server/workspace-files.mjs:139`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 |  |

### `client/ui/api.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STATE_EVENT` | 常量 | 7 |  |
| `Reply` | 类型 | 17 |  |
| `replyTimeoutOf(op, fields)` | 函数 | 26 | 一条命令最多等多久：要弹选文件夹的按人选的工夫算，体检和找项目按翻文件夹算，别的按读写清单算。 |
| `TIMEOUT_TEXT` | 常量 | 33 |  |
| `UNKNOWN_TEXT` | 常量 | 34 |  |
| `replyOf(event, requestId)` | 函数 | 37 | 从 projects/state 事件里认出某个 requestId 的回执；不是这一条回 null。 |
| `isChangeEvent(event)` | 函数 | 48 | 后端说清单变了（别的窗口登记、移出、体检完）：界面据此重读一次。 |
| `ask(host, op, fields)` | 函数 | 57 | 发一条命令，等它的回执；超时、发不出去都回 ok:false，不抛。 |

### `client/ui/Dialogs.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DialogShell({…})` | 函数 | 27 |  |
| `RegisterInput` | 接口 | 81 |  |
| `RegisterDialog({…})` | 函数 | 90 | 登记弹窗：文件夹已经选好，名字按文件夹名填好，只差点选开源或私人。 |
| `EditInput` | 接口 | 177 |  |
| `EditDialog({…})` | 函数 | 187 | 编辑弹窗：改名字、分类、说明、资料目录和两个开关；换文件夹走「重新定位」。 |
| `RemoveDialog({…})` | 函数 | 295 | 移出确认：明说只从清单移出，不删电脑上的文件夹。 |
| `GateDialog({…})` | 函数 | 332 | 公开体检：跑的时候显示正在查，跑完逐条列出文件和行号，不显示命中的原文。 |

### `client/ui/discover-model.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DiscoveredRepo` | 接口 | 7 |  |
| `DiscoverReply` | 类型 | 19 |  |
| `DiscoverState` | 类型 | 28 |  |
| `DiscoverView` | 类型 | 39 | 弹窗正文画哪一种：在找、出错、一个没找到、找到的全登记过、有能勾的。 |
| `discoveredRepoOf(value)` | 函数 | 61 |  |
| `discoverReplyOf(fields)` | 函数 | 78 | 读回执：用户在选文件夹时点了取消回 canceled；格式不对回 null，由界面当出错处理。 |
| `discoverViewOf(state)` | 函数 | 97 |  |
| `RowChoice` | 接口 | 104 | 一行的选择：勾没勾、分类定成哪种。 |
| `Choices` | 类型 | 109 |  |
| `initialChoices(repos)` | 函数 | 112 | 刚找完：一个都不勾，分类按后端猜的预选。 |
| `checkedRepos(repos, choices)` | 函数 | 121 |  |
| `allChecked(repos, choices)` | 函数 | 129 | 「全选」：能勾的都勾上了就是 true。 |
| `withAllChecked(repos, choices, checked)` | 函数 | 134 |  |
| `addFieldsOf(repo, choice)` | 函数 | 151 | 登记一条要发的参数：名字、分类、资料目录都照这一行的；说明留空，登记后能在编辑里补。 |
| `markRegistered(repos, done)` | 函数 | 162 | 登记完把成功的标成已登记，弹窗里不必重找一遍。 |
| `summaryText(state)` | 函数 | 170 | 找完的一句总述：看了多少文件夹、找到几个、几个已登记。 |
| `TRUNCATED_TEXT` | 常量 | 176 |  |
| `NONE_TEXT` | 常量 | 178 |  |
| `ALL_REGISTERED_TEXT` | 常量 | 180 |  |
| `submitLabel(picked, busy)` | 函数 | 182 |  |
| `batchNotice(added, failed)` | 函数 | 188 | 批量登记的结果说成一句：全成功、部分失败。 |

### `client/ui/DiscoverDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DiscoverDialog({…})` | 函数 | 33 |  |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 6 | 项目工作台：左栏底部插件组一个「项目」入口，打开是一整页项目清单；关掉插件左栏不留东西。 |

### `client/ui/model.ts`

项目页的数据整理：把后端回执里的清单、文件夹信息和体检结果读成界面认得的样子，再做分类筛选、搜索和几句显示文案。全是纯函数，单测直接引，不碰宿主。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Visibility` | 类型 | 6 | 项目页的数据整理：把后端回执里的清单、文件夹信息和体检结果读成界面认得的样子，再做分类筛选、搜索和几句显示文案。全是纯函数，单测直接引，不碰宿主。 |
| `Filter` | 类型 | 7 |  |
| `FolderStatus` | 类型 | 8 |  |
| `GateSummary` | 接口 | 10 |  |
| `ProjectView` | 接口 | 20 |  |
| `FolderInfo` | 接口 | 34 |  |
| `GateIssue` | 接口 | 45 |  |
| `GateResult` | 接口 | 52 |  |
| `gateSummaryOf(value)` | 函数 | 89 |  |
| `projectOf(value)` | 函数 | 101 |  |
| `projectsOf(value)` | 函数 | 124 | 清单按名字排（中文按拼音习惯排不了就按字符），同名按路径。 |
| `folderInfoOf(value)` | 函数 | 136 |  |
| `gateResultOf(value)` | 函数 | 152 |  |
| `filterProjects(projects, filter, query)` | 函数 | 176 | 按分类和关键字筛：关键字不分大小写，查名字、一句话说明和路径。 |
| `countsOf(projects)` | 函数 | 191 |  |
| `FILTERS` | 常量 | 197 |  |
| `visibilityLabel(visibility)` | 函数 | 203 |  |
| `statusText(status)` | 函数 | 208 | 文件夹不能用时项目卡上那句；能用回空串。 |
| `gateLine(summary, when)` | 函数 | 222 | 项目卡上「上次体检」那一句；时间文字由调用方给（用宿主的日期格式）。 |
| `gateModeText(visibility, gateEnabled)` | 函数 | 232 | 门禁怎么查的一句话：开源默认查全套，私人默认只查密钥。 |
| `issueLocation(issue)` | 函数 | 240 | 一条问题落在哪：文件和行号。 |
| `gateHeadline(result)` | 函数 | 245 | 体检结果的标题句。 |
| `folderFacts(info)` | 函数 | 257 | 登记前文件夹的情况，拼成几句短话。 |

### `client/ui/ProjectCard.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ProjectCard({…})` | 函数 | 8 |  |

### `client/ui/ProjectsPage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ProjectsPage()` | 函数 | 56 |  |

### `server/discover.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAX_DISCOVERED` | 常量 | 11 | 一次发现最多交回几个仓库：再多界面也看不过来。 |
| `MAX_SCANNED_DIRS` | 常量 | 13 | 一次发现最多看多少个文件夹：整块磁盘也走得完，不卡住插件。 |
| `DEFAULT_DEPTH` | 常量 | 15 | 从每个起点往下看几层：起点下面一层、再下面一层。 |
| `DISCOVER_BUDGET_MS` | 常量 | 20 | 一次发现最多翻多久：到点就交回已经找到的、标「没找完」。界面等回执最多 2 分钟，这里留足余量，文件夹再多、盘再慢也一定在界面放弃之前回话，不让人干等到「没有响应」。 |
| `skippedName(name)` | 函数 | 58 | 这一层名字要不要跳过：隐藏的（. 开头）、系统的（$ 开头）、上面那张表里的。 |
| `sanitizeRemoteUrl(raw)` | 函数 | 69 | 去掉远程地址里的凭据：`https://用户:令牌@主机/路径` 只留 `https://主机/路径`； `git@主机:路径` 这种 SSH 写法的 git@ 是固定用户名，不是口令，原样留着。查询串和 # 后面的一并去掉（有人把令牌放在那里）。认不出来的回 null。 |
| `remoteUrlFromConfig(text)` | 函数 | 96 | 从版本库配置的正文里取远程地址：先认 origin，没有 origin 取第一个远程。认的是 `[remote "名字"]` 段里的 `url = …`。 |
| `gitdirFromPointer(text, root)` | 函数 | 126 | `.git` 是文件时（工作副本、子模块）里面写着 `gitdir: 路径`：回真正的版本库目录。相对路径按项目根算。读不出来回 null。 |
| `readGitInfo(fsFor, root)` | 函数 | 150 | 看一个文件夹是不是版本库、远程在哪： - kind：'repo' 普通仓库；'worktree' 别的仓库的工作副本；'submodule' 子模块；'none' 不是仓库。 - remoteUrl：去掉凭据后的远程地址，没有就是 null。 fsFor(路径) 给能只读那个路径的作用域。 |
| `hasLicenseFile(fs, root)` | 函数 | 186 | 根目录有没有许可证文件。 |
| `guessVisibility({…})` | 函数 | 202 | 猜开源还是私人：只是给界面预选的建议，登记时用户自己点定。没有远程 → 私人（只在这台电脑上）；有许可证文件 → 开源；其余 → 私人。不连网查远程仓库公开与否（插件不联网，也不经手登录）；reason 写明依据，界面照字显示，让用户核对。 |
| `VISIBILITY_REASON_TEXT` | 常量 | 211 | 猜测依据的人话，界面和派活提示直接用。 |
| `discoveryRoots({…})` | 函数 | 224 | 自动发现时从哪些文件夹往下找： 1. 已登记项目的上一层（同一个地方多半还放着别的项目）； 2. 风数据文件夹的上一层和再上一层（开发时是风自己的源码仓库和它旁边的项目，便携版是风的文件夹旁边）； 3. 家目录和几个常放代码的位置（Visual Studio、GitHub Desktop 的默认位置等）。去重、只留存在的绝对路径由调用方再判。 |
| `scanForRepos(fsFor, roots, {…})` | 函数 | 274 | 在起点下面找版本库。找到一个就不再往它里面找（不收子模块和嵌套仓库）。 - fsFor(路径)：只读作用域。 - roots：[{ path, depth }]。 - skipRoots：不进去的目录（风自己的数据文件夹）。 - shouldStop：插件关了就停。 - outOfTime：翻的时间到了就停，和看满上限一样标 truncated。回 { repos: [{ path, kind, remoteUrl }], scanned, truncated }；工作副本和子模块不算项目，不交回。 |
| `shapeDiscovered(items)` | 函数 | 350 | 发现结果按名字排、整理成交给界面的样子。 |

### `server/gate.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SKIP_DIRS` | 常量 | 13 | 全仓体检跳过的目录：依赖、构建产物、版本库自身和缓存。 |
| `MAX_TEXT_BYTES` | 常量 | 17 | 单个文本文件超过这个大小就不读内容（和本仓库密钥扫描一致）。 |
| `binaryByName(relative)` | 函数 | 35 | 按扩展名认二进制（右栏文件预览也用这份）。 |
| `LARGE_FILE_BYTES` | 常量 | 41 | 超过这个大小的文件在公开体检里单独报出来（和本仓库公开门禁一致）。 |
| `MAX_FILES` | 常量 | 43 | 一次体检最多看多少个文件、钻多深，防止误登记了整块硬盘时卡住。 |
| `MAX_DEPTH` | 常量 | 44 |  |
| `MAX_ISSUES` | 常量 | 46 | 一次最多回多少条问题；再多也只说总数，界面不至于被撑爆。 |
| `ISSUE_TEXT` | 常量 | 89 | 问题类别的中文说明；界面直接显示这一句，后面跟文件和行号。 |
| `lineHasLocalUserDir(line)` | 函数 | 115 | 一行里有没有不是占位的本机用户目录。 |
| `parsePrivateWords(text)` | 函数 | 129 | 读私人词表的文本：一行一个，`#` 开头是注释，少于两个字的不算，统一转小写。 |
| `globToRegExp(glob)` | 函数 | 138 | 和本仓库 scan-secrets 一样的 glob：`*` 不跨目录，`**` 跨目录，`?` 一个字。 |
| `parseAllowList(text)` | 函数 | 160 | 项目根目录 `.secrets-allow`：一行一个 glob，`#` 开头是注释；命中的文件不做密钥检查。 |
| `parseGitignore(text)` | 函数 | 173 | 根目录 `.gitignore` 的简化读法：只为全仓体检少看 Git 本来就不收的文件。规则里有 `!` 反选就整份不用（宁可多查也不漏查）；只认根目录这一份。 |
| `ignoredByGitignore(rules, relative)` | 函数 | 193 | 相对路径（用 / 分隔）被根 .gitignore 忽略了没有：自己或任一上层命中都算。 |
| `isUserDataPath(relative)` | 函数 | 207 | 路径本身就是用户数据：任一层叫「运行数据」「数据」，或是数据库文件（含日志附件）。 |
| `scanText(text, {…})` | 函数 | 245 | 查一段文本。mode 为 'full' 时查全部类别，'secrets' 时只查密钥。返回 [{kind, line, rule?}]，不带原文。 |
| `looksBinary(bytes)` | 函数 | 323 | 内容里有 NUL 字节就当二进制，不按文本扫（右栏文件预览也用这份）。 |
| `runGateScan(fs, root, options)` | 函数 | 426 | 跑一次门禁。 - fs：能只读到 root 的 ScopedFs。 - mode：'full' 查全部类别；'secrets' 只查密钥（私人项目默认）。 - files：给了就是并回前的增量检查，只看这些文件；不给就是全仓体检，另报超大文件。 - privateWords：已转小写的私人词。 - skipRoots：体检时不进去的目录（比如风自己的数据文件夹）。 - shouldStop：每查一个文件前问一次，回真就停（插件关掉了），结果带 aborted、不算通过。回 { ok, scanned, total, truncated, issues }；issues 最多 MAX_ISSUES 条。 |
| `gateSummaryOf(result, at)` | 函数 | 504 | 体检结果的摘要，存进清单给项目卡显示。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 76 |  |

### `server/paths.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAX_PATH_LENGTH` | 常量 | 9 | 一条路径最长多少字；再长多半是粘错了。 |
| `normalizeRoot(value)` | 函数 | 20 | 把用户给的路径整理成登记用的样子：去掉首尾空白和结尾的分隔符，按本机规则解析成绝对路径。不是字符串、空串、相对路径、带控制字符、太长的一律回 null。 |
| `pathKey(value, platform)` | 函数 | 38 | 比对用的键：分隔符统一成 /，盘符路径和 Windows 上一律转小写。 |
| `isInsideRoot(root, target, platform)` | 函数 | 44 | target 是不是 root 本身或在 root 里面。 |
| `relativeInRoot(root, target, platform)` | 函数 | 53 | target 相对 root 的路径，统一用 /；不在里面回 null。 |
| `folderName(root)` | 函数 | 61 | 文件夹名当项目名的默认值。 |
| `fengDataRootOf(pluginDataDir)` | 函数 | 70 | 从插件私有数据目录推出风的数据文件夹：插件数据放在「数据/设置/插件数据/<插件>」，往上三层就是「数据」。目录名对不上（测试、改过位置）就回 null，不瞎猜。 |
| `defaultPrivateWordsFile(pluginDataDir)` | 函数 | 79 | 本机私人词表默认放在「数据/设置/私人词.txt」，不进任何 Git 仓库。 |
| `MY_DIR_NAME` | 常量 | 85 | 风数据文件夹里放用户自己东西的那一格：没在设置里选别处的记忆文件夹时，记忆文件夹就是它。 |
| `memoryProjectsRoot(pluginDataDir)` | 函数 | 88 | 没选别处记忆文件夹时，各项目资料的上一层：「数据/我的/项目」。 |
| `memoryProjectsRootsFromRules(rulesPath)` | 函数 | 98 | 设置里选了记忆文件夹（memory.rulesPath，完整路径）时，项目资料的上一层可能在哪：选的是文件夹就是「它/项目」，选的是其中一份文件就是「它所在的文件夹/项目」，两个都列，按先后找。没选或不是完整路径回空数组，调用方退回 memoryProjectsRoot。 |
| `memoryProjectNameOf(value)` | 函数 | 109 | 记忆仓库里的项目子目录名：一层、不带路径符和 ..，最长 80 字；空串当没填。 |

### `server/rules.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `OPEN_SOURCE_FIRST_LINE` | 常量 | 8 | 开源项目派活首句附加的公开仓库红线。 |
| `PRIVATE_FIRST_LINE` | 常量 | 15 | 私人项目不加公开红线，只提醒按项目自己的规矩办。 |
| `READONLY_GUARD_LINE` | 常量 | 20 | 打开只读保护后追加的一句。 |
| `findProjectByPath(projects, target)` | 函数 | 27 | 找 target 落在哪个登记项目里：有嵌套登记时取最深（路径最长）的那个。找不到回 null。 |
| `rulesOf(project)` | 函数 | 43 | 某个目录的派活规矩。找不到登记项目回 null（调用方照原样走，不附加任何规矩）。 gate：'full' 并回前跑全套防泄露检查；'secrets' 只查密钥。 |

### `server/store.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `STORE_FILE` | 常量 | 11 |  |
| `STORE_VERSION` | 常量 | 12 |  |
| `VISIBILITIES` | 常量 | 13 |  |
| `MAX_NAME_LENGTH` | 常量 | 14 |  |
| `MAX_NOTE_LENGTH` | 常量 | 15 |  |
| `MAX_PROJECTS` | 常量 | 16 |  |
| `defaultGateEnabled(visibility)` | 函数 | 31 | 开源项目默认开门禁，私人项目默认只查密钥。 |
| `reviveProject(value)` | 函数 | 78 | 从磁盘读来的一条记录整理成规矩的样子；缺了要紧字段的回 null，丢掉不用。 |
| `validateFields(input, {…})` | 函数 | 124 | 校验一份要写进清单的字段；partial 为 true 时只校验给了的字段（改）。回 { ok: true, fields } 或 { ok: false, error }。 |
| `createProjectStore({…})` | 函数 | 176 | 建一个清单存储。 - fs：插件默认作用域的 ScopedFs（能写私有数据目录）。 - dataDir：插件私有数据目录。 - now / random：测试可注入。 - log：(level, message) 留痕，可省。 |

### `server/workspace-files.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `WorkspaceFilesError` | 类 | 68 | 带编号的错：回执里只写编号和契约里那句话。 |
| `fsErrorCode(error)` | 函数 | 80 | 读盘出的错换成编号：找不到、不是目录、越界、其余都算读不了。 |
| `clipText(bytes, limit)` | 函数 | 110 | 文本只给前 limit 字节，截在最后一个整行上；去掉开头的 BOM。 |
| `createWorkspaceFiles(ctx, resources)` | 函数 | 132 | 装上右栏文件后端：监听群状态记下每段对话的工作区，回一个 { execute, dispose }。 execute(op, record) 回给界面的结果（{ ok: true, ... } 或 { ok: false, code, error }）。 |

### `server/workspace-git.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GIT_PREFIX` | 常量 | 10 | 每条 git 都带的配置：长路径、不转换换行、中文文件名不转义、不起 fsmonitor、路径按字面。 |
| `EMPTY_TREE` | 常量 | 28 | 没有提交过的仓库拿空树比（SHA-1 仓库的固定值）。 |
| `runGit(exec, cwd, args, options)` | 函数 | 36 | 跑一条 git：回 { code, stdout, stderr, truncated }；exec 不在、超时都当失败（code 为 null）。 exec 是基座的 resources.exec（单测注入同形状的真实现）。 |
| `gitRepoOf(exec, root)` | 函数 | 72 | 工作区在不在 git 仓库里：在的话回 { top, prefix }（prefix 是工作区相对仓库根的前缀，带结尾 /，根上是空串）。不在、git 没装、跑不动都回 null。 |
| `listBranches(exec, root)` | 函数 | 82 | 本地分支名，按 git 的顺序。 |
| `currentBranch(exec, root)` | 函数 | 96 | 当前分支；分离头指针、还没提交过也回分支名（symbolic-ref 认得），读不到回空串。 |
| `hasHead(exec, root)` | 函数 | 102 | 有没有提交过：没提交过的仓库「未提交」拿空树比。 |
| `defaultBase(branches, current)` | 函数 | 108 | 比分支时默认相对哪个：main、master 先，再挑第一个不是当前分支的。 |
| `ignoredPaths(exec, root, paths)` | 函数 | 119 | 一批工作区相对路径里哪些被 .gitignore 忽略（git check-ignore，认全部 .gitignore 和反选规则）。回被忽略的那些组成的 Set；git 跑不动时当都没忽略。 |
| `parseStatus(output, prefix)` | 函数 | 163 | 读 `git status --porcelain=v1 -z --no-renames` 的输出：回 [{ path, status }]，path 相对工作区。两栏里有 U、或 AA/DD 是冲突；?? 是没进版本库的新文件；其余取工作树那栏，空着就取暂存那栏。 |
| `parseNumstat(output)` | 函数 | 186 | 读 `git diff --numstat -z --no-renames --relative` 的输出：回 Map(路径 → { added, removed, binary })。二进制文件那两栏是「-」。 |
| `parseNameStatus(output)` | 函数 | 202 | 读 `git diff --name-status -z --no-renames --relative` 的输出：回 [{ path, status }]。 |
| `hunksOf(output)` | 函数 | 215 | 差异原文只留第一个 |
| `clipDiff(text, limitBytes)` | 函数 | 224 | 差异按字节上限截在整行上；回 { text, truncated }。 |
| `addedFileDiff(text)` | 函数 | 236 | 新文件（还没进版本库）的差异：整份都是加上的行，照统一格式写一个块。 |
