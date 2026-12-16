# knowledge

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/knowledge`（包名 `@feng/plugin-knowledge`）

把你定的一个文件夹里的笔记、图片和设计稿收进来，在本机按 SQLite 全文加标题索引找到最相关的原文，点开就能看；字面命中不足或点名 smart 时按需请主力对话模型扩词重排，问答也走同一位模型；各家 AI 和主会话里的风都能照你定的资料文件夹查笔记、读原文。只读这个文件夹，不改你的原文件；只有按需请模型扩词重排或问答时，才把打码后的段落发给所选模型服务。

## 功能

出处：[docs/功能/knowledge.json](../../功能/knowledge.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 资料库：浏览笔记关系网与相关笔记跳转、按颜色和风格搜图、看缩略图及打开/定位/复制路径/拖出文件 | 左栏插件组「资料库」、命令面板「打开资料库」，开成占主区域的整页（页头「← 回到对话」收起） | `knowledge-center.spec.ts`、`real-data-open.spec.ts` | M-资料库打开即有资料 |
| 资料库问答：按问题做字面与向量语义两路检索找原文段落，支持排除段落、翻页找更多、转交主会话回答或一键存进记忆 | 资料库页「问答」分区 | `knowledge-ask.spec.ts` | 无 |
| 资料库给 AI 的 MCP 只读工具：按问题并支持目录/标题/标签筛选混合检索笔记段落，以及按行号分段读打码原文 | feng MCP 工具（knowledge_search、knowledge_read） | 无 | M-资料库搜索 |

## 要点

- 整页：资料库和任务中心、画布一样是占满主区域的整页（`client/ui/KnowledgePage.tsx` 贡献 `app.page`），卡片按宽屏铺开、整页滚动；「打开资料库」命令留给命令面板、设置搜索「在资料库 › 设置」和插件中心「去看看」，跳去对话、设置、记忆前先收起整页。交给风回答后的轻提示挂在 `app.overlay`。出处：`client/ui/KnowledgePage.tsx`、`client/ui/session.ts`（startKnowledge）
- 资料文件夹：在资料库里选一个文件夹（设置项 `knowledge.directory`），换文件夹走系统选择窗口、不手敲路径，选好当场扫一遍。出处：`client/ui/KnowledgeCenter.tsx`（pickDirectory）、`server/index.mjs`、`packages/contracts/src/settings.ts`
- 建库与扫描图：只读扫描文件夹里的 .md（最多 1000 份、单份 1 MB 上限），抽出标题、frontmatter 标签、[[链接]] 和图片链接，建成笔记、连接、段落的图；扫描图只给浏览和相关笔记用，后台按修改时间和大小增量更新、只重读改过的文件，同一份目录 30 秒内只扫一次；笔记改了最多半分钟后资料库和各家 AI 就查得到新内容。出处：`server/knowledge-search.mjs`（scanKnowledgeGraph、refreshKnowledgeGraph）、`server/index.mjs`（getKnowledgeGraph 与缓存清理定时器）
- 笔记浏览与查找：全部资料页按标题或正文搜，卡片和详情的摘要去掉 Markdown 记号成纯文字（表格去竖线和分隔行、格子用「 · 」连，标题井号、列表、加粗等记号不露，`client/ui/excerpt.ts`），点开看摘要、在资料文件夹里的位置（整条路径悬停看）、链接了几处、被链接几处；打开原文、在文件夹中显示走外壳的受控文件命令，只放行资料文件夹里登记过、确实在目录里且不是符号链接的文件；「存进记忆」把正文填进记忆管理的一条新便签、确认后才保存，记忆管理插件关着时就地说怎么打开；「复制为任务」把正文连出处复制成任务卡。出处：`client/ui/KnowledgeCenter.tsx`、`server/knowledge-search.mjs`（createKnowledgeFileValidator）
- 统一索引随搜索更新：搜索默认先查本机的 SQLite 全文加标题索引，范围覆盖代码结构文档、机制手册、记忆仓库和资料文件夹；按修改时间加大小增量建库，新加、改过、删掉的笔记 60 秒内反映到结果里，不用再手动跑命令行建索引；60 秒内不重复建、在途那次所有搜索共用；建库失败照旧读老库，插件卸载后不再建。出处：`server/index.mjs`（refreshKnowledgeIndex、buildKnowledgeIndex、indexedPassages）、`apps/知识库/src/索引.ts`（建立索引）
- 主力对话模型按需扩词重排：设置项 `knowledge.chatModel` 填「服务编号/模型名」（OpenAI 兼容或 Anthropic，可云端、本机、局域网）或 `feng`（复用风当前模型，先照 `feng.model` 找服务和模型，没选再读数据文件夹「设置/风/设置.json」）。平时默认只走毫秒级字面与标题索引；字面命中不足 3 条或请求带 `smart: true` 时才请模型把口语提问拆成 3–6 个检索关键词补搜，再请它挑出最相关的前几条；超时、报错、回得不对都自动退回字面结果，绝不报错。问答与扩词重排共用同一位模型。出处：`server/knowledge-chat.mjs`（expandQuery、rerankPassages、answerQuestion）、`server/index.mjs`（findPassages、ask）
- 按词搜索：按问题里的词项检索原文段落，越少见的词分量越重，一个词项都没命中的段落不返回；标了作废或归档的笔记排后面。出处：`server/knowledge-search.mjs`（searchPassages、noteTags、sortKnowledgePassages）
- 按意思搜索（向量）：在模型服务里选一个 OpenAI 兼容的嵌入模型，给每段算向量，存进插件数据目录的「知识索引」，并按服务地址和模型分开存文件，换服务或换模型不会拿错向量；段落改了或删了，旧向量就地丢掉、只补算缺的，写盘先写临时文件再改名，写到一半断电不会留下半份索引。出处：`server/knowledge-embeddings.mjs`（createKnowledgeIndexer、embedTexts）、`server/index.mjs`（semanticPassages）
- 带密钥的模型服务由外壳代发：模型服务的密钥只存在外壳的密钥库里，除 butler 插件外别的插件拿不到明文，带密钥的服务不能由资料库自己发请求：按意思找的嵌入、问答和扩词重排都只交服务编号、接口路径和请求体，由外壳按设置里那项服务补鉴权头（OpenAI 兼容用 Authorization Bearer，Anthropic 用 x-api-key 加 anthropic-version），只许 POST 到该服务自己地址下的 /embeddings、/chat/completions、/messages，带 30 秒超时；回包只有状态码和内容，明文不回插件、不进日志。免密服务（密钥编号 0）仍由插件自己直发。出处：`packages/contracts/src/host-bridge.ts`（modelServicesCall）、`apps/shell/src/host-bridge.ts`（runModelServicesCall）、`server/index.mjs`（hostModelCaller）、`server/knowledge-embeddings.mjs`（embedTexts）、`server/knowledge-chat.mjs`（callChat）
- 按词、按意思两路合并：按词找和按意思找各取 20 段，按倒数排名合成一份再截到要的条数，两边都排得靠前的放最前面；按意思找没接上、出错或索引还在算时，界面和答复里都会用一句话说清这次是怎么找的。出处：`server/knowledge-embeddings.mjs`（mergeByRank）、`client/ui/KnowledgeAsk.tsx`（semanticNote）、`server/knowledge-mcp.mjs`（modeOf）
- 问答：问答页先找出最相关的几段原文列出来，可交给主会话按这几段回答，也能用和扩词重排同一位的主力对话模型作答（没配模型或模型没回就照样列出原文、并说清原因）；还能把这几段连出处填进记忆管理的一条新便签（确认后保存）、或复制成任务卡发给主会话。出处：`client/ui/KnowledgeAsk.tsx`（butlerPrompt、askButler）、`server/index.mjs`（passages、ask）、`server/knowledge-chat.mjs`（answerQuestion）
- 相关笔记：点开一篇笔记，按互相链接和少见的共同关键词算出相关的几篇，每篇写清是靠链接还是靠词项连上的，点一篇接着往下看，还能一路返回。出处：`server/knowledge-search.mjs`（recommendRelatedNotes）、`client/ui/KnowledgeCenter.tsx`（showNote、goBack）
- 筛选：搜索结果可以按所在目录前缀、标题路径里的关键词、frontmatter 标签过滤，标签要全部命中才算过；带 dir/heading/tags 的搜索直接在 SQLite 字面与标题索引里按路径前缀、标题路径、标签筛，不再回整张图重找，索引库任意一份文件都不等扫描图。出处：`server/index.mjs`（sqlFiltersOf、indexedPassages、filterKnowledgePassagesFromSearch）、`server/knowledge-search.mjs`（knowledgeFilterFields、filterKnowledgePassages）、`server/knowledge-mcp.mjs`
- 搜图：图片搜索页按关键词、颜色、风格找图片和设计稿；颜色和风格由外壳分析图片像素得出，留一张最长边 96 的缩略图，缩略图能直接拖出去用；svg 读出宽高当预览，pdf、psd、fig、sketch、ai 这类设计源文件只按文件名和所在文件夹搜、不解析内容；图片索引存成数据文件夹里的一份 JSON，读坏了或被删了都能重建。出处：`server/knowledge-search.mjs`（searchImages、analyzeImage、svgDimensions、createFileImageIndexStore）、`server/index.mjs`（images、hostImageAnalyzer）、`client/ui/KnowledgeCenter.tsx`
- 给各家 AI 与主会话的工具：经本机管道给模型和主会话里的风两个只读工具：knowledge_search 搜笔记，默认走统一索引，命中不足或带 smart 时按需扩词重排，回包 mode 写明这次是「字面与标题索引」「索引加对话模型扩词重排」还是「含可选向量混合」；knowledge_read 读原文，一次最多 300 行、6 万字，长笔记分次读。只读设置里的资料文件夹及各配置范围，笔记里写着的密钥、令牌先打码再发。出处：`server/knowledge-mcp.mjs`、`plugins/dispatch/mcp/core.mjs`（BUTLER_TOOL_NAMES 含 KNOWLEDGE_TOOL_NAMES）、`server/index.mjs`（mcp）
- 命令、服务与热装卸：命令通道接 graph、images、recommend、passages、mcp 五种操作，参数按旧 IPC 口径校验，结果放 result 里回传；插件对外提供 search、passages、recommend、graph、images、mcp、ask 七个服务方法，ask 用主力对话模型按检索到的段落作答；卸载时停掉缓存定时器、清空扫描缓存和在途请求登记，不重启应用。出处：`server/commands.mjs`、`server/index.mjs`
- 资料卡片：卡上只出一行摘要（表格不进摘要、去掉 markdown 记号、超长省略），不再在卡里「展开全文」；「存进记忆」「复制为任务」悬停或键盘 Tab 进卡片时才出现（触屏一直显示）。「已读进 N 份资料」读完才写，没读完不写 0。内容同页面统一宽度。
- 读 `knowledge.chatModel` 时先过契约的 `knowledgeChatChoiceOf`：老版本存的 `feng`（含大小写、前后空格不一的写法）照样当作「和风一样」，不会被当成认不出的服务编号退回只建索引

## 计划开发

- 给各家 AI 的读图工具还没做：现在模型只有搜笔记和读原文两件，图片搜索只对资料库界面开放，各家 AI 还不能照颜色、风格或文件名找图。
- pdf 和设计源文件（psd、fig、sketch、ai）只列出来、按文件名和所在文件夹搜索，正文还没解析，搜不到文件里面写的文字。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 资料库 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | `settings:service`、`butler:secret`、`model-services:service` |
| 权限 | `host:analyzeImage`、`host:modelServicesCall` |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `knowledge/state`（`server/commands.mjs:43`）
- `knowledge/log-error`（`server/index.mjs:1861`）

订阅的事件（`ctx.on`）：

- `knowledge/command`（`server/index.mjs:2089`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 转出 | 2 | 从 ./ui/index.ts |

### `client/ui/ask-exclude.ts`

资料库问答找到的段里，用户点了「不用这段」的：交给管家和存进记忆时不带它，序号跟着重排。只在这一次结果里有效，重新问（结果换了一份）就清掉；不记反馈、不降权，服务端不动。找不到时给的三条下一步也放这里。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `passageKey(passage)` | 函数 | 13 | 一段的身份：同一篇笔记从哪一行起。 |
| `toggleExcluded(excluded, key)` | 函数 | 17 |  |
| `keptPassages(passages, excluded)` | 函数 | 23 |  |
| `exitsAllowed(passages, excluded)` | 函数 | 31 | 「直接回答」「交给风回答」「存进记忆」「复制原文和出处」能不能点：至少留一段。 |
| `KEEP_ONE` | 常量 | 39 | 全不用时两个出口旁边写的话。 |
| `activeExclusions(marked, current)` | 函数 | 44 | 记下的「不用」是哪一次结果的：跟眼前这次对不上（重新问过、清空了）就当没有。 |
| `EMPTY_STEPS` | 常量 | 52 | 一段也没找到时的三条下一步。 |

### `client/ui/ask-paging.ts`

资料库问答一次找几段：先找 5 段，找满了还能「再多找 5 段」，最多 10 段（跟资料库对外的问法一致）。找到的比上限少，说明已经找全，不再给这个按钮。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ASK_LIMIT` | 常量 | 6 | 资料库问答一次找几段：先找 5 段，找满了还能「再多找 5 段」，最多 10 段（跟资料库对外的问法一致）。找到的比上限少，说明已经找全，不再给这个按钮。 |
| `resultHead(count, limit)` | 函数 | 11 | 结果头：这次找到几段、一次最多几段。 |
| `canFindMore(count, limit)` | 函数 | 15 |  |
| `nextLimit(limit)` | 函数 | 19 |  |

### `client/ui/ask-status.ts`

资料库问答搜索框下那一行：现在按什么方式找。进页用只查状态的那一问（不读资料、不调模型）加上设置里的「资料库主力模型」写出来；搜完换成这次回包里实际走了哪几路：字面和标题索引、主力模型补词重排、按意思找。确知没接资料库主力模型时带「去设置 > 模型服务」，点了打开设置、定位到「资料库主力模型」那一行并闪一下；按意思找是可选的，没开不催。原规格见记忆仓库 项目/风/调研/界面参考/资料库问答/资料库问答.md 第 4 节①。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SearchMode` | 类型 | 16 | 这次找原文实际走了哪几路：回包里的 mode，只认这四种。 |
| `SemanticStatus` | 类型 | 22 | 按意思找的状态，搜过的再带上这次实际走了哪几路（mode）。mode 跟着状态一起存进问答会话，跳去管家、记忆再回来，这一行照样写得出这次是怎么找的。 |
| `searchModeOf(reply)` | 函数 | 27 | 从回包里取这次走了哪几路：认得的才收，旧版没带或写了别的就当没有。 |
| `CHAT_MODEL_SETTING` | 常量 | 36 | 设置里「资料库主力模型」那一项的键。 |
| `chatModelOn(values)` | 函数 | 42 | 设置里接没接资料库主力模型：跟服务端同一口径，不是文字或是空串都算没接，其余（默认 feng 是和风一样）都算接了。设置读不到（null）就是不知道，那一行不提主力模型。 |
| `semanticNote(status)` | 函数 | 49 | 这次按意思找用没用上，一句话告诉用户。 |
| `MODEL_SERVICES_TARGET` | 常量 | 64 | 没接资料库主力模型时那颗按钮：落点是设置「模型服务」一节里的「资料库主力模型」那一行。 |
| `EMBEDDING_MODEL_TARGET` | 常量 | 70 | 按意思找没成时那颗按钮：落点是设置「模型服务」一节里的「资料库按意思找用的模型」那一行。 |
| `AskStatusLine` | 接口 | 75 |  |
| `askStatusLine(status, searched, chat)` | 函数 | 98 | 那一行写什么：searched 为 false 是进页时问到的（按意思找的状态加上设置里接没接主力模型）， true 是这次搜完回包里的（照回包的 mode 写实际走了哪几路，旧版没带 mode 时按按意思找的状态推）。 chat 是设置里接没接资料库主力模型，null 是不知道；还没问到状态（status 为 null）不出这一行。 |

### `client/ui/AskAnswer.tsx`

资料库问答的「直接回答」：拿这次没标「不用这段」的几段，请资料库主力模型就这几段作答，答案摆在结果上方。回答里的【1】【2】是送去的第几段，点了跳到那一段；后端只回 { ok, answer, reason }，这里按外部数据收。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `AnswerSource` | 接口 | 7 | 送去作答的一段：后端只要正文，出处由界面按序号对回去。 |
| `AnswerReply` | 接口 | 13 | 后端回的那一包，逐字段兜底：不是对象、没写 ok 的都当没答成。 |
| `answerReplyFrom(raw)` | 函数 | 19 |  |
| `answerPayload(question, sources)` | 函数 | 30 | 发给后端的那份：只带正文，顺序就是回答里【n】的 n。 |
| `AnswerPiece` | 类型 | 38 | 回答拆成一截截：普通字、和能点的引用（只认 1 到送去段数之间的号，别的原样当字）。 |
| `answerPieces(answer, count)` | 函数 | 44 |  |
| `answerFailureText(reason)` | 函数 | 60 | 后端说没答成时那句：没给原因写一句兜底，再接下一步；已经找到的原文照旧在下面。 |
| `ANSWER_NEEDS_MODEL` | 常量 | 69 | 没接资料库主力模型时按钮旁那句。 |
| `AskAnswer({…})` | 函数 | 72 | 答案那块：小标题、正文（引用能点）、一行说明这是按哪几段答的。 |

### `client/ui/excerpt.ts`

资料卡片上的摘要：把 Markdown 记号去掉，只留看得懂的字。 2026-12-14 真机走查：摘要把表格原样露出来（「| 编号 | 规则 |」「|---|」），标题井号也在。去掉：开头的信息头、和标题重复的一级标题、代码块的 ``` 行、表格分隔行；表格行去竖线、格子用「 · 」连；标题井号、列表记号、引用记号、加粗斜体、行内代码、链接和图片记号都去掉。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `plainExcerpt(text, title)` | 函数 | 46 | title：笔记标题；和它一样的那行一级标题去掉，不重复显示。 |
| `CARD_EXCERPT_CHARS` | 常量 | 70 | 卡片上最多露几个字：多的用省略号收住，点标题看全文，卡片上不再挂「展开全文」。 |
| `cardExcerpt(text, title)` | 函数 | 82 | 资料卡片上的摘要：只留正文句子，表格整块不上卡片（表头「编号 · 规则 · 判据」这类是内部格式，2026-12-14 走查第 50 条）；整篇只有表格时才退回用表格里的数据行（不含表头）。超过 CARD_EXCERPT_CHARS 个字用省略号收住。 |
| `notesSummary(input)` | 函数 | 106 | 「全部资料」页签顶上那行：读完了才报篇数，还没读完不写「已读进 0 份」（走查第 49 条）；正在读由下面列表的位置说（「正在读这个文件夹里的资料…」），这行不重复。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 7 | 资料库：笔记、问答和图片搜索在一张整页里；左栏入口、命令面板和设置搜索都开这一页。 |

### `client/ui/knowledge-failure.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `plainReason(raw, empty)` | 函数 | 15 | 原因换成人话：去掉引号里的和盘符开头的路径后还有中文的照写；「没能打开：英文报错」这种只换冒号后面那段；英文报错先认常见的，认不出就写「出了没认出来的错」，不往界面上贴原文。 |
| `knowledgeFailure(what, error, hint, retry)` | 函数 | 41 | what 是「没能刷新资料」这类开头；hint 是原因说不清时接在后面的下一步；retry 是等太久时说的话，默认「等太久没有回话，稍后再试」。超时不接 hint：等太久不是资料没扫过，不引人去刷新资料。英文原文不往界面上贴，经 plainReason 换成人话。 |
| `stillShowing(requestedId, openId)` | 函数 | 54 | 相关笔记回来时，点开的还是要它的那一篇才显示；连点了别的，晚回的这份丢掉。 |

### `client/ui/KnowledgeAsk.tsx`

资料库的问答：本机按问题找出最相关的几段原文，再交给风按这几段回答。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMORY_OFF` | 常量 | 51 | 「存进记忆」没人接：记忆管理插件关着。插件开关在左栏的「插件中心」。 |
| `openPluginCenter()` | 函数 | 58 | 「去插件中心」：打开左栏的插件中心整页。 |
| `Passage` | 接口 | 62 |  |
| `passagesFrom(raw)` | 函数 | 79 | 回包里的段落按外部数据收：缺字段、类型不对的按空值补齐，matched 缺了或是 null 当空数组；不是对象的那段丢掉。一段坏了只影响这一段，不让整个面板画不出来。 |
| `semanticNote、SemanticStatus` | 转出 | 108 | 从 ./ask-status |
| `isFindMore(last, text, directory)` | 函数 | 114 | 这次找是不是「再多找」：同一个文件夹里同一个问句又找一次。是的话已标的「不用这段」带过去，失败也不清掉已经找到的那几段。 |
| `sameFolder(requested, current)` | 函数 | 122 | 回包回来时文件夹还是发请求时那个才收：等的时候在设置页签换了文件夹，旧文件夹晚回的这份丢掉，列表和提示都不动（同 stillShowing 的意思）。 |
| `clipText(text, limit)` | 函数 | 127 | 正文截到 limit 字：截了就补「…」，cut 说截没截，截了的给「展开全文」。 |
| `ClippedText({…})` | 函数 | 137 | 截断的正文：默认露 limit 字加「…」，点「展开全文」露整段，再点收起。 |
| `passageMetaText(passage)` | 函数 | 161 | 每段下面那行灰字：字面找到的写命中的关键词，没有关键词的是按意思找到的。 |
| `passageSource(passage)` | 函数 | 166 | 一段的出处写法：笔记标题、小标题、行号，回答里每句都按这个标。 |
| `butlerPrompt(question, passages)` | 函数 | 200 | 交给风的那段话：问题、要求、几段原文带出处；风只按这几段答，答不了就直说。 |
| `KnowledgeAsk({…})` | 函数 | 209 |  |

### `client/ui/KnowledgeCenter.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `fileActionFailure(what, raw)` | 函数 | 37 | 打开、定位、复制路径、拖出文件没成的那句；外壳回的原因里已经说了怎么办，就不再补下一步。 |
| `KnowledgeCenter({…})` | 函数 | 157 | onNavigate：从资料库跳去别处（比如和风的对话）时，由外面关掉资料库。 |

### `client/ui/KnowledgePage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ButlerFilledHint()` | 函数 | 13 | 交给风回答以后的轻提示：资料库整页已经收起，这层挂在 app.overlay 里，在提示条的位置说一句「已填进输入框，核对后点发送」，读屏读得到；约 4 秒后自己收起，鼠标停在上面时不收，移开再等 4 秒。 |
| `KnowledgePage()` | 函数 | 47 | 资料库整页：落在中栏，页头（页名、关闭）由宿主外框给，内容列和别的整页同一条宽度（.page-content）。跳去对话、设置、记忆前先收起整页（layout.show 会先收整页），不然整页盖着看不见跳去的地方。 |

### `client/ui/session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LastAsk` | 接口 | 5 | 问答页上一次问的：问句、找到的段、按意思找的状态、这次上限。 |
| `rememberAsk(ask)` | 函数 | 20 |  |
| `lastAsk()` | 函数 | 24 |  |
| `clearLastAsk()` | 函数 | 28 |  |
| `askBelongsTo(ask, directory, previous)` | 函数 | 36 | 记下的这次问答是不是这个文件夹的：存了文件夹的照文件夹比；旧版没存的，只在文件夹没换过（刚打开时从空读到设置值，或者就是这个）时算数。 |
| `useLastAsk()` | 函数 | 41 |  |
| `BUTLER_FILLED` | 常量 | 46 | 交给风回答以后的那句：只填进输入框，不替人发。 |
| `announceButlerFilled()` | 函数 | 53 |  |
| `useButlerHint()` | 函数 | 57 |  |
| `KnowledgeTab` | 类型 | 62 | 资料库的页签：全部资料、问答、图片搜索、设置。 |
| `rememberTab(tab)` | 函数 | 71 |  |
| `initialTab()` | 函数 | 75 |  |
| `forgetTab()` | 函数 | 80 | 重开读过那一页就清掉（放在挂载后做：严格模式下初值会算两次）。 |
| `startKnowledge(host)` | 函数 | 88 | 装上：登记「打开资料库」命令，开的是资料库整页；命令面板、设置搜索「在资料库 › 设置」、插件中心「去看看」都走它。左栏入口由整页贡献自己出，命令不再另挂左栏入口。 |

### `server/commands.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `KNOWLEDGE_PLUGIN_ID` | 常量 | 7 |  |
| `KNOWLEDGE_COMMAND_EVENT` | 常量 | 8 |  |
| `KNOWLEDGE_STATE_EVENT` | 常量 | 9 |  |
| `handleKnowledgeCommand(ctx, service, payload, dependencies)` | 函数 | 52 | 处理一条资料库命令：先按旧 IPC 的口径校验，再转给 service。结果按旧 IPC 的形状放在 result 里；失败按命令事件的惯例发一条带错误文案的状态，不往外抛（宿主用 cordis emit 不会 await 监听器，抛出去只会变成无人接的拒绝）。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `migrateKnowledgeLogs(fs, oldDir, newDir)` | 函数 | 123 | 把数据文件夹第一层「知识日志」并进插件数据目录的同一份，并完删旧文件、空目录。只动调用.jsonl 和仓库推断.jsonl 两份；旧目录里还有别的东西就留着，不删。读旧写新都失败时保留旧文件，宁可多留一份也不丢日志。 |
| `default(ctx, resources)` | 函数 | 335 |  |

### `server/knowledge-chat.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CHAT_TIMEOUT_MS` | 常量 | 14 | 一次扩词、挑段或问答最多等这么久，超时就退回字面结果。 |
| `EXPAND_MIN` | 常量 | 16 | 扩词和挑段给的候选关键词条数。 |
| `EXPAND_MAX` | 常量 | 17 |  |
| `LITERAL_HIT_THRESHOLD` | 常量 | 19 | 字面命中少于这个数才按需找对话模型补搜（smart 请求不受这个门槛限制）。 |
| `MODE_LITERAL` | 常量 | 21 | 回包 mode 的机器值；文案由知识库接口层翻译成中文。 |
| `MODE_CHAT` | 常量 | 22 |  |
| `MODE_VECTOR` | 常量 | 23 |  |
| `MODE_CHAT_VECTOR` | 常量 | 24 |  |
| `redactSecrets(value, secrets)` | 函数 | 44 | 打码：把密钥原文换成星号，错误和发给界面的文字都不回显明文。 |
| `resolveChatTarget(rawChoice, deps)` | 函数 | 95 | 解析主力对话模型。空串是不启用；'feng' 复用风当前模型；其余按「服务编号/模型名」在模型服务清单里找，密钥编号交给外面解。 |
| `chatBody(target, instructions, userText)` | 函数 | 116 | 两家的对话请求体各一份；请外壳代发时只交这一份，鉴权头由外壳补。 |
| `chatRequest(target, instructions, userText)` | 函数 | 136 | 两家的对话接口各拼一份请求；本机、局域网免密服务不带鉴权头。 |
| `chatBlockTypes(body)` | 函数 | 160 | 回包里所有内容块的类型：查解析失败时写进 modelError，不只写「回话里没有文字」。 |
| `chatTextFrom(body)` | 函数 | 181 | 取回模型回的第一段正文，跳过思考块（不关思考，只是不当正文）。 Anthropic 的 content 块（thinking/text）、OpenAI 兼容的 choices 都认；考虑过「按 text 块原文返回」，但扩词那半仍要拿到纯正文，按原来的做法继续返回文字。 |
| `expandQuery(question, target, options)` | 函数 | 339 | 口语提问拆成检索关键词；模型出错、超时、回得不是数组都回 null，调用方照字面结果走。 |
| `rerankPassages(passages, question, target, options)` | 函数 | 366 | 挑最相关的前 N 段。失败、超时、编号不认都回原序，并标 ok:false；绝不因为模型抽风让搜索报错，也不会把密钥回给调用方。 |
| `answerQuestion(question, passages, target, options)` | 函数 | 407 | 问答与扩词、挑段用同一位模型；给它的原文由调用方先打码。 |

### `server/knowledge-embeddings.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `passageKey(text)` | 函数 | 33 |  |
| `embedTexts(target, texts, fetchImpl, timeoutMs, hostCall)` | 函数 | 50 | 一批段落算向量；失败给人话原因，不回显服务商原文。免密服务由插件自己发；带密钥的服务插件拿不到明文，改经 hostCall 请外壳补鉴权头代发。 |
| `createKnowledgeIndexer(deps)` | 函数 | 129 |  |
| `mergeByRank(lists, keyOf, k)` | 函数 | 276 | 按词找和按意思找各一份排名，合成一份：两边都排得靠前的放最前面（倒数排名相加，k 取 60）。同一段在两份里只留第一次出现的那个对象。 |

### `server/knowledge-mcp.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `READ_MAX_LINES` | 常量 | 15 | 一次最多读多少行、多少字：长笔记分几次读，免得一次塞满对方的上下文。 |
| `READ_MAX_CHARS` | 常量 | 16 |  |
| `handleKnowledgeMcp(command, deps)` | 函数 | 52 | 处理一条知识库命令，并在出口记一行用量：搜索记命中条数和模式，读原文记读没读到。记用量走 deps.recordUsage（在线写插件数据文件夹、离线写数据文件夹），写不进去只吞掉，不影响回包。 |

### `server/knowledge-search.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `knowledgeDirAnchorsOf(rootList, repoRootList)` | 函数 | 40 | 目录锚点：只收各范围根和它所在的仓库根，不往上爬十层父目录。仓库根按风的目录约定还原：docs/代码结构、docs/机制、docs/测试状态 三份文档范围往上只到仓库根的 docs 一层就停；记忆仓库（…/数据/我的）自己就是仓库根，不再往上还原上层路径，否则「风」「数据」这类上层目录名会成锚点，dir 填它们就整库命中。插件服务端不许直接引 node:fs 探测 .git，这里按约定还原，不起 git 进程；调用方有真实仓库根时经 repoRootList 显式传入（优先采用）。同一范围根下同名目录（我的/插件 与 docs/代码结构/插件）按锚点长度从长到短试，先匹配最贴切的一层；要不要带仓库前缀由用户给的 dir 决定，不额外改字。 |
| `userDirOf(anchors, path, wanted)` | 函数 | 62 | 一段命中相对用户锚点的目录（用户 dir 的口径），找不到锚点时退回第一个范围根。 |
| `noteTitle(text, fallback)` | 函数 | 133 | 笔记标题：正文里第一个一级标题（代码块里的不算），没有就用文件名。 README.md、说明.md 这类同名文件靠一级标题才分得清。 |
| `noteTags(text)` | 函数 | 147 | 笔记开头的 frontmatter tags：支持 tags: [甲, 乙] 和下面逐行 - 标签，和命令行那半同一套写法。 |
| `scanKnowledgeGraph(directory, dependencies)` | 函数 | 300 |  |
| `refreshKnowledgeGraph(directory, previous, dependencies)` | 函数 | 363 | 增量刷新扫描图：TTL 一过不再整图重读，只按文件修改时间和大小重扫变了的。没变的文件复用旧节点（正文、标题、标签都不动），变了或新增的重读，删掉的从节点里去掉；链接按全量节点重算（纯内存，不读文件）。previous 为空时等同全量扫描。 |
| `recommendRelatedNotes(path, options)` | 函数 | 570 | 从现成的扫描图里挑相关 Markdown。链接优先；词项按「越少见越有分量」加权后算两篇的相似度，篇幅长短不影响分数；同目录只作轻微加权。路径先做 realpath 校验，且必须能在扫描图里找到，目录外或未索引的笔记一律拒绝。 |
| `knowledgePassages(graph)` | 函数 | 790 | 全部段落（不带词项），按意思找建索引用；和按词找是同一套切法，两边的段落对得上。 |
| `passageMatchedTerms(question, text, weight)` | 函数 | 816 | 按问句和一段正文（标题加内容）算命中词。字面索引那路用它在最终交回的几段上补 matched，界面才看得出这段是靠哪几个词搜到的；切不出命中词就给空数组。 |
| `searchPassages(question, options)` | 函数 | 823 | 按问题词项检索原文段落；词越少见权重越高，没有任何词项命中的段落不返回。 |
| `knowledgeFilterFields(filters)` | 函数 | 863 | 校验并归一化筛选字段；没填的字段不出现在结果里。 |
| `filterKnowledgePassages(passages, filters)` | 函数 | 893 | 目录前缀、标题路径关键词、frontmatter 标签；标签数组要全部命中。 |
| `sortKnowledgePassages(passages)` | 函数 | 919 | 作废和归档的排后面，其余照分数、路径、行号；在线的按意思找和按词找合起来时也用这套序。 |
| `mergeKnowledgePassages(groups, filters)` | 函数 | 934 | 几路结果按路径加行号去重，分数高的那份留下，再过滤排序。 |
| `searchImages(directory, query, color, style, dependencies)` | 函数 | 982 | 递归只读搜图与设计稿；分析器由主进程注入，本模块不依赖 Electron。 |
| `svgDimensions(text)` | 函数 | 1119 | 从 svg 根元素读宽高：先认 width/height（px 或无单位），没有就用 viewBox。 |
| `IMAGE_INDEX_FILE_NAME` | 常量 | 1143 | 图片搜索的持久索引：一份 JSON 放在数据文件夹的「缓存/知识索引」下，删了能重建。 |
| `emptyImageIndex()` | 函数 | 1144 |  |
| `createFileImageIndexStore(filePath, dependencies)` | 函数 | 1169 | 用一份 JSON 文件当索引：读坏了或还没有都当空索引，删了能重建。 |
| `createKnowledgeFileValidator(source, dependencies)` | 函数 | 1207 | 「知识库」来源的受控文件校验：只放行搜到过、不在符号链接上、且真实路径落在知识库配置范围（资料文件夹或各配置根目录）里的文件；其余一律拒绝并说明原因。 |
| `analyzeImage(buffer, nativeImage)` | 函数 | 1289 | 读原图尺寸，留一份缩略图（PNG data URL），再按缩略图像素的平均 HSV 与饱和度/明度归类。 |

### `server/调用记录.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `用量文件前缀` | 常量 | 10 | 用量文件名前缀：和 apps/知识库/src/用量.ts 的 用量文件前缀 同一个名字，改一处要两边一起改。 |
| `问题最多字数` | 常量 | 12 | 问题只记前 80 个字：够看出问的是什么，又不把整段问题抄进日志。 |
| `本地日期(now)` | 函数 | 19 | 本地日期 YYYY-MM-DD：按用户这一天的自然日分文件、分天汇总。 |
| `用量文件名(now)` | 函数 | 25 | 这一天的用量文件名。 |
| `摘要问题(question)` | 函数 | 30 | 问题前 80 个字：先打码再按字截，不把表情截坏，也不把换行带进一行 JSON。 |
| `造用量行(entry, now)` | 函数 | 47 | 一行一条 JSON：时间、调用方（主助手 / 成员编号 / 在线）、工具、问题前 80 个字、命中条数、耗时毫秒、模式（字面 / 扩词 / 模型超时退回 / 读原文），出错时多一个 error。 |
