# 资料库（knowledge）插件

把你定的一个文件夹里的笔记、图片和设计稿收进来，在本机按词或按意思找到最相关的原文，点开就能看；也能让各家 AI 照你定的资料文件夹查笔记、读原文。只读这个文件夹，不改你的原文件、也不上传。

## 已实现

| 功能 | 现状与为什么 |
| --- | --- |
| 资料文件夹 | 在资料库里选一个文件夹（设置项 `knowledge.directory`），换文件夹走系统选择窗口、不手敲路径，选好当场扫一遍。出处：`client/ui/KnowledgeCenter.tsx`（pickDirectory）、`server/index.mjs`、`packages/contracts/src/settings.ts` |
| 建库与扫描图 | 只读扫描文件夹里的 .md（最多 1000 份、单份 1 MB 上限），抽出标题、frontmatter 标签、[[链接]] 和图片链接，建成笔记、连接、段落的图；同一份目录 30 秒内只扫一次，笔记改了最多半分钟后资料库和各家 AI 就查得到新内容。出处：`server/knowledge-search.mjs`（scanKnowledgeGraph）、`server/index.mjs`（getKnowledgeGraph 与缓存清理定时器） |
| 笔记浏览与查找 | 全部资料页按标题或正文搜，点开看摘要、在资料文件夹里的位置（整条路径悬停看）、链接了几处、被链接几处；打开原文、在文件夹中显示走外壳的受控文件命令，只放行资料文件夹里登记过、确实在目录里且不是符号链接的文件；「存进记忆」把正文填进记忆管理的一条新便签、确认后才保存，记忆管理插件关着时就地说怎么打开；「复制为任务」把正文连出处复制成任务卡。出处：`client/ui/KnowledgeCenter.tsx`、`server/knowledge-search.mjs`（createKnowledgeFileValidator） |
| 索引随搜索更新 | 每次搜之前按修改时间加大小增量建一次字面索引，资料文件夹里新加、改过、删掉的笔记 60 秒内就反映到索引搜索结果里，不用再手动跑命令行建索引；60 秒内不重复建、在途的那次所有搜索共用；只建字面索引、不加载嵌入模型；建库失败照旧读老库，插件卸载后不再建。出处：`server/index.mjs`（refreshKnowledgeIndex、buildKnowledgeIndex）、`apps/知识库/src/索引.ts`（建立索引） |
| 按词搜索 | 按问题里的词项检索原文段落，越少见的词分量越重，一个词项都没命中的段落不返回；标了作废或归档的笔记排后面。出处：`server/knowledge-search.mjs`（searchPassages、noteTags、sortKnowledgePassages） |
| 按意思搜索（向量） | 在模型服务里选一个 OpenAI 兼容的嵌入模型，给每段算向量，存进插件数据目录的「知识索引」，并按服务地址和模型分开存文件，换服务或换模型不会拿错向量；段落改了或删了，旧向量就地丢掉、只补算缺的，写盘先写临时文件再改名，写到一半断电不会留下半份索引。出处：`server/knowledge-embeddings.mjs`（createKnowledgeIndexer、embedTexts）、`server/index.mjs`（semanticPassages） |
| 按词、按意思两路合并 | 按词找和按意思找各取 20 段，按倒数排名合成一份再截到要的条数，两边都排得靠前的放最前面；按意思找没接上、出错或索引还在算时，界面和答复里都会用一句话说清这次是怎么找的。出处：`server/knowledge-embeddings.mjs`（mergeByRank）、`client/ui/KnowledgeAsk.tsx`（semanticNote）、`server/knowledge-mcp.mjs`（modeOf） |
| 问答 | 问答页把问题交给资料库，先找出最相关的几段原文列出来，点「交给管家回答」让主助手只按这几段作答，答不了就直说；也能把这几段连出处填进记忆管理的一条新便签（确认后保存）、或复制成任务卡发给主助手。出处：`client/ui/KnowledgeAsk.tsx`（butlerPrompt、askButler）、`server/index.mjs`（passages） |
| 相关笔记 | 点开一篇笔记，按互相链接和少见的共同关键词算出相关的几篇，每篇写清是靠链接还是靠词项连上的，点一篇接着往下看，还能一路返回。出处：`server/knowledge-search.mjs`（recommendRelatedNotes）、`client/ui/KnowledgeCenter.tsx`（showNote、goBack） |
| 筛选 | 搜索结果可以按所在目录前缀、标题路径里的关键词、frontmatter 标签过滤，标签要全部命中才算过；筛选后会回到整张图按词重找，不把被截掉的命中漏掉。出处：`server/knowledge-search.mjs`（knowledgeFilterFields、filterKnowledgePassages）、`server/knowledge-mcp.mjs` |
| 搜图 | 图片搜索页按关键词、颜色、风格找图片和设计稿；颜色和风格由外壳分析图片像素得出，留一张最长边 96 的缩略图，缩略图能直接拖出去用；svg 读出宽高当预览，pdf、psd、fig、sketch、ai 这类设计源文件只按文件名和所在文件夹搜、不解析内容；图片索引存成数据文件夹里的一份 JSON，读坏了或被删了都能重建。出处：`server/knowledge-search.mjs`（searchImages、analyzeImage、svgDimensions、createFileImageIndexStore）、`server/index.mjs`（images、hostImageAnalyzer）、`client/ui/KnowledgeCenter.tsx` |
| 给各家 AI 的工具 | 经本机管道给模型两个只读工具：knowledge_search 搜笔记，按字面和按意思一起找，返回标题、小标题、行号、标签和打码后的原文；knowledge_read 读原文，一次最多 300 行、6 万字，长笔记分次读。只读设置里的资料文件夹，笔记里写着的密钥、令牌先打码再发。出处：`server/knowledge-mcp.mjs`、`plugins/dispatch/mcp/core.mjs`、`server/index.mjs`（mcp） |
| 命令、服务与热装卸 | 命令通道接 graph、images、recommend、passages、mcp 五种操作，参数按旧 IPC 口径校验，结果放 result 里回传；插件对外提供 search、passages、recommend、graph、images、mcp 六个服务方法；卸载时停掉缓存定时器、清空扫描缓存和在途请求登记，不重启应用。出处：`server/commands.mjs`、`server/index.mjs` |

## 计划开发

- 给各家 AI 的读图工具还没做：现在模型只有搜笔记和读原文两件，图片搜索只对资料库界面开放，各家 AI 还不能照颜色、风格或文件名找图。
- pdf 和设计源文件（psd、fig、sketch、ai）只列出来、按文件名和所在文件夹搜索，正文还没解析，搜不到文件里面写的文字。
