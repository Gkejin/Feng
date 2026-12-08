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
| 权限 | `host:analyzeImage` |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `knowledge/state`（`server/commands.mjs:42`）
- `knowledge/log-error`（`server/index.mjs:814`）

订阅的事件（`ctx.on`）：

- `knowledge/command`（`server/index.mjs:942`）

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
| `exitsAllowed(passages, excluded)` | 函数 | 31 | 「交给管家回答」「存进记忆」能不能点：至少留一段。 |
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
| `AskStatusLine` | 接口 | 69 |  |
| `askStatusLine(status, searched, chat)` | 函数 | 90 | 那一行写什么：searched 为 false 是进页时问到的（按意思找的状态加上设置里接没接主力模型）， true 是这次搜完回包里的（照回包的 mode 写实际走了哪几路，旧版没带 mode 时按按意思找的状态推）。 chat 是设置里接没接资料库主力模型，null 是不知道；还没问到状态（status 为 null）不出这一行。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 7 | 资料库：笔记、问答和图片搜索都在一个对话框里，命令面板和左栏共用一个打开入口。 |

### `client/ui/knowledge-failure.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `knowledgeFailure(what, error, hint)` | 函数 | 12 | what 是「没能刷新资料」这类开头；hint 是原因说不清时接在后面的下一步。 |
| `stillShowing(requestedId, openId)` | 函数 | 20 | 相关笔记回来时，点开的还是要它的那一篇才显示；连点了别的，晚回的这份丢掉。 |

### `client/ui/KnowledgeAsk.tsx`

资料库的问答：本机按问题找出最相关的几段原文，再交给管家按这几段回答。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMORY_OFF` | 常量 | 33 | 「存进记忆」没人接：记忆管理插件关着。 |
| `Passage` | 接口 | 35 |  |
| `semanticNote、SemanticStatus` | 转出 | 49 | 从 ./ask-status |
| `passageSource(passage)` | 函数 | 52 | 一段的出处写法：笔记标题、小标题、行号，回答里每句都按这个标。 |
| `butlerPrompt(question, passages)` | 函数 | 70 | 交给管家的那段话：问题、要求、几段原文带出处；管家只按这几段答，答不了就直说。 |
| `KnowledgeAsk({…})` | 函数 | 79 |  |

### `client/ui/KnowledgeCenter.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `fileActionFailure(what, raw)` | 函数 | 44 | 打开、定位、复制路径、拖出文件没成的那句；外壳回的原因里已经说了怎么办，就不再补下一步。 |
| `KnowledgeCenter({…})` | 函数 | 161 | onNavigate：从资料库跳去别处（比如管家对话）时，由外面关掉资料库。 |

### `client/ui/KnowledgeDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `KnowledgeDialog()` | 函数 | 6 | 资料库对话框：外壳原来在 App 里画的那层挪到插件自己的 app.overlay 贡献里。 |

### `client/ui/session.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `useKnowledgeUi(selector)` | 函数 | 15 |  |
| `LastAsk` | 接口 | 20 | 问答页上一次问的：问句、找到的段、按意思找的状态、这次上限。 |
| `rememberAsk(ask)` | 函数 | 33 |  |
| `lastAsk()` | 函数 | 37 |  |
| `clearLastAsk()` | 函数 | 41 |  |
| `useLastAsk()` | 函数 | 45 |  |
| `startKnowledge(host)` | 函数 | 50 | 装上：登记「打开资料库」命令；左栏入口（写「资料库」）和命令面板都读这一条。 |

### `server/commands.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `KNOWLEDGE_PLUGIN_ID` | 常量 | 7 |  |
| `KNOWLEDGE_COMMAND_EVENT` | 常量 | 8 |  |
| `KNOWLEDGE_STATE_EVENT` | 常量 | 9 |  |
| `handleKnowledgeCommand(ctx, service, payload, dependencies)` | 函数 | 51 | 处理一条资料库命令：先按旧 IPC 的口径校验，再转给 service。结果按旧 IPC 的形状放在 result 里；失败按命令事件的惯例发一条带错误文案的状态，不往外抛（宿主用 cordis emit 不会 await 监听器，抛出去只会变成无人接的拒绝）。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 159 |  |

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
| `resolveChatTarget(rawChoice, deps)` | 函数 | 93 | 解析主力对话模型。空串是不启用；'feng' 复用风当前模型；其余按「服务编号/模型名」在模型服务清单里找，密钥编号交给外面解。 |
| `chatRequest(target, instructions, userText)` | 函数 | 112 | 两家的对话接口各拼一份请求；本机、局域网免密服务不带鉴权头。 |
| `chatTextFrom(body)` | 函数 | 148 | 取回模型回的第一段文字：Anthropic 的 content 块，OpenAI 兼容的 choices。 |
| `expandQuery(question, target, options)` | 函数 | 218 | 口语提问拆成检索关键词；模型出错、超时、回得不是数组都回 null，调用方照字面结果走。 |
| `rerankPassages(passages, question, target, options)` | 函数 | 240 | 挑最相关的前 N 段。失败、超时、编号不认都回原序，并标 ok:false；绝不因为模型抽风让搜索报错，也不会把密钥回给调用方。 |
| `answerQuestion(question, passages, target, options)` | 函数 | 279 | 问答与扩词、挑段用同一位模型；给它的原文由调用方先打码。 |

### `server/knowledge-embeddings.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `passageKey(text)` | 函数 | 26 |  |
| `embedTexts(target, texts, fetchImpl, timeoutMs)` | 函数 | 40 | 一批段落算向量；失败给人话原因，不回显服务商原文。 |
| `createKnowledgeIndexer(deps)` | 函数 | 95 |  |
| `mergeByRank(lists, keyOf, k)` | 函数 | 237 | 按词找和按意思找各一份排名，合成一份：两边都排得靠前的放最前面（倒数排名相加，k 取 60）。同一段在两份里只留第一次出现的那个对象。 |

### `server/knowledge-mcp.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `READ_MAX_LINES` | 常量 | 14 | 一次最多读多少行、多少字：长笔记分几次读，免得一次塞满对方的上下文。 |
| `READ_MAX_CHARS` | 常量 | 15 |  |
| `handleKnowledgeMcp(command, deps)` | 函数 | 45 |  |

### `server/knowledge-search.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `noteTitle(text, fallback)` | 函数 | 85 | 笔记标题：正文里第一个一级标题（代码块里的不算），没有就用文件名。 README.md、说明.md 这类同名文件靠一级标题才分得清。 |
| `noteTags(text)` | 函数 | 99 | 笔记开头的 frontmatter tags：支持 tags: [甲, 乙] 和下面逐行 - 标签，和命令行那半同一套写法。 |
| `scanKnowledgeGraph(directory, dependencies)` | 函数 | 128 | 只读扫描 Markdown；节点 id 是相对目录的路径，path 是校验后的真实绝对路径。 |
| `recommendRelatedNotes(path, options)` | 函数 | 402 | 从现成的扫描图里挑相关 Markdown。链接优先；词项按「越少见越有分量」加权后算两篇的相似度，篇幅长短不影响分数；同目录只作轻微加权。路径先做 realpath 校验，且必须能在扫描图里找到，目录外或未索引的笔记一律拒绝。 |
| `knowledgePassages(graph)` | 函数 | 620 | 全部段落（不带词项），按意思找建索引用；和按词找是同一套切法，两边的段落对得上。 |
| `searchPassages(question, options)` | 函数 | 624 | 按问题词项检索原文段落；词越少见权重越高，没有任何词项命中的段落不返回。 |
| `knowledgeFilterFields(filters)` | 函数 | 674 | 校验并归一化筛选字段；没填的字段不出现在结果里。 |
| `filterKnowledgePassages(passages, filters)` | 函数 | 704 | 目录前缀、标题路径关键词、frontmatter 标签；标签数组要全部命中。 |
| `sortKnowledgePassages(passages)` | 函数 | 730 | 作废和归档的排后面，其余照分数、路径、行号；在线的按意思找和按词找合起来时也用这套序。 |
| `mergeKnowledgePassages(groups, filters)` | 函数 | 745 | 几路结果按路径加行号去重，分数高的那份留下，再过滤排序。 |
| `searchImages(directory, query, color, style, dependencies)` | 函数 | 793 | 递归只读搜图与设计稿；分析器由主进程注入，本模块不依赖 Electron。 |
| `svgDimensions(text)` | 函数 | 930 | 从 svg 根元素读宽高：先认 width/height（px 或无单位），没有就用 viewBox。 |
| `IMAGE_INDEX_FILE_NAME` | 常量 | 954 | 图片搜索的持久索引：一份 JSON 放在数据文件夹的「缓存/知识索引」下，删了能重建。 |
| `emptyImageIndex()` | 函数 | 955 |  |
| `createFileImageIndexStore(filePath, dependencies)` | 函数 | 980 | 用一份 JSON 文件当索引：读坏了或还没有都当空索引，删了能重建。 |
| `createKnowledgeFileValidator(source, dependencies)` | 函数 | 1018 | 「知识库」来源的受控文件校验：只放行搜到过、不在符号链接上、且真实路径落在知识库配置范围（资料文件夹或各配置根目录）里的文件；其余一律拒绝并说明原因。 |
| `analyzeImage(buffer, nativeImage)` | 函数 | 1100 | 读原图尺寸，留一份缩略图（PNG data URL），再按缩略图像素的平均 HSV 与饱和度/明度归类。 |
