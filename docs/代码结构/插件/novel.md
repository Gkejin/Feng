# novel

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/novel`（包名 `@feng/plugin-novel`）

左栏一个「写小说」入口，打开是一整页写作台：先定设定集和大纲，再按场景卡一场一场写，写完自动查前后矛盾和 AI 腔，定稿后把这一章带来的变化记回设定集。模型用风「设置 → 模型服务」里已经配好的服务，插件自己不碰密钥。

## 功能

出处：[docs/功能/novel.json](../../功能/novel.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 删除作品：作品列表里卡片「⋯」或右键选「删除作品」，二次确认后移到最近删除，列表下的提示条能撤销；提示条关了也能在作品列表底部「最近删除」里逐部恢复，写着几天后彻底删除，放满 7 天才彻底删 | 写小说作品列表卡片「⋯」菜单、右键菜单 | `novel-page.spec.ts` | 无 |
| 写小说：在风里写长篇，按章节管理并调用成员协作 | 左栏插件组「写小说」 | `novel-page.spec.ts` | M-写小说新建 |

## 要点

- 页面入口：`client/ui/index.ts` 用 `definePlugin` 挂到 `app.page`，图标 `pencil`；`client/ui/NovelPage.tsx` 经 `useHost()` 拿宿主，整页是 `client/ui/NovelApp.tsx`。界面只引 `react` 和 `@host`，颜色全用风的主题变量，跟着护眼、纸、墨几套主题走；字号取风的字号令牌（说明 14、正文 15 起），弹窗用风的 Dialog（遮罩、焦点围栏、Esc 关，普通 640 宽、作品设定和模型与用量 1080 宽）。
- 命令和回执：`client/ui/client.ts` 经 `host.backend.command` 发 `novel.call`（带 method、params、requestId），后端 `src/feng/server.ts` 收 `novel/command`，按 `src/service/channels.ts` 的白名单分发，结果经 `novel/state` 按 requestId 回。普通调用 60 秒不回算超时，写作、审稿这类长调用 30 分钟。
- 64 KB 上限：基座 ws 单条消息不能超过 64 KB。请求和回执超过 32 KB 就切段（`novel.part` / `state.part`），`src/feng/protocol.ts` 按 requestId 拼回，切段不拆开汉字和表情；写作中的流式片段太大也切开发。
- 流式出字：后端用 `ctx.emit('novel/event', …)` 推片段、保存、分段进度、完成和出错，界面 `host.events.on('novel/event')` 收。
- 模型接入：`src/feng/server.ts` 读 `model-services` 服务的清单（读不到就读设置里的 `models.services`），只认 OpenAI 兼容和 Anthropic 两种；带密钥的服务经 `askHost('modelServicesCall')` 由外壳带上密钥发出；不要密钥的 OpenAI 兼容服务（比如本机跑的模型）插件直接连，能流式、不用分段。插件的数据、日志、界面里都没有密钥。设置里选一个模型服务和模型，就是一份配置；五个角色（执笔、策划、记录员、审稿、改写）可以各用一份。 模型服务在清单的 optional 里，基座不 inject：直接读 `ctx['model-services:service']` 会抛「without inject」，所以 `optionalService` 先直接取、抛了就借 `ctx.reflect.get(名字, false)` 现取，设置服务也一样。
- 分段写长场景：经外壳的模型调用不流式、30 秒超时，一次写不了太长。`src/service/service.ts` 把超过「每段字数」的场景拆成几段接着写，每段都带上前文和场景卡，界面显示写到第几段。
- 设定集与事实账本：人物（带说话方式）、地点、势力、物品、概念；每个条目的事实带章节边界，写第 N 章时只给模型看第 N 章开始前成立的事实，读者还不知道的秘密单独标出（`src/core/facts.ts`）。
- 大纲与场景卡：卷、章、场景；策划可续写章纲、把一章拆成场景。场景卡写视角、地点、时间、目标、阻碍、结果、必须出现、此时不能揭示、出场人物、相关伏笔、目标字数。
- 上下文组装：`src/core/context.ts` 按优先级把场景卡、设定、前文摘要、伏笔装进提示词，超了从低优先级裁；「上下文」页能看到每一项占多少 token，能钉住或去掉。
- 执笔：按场景卡写、续写、先出三个开头再挑；随时停，停下也会保存。思考过程（`<think>` 或 `reasoning_content`）不会写进正文。
- 检查：`src/core/analysis/` 本地查 AI 腔（套话、模板句、高频词、直说情绪、升华结尾、句式单调、跨章复读、照抄样本）和一致性（死人说话、名单外人物、没登记的新名词、字数、漏写、提前揭示）；审稿模型找设定矛盾和视角越界；标出的句子能批量交给改写，先看改动再替换。
- 定稿回写：一章写完，记录员列出这一章带来的变化（摘要、人物状态、新条目、伏笔推进或回收），确认后才写进设定集。
- 版本：每次生成、改写、恢复都存一版（每场留最近 50 版），可查看和恢复。
- 用量和预算：每次调用记 token；配置里填了价格就算花费，可设每日上限，到了就停。
- 删作品：界面走 `trashNovel` 只记删除时刻、列表不出，`restoreNovel` 撤销，`listTrashedNovels` 列「最近删除」并带彻底删除时刻 `purgeAt`；`listNovels` 和每次删作品时把放满 7 天（`NOVEL_TRASH_MS`）的经 `deleteNovel` 彻底删。出处：`src/store/store.ts`（trashNovel、restoreNovel、listTrashedNovels、purgeTrashedNovels）、`src/service/channels.ts`、`client/ui/NovelApp.tsx`（NovelList）
- 存档：`src/store/store.ts` 只经 `ctx.fs()` 写插件数据目录下的「写小说/」：`meta.json`（模型配置、用量）、`novels/`（作品和设定）、`chapters/`（每章的场景正文）、`versions/`（历史版本）。先写临时文件再改名；改动停 0.8 秒合并写一次，关插件前写完。读到坏文件挪进 `broken/` 并记日志，其余照常打开。
- 装卸：`server/index.mjs` 的 `apply` 同步登记监听，存档在后台读；卸载时停掉所有生成、写完存档再退出，可反复热装热卸。
- 风里的整页：页名「写小说」只在统一页头写一次，「作品列表」「模型与用量」「新建作品」放进页头右侧；作品列表同页面统一宽度，写作三栏铺满（工作台例外）。作品列表、模型服务清单读回来之前说「正在读」，不说「还没有」。

## 计划开发

- 真流式：外壳的 `modelServicesCall` 现在不流式、30 秒超时，所以长场景靠分段写。外壳以后支持流式或可调超时，分段可以去掉。
- 用风自己的组件：弹窗已换成宿主的 Dialog；按钮、输入框还是插件自带的小组件（`client/ui/kit.tsx`），以后换成宿主 kit 里对应的。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 写小说 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | `settings:service` |
| 权限 | `host:modelServicesCall` |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

无。

订阅的事件（`ctx.on`）：

无。

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 |  |

### `client/ui/client.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NovelTransport` | 接口 | 20 | 宿主接口里这里用到的部分（和 |
| `NovelClientError` | 类 | 27 |  |
| `NovelClient` | 接口 | 36 |  |
| `timeoutOf(method)` | 函数 | 60 |  |
| `createNovelClient(transport, opts)` | 函数 | 89 |  |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 6 | 写小说：左栏底部一个入口，打开是一整页写作台（大纲与设定 · 正文 · 场景卡与检查）。 |

### `client/ui/kit.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ClientContext` | 常量 | 6 |  |
| `useClient()` | 函数 | 8 |  |
| `useAction()` | 函数 | 15 | 统一处理异步操作的加载态与错误提示。 |
| `Button({…})` | 函数 | 43 |  |
| `Field({…})` | 函数 | 66 |  |
| `TextInput(props)` | 函数 | 93 |  |
| `TextArea(props)` | 函数 | 113 |  |
| `Select(props)` | 函数 | 132 |  |
| `ErrorLine({…})` | 函数 | 152 |  |
| `Tabs({…})` | 函数 | 160 |  |
| `Modal({…})` | 函数 | 189 | 弹窗：用风统一的对话框（暗色遮罩、焦点围栏、Esc 和右上角 × 关），默认 640 宽，wide 摊开看的 1080 宽。 2026-12-14 真机走查：原来自画的弹窗很小、看不出遮罩。 |
| `lines(v)` | 函数 | 223 | 列表字段：每行一项。 |

### `client/ui/NovelApp.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NovelAppProps` | 接口 | 24 |  |
| `NovelApp(props)` | 函数 | 32 |  |
| `daysLeft(purgeAt, now)` | 函数 | 53 | 离彻底删除还剩几天，不足一天按 1 天说。 |

### `client/ui/NovelPage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NovelPage()` | 函数 | 5 |  |

### `client/ui/NovelSetup.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NovelSetup({…})` | 函数 | 23 |  |

### `client/ui/RightPanel.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RightTab` | 类型 | 28 |  |
| `RightPanel(props)` | 函数 | 30 |  |

### `client/ui/SceneEditor.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `EditorHandle` | 接口 | 7 |  |
| `SceneEditor(props)` | 函数 | 11 |  |

### `client/ui/SettingsDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SettingsDialog({…})` | 函数 | 39 |  |

### `client/ui/Sidebar.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Sidebar(props)` | 函数 | 27 |  |

### `client/ui/useNovel.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SceneSummary` | 类型 | 15 |  |
| `LoadedNovel` | 接口 | 17 |  |
| `useNovel(novelId)` | 函数 | 29 | 当前作品的设定、大纲（不含正文）。任何修改后调用 reload。 |
| `scenesOf(data, chapterId)` | 函数 | 51 |  |
| `entityName(data, id)` | 函数 | 55 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 20 |  |

### `src/core/analysis/aiFlavor.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `AiFlavorOptions` | 接口 | 11 |  |
| `detectAiFlavor(text, opts)` | 函数 | 52 |  |
| `sentencesWithIssues(text, issues)` | 函数 | 192 | 句子级定位：把问题映射到所在句，供批量改写使用。 |

### `src/core/analysis/consistency.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ConsistencyInput` | 接口 | 9 |  |
| `checkConsistency(input)` | 函数 | 110 |  |

### `src/core/analysis/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `*` | 转出 | 1 | 从 ./aiFlavor.ts |
| `*` | 转出 | 2 | 从 ./consistency.ts |
| `*` | 转出 | 3 | 从 ./phrases.ts |
| `*` | 转出 | 4 | 从 ./repetition.ts |
| `*` | 转出 | 5 | 从 ./stats.ts |

### `src/core/analysis/phrases.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PhraseRule` | 接口 | 7 |  |
| `CLICHE_RULES` | 常量 | 26 |  |
| `DENSITY_WORDS` | 常量 | 91 | 单独计密度的词：一章里少量出现没问题，扎堆才是问题。 |
| `TEMPLATE_PER_1000` | 常量 | 103 | “不是…而是…”类模板每千字超过这个数就提示。 |
| `DENSITY_PER_1000` | 常量 | 105 | 密度词每千字超过这个数就提示。 |

### `src/core/analysis/repetition.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `commonRuns(a, b, minLen)` | 函数 | 8 | 找出 a 与 b 中长度 ≥ minLen 的公共片段（去掉标点后比较），按在 a 中的位置返回。 |
| `recurringPhrases(texts, opts)` | 函数 | 47 | 最近几章里反复出现的片段（在至少 minTexts 篇里都出现过），作为“本场避免”。片段长度 len 个规范化字符，返回出现篇数最多的前 max 个，互相不重叠。 |

### `src/core/analysis/stats.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SentenceStats` | 接口 | 3 |  |
| `sentenceStats(text)` | 函数 | 10 |  |
| `per1000(hits, textLength)` | 函数 | 20 | 每千字出现次数。 |

### `src/core/context.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SceneContextInput` | 接口 | 36 |  |
| `AssembleOptions` | 接口 | 61 |  |
| `AssembledContext` | 接口 | 74 |  |
| `PRIORITY` | 常量 | 80 | 区块重要程度：数字越大越重要，越晚被缩减。 |
| `KIND_LABEL` | 常量 | 140 |  |
| `THREAD_KIND_LABEL` | 常量 | 148 |  |
| `assembleSceneContext(input, opts)` | 函数 | 176 |  |

### `src/core/facts.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ChapterOrder` | 类型 | 3 |  |
| `chapterOrderOf(chapters)` | 函数 | 5 |  |
| `factVisibleAt(fact, chapterIdx, order)` | 函数 | 13 | 写第 chapterIdx 章时，这条事实是否成立。引用的章节已不存在时按“没有这个边界”处理，宁可多给资料也不要悄悄丢掉。 |
| `isSecretAt(fact, chapterIdx, order)` | 函数 | 26 | 写第 chapterIdx 章时，这条事实是否仍是读者不知道的秘密。 |
| `factsAt(facts, chapterIdx, order, entityId)` | 函数 | 33 |  |
| `PresenceState` | 类型 | 49 |  |
| `presenceOf(facts)` | 函数 | 52 | 根据账本判断人物当前是否已死亡或不在场（只看“状态”类属性）。 |

### `src/core/json.ts`

从模型输出里把 JSON 抠出来：容忍 ```json 代码块、前后多余文字、<think> 段落、尾逗号。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `JsonExtractError` | 类 | 5 | 从模型输出里把 JSON 抠出来：容忍 ```json 代码块、前后多余文字、<think> 段落、尾逗号。 |
| `stripThink(text)` | 函数 | 14 |  |
| `extractJson(raw)` | 函数 | 60 |  |
| `asString(v, fallback)` | 函数 | 85 |  |
| `asArray(v)` | 函数 | 91 |  |
| `asRecord(v)` | 函数 | 95 |  |
| `asStringList(v)` | 函数 | 99 |  |
| `asBool(v)` | 函数 | 110 |  |

### `src/core/prompts.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `povRule(pov)` | 函数 | 14 |  |
| `writerSystemRules(novel)` | 函数 | 25 |  |
| `SAMPLE_PREFACE` | 常量 | 44 |  |
| `taskInstruction(opts)` | 函数 | 47 |  |
| `maxTokensForWords(targetWords, cap)` | 函数 | 71 | 根据目标字数给出输出上限：中文大约每字 1～1.5 token，再留余量。 |
| `openingsInstruction(count)` | 函数 | 77 |  |
| `ExtractionInput` | 接口 | 87 |  |
| `extractionMessages(input)` | 函数 | 97 |  |
| `ExtractionResult` | 接口 | 147 |  |
| `ReviewInput` | 接口 | 158 |  |
| `reviewMessages(input)` | 函数 | 167 |  |
| `RewriteItem` | 接口 | 213 |  |
| `rewriteMessages(opts)` | 函数 | 221 |  |
| `premiseMessages(idea, count)` | 函数 | 286 |  |
| `styleGuideMessages(samples)` | 函数 | 301 |  |
| `arcsMessages(novel, entities, rules, count)` | 函数 | 319 |  |
| `chaptersMessages(opts)` | 函数 | 339 |  |
| `scenesMessages(opts)` | 函数 | 367 |  |
| `styleTrialMessages(novel, brief)` | 函数 | 395 |  |

### `src/core/text.ts`

中文文本切分工具。所有位置都是 JS 字符串下标（UTF-16），方便直接在编辑器里定位。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Span` | 接口 | 3 | 中文文本切分工具。所有位置都是 JS 字符串下标（UTF-16），方便直接在编辑器里定位。 |
| `splitParagraphs(text)` | 函数 | 10 | 按段落切分（空行或换行）。 |
| `splitSentences(text)` | 函数 | 24 | 按句切分。句末标点后若紧跟右引号/右括号，一并归入本句。 |
| `tailByParagraph(text, maxChars)` | 函数 | 41 | 取文本末尾约 maxChars 个字符，尽量从段落开头切，避免半句开场。 |
| `clip(text, maxChars)` | 函数 | 69 | 截到 maxChars，尽量在句末断开，末尾加省略号。 |
| `firstSentence(text, maxChars)` | 函数 | 83 | 第一句（用于“前情一句话”）。 |
| `findAll(haystack, needle)` | 函数 | 89 | 所有出现位置。 |
| `normalizeForMatch(text)` | 函数 | 101 | 规范化用于比对：去掉空白和常见标点。 |
| `locate(text, quote)` | 函数 | 109 | 在正文里找到一段引文的位置。先精确匹配，找不到再忽略空白和标点匹配（模型复制原句时常常改动标点）。都找不到返回 null。 |

### `src/core/tokens.ts`

token 估算。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `rawTokenEstimate(text)` | 函数 | 10 |  |
| `TokenEstimator` | 类型 | 21 |  |
| `makeEstimator(ratio)` | 函数 | 23 |  |
| `clampRatio(ratio)` | 函数 | 28 |  |
| `calibrateRatio(current, rawEstimate, actual)` | 函数 | 39 | 用真实用量修正估算系数（指数滑动平均）。 |
| `countWords(text)` | 函数 | 46 | 正文字数：去掉空白后的字符数（中文网文通行算法）。 |

### `src/core/types.ts`

风·笔 的领域类型。这里只有纯数据结构，不依赖 Node、数据库或风的任何 API。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Id` | 类型 | 5 | 风·笔 的领域类型。这里只有纯数据结构，不依赖 Node、数据库或风的任何 API。 |
| `PointOfView` | 类型 | 9 |  |
| `StyleSample` | 接口 | 11 |  |
| `NovelSettings` | 接口 | 19 |  |
| `Novel` | 接口 | 30 |  |
| `EntityKind` | 类型 | 54 |  |
| `Importance` | 类型 | 55 |  |
| `Entity` | 接口 | 57 |  |
| `Rule` | 接口 | 74 |  |
| `Fact` | 接口 | 91 | 状态账本里的一条事实。 |
| `ThreadKind` | 类型 | 108 |  |
| `ThreadStatus` | 类型 | 109 |  |
| `PlotThread` | 接口 | 112 | 伏笔、悬念、承诺、支线。 |
| `Arc` | 接口 | 131 |  |
| `ChapterStatus` | 类型 | 141 |  |
| `Chapter` | 接口 | 143 |  |
| `SceneStatus` | 类型 | 159 |  |
| `Scene` | 接口 | 161 |  |
| `VersionOrigin` | 类型 | 185 |  |
| `SceneVersion` | 接口 | 187 |  |
| `ProposalKind` | 类型 | 197 |  |
| `ProposalPayloads` | 接口 | 200 |  |
| `ProposalStatus` | 类型 | 217 |  |
| `Proposal` | 类型 | 219 |  |
| `Role` | 类型 | 233 |  |
| `ROLES` | 常量 | 234 |  |
| `Pricing` | 接口 | 236 |  |
| `LlmProfile` | 接口 | 244 |  |
| `RoleAssignment` | 类型 | 269 |  |
| `DailyBudget` | 接口 | 271 |  |
| `ChatMessage` | 接口 | 278 |  |
| `SectionId` | 类型 | 283 |  |
| `ContextItemReport` | 接口 | 297 |  |
| `ContextReport` | 接口 | 308 |  |
| `ContextOverrides` | 接口 | 315 |  |
| `IssueCategory` | 类型 | 324 |  |
| `Severity` | 类型 | 347 |  |
| `Issue` | 接口 | 349 |  |
| `GenerationRecord` | 接口 | 366 |  |
| `ModelServiceType` | 类型 | 389 |  |
| `ModelServiceInfo` | 接口 | 392 | 界面和 service 看到的服务信息：没有密钥，也不带密钥编号。 |
| `NovelEvent` | 类型 | 406 |  |
| `ProfileView` | 接口 | 413 |  |
| `ServiceView` | 类型 | 424 | 给界面看的服务清单：不含密钥和密钥编号。 |
| `GenerateResult` | 接口 | 426 |  |
| `Replacement` | 接口 | 438 |  |

### `src/feng/protocol.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLUGIN_ID` | 常量 | 13 | 界面和插件后端之间的约定，两头共用。 |
| `COMMAND_EVENT` | 常量 | 14 |  |
| `STATE_EVENT` | 常量 | 15 |  |
| `STREAM_EVENT` | 常量 | 16 |  |
| `LOG_EVENT` | 常量 | 17 |  |
| `OP_CALL` | 常量 | 19 |  |
| `OP_PART` | 常量 | 20 |  |
| `COMMAND_OPS` | 常量 | 21 |  |
| `PART_BYTES` | 常量 | 24 | 每段正文最多这么多字节（UTF-8，转义后）；给信封留足余量，远低于 64 KB。 |
| `MAX_PARTS` | 常量 | 26 | 一次请求或回执最多切这么多段（约 8 MB），再大就是出错了。 |
| `jsonBytes(value)` | 函数 | 31 | 一段字符串放进 JSON 后大约占多少字节。 |
| `splitText(text, limit)` | 函数 | 39 | 把一段文本切成若干块，每块 JSON 编码后不超过 limit 字节。按码点切，不会把一个汉字或表情劈成两半。 |
| `PartBuffer` | 类 | 60 | 收段的缓冲：按 requestId 攒齐，攒齐后交出整段文本。超时没收齐的丢掉。 |
| `isRecord(value)` | 函数 | 111 |  |
| `validRequestId(value)` | 函数 | 116 | requestId 只认短的字母数字串，别的不接。 |

### `src/feng/server.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FengCtx` | 接口 | 41 | 风的插件上下文里这一层用到的部分。 |
| `ScopedFsLike` | 接口 | 50 | ctx.fs() 里这一层用到的方法（和风 apps/base/src/kernel/capabilities.ts 的 ScopedFs 同名同形）。 |
| `HostAsk` | 类型 | 62 |  |
| `FengResources` | 接口 | 64 |  |
| `StartOptions` | 接口 | 72 |  |
| `NovelBackend` | 接口 | 85 |  |
| `DATA_FOLDER` | 常量 | 92 | 数据文件夹名，放在风给插件的数据目录下。 |
| `scopedFiles(fs, root)` | 函数 | 95 | 把 ScopedFs 包成存储要的四个方法。路径一律是数据文件夹下的相对路径。 |
| `servicesFrom(listed)` | 函数 | 134 | 把 model-services 的 list() 回包（或设置里 models.services 的原始值）认成服务清单。只取需要的字段，坏条目跳过；secretRef 只用来判断是不是免密，不往外传。 |
| `MODEL_SERVICES_SERVICE` | 常量 | 178 | 模型服务插件提供的服务名；清单里写在 optional，没装、关了写小说照样能开。 |
| `optionalService(ctx, name)` | 函数 | 185 | 取可选服务：清单 optional 里的服务基座不 inject，直接读 ctx 的属性会抛「cannot get property … without inject」（走查 46、75：写小说因此拿不到模型服务）。先试直接取，抛了或没有就借基座的 reflect 按全名现取；都取不到给 null。 |
| `fengGateway(ctx, resources, opts)` | 函数 | 205 | 模型网关：清单问 model-services（没装就读设置），请求请本体代发。 |
| `fengLogger(ctx)` | 函数 | 260 | 日志交基座：发 plugin/log。附带的对象只取 message，免得把请求体整段写进日志。 |
| `emitReply(ctx, requestId, op, response)` | 函数 | 285 | 发回执；太大就切段发。 |
| `emitStream(ctx, event)` | 函数 | 308 | 生成中的事件：正文片段本身也可能偏大，超了就拆成几条 delta。 |
| `AttachedNovel` | 接口 | 356 |  |
| `attachNovel(ctx, resources, opts)` | 函数 | 367 | 挂上后端。监听立刻挂上（风的 apply 是同步的），读数据在后台进行，读完之前到的命令先等着，读完再处理。 |

### `src/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `attachNovel、scopedFiles、servicesFrom、fengGateway、DATA_FOLDER` | 转出 | 4 | 从 ./feng/server.ts |
| `AttachedNovel、FengCtx、FengResources、NovelBackend、ScopedFsLike、StartOptions` | 转出 | 5 | 从 ./feng/server.ts |
| `*` | 转出 | 13 | 从 ./feng/protocol.ts |
| `NovelService` | 转出 | 14 | 从 ./service/service.ts |
| `METHODS、createDispatcher` | 转出 | 15 | 从 ./service/channels.ts |
| `CallResponse` | 转出 | 16 | 从 ./service/channels.ts |
| `NovelStore、MemoryFiles` | 转出 | 17 | 从 ./store/store.ts |
| `StoreFiles、StoreOptions` | 转出 | 18 | 从 ./store/store.ts |
| `HostCallClient、defaultLlmFactory、parseReply、toAnthropic` | 转出 | 19 | 从 ./llm/gateway.ts |
| `ModelGateway、HostCallResult、ModelCallPath` | 转出 | 20 | 从 ./llm/gateway.ts |
| `OpenAiClient` | 转出 | 21 | 从 ./llm/openai.ts |
| `LlmClient、LlmFactory、ChatRequest、ChatResult` | 转出 | 22 | 从 ./llm/types.ts |
| `*` | 转出 | 23 | 从 ./core/types.ts |

### `src/llm/gateway.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ModelServiceInfo、ModelServiceType` | 转出 | 15 | 从 ../core/types.ts |
| `ModelCallPath` | 类型 | 27 |  |
| `HostCallResult` | 类型 | 29 |  |
| `ModelGateway` | 接口 | 32 |  |
| `HOST_CALL_LIMIT_MS` | 常量 | 46 | 本体单次代发的时限；接近这个时长失败多半是超时，不是网络问题。 |
| `HostCallClientOptions` | 接口 | 48 |  |
| `HostCallClient` | 类 | 58 | 经本体代发的客户端：一次拿到整段回话，不能流式。 |
| `toAnthropic(messages)` | 函数 | 222 | OpenAI 格式的消息转成 Anthropic 的：system 单独放，相邻同角色合并，第一条必须是 user。 |
| `parseReply(body, type)` | 函数 | 250 | 从回包里取正文、用量和结束原因。两家格式都认，思考块不当正文。 |
| `defaultLlmFactory(gateway)` | 函数 | 327 | 默认的客户端选择： - 免密的 OpenAI 兼容服务且有 fetch：插件直连，能流式，不分段； - 其余（带密钥的、Anthropic）：经本体代发。 |

### `src/llm/openai.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `OpenAiClientOptions` | 接口 | 25 |  |
| `chatCompletionsUrl(baseUrl)` | 函数 | 47 |  |
| `OpenAiClient` | 类 | 58 |  |
| `redact(text, key)` | 函数 | 318 | 防止服务商把 Key 原样回显到错误信息里。 |

### `src/llm/pricing.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `costOf(usage, pricing)` | 函数 | 5 | 按每百万 token 价格算一次调用的花费。没配价格返回 null。 |

### `src/llm/sse.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `readSse(body, onChunk, signal)` | 函数 | 2 | 极简 SSE 解析：把字节流切成一条条 data。 |

### `src/llm/think.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ThinkFilter` | 类 | 8 |  |

### `src/llm/types.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ChatRequest` | 接口 | 4 |  |
| `Usage` | 接口 | 16 |  |
| `ChatResult` | 接口 | 24 |  |
| `LlmClient` | 接口 | 33 |  |
| `LlmFactory` | 类型 | 43 | 按模型配置和它对应的风模型服务造客户端；测试里换成假模型。 |
| `LlmErrorKind` | 类型 | 45 |  |
| `LlmError` | 类 | 70 |  |

### `src/service/channels.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `METHODS` | 常量 | 25 |  |
| `MethodName` | 类型 | 150 |  |
| `CallResponse` | 类型 | 152 |  |
| `createDispatcher(svc)` | 函数 | 155 |  |
| `describeError(e)` | 函数 | 171 |  |

### `src/service/logger.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Logger` | 接口 | 2 | 插件里写日志用的接口；风里接到 plugin/log 事件，交基座写日志。 |

### `src/service/service.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GenerateResult、NovelEvent、ProfileView、Replacement、ServiceView` | 转出 | 55 | 从 ../core/types.ts |
| `BudgetError` | 类 | 74 |  |
| `UserError` | 类 | 83 |  |
| `ServiceDeps` | 接口 | 90 |  |
| `NovelService` | 类 | 118 |  |

### `src/store/store.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DATA_VERSION` | 常量 | 38 | 文件格式版本；以后改结构时据此迁移。 |
| `StoreFiles` | 接口 | 41 | 存储用到的文件能力，路径都是相对数据目录的。风里由 ctx.fs() 适配，测试里用内存实现。 |
| `MemoryFiles` | 类 | 53 | 测试和独立调试用的内存文件。 |
| `DEFAULT_SETTINGS` | 常量 | 229 |  |
| `StoreOptions` | 接口 | 236 |  |
| `NewNovel` | 类型 | 251 |  |
| `NewEntity` | 类型 | 254 |  |
| `NewRule` | 类型 | 256 |  |
| `NewFact` | 类型 | 257 |  |
| `NewThread` | 类型 | 259 |  |
| `NewArc` | 类型 | 261 |  |
| `NewChapter` | 类型 | 262 |  |
| `NewScene` | 类型 | 265 |  |
| `NewProfile` | 类型 | 266 |  |
| `NewProposal` | 类型 | 268 |  |
| `NotFoundError` | 类 | 272 |  |
| `NOVEL_TRASH_MS` | 常量 | 298 | 删到「最近删除」的作品放多久后彻底删：7 天。 |
| `NovelStore` | 类 | 300 |  |

### `test/fake-feng.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `nodeScopedFs()` | 函数 | 16 |  |
| `FakeCtx` | 接口 | 43 |  |
| `createFakeCtx(extra, fs)` | 函数 | 52 |  |
| `DevService` | 接口 | 82 |  |
| `devServiceFromEnv(env)` | 函数 | 91 |  |
| `devModelServices(svc)` | 函数 | 109 | model-services 插件 list() 回包的样子（不带密钥）。 |
| `devAskHost(svc, timeoutMs)` | 函数 | 137 | 模拟外壳的 modelServicesCall：补地址和鉴权头，非流式，30 秒上限。 |

### `test/helpers.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `service(over)` | 函数 | 7 |  |
| `FakeGateway` | 类 | 22 | 假的风模型服务：服务清单可改，代发请求按脚本回。 |
| `memStore()` | 函数 | 45 |  |
| `Script` | 类型 | 54 |  |
| `FakeLlm` | 类 | 65 | 按脚本回复的假模型。记录每次收到的请求。 |
| `seedNovel(store)` | 函数 | 106 | 建一部带人物、两章、几场的小书。 |
