# knowledge

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/knowledge`（包名 `@feng/plugin-knowledge`）

把你定的一个文件夹里的笔记、图片和设计稿收进来，在本机按词或按意思找到最相关的原文，点开就能看；也能让各家 AI 照你定的资料文件夹查笔记、读原文。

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

## 文件

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 转出 | 从 ./ui/index.ts |

### `client/ui/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 | 资料库：笔记、问答和图片搜索都在一个对话框里，命令面板和左栏共用一个打开入口。 |

### `client/ui/knowledge-failure.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `knowledgeFailure(what, error, hint)` | 函数 | what 是「没能刷新资料」这类开头；hint 是原因说不清时接在后面的下一步。 |
| `stillShowing(requestedId, openId)` | 函数 | 相关笔记回来时，点开的还是要它的那一篇才显示；连点了别的，晚回的这份丢掉。 |

### `client/ui/KnowledgeAsk.tsx`

资料库的问答：本机按问题找出最相关的几段原文，再交给管家按这几段回答。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `MEMORY_OFF` | 常量 | 「存进记忆」没人接：记忆管理插件关着。 |
| `Passage` | 接口 |  |
| `SemanticStatus` | 类型 |  |
| `semanticNote(status)` | 函数 | 这次按意思找用没用上，一句话告诉用户。 |
| `passageSource(passage)` | 函数 | 一段的出处写法：笔记标题、小标题、行号，回答里每句都按这个标。 |
| `butlerPrompt(question, passages)` | 函数 | 交给管家的那段话：问题、要求、几段原文带出处；管家只按这几段答，答不了就直说。 |
| `KnowledgeAsk({…})` | 函数 |  |

### `client/ui/KnowledgeCenter.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `KnowledgeCenter({…})` | 函数 | onNavigate：从资料库跳去别处（比如管家对话）时，由外面关掉资料库。 |

### `client/ui/KnowledgeDialog.tsx`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `KnowledgeDialog()` | 函数 | 资料库对话框：外壳原来在 App 里画的那层挪到插件自己的 app.overlay 贡献里。 |

### `client/ui/session.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `useKnowledgeUi(selector)` | 函数 |  |
| `startKnowledge(host)` | 函数 | 装上：登记「打开资料库」命令；左栏入口（写「资料库」）和命令面板都读这一条。 |

### `server/commands.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `KNOWLEDGE_PLUGIN_ID` | 常量 |  |
| `KNOWLEDGE_COMMAND_EVENT` | 常量 |  |
| `KNOWLEDGE_STATE_EVENT` | 常量 |  |
| `handleKnowledgeCommand(ctx, service, payload, dependencies)` | 函数 | 处理一条资料库命令：先按旧 IPC 的口径校验，再转给 service。结果按旧 IPC 的形状放在 result 里；失败按命令事件的惯例发一条带错误文案的状态，不往外抛（宿主用 cordis emit 不会 await 监听器，抛出去只会变成无人接的拒绝）。 |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default(ctx, resources)` | 函数 |  |

### `server/knowledge-embeddings.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `passageKey(text)` | 函数 |  |
| `embedTexts(target, texts, fetchImpl, timeoutMs)` | 函数 | 一批段落算向量；失败给人话原因，不回显服务商原文。 |
| `createKnowledgeIndexer(deps)` | 函数 |  |
| `mergeByRank(lists, keyOf, k)` | 函数 | 按词找和按意思找各一份排名，合成一份：两边都排得靠前的放最前面（倒数排名相加，k 取 60）。同一段在两份里只留第一次出现的那个对象。 |

### `server/knowledge-mcp.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `READ_MAX_LINES` | 常量 | 一次最多读多少行、多少字：长笔记分几次读，免得一次塞满对方的上下文。 |
| `READ_MAX_CHARS` | 常量 |  |
| `handleKnowledgeMcp(command, deps)` | 函数 |  |

### `server/knowledge-search.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `noteTitle(text, fallback)` | 函数 | 笔记标题：正文里第一个一级标题（代码块里的不算），没有就用文件名。 README.md、说明.md 这类同名文件靠一级标题才分得清。 |
| `noteTags(text)` | 函数 | 笔记开头的 frontmatter tags：支持 tags: [甲, 乙] 和下面逐行 - 标签，和命令行那半同一套写法。 |
| `scanKnowledgeGraph(directory, dependencies)` | 函数 | 只读扫描 Markdown；节点 id 是相对目录的路径，path 是校验后的真实绝对路径。 |
| `recommendRelatedNotes(path, options)` | 函数 | 从现成的扫描图里挑相关 Markdown。链接优先；词项按「越少见越有分量」加权后算两篇的相似度，篇幅长短不影响分数；同目录只作轻微加权。路径先做 realpath 校验，且必须能在扫描图里找到，目录外或未索引的笔记一律拒绝。 |
| `knowledgePassages(graph)` | 函数 | 全部段落（不带词项），按意思找建索引用；和按词找是同一套切法，两边的段落对得上。 |
| `searchPassages(question, options)` | 函数 | 按问题词项检索原文段落；词越少见权重越高，没有任何词项命中的段落不返回。 |
| `knowledgeFilterFields(filters)` | 函数 | 校验并归一化筛选字段；没填的字段不出现在结果里。 |
| `filterKnowledgePassages(passages, filters)` | 函数 | 目录前缀、标题路径关键词、frontmatter 标签；标签数组要全部命中。 |
| `sortKnowledgePassages(passages)` | 函数 | 作废和归档的排后面，其余照分数、路径、行号；在线的按意思找和按词找合起来时也用这套序。 |
| `mergeKnowledgePassages(groups, filters)` | 函数 | 几路结果按路径加行号去重，分数高的那份留下，再过滤排序。 |
| `searchImages(directory, query, color, style, dependencies)` | 函数 | 递归只读搜图与设计稿；分析器由主进程注入，本模块不依赖 Electron。 |
| `svgDimensions(text)` | 函数 | 从 svg 根元素读宽高：先认 width/height（px 或无单位），没有就用 viewBox。 |
| `IMAGE_INDEX_FILE_NAME` | 常量 | 图片搜索的持久索引：一份 JSON 放在数据文件夹的「缓存/知识索引」下，删了能重建。 |
| `emptyImageIndex()` | 函数 |  |
| `createFileImageIndexStore(filePath, dependencies)` | 函数 | 用一份 JSON 文件当索引：读坏了或还没有都当空索引，删了能重建。 |
| `createKnowledgeFileValidator(source, dependencies)` | 函数 | 「知识库」来源的受控文件校验：只放行图片索引里登记过、确实在知识目录里、且不是符号链接的文件；其余一律拒绝并说明原因。 |
| `analyzeImage(buffer, nativeImage)` | 函数 | 读原图尺寸，留一份缩略图（PNG data URL），再按缩略图像素的平均 HSV 与饱和度/明度归类。 |
