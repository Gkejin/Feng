# novel

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/novel`（包名 `@feng/plugin-novel`）

左栏一个「写小说」入口，打开是一整页写作台：先定设定集和大纲，再按场景卡一场一场写，写完自动查前后矛盾和 AI 腔，定稿后把这一章带来的变化记回设定集。

为什么这么做、怎么用：[README](../../../plugins/novel/README.md)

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
| `default` | 默认导出 | 5 | 写小说：左栏底部一个入口，打开是一整页写作台（大纲与设定 · 正文 · 场景卡与检查）。 |

### `client/ui/kit.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ClientContext` | 常量 | 5 |  |
| `useClient()` | 函数 | 7 |  |
| `useAction()` | 函数 | 14 | 统一处理异步操作的加载态与错误提示。 |
| `Button({…})` | 函数 | 41 |  |
| `Field({…})` | 函数 | 62 |  |
| `TextInput(props)` | 函数 | 82 |  |
| `TextArea(props)` | 函数 | 102 |  |
| `Select(props)` | 函数 | 121 |  |
| `ErrorLine({…})` | 函数 | 141 |  |
| `Tabs({…})` | 函数 | 147 |  |
| `Modal({…})` | 函数 | 172 |  |
| `lines(v)` | 函数 | 201 | 列表字段：每行一项。 |

### `client/ui/NovelApp.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NovelAppProps` | 接口 | 23 |  |
| `NovelApp(props)` | 函数 | 31 |  |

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
| `SceneContextInput` | 接口 | 33 |  |
| `AssembleOptions` | 接口 | 58 |  |
| `AssembledContext` | 接口 | 71 |  |
| `PRIORITY` | 常量 | 77 | 区块重要程度：数字越大越重要，越晚被缩减。 |
| `KIND_LABEL` | 常量 | 137 |  |
| `THREAD_KIND_LABEL` | 常量 | 145 |  |
| `assembleSceneContext(input, opts)` | 函数 | 173 |  |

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
| `povRule(pov)` | 函数 | 11 |  |
| `writerSystemRules(novel)` | 函数 | 22 |  |
| `SAMPLE_PREFACE` | 常量 | 41 |  |
| `taskInstruction(opts)` | 函数 | 44 |  |
| `maxTokensForWords(targetWords, cap)` | 函数 | 68 | 根据目标字数给出输出上限：中文大约每字 1～1.5 token，再留余量。 |
| `openingsInstruction(count)` | 函数 | 74 |  |
| `ExtractionInput` | 接口 | 84 |  |
| `extractionMessages(input)` | 函数 | 94 |  |
| `ExtractionResult` | 接口 | 144 |  |
| `ReviewInput` | 接口 | 155 |  |
| `reviewMessages(input)` | 函数 | 164 |  |
| `RewriteItem` | 接口 | 210 |  |
| `rewriteMessages(opts)` | 函数 | 218 |  |
| `premiseMessages(idea, count)` | 函数 | 283 |  |
| `styleGuideMessages(samples)` | 函数 | 298 |  |
| `arcsMessages(novel, entities, rules, count)` | 函数 | 316 |  |
| `chaptersMessages(opts)` | 函数 | 336 |  |
| `scenesMessages(opts)` | 函数 | 364 |  |
| `styleTrialMessages(novel, brief)` | 函数 | 392 |  |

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
| `EntityKind` | 类型 | 52 |  |
| `Importance` | 类型 | 53 |  |
| `Entity` | 接口 | 55 |  |
| `Rule` | 接口 | 72 |  |
| `Fact` | 接口 | 89 | 状态账本里的一条事实。 |
| `ThreadKind` | 类型 | 106 |  |
| `ThreadStatus` | 类型 | 107 |  |
| `PlotThread` | 接口 | 110 | 伏笔、悬念、承诺、支线。 |
| `Arc` | 接口 | 129 |  |
| `ChapterStatus` | 类型 | 139 |  |
| `Chapter` | 接口 | 141 |  |
| `SceneStatus` | 类型 | 157 |  |
| `Scene` | 接口 | 159 |  |
| `VersionOrigin` | 类型 | 183 |  |
| `SceneVersion` | 接口 | 185 |  |
| `ProposalKind` | 类型 | 195 |  |
| `ProposalPayloads` | 接口 | 198 |  |
| `ProposalStatus` | 类型 | 215 |  |
| `Proposal` | 类型 | 217 |  |
| `Role` | 类型 | 231 |  |
| `ROLES` | 常量 | 232 |  |
| `Pricing` | 接口 | 234 |  |
| `LlmProfile` | 接口 | 242 |  |
| `RoleAssignment` | 类型 | 267 |  |
| `DailyBudget` | 接口 | 269 |  |
| `ChatMessage` | 接口 | 276 |  |
| `SectionId` | 类型 | 281 |  |
| `ContextItemReport` | 接口 | 295 |  |
| `ContextReport` | 接口 | 306 |  |
| `ContextOverrides` | 接口 | 313 |  |
| `IssueCategory` | 类型 | 322 |  |
| `Severity` | 类型 | 345 |  |
| `Issue` | 接口 | 347 |  |
| `GenerationRecord` | 接口 | 364 |  |
| `ModelServiceType` | 类型 | 387 |  |
| `ModelServiceInfo` | 接口 | 390 | 界面和 service 看到的服务信息：没有密钥，也不带密钥编号。 |
| `NovelEvent` | 类型 | 404 |  |
| `ProfileView` | 接口 | 411 |  |
| `ServiceView` | 类型 | 422 | 给界面看的服务清单：不含密钥和密钥编号。 |
| `GenerateResult` | 接口 | 424 |  |
| `Replacement` | 接口 | 436 |  |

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
| `fengGateway(ctx, resources, opts)` | 函数 | 178 | 模型网关：清单问 model-services（没装就读设置），请求请本体代发。 |
| `fengLogger(ctx)` | 函数 | 234 | 日志交基座：发 plugin/log。附带的对象只取 message，免得把请求体整段写进日志。 |
| `emitReply(ctx, requestId, op, response)` | 函数 | 259 | 发回执；太大就切段发。 |
| `emitStream(ctx, event)` | 函数 | 282 | 生成中的事件：正文片段本身也可能偏大，超了就拆成几条 delta。 |
| `AttachedNovel` | 接口 | 330 |  |
| `attachNovel(ctx, resources, opts)` | 函数 | 341 | 挂上后端。监听立刻挂上（风的 apply 是同步的），读数据在后台进行，读完之前到的命令先等着，读完再处理。 |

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
| `redact(text, key)` | 函数 | 321 | 防止服务商把 Key 原样回显到错误信息里。 |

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
| `METHODS` | 常量 | 27 |  |
| `MethodName` | 类型 | 141 |  |
| `CallResponse` | 类型 | 143 |  |
| `createDispatcher(svc)` | 函数 | 146 |  |
| `describeError(e)` | 函数 | 162 |  |

### `src/service/logger.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Logger` | 接口 | 2 | 插件里写日志用的接口；风里接到 plugin/log 事件，独立调试时接到控制台。 |
| `consoleLogger` | 常量 | 8 |  |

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
| `DEFAULT_SETTINGS` | 常量 | 223 |  |
| `StoreOptions` | 接口 | 230 |  |
| `NewNovel` | 类型 | 245 |  |
| `NewEntity` | 类型 | 248 |  |
| `NewRule` | 类型 | 250 |  |
| `NewFact` | 类型 | 251 |  |
| `NewThread` | 类型 | 253 |  |
| `NewArc` | 类型 | 255 |  |
| `NewChapter` | 类型 | 256 |  |
| `NewScene` | 类型 | 259 |  |
| `NewProfile` | 类型 | 260 |  |
| `NewProposal` | 类型 | 262 |  |
| `NotFoundError` | 类 | 266 |  |
| `NovelStore` | 类 | 291 |  |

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
