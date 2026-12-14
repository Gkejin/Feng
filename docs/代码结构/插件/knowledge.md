# knowledge

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/knowledge`（包名 `@feng/plugin-knowledge`）

把你定的一个文件夹里的笔记、图片和设计稿收进来，在本机按 SQLite 全文加标题索引找到最相关的原文，点开就能看；字面命中不足或点名 smart 时按需请主力对话模型扩词重排，问答也走同一位模型；各家 AI 和管家都能照你定的资料文件夹查笔记、读原文。

为什么这么做、怎么用：[README](../../../plugins/knowledge/README.md)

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
- `knowledge/log-error`（`server/index.mjs:1858`）

订阅的事件（`ctx.on`）：

- `knowledge/command`（`server/index.mjs:2086`）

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

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 7 | 资料库：笔记、问答和图片搜索都在一个对话框里，命令面板和左栏共用一个打开入口。 |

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
| `fileActionFailure(what, raw)` | 函数 | 36 | 打开、定位、复制路径、拖出文件没成的那句；外壳回的原因里已经说了怎么办，就不再补下一步。 |
| `KnowledgeCenter({…})` | 函数 | 161 | onNavigate：从资料库跳去别处（比如和风的对话）时，由外面关掉资料库。 |

### `client/ui/KnowledgeDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `KnowledgeDialog()` | 函数 | 44 | 资料库对话框：外壳原来在 App 里画的那层挪到插件自己的 app.overlay 贡献里。 |

### `client/ui/session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useKnowledgeUi(selector)` | 函数 | 15 |  |
| `LastAsk` | 接口 | 20 | 问答页上一次问的：问句、找到的段、按意思找的状态、这次上限。 |
| `rememberAsk(ask)` | 函数 | 35 |  |
| `lastAsk()` | 函数 | 39 |  |
| `clearLastAsk()` | 函数 | 43 |  |
| `askBelongsTo(ask, directory, previous)` | 函数 | 51 | 记下的这次问答是不是这个文件夹的：存了文件夹的照文件夹比；旧版没存的，只在文件夹没换过（刚打开时从空读到设置值，或者就是这个）时算数。 |
| `useLastAsk()` | 函数 | 56 |  |
| `BUTLER_FILLED` | 常量 | 61 | 交给风回答以后的那句：只填进输入框，不替人发。 |
| `announceButlerFilled()` | 函数 | 68 |  |
| `useButlerHint()` | 函数 | 72 |  |
| `KnowledgeTab` | 类型 | 77 | 资料库的页签：全部资料、问答、图片搜索、设置。 |
| `rememberTab(tab)` | 函数 | 86 |  |
| `initialTab()` | 函数 | 90 |  |
| `forgetTab()` | 函数 | 95 | 重开读过那一页就清掉（放在挂载后做：严格模式下初值会算两次）。 |
| `startKnowledge(host)` | 函数 | 100 | 装上：登记「打开资料库」命令；左栏入口（写「资料库」）和命令面板都读这一条。 |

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
| `migrateKnowledgeLogs(fs, oldDir, newDir)` | 函数 | 122 | 把数据文件夹第一层「知识日志」并进插件数据目录的同一份，并完删旧文件、空目录。只动调用.jsonl 和仓库推断.jsonl 两份；旧目录里还有别的东西就留着，不删。读旧写新都失败时保留旧文件，宁可多留一份也不丢日志。 |
| `default(ctx, resources)` | 函数 | 334 |  |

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
