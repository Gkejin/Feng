# 资料库（knowledge）插件

把你定的一个文件夹里的笔记、图片和设计稿收进来，在本机按 SQLite 全文加标题索引找到最相关的原文，点开就能看；字面命中不足或点名 smart 时按需请主力对话模型扩词重排，问答也走同一位模型；各家 AI 和管家都能照你定的资料文件夹查笔记、读原文。只读这个文件夹，不改你的原文件；只有按需请模型扩词重排或问答时，才把打码后的段落发给所选模型服务。

## 已实现

| 功能 | 现状与为什么 |
| --- | --- |
| 资料文件夹 | 在资料库里选一个文件夹（设置项 `knowledge.directory`），换文件夹走系统选择窗口、不手敲路径，选好当场扫一遍。出处：`client/ui/KnowledgeCenter.tsx`（pickDirectory）、`server/index.mjs`、`packages/contracts/src/settings.ts` |
| 建库与扫描图 | 只读扫描文件夹里的 .md（最多 1000 份、单份 1 MB 上限），抽出标题、frontmatter 标签、[[链接]] 和图片链接，建成笔记、连接、段落的图；扫描图只给浏览和相关笔记用，后台按修改时间和大小增量更新、只重读改过的文件，同一份目录 30 秒内只扫一次；笔记改了最多半分钟后资料库和各家 AI 就查得到新内容。出处：`server/knowledge-search.mjs`（scanKnowledgeGraph、refreshKnowledgeGraph）、`server/index.mjs`（getKnowledgeGraph 与缓存清理定时器） |
| 笔记浏览与查找 | 全部资料页按标题或正文搜，点开看摘要、在资料文件夹里的位置（整条路径悬停看）、链接了几处、被链接几处；打开原文、在文件夹中显示走外壳的受控文件命令，只放行资料文件夹里登记过、确实在目录里且不是符号链接的文件；「存进记忆」把正文填进记忆管理的一条新便签、确认后才保存，记忆管理插件关着时就地说怎么打开；「复制为任务」把正文连出处复制成任务卡。出处：`client/ui/KnowledgeCenter.tsx`、`server/knowledge-search.mjs`（createKnowledgeFileValidator） |
| 统一索引随搜索更新 | 搜索默认先查本机的 SQLite 全文加标题索引，范围覆盖代码结构文档、机制手册、记忆仓库和资料文件夹；按修改时间加大小增量建库，新加、改过、删掉的笔记 60 秒内反映到结果里，不用再手动跑命令行建索引；60 秒内不重复建、在途那次所有搜索共用；建库失败照旧读老库，插件卸载后不再建。出处：`server/index.mjs`（refreshKnowledgeIndex、buildKnowledgeIndex、indexedPassages）、`apps/知识库/src/索引.ts`（建立索引） |
| 主力对话模型按需扩词重排 | 设置项 `knowledge.chatModel` 填「服务编号/模型名」（OpenAI 兼容或 Anthropic，可云端、本机、局域网）或 `feng`（复用风当前模型，先照 `feng.model` 找服务和模型，没选再读数据文件夹「设置/风/设置.json」）。平时默认只走毫秒级字面与标题索引；字面命中不足 3 条或请求带 `smart: true` 时才请模型把口语提问拆成 3–6 个检索关键词补搜，再请它挑出最相关的前几条；超时、报错、回得不对都自动退回字面结果，绝不报错。问答与扩词重排共用同一位模型。出处：`server/knowledge-chat.mjs`（expandQuery、rerankPassages、answerQuestion）、`server/index.mjs`（findPassages、ask） |
| 按词搜索 | 按问题里的词项检索原文段落，越少见的词分量越重，一个词项都没命中的段落不返回；标了作废或归档的笔记排后面。出处：`server/knowledge-search.mjs`（searchPassages、noteTags、sortKnowledgePassages） |
| 按意思搜索（向量） | 在模型服务里选一个 OpenAI 兼容的嵌入模型，给每段算向量，存进插件数据目录的「知识索引」，并按服务地址和模型分开存文件，换服务或换模型不会拿错向量；段落改了或删了，旧向量就地丢掉、只补算缺的，写盘先写临时文件再改名，写到一半断电不会留下半份索引。出处：`server/knowledge-embeddings.mjs`（createKnowledgeIndexer、embedTexts）、`server/index.mjs`（semanticPassages） |
| 带密钥的模型服务由外壳代发 | 模型服务的密钥只存在外壳的密钥库里，非管家插件拿不到明文，带密钥的服务不能由资料库自己发请求：按意思找的嵌入、问答和扩词重排都只交服务编号、接口路径和请求体，由外壳按设置里那项服务补鉴权头（OpenAI 兼容用 Authorization Bearer，Anthropic 用 x-api-key 加 anthropic-version），只许 POST 到该服务自己地址下的 /embeddings、/chat/completions、/messages，带 30 秒超时；回包只有状态码和内容，明文不回插件、不进日志。免密服务（密钥编号 0）仍由插件自己直发。出处：`packages/contracts/src/host-bridge.ts`（modelServicesCall）、`apps/shell/src/host-bridge.ts`（runModelServicesCall）、`server/index.mjs`（hostModelCaller）、`server/knowledge-embeddings.mjs`（embedTexts）、`server/knowledge-chat.mjs`（callChat） |
| 按词、按意思两路合并 | 按词找和按意思找各取 20 段，按倒数排名合成一份再截到要的条数，两边都排得靠前的放最前面；按意思找没接上、出错或索引还在算时，界面和答复里都会用一句话说清这次是怎么找的。出处：`server/knowledge-embeddings.mjs`（mergeByRank）、`client/ui/KnowledgeAsk.tsx`（semanticNote）、`server/knowledge-mcp.mjs`（modeOf） |
| 问答 | 问答页先找出最相关的几段原文列出来，可交给管家按这几段回答，也能用和扩词重排同一位的主力对话模型作答（没配模型或模型没回就照样列出原文、并说清原因）；还能把这几段连出处填进记忆管理的一条新便签（确认后保存）、或复制成任务卡发给主助手。出处：`client/ui/KnowledgeAsk.tsx`（butlerPrompt、askButler）、`server/index.mjs`（passages、ask）、`server/knowledge-chat.mjs`（answerQuestion） |
| 相关笔记 | 点开一篇笔记，按互相链接和少见的共同关键词算出相关的几篇，每篇写清是靠链接还是靠词项连上的，点一篇接着往下看，还能一路返回。出处：`server/knowledge-search.mjs`（recommendRelatedNotes）、`client/ui/KnowledgeCenter.tsx`（showNote、goBack） |
| 筛选 | 搜索结果可以按所在目录前缀、标题路径里的关键词、frontmatter 标签过滤，标签要全部命中才算过；带 dir/heading/tags 的搜索直接在 SQLite 字面与标题索引里按路径前缀、标题路径、标签筛，不再回整张图重找，索引库任意一份文件都不等扫描图。出处：`server/index.mjs`（sqlFiltersOf、indexedPassages、filterKnowledgePassagesFromSearch）、`server/knowledge-search.mjs`（knowledgeFilterFields、filterKnowledgePassages）、`server/knowledge-mcp.mjs` |
| 搜图 | 图片搜索页按关键词、颜色、风格找图片和设计稿；颜色和风格由外壳分析图片像素得出，留一张最长边 96 的缩略图，缩略图能直接拖出去用；svg 读出宽高当预览，pdf、psd、fig、sketch、ai 这类设计源文件只按文件名和所在文件夹搜、不解析内容；图片索引存成数据文件夹里的一份 JSON，读坏了或被删了都能重建。出处：`server/knowledge-search.mjs`（searchImages、analyzeImage、svgDimensions、createFileImageIndexStore）、`server/index.mjs`（images、hostImageAnalyzer）、`client/ui/KnowledgeCenter.tsx` |
| 给各家 AI 与管家的工具 | 经本机管道给模型和管家群里的风两个只读工具：knowledge_search 搜笔记，默认走统一索引，命中不足或带 smart 时按需扩词重排，回包 mode 写明这次是「字面与标题索引」「索引加对话模型扩词重排」还是「含可选向量混合」；knowledge_read 读原文，一次最多 300 行、6 万字，长笔记分次读。只读设置里的资料文件夹及各配置范围，笔记里写着的密钥、令牌先打码再发。出处：`server/knowledge-mcp.mjs`、`plugins/dispatch/mcp/core.mjs`（BUTLER_TOOL_NAMES 含 KNOWLEDGE_TOOL_NAMES）、`server/index.mjs`（mcp） |
| 命令、服务与热装卸 | 命令通道接 graph、images、recommend、passages、mcp 五种操作，参数按旧 IPC 口径校验，结果放 result 里回传；插件对外提供 search、passages、recommend、graph、images、mcp、ask 七个服务方法，ask 用主力对话模型按检索到的段落作答；卸载时停掉缓存定时器、清空扫描缓存和在途请求登记，不重启应用。出处：`server/commands.mjs`、`server/index.mjs` |

## 计划开发

- 给各家 AI 的读图工具还没做：现在模型只有搜笔记和读原文两件，图片搜索只对资料库界面开放，各家 AI 还不能照颜色、风格或文件名找图。
- pdf 和设计源文件（psd、fig、sketch、ai）只列出来、按文件名和所在文件夹搜索，正文还没解析，搜不到文件里面写的文字。
