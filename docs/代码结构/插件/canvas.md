# canvas

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/canvas`（包名 `@feng/plugin-canvas`）

左栏底部一个「画布」入口，打开是一整页无限画布：放文字、图片、矢量图、视频四种块，拉线连起来；图能裁剪、加字、切九宫格，矢量图能改色，视频能截帧、设时间条、几段接成一条；整张画布或单张图按想要的格式导到文件夹，改动自己存好。成员（风和别的命令行成员）也能用画布工具读、改画布，选中的块能一键添加到会话。

## 功能

出处：[docs/功能/canvas.json](../../功能/canvas.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 对话里的图片路径右键「放进画布」直接导入画布 | 中栏时间线图片路径右键菜单「放进画布」 | `chat-image-to-canvas.spec.ts` | 无 |
| 画布：新建、改名、删除、切换无限白板，摆放文字、图片、矢量、视频块，裁剪、加字、九宫格、改色、截帧、时间条、拼接视频、多方案和标星、常用模板，自动保存，导出单张或整张画布，选中块添加到会话，成员用画布工具读改画布 | 左栏插件组「画布」、命令面板「打开画布」 | `canvas-accept-shots.spec.ts`、`canvas-add-to-session.spec.ts`、`canvas-export-send-back.spec.ts`、`chat-image-to-canvas.spec.ts`、`layout.spec.ts` | M-画布加文字 |

## 要点

- 整页画布与入口：`client/ui/index.ts` 把画布挂到左栏页面入口，点开是 `client/ui/CanvasPage.tsx` 的一整页：左边 `client/ui/CanvasList.tsx` 的画布清单，右边 `client/ui/Board.tsx` 的当前这张。
- 清单：`client/ui/CanvasPage.tsx` 按名字排（`client/ui/flow-model.ts` 的 `sortedByName`，数字按大小），存盘不再把刚动过的那张挪到最上面，点哪张亮哪张。每行右键、Shift+F10 或行尾「更多」出「改名」「删除…」，F2 直接改名；改名就地改、同名当场说清；删除先问一句，整个画布文件夹连素材进系统回收站。改名、删除正在看的那张前先把没存的存掉。
- 新建：清单里点「新建画布」当场起名，名字不合规当场说清。`server/index.mjs` 接 `canvas.list`、`canvas.create`、`canvas.rename`、`canvas.delete`；`server/store.mjs` 的 `renameCanvas` 先把整个文件夹拷到新名字、存好再把旧的送回收站，拷到一半出错就删掉新的、旧的原样留着；`deleteCanvas` 回收站用不了就不删、照实说。
- 四种块：`client/ui/TextNode.tsx` 文字块（点「文字」新建后光标直接落进去）；`client/ui/ImageNode.tsx` 图片块；`client/ui/VectorNode.tsx` 矢量块（svg，整张按比例放进框）；`client/ui/VideoNode.tsx` 视频块（mp4、webm，单个 50 MB 以内）。素材经 `client/ui/assets.ts` 读成 data URL，同一份只读一次，换画布清空。
- 块上数据整份保留：`client/ui/api.ts` 读回时四种块都认、不认得的字段原样带着，`client/ui/flow-model.ts` 存回去时整份写回，新版风或成员写进来的东西不会被界面存一次就丢了。
- 裁剪与撤销：选中图片点「裁剪」开 `client/ui/CropDialog.tsx`：拖框移动、拉四角改大小、方向键微调（按 Shift 步子更大），「还原原图」再确认才生效。裁剪框按原图比例记（`client/ui/crop.ts`），原图不动；`client/ui/ImageNode.tsx` 记一步裁剪历史，「撤销」能一步步退回去，关掉画布就清空。
- 图上加字：图片块点「加字」开 `client/ui/LabelDialog.tsx`：写字、选九个位置之一、小中大三档字号、颜色；字按图的比例记（位置 0 到 1、字高占框高的比例），块缩放字跟着缩，导出时一起画进图里。选中后每处字右上角有 × 能删。
- 九宫格：图片块点「九宫格」按当前裁剪框切成 3×3 九块排在右边，每块是原图的一个裁剪框，原图和素材文件都不动（`client/ui/layout.ts` 的 `nineGrid`）。
- 矢量改色：矢量块点「改颜色」，`client/ui/svg-colors.ts` 找出 svg 里用到的颜色（fill、stroke、stop-color，属性和 style 都算），按「旧色 → 新色」整份换掉另存一份「…-改色.svg」，原文件不动；渐变、图案引用不碰。
- 视频：`client/ui/VideoNode.tsx` 能播放；「截帧」把当前画面存成一张图放在右边连上；「从这里开始」「到这里结束」「用整段」设时间条，播放只放这一段。选中一个或几个视频块，工具条出「剪出这一段」或「接成一段视频」：`client/ui/video.ts` 顺着连线（没连线按从左到右）把各段时间条那段在界面里放一遍、连声音录成 WebM，存进素材、新块放在右边。
- 多方案和标星：每块选中后能「标星」和「多方案」（复制两份排在右边、记成同一组）；有组标了星，工具条出「清理没标星的方案」，先问一句，只清有星的组里没星、也没连线的块（`client/ui/layout.ts` 的 `unstarredVariants`），素材文件不删。
- 常用模板：工具条「模板」里有出图要求、两版对比、四格分镜、海报草稿，放下是摆好的几块文字和连线，起头的字写清这块放什么，放在已有东西右边（`client/ui/layout.ts`）。
- 放素材：工具条点「图片」走 `server/index.mjs` 的 `canvas.import` 请外壳弹窗选图；「视频」、Ctrl+V、拖入都由 `client/ui/use-board-import.ts` 把字节经 `host.backend.putCanvasAsset` 交外壳落进素材文件夹，绕开命令通道 64 KB 上限；按扩展名分成图片、矢量、视频块，一批排成最多 4 列的网格，压着旧块就往右下错开，放好整批选中。没放进来的逐个说原因（`client/ui/paste.ts`）。
- 粘贴文字变文字块：在画布空白处 Ctrl+V 文字就地建一个文字块；焦点在输入框或文字块里时字归它，画布不抢（`client/ui/paste.ts`）。
- 连线和删除：从一块右边的点拉到另一块左边就连上，Backspace/Delete 删选中的块和线；`client/ui/api.ts` 读回来时把指向不存在块的线丢掉。
- 自动保存：`client/ui/use-canvas-file.ts` 改动停 0.8 秒存一次，连续改只存最后一次，切走、关页立刻补存；右上角一直写着「正在保存 / 已自动保存 / 没存上」，没存上能点「再存一次」。存盘带读时的版本，别处先存过就回冲突、换成最新的并提示；画布刚被改名或删掉时，`server/index.mjs` 不在旧名字下悄悄再建一张。`server/store.mjs` 先写临时文件再改名，避免写坏。
- 成员读改画布：`mcp/server.mjs`、`mcp/core.mjs` 是一个「画布」MCP 服务，派活插件（`plugins/dispatch/server/plan-start.mjs`）给非执行者的成员会话挂上，带 `canvas_list`、`canvas_read`、`canvas_edit` 三个工具，经基座事件口把命令交给 `server/index.mjs` 的 `canvas.agentRead`、`canvas.agentEdit`。改画布由 `server/agent.mjs` 按动作清单做：加文字、改字、挪、改大小、删、连线、断线、图上加字、改裁剪框，一次最多 50 步，每步回结果；改完和界面的保存走同一个排队，推一句 changed，画板存完手上的再换成最新的。
- 添加到会话：选中几块点「添加到会话」，`client/ui/quote.ts` 的 `canvasQuoteOf` 把选中的块写成一段引用（出处是「画布「名字」」，正文是每块的编号和内容），`addToSession` 交给聊天插件输入框服务的 `addQuote`，和时间线划选后点「添加到会话」走同一条路，挂成「摘自 画布「名字」：」的引用块；还没发第一句的新对话按输入框存草稿的写法写进这个群的新对话草稿，打开时一样拆成引用块。图片、矢量、视频块的原件经 `canvas.paths` 换成完整路径挂成附件；只挂不发，成员收到后能按块编号用画布工具读、改。
- 存档和路径安全：`server/store.mjs` 用「画布.json」存版本、名字、时间、块和线；名字最多 60 字，不许带路径符、`..`、系统保留名；素材只认画布下「素材/」里的相对路径，带 `..` 或绝对路径的一律不要，`client/ui/api.ts` 读回时也会丢掉坏坐标和坏素材路径。
- 旧素材清理：打开一张画布时 `server/index.mjs` 请 `server/store.mjs` 把「素材/」里没被任何节点引用、最后改动超过一小时的文件经 `scopedFs.trash` 送回收站；还在用的和刚导入的不动，清理失败只记日志不挡开图，保存时不删。
- 导出：工具条「导出」只要画布上有东西就能点，开 `client/ui/ExportDialog.tsx`：选中的图、全部图（带图上的字）、整张画布拼成一张（只有文字也能导，可出 PNG、JPG、WebP 或文字能再改的 SVG，`client/ui/compose.ts`）、视频块的原文件；1/2/3 倍，自己起文件名。`client/ui/export-run.ts` 画好后经 `host.backend.exportCanvasFiles` 直传外壳写盘（大图不卡 64 KB），旧外壳退回命令通道；最长边超 8192 等比缩回、原图不动，JPG 透明处铺白。
- 画布导航：`client/ui/Board.tsx` 用点阵背景和缩放控件；缩略图平时不出，画上的东西按当前缩放一屏放不下才出（`client/ui/flow-model.ts` 的 `needsMinimap`）。React Flow 角上的署名用 `proOptions.hideAttribution` 关掉，在设置「关于与更新」里致谢。空画布只留一句说明，不再重复一排加块按钮。顶上一条横跨画布：左边工具条（放不下就折行）、右边保存状态，两样同一行不互相压；空处不接鼠标，照样拖画布。
- 命令回执和报错：`client/ui/api.ts` 发命令带 requestId，按同一个 id 认回执，15 秒不回当超时；错误码翻成中文，不认识的原样带上方便对日志；`server/index.mjs` 用 `canvas/state` 事件回每条命令，画布在别处变了另推 changed。

## 计划开发

- 生成台：用模型或 Gemini 网页出图、扩图、涂抹重画还没做。要一条能把大图直传进画布的生成通道、用到付费接口时先问清，再接 Gemini 桥；`plugins/canvas/package.json` 报的 `canvasEdit` 派活命令后端还没有路由。
- 界面画板：把风自己或别的网页嵌进画布、点哪块就带上源码位置，还没做；要能跟着画布缩放的网页视图和带源码标记的开发版，现在的预览视图跟不上画布缩放。
- 拼接视频在界面里按原速放一遍再录，几分钟的片子要等同样长；出 MP4 要另配编码器，这一版只出 WebM。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 画布 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | `settings:service` |
| 权限 | `host:canvasFolder`、`host:canvasImport`、`host:canvasExportFolder` |
| 插槽 | 无 |
| 派活命令 | `canvasEdit` |

## 事件

发出的事件（`ctx.emit`）：

- `plugin/log`（`server/index.mjs:47`）
- `canvas/state`（`server/index.mjs:52`）

订阅的事件（`ctx.on`）：

- `canvas/command`（`server/index.mjs:394`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | iframe 入口留空：画布是进程内界面插件，在 client/ui/。 |

### `client/ui/api.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `replyTimeoutOf(op)` | 函数 | 14 | 一条命令最多等多久回执：导入、导出按人选文件的工夫算，别的按读写本机文件算。 |
| `changedOf(event)` | 函数 | 19 | 画布在别处变了（成员改了、清单改名删了）：后端不带 requestId 推 changed。认出来回 changed 那份，不是回 null。 |
| `CanvasSummary` | 接口 | 25 |  |
| `Crop` | 接口 | 36 | 裁剪框：按原图宽高的比例记（0~1），换了分辨率也对得上；原图不动。 |
| `Label` | 接口 | 44 | 图上的字：位置按图宽高的比例记（0~1，字的中心），字高是图高的比例；导出时画进图里。 |
| `Trim` | 接口 | 54 | 视频块只播、只导出这一段：开始、结束的秒数；没设就是整段。 |
| `NodeKind` | 类型 | 60 | 块种类：文字、图片、矢量（SVG 素材）、视频。 |
| `NodeData` | 接口 | 66 | 块上的数据：认得的字段在这里校验过；新版风或成员写进来的别的字段原样留着，存回去不丢。 src 是画布文件夹里「素材/」下的相对路径。 |
| `StoredNode` | 接口 | 77 | 画布里一块东西，和 画布.json 里 nodes 一项同形。 |
| `StoredEdge` | 接口 | 84 |  |
| `StoredCanvas` | 接口 | 90 |  |
| `Reply` | 类型 | 95 |  |
| `CONFLICT_TEXT` | 常量 | 113 | 存盘撞上别处先存过时的那句话：已经换成最新的，刚才没存上的几步丢了。 |
| `errorText(code)` | 函数 | 116 | 后端回的错误码换成一句人话；不认识的原样带上，方便对日志。 |
| `replyOf(event, requestId)` | 函数 | 136 | 从 canvas/state 事件里认出某个 requestId 的回执；不是这一条返回 null。 |
| `summariesOf(value)` | 函数 | 148 |  |
| `cropOf(value)` | 函数 | 157 | 裁剪框四个数都得在 0~1 里、宽高大于 0、不出原图；不合格当没裁。 |
| `assetPathOf(value)` | 函数 | 173 | 素材路径只认「素材/」下的相对路径，带 .. 或绝对路径的不要。 |
| `labelsOf(value)` | 函数 | 194 |  |
| `trimOf(value)` | 函数 | 219 |  |
| `canvasOf(value)` | 函数 | 228 | 读回来的画布只留界面认得的：未知类型、缺 id、坐标不是数、素材路径不对的块丢掉；块上别的字段原样留着。 |
| `ask(host, op, fields)` | 函数 | 292 | 发一条命令，等它的回执；超时、发不出去都回 ok:false，不抛。 |

### `client/ui/assets.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CanvasScope` | 接口 | 9 |  |
| `CanvasScopeContext` | 常量 | 14 |  |
| `useCanvasScope()` | 函数 | 16 |  |
| `useAsset(path)` | 函数 | 53 | 取一张素材；读到前是 null。 |
| `readAsset(scope, path)` | 函数 | 70 | 不在组件里时取一张素材（导出用）；读不到就抛错，错误里写原因。 |

### `client/ui/block-names.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `blockName(kind)` | 函数 | 13 |  |
| `describeBlock(node)` | 函数 | 18 | 文字块取前 200 个字；有素材的给素材相对路径，裁剪过、加过字、截过时间的顺带说一句。 |

### `client/ui/BlockTools.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `VARIANT_COPIES` | 常量 | 11 | 多方案一次多复制几份。 |
| `BlockTools({…})` | 函数 | 13 |  |

### `client/ui/board-context.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PutFile` | 接口 | 8 |  |
| `BoardTools` | 接口 | 14 |  |
| `BoardToolsContext` | 常量 | 25 |  |
| `useBoardTools()` | 函数 | 27 |  |

### `client/ui/Board.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Board({…})` | 函数 | 62 |  |

### `client/ui/BoardToolbar.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ToolbarState` | 接口 | 9 |  |
| `BoardToolbar({…})` | 函数 | 19 |  |

### `client/ui/CanvasList.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CanvasList({…})` | 函数 | 21 |  |

### `client/ui/CanvasPage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CanvasPage()` | 函数 | 34 |  |

### `client/ui/compose.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ComposeBlock` | 接口 | 10 |  |
| `ComposeLook` | 接口 | 23 |  |
| `PADDING` | 常量 | 31 | 画布四周留的边。 |
| `frameOf(blocks)` | 函数 | 36 | 整张图的范围：所有块外面再留一圈边。没有块回 null。 |
| `scaleFor(frame, scale)` | 函数 | 48 | 倍率乘上去后最长边超上限就等比缩回。 |
| `wrapText(text, width, maxLines, measure)` | 函数 | 57 | 文字按宽度折行：有换行照换，一行放不下按字切（中文没有空格可断）。 measure 给一段字的宽度；超出高度的行不要，最后一行补省略号。 |
| `composeSvg(blocks, look, measure)` | 函数 | 95 | 拼一份 SVG：文字块是真文字（能再改、放大不糊），图片按裁剪框裁好嵌进去，图上的字也是文字。 measure 用来折行；不给时按每字一个字号宽估。 |
| `drawLabels(context, labels, box, look)` | 函数 | 155 | 在 2D 画布上画图上的字：字的中心落在 x、y，字高按块高的比例。 |
| `composeBitmap(blocks, look, scale, format)` | 函数 | 171 | 整张画布画成位图，回 base64（不带 data: 前缀）和有没有缩小过。 |
| `lookOf(stage)` | 函数 | 238 | 画板上的配色：从页面上已经画出来的元素取，深浅主题跟着走，不另写颜色。 |

### `client/ui/crop.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FULL` | 常量 | 6 |  |
| `Corner` | 类型 | 10 |  |
| `moveCrop(crop, dx, dy)` | 函数 | 17 | 整个框平移，碰到原图边就停。 |
| `resizeCrop(crop, corner, dx, dy)` | 函数 | 26 | 拉一个角：对角那个点不动，拉的角夹在原图里，且框不小于最小值。 |
| `isFull(crop)` | 函数 | 39 | 跟没裁一样（框就是整张图）时返回 true，存的时候就不写 crop。 |
| `sizeFor(crop, natural, width)` | 函数 | 45 | 裁完后这块在画布上的宽高：宽不变，高按裁出来那块的比例算。 |

### `client/ui/CropDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CropDialog({…})` | 函数 | 20 |  |

### `client/ui/export-run.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ExportScope` | 类型 | 18 |  |
| `BoardFormat` | 类型 | 20 | 整张画布多一种 SVG：文字还是文字，能再改。 |
| `ExportFile` | 接口 | 22 |  |
| `SendResult` | 类型 | 27 |  |
| `isPicture(node)` | 函数 | 38 | 能单张出图的块：图片和矢量。 |
| `composeBlocksOf(nodes, readUrl)` | 函数 | 61 | 画板上的块换成拼整张图用的：素材读成 data URL，视频取时间条起点那一帧做封面。 |
| `buildFiles({…})` | 函数 | 94 | 把选的范围画成要写的文件；clamped 是有几张太大自动缩小了。 |
| `sendResultOf(reply)` | 函数 | 174 | 外壳或后端回的结果统一成一种。 |
| `sendFiles(host, name, files)` | 函数 | 190 | 交外壳写盘：有直传通道走直传，没有走命令通道（只适合小图）。 |

### `client/ui/export.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ExportFormat` | 类型 | 8 |  |
| `FORMATS` | 常量 | 10 |  |
| `SCALES` | 常量 | 20 |  |
| `MAX_SIDE` | 常量 | 23 | 导出图最长边上限：再大浏览器的 canvas 可能画不出来。 |
| `safeStem(stem)` | 函数 | 26 | 名字里 Windows 不认的字符换成「-」，首尾空格和点去掉；空了用「画布」。 |
| `fileNameFor(stem, index, total, ext)` | 函数 | 37 | 第 index 张（从 0 数）的文件名：只有一张时不带序号，多张时补零到同样位数。 |
| `outputSize(natural, crop, scale)` | 函数 | 45 | 裁出部分在原图上的像素尺寸乘倍率；最长边超上限就等比缩回上限。 |
| `renderImage(url, crop, scale, format, paint)` | 函数 | 74 | 画一张：取裁剪框那块，按倍率画到新画布，编码成 base64（不带 data: 前缀）。 paint 在图画好后再往上画（图上的字），box 是整张新图的范围。 |

### `client/ui/ExportDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ExportOutcome` | 接口 | 19 |  |
| `ExportedFiles` | 接口 | 27 | 导出写好的那一批：几张、哪个文件夹、每张的完整路径，和后面要补的说明（没有是空串）。 |
| `exportFailureText(raw)` | 函数 | 60 | 导出没成的那句：原因里已经说了怎么办（再试、稍后、重启、换个…）就不再补，没说就请人再点一次。 |
| `exportedPath(folder, name)` | 函数 | 71 | 外壳回的 written 只有文件名（canvas-export.ts 写进 folder 下的那个名字）：拼回完整路径，「在文件夹中显示」「发回群聊」都要完整路径。分隔符跟着文件夹路径走。 |
| `COPY_ONE_ONLY` | 常量 | 78 | 复制到剪贴板只收一张：多张时按钮灰着，悬停说这一句。 |
| `copyState(count)` | 函数 | 81 | 复制按钮能不能点、悬停写什么：只导一张时能点。 |
| `ExportDialog({…})` | 函数 | 100 |  |

### `client/ui/ExportedLine.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ExportedLine({…})` | 函数 | 5 | 导出结果那一行：「已导出 N 张到」+ 能点的文件夹路径 + 在文件夹中显示 + 发回群聊。 |

### `client/ui/flow-model.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BoardData` | 类型 | 8 |  |
| `BoardNode` | 类型 | 9 |  |
| `DEFAULT_SIZE` | 常量 | 12 | 各种块新建时的默认大小。 |
| `toFlowNodes(canvas)` | 函数 | 19 |  |
| `toStored(nodes, edges)` | 函数 | 33 |  |
| `newId(prefix)` | 函数 | 53 |  |
| `boundsOf(nodes)` | 函数 | 58 | 一组块占的范围（画布坐标）；没有块回 null。 |
| `needsMinimap(bounds, zoom, view)` | 函数 | 82 | 小地图要不要出：画上的东西按当前缩放一屏放不下（宽或高超出可见区域）才出，一屏看得全时它只是一块挡视线的框。 |
| `sortedByName(list)` | 函数 | 92 | 画布清单按名字排：存盘不再把刚点的那张挪到最上面，点哪张亮哪张。 |

### `client/ui/ImageNode.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ImageNodeData` | 接口 | 27 |  |
| `ImageFlowNode` | 类型 | 33 |  |
| `IMAGE_NODE_WIDTH` | 常量 | 36 | 新放进来的图默认宽 320，高按原图比例。 |
| `UNDO_HINT` | 常量 | 39 | 撤销不存历史：悬停说清只在这次有效、要回原图去哪儿。 |
| `ImageNode({…})` | 函数 | 53 |  |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 7 | 画布：左栏底部一个入口，打开是一整页无限画布；第一版放文字块，后面几轮加图片、导出、生成。 |

### `client/ui/LabelDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `LabelDraft` | 接口 | 7 |  |
| `LabelDialog({…})` | 函数 | 33 |  |

### `client/ui/layout.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Placed` | 接口 | 7 |  |
| `Box` | 接口 | 16 |  |
| `variantsOf(source, count, ids)` | 函数 | 36 | 多方案并排：照原块复制几份排在它右边，每份记上方案组和第几个，原块记成方案一。回原块该补的数据和新块；新块的 id 由调用方给。 |
| `unstarredVariants(nodes, edges)` | 函数 | 64 | 清理没标星的方案：只清方案组里没标星、也没连线的那几块；一组里一个星都没有就整组不动，免得还没挑就清空。回要删的块 id。 |
| `nineGrid(source, crop, ids)` | 函数 | 89 | 九宫格切分：一张图按当前裁剪框切成 3×3 九块，每块是原图的一个裁剪框，原图不动；九块排在原图右边，块间留一道缝。 |
| `Template` | 接口 | 127 |  |
| `TEMPLATES` | 常量 | 136 | 常用模板：几块摆好的文字块和连线，起头的字写清这块放什么，放下后照常改。 |
| `placeTemplate(template, at, ids, edgeIds)` | 函数 | 191 | 模板放到 at 为左上角：回新块和连线，id 由调用方给。 |

### `client/ui/list-error.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ListError` | 接口 | 5 | 画布清单读不出来时给人看的话（t2008）。目录不存在是第一次用的正常情况，当成还没有画布；别的错换成人话，后台原文和路径只放进可展开的详情，不直接贴在左栏。 |
| `reasonOf(raw)` | 函数 | 26 | 后台原文换成人话：认得的英文报错换说法；纯中文、不带路径的照写；别的不贴原文。 |
| `listErrorOf(raw)` | 函数 | 37 | 目录不存在返回 null，按还没有画布处理；别的错给人话加原文。 |

### `client/ui/name-keys.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `cancelsOnKey(key, composing)` | 函数 | 5 | 新画布起名框里按 Esc：没在拼字时收起起名框；输入法正在拼字时 Esc 是取消拼字，留给输入法，不把起名框连同打的字一起收掉。 |

### `client/ui/paste.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SkippedFile` | 接口 | 8 | 没放进来的一张：文件名和原因（外壳按张判出来的，或界面先认出的「不是图片」）。 |
| `skippedOf(value)` | 函数 | 14 | 外壳回来的 skipped 列表；旧外壳不带就当空。 |
| `placedNote(placed, skipped)` | 函数 | 29 | 放图结果的一行提示：全成是 ok；有没放进来的是 warn，按原因归拢直说，不让人猜（「2 个超过 50 MB、1 个不是图片或视频」）。 |
| `DragKind` | 类型 | 41 | 拖进来的东西里有没有图片或视频：拖动途中只看得到类型，看不到文件名。 |
| `dragKindOf(transfer)` | 函数 | 43 |  |
| `base64Of(file)` | 函数 | 55 |  |
| `isEditable(target)` | 函数 | 66 | 焦点在输入框、文字块里时粘贴的文字归它，画布不抢；剪贴板里是图片时画布照接（文字框放不了图）。 |

### `client/ui/place-request.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PLACE_IN_CANVAS_EVENT` | 常量 | 9 | 路径菜单发的窗口事件名；和 apps/ui/src/host/kit/path-link.tsx 的 PLACE_IN_CANVAS_EVENT 同一个字（单测核对）。 |
| `UNTITLED_CANVAS` | 常量 | 12 | 画布清单是空的时新建的那一张。 |
| `PlaceRequest` | 接口 | 17 |  |
| `subscribePlace(listener)` | 函数 | 31 |  |
| `pendingPlace()` | 函数 | 38 |  |
| `requestPlace(path)` | 函数 | 43 | 记下一件要放的图；只留最新的一件，前一件还没放就被替掉。 |
| `finishPlace(done)` | 函数 | 51 | 放完（或放不了）把这件收掉；已经换成新的一件就不动。 |
| `readLastOpened()` | 函数 | 57 |  |
| `writeLastOpened(name)` | 函数 | 65 |  |
| `placeTarget(names, lastOpened)` | 函数 | 74 | 放进哪张：最近打开的那张还在就是它，否则清单第一张，清单空了返回空串（要新建）。 |
| `listenPlaceRequests(host)` | 函数 | 80 | 插件装上时接路径菜单的窗口事件和别的插件的跳转请求；都是记一件待放的事再打开画布整页。 |

### `client/ui/quote.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `canvasQuoteOf(canvas, nodes)` | 函数 | 18 | 引用这几块：出处写哪张画布，正文先说几块、能怎么用，再一块一行。没选块回 null。 |
| `addToSession(composer, workspace, quote, files)` | 函数 | 35 | 挂进对话：附件照旧并进草稿，引用交给输入框服务挂成引用块。新对话还没发第一句、没有会话编号时，引用块按输入框存草稿的写法写进这个群的新对话草稿，打开时一样拆成引用块。挂上了返回空串；群聊没开、还没有对话、输入框没准备好时返回给人看的原因。 |

### `client/ui/save-version.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `versionOf(value)` | 函数 | 12 | updatedAt 换成毫秒数，和后端比对时的算法一致；数字、ISO 时间都认，认不出给 null。 |
| `replyVersionOf(fields)` | 函数 | 22 | 回执里 canvas.updatedAt 那一段（存盘成功时后端回整份新画布）；没有给 null。 |
| `listedVersionOf(list, name)` | 函数 | 28 | 画布清单里这张画布的 updatedAt；清单里没有给 null。 |
| `saveFieldsOf(name, canvas, base)` | 函数 | 34 | 存盘命令的参数：基线已知才带 baseUpdatedAt，不知道就照旧整份存。 |

### `client/ui/send-back.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `exportedAttachments(written)` | 函数 | 15 | 导出写好的文件路径换成附件芯片：名字取文件名。 |
| `draftWithFiles(existing, files)` | 函数 | 22 | 原来的草稿留着（字和已挂的附件都不动），新的附件接在后面；同一个文件不挂两次。 |
| `sendBackKey(data)` | 函数 | 36 | 发回哪个对话的草稿：中栏正在看的那个；还没发第一句的新对话按群存；一个群都没有返回空串。 |
| `sendBackDraft(workspace, written)` | 函数 | 43 | 把导出的文件挂进草稿：只调 saveDraft，不发。挂上了返回空串；群聊没开或还没有对话时返回给人看的原因。 |

### `client/ui/svg-colors.ts`

矢量块改颜色：从 SVG 文本里找出用到的颜色（fill、stroke、stop-color，属性和 style 里的都算），按「旧色 → 新色」整份换掉。只认 #rgb、#rrggbb 和常见颜色名，渐变、图案引用（url(#…)）不动。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `hexOfRgb(red, green, blue)` | 函数 | 22 | 红绿蓝三个数写成 #rrggbb。 |
| `hexOfCss(css)` | 函数 | 27 | 浏览器算出来的颜色（三个 0 到 255 的数）转成 #rrggbb，给颜色选择框当初值；认不得回 null。 |
| `normalizeColor(raw)` | 函数 | 39 | 颜色写法统一成小写 #rrggbb；认不得的回 null。 |
| `colorsIn(svg)` | 函数 | 54 | SVG 里用到的颜色，按出现次数从多到少。 |
| `recolor(svg, swaps)` | 函数 | 66 | 把 SVG 里的颜色按表换掉；表里没有的原样留着。回新的 SVG 文本。 |
| `svgTextOf(dataUrl)` | 函数 | 82 | data URL 里的 SVG 文本；不是 SVG 回 null。 |
| `base64OfText(text)` | 函数 | 99 | 文本转 base64（按 UTF-8），交外壳落盘用。 |

### `client/ui/switch-lock.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `IMPORT_SWITCH_NOTE` | 常量 | 6 | 画布正在导入图片（点「图片」选文件，或粘贴、拖入）时不让换画布：图片已经进了这张画布的素材文件夹，中途换走，节点就落不到画布上了。导完或没成都放开；留在当前这张不算换。 |
| `switchBlocked(target, current, importing)` | 函数 | 8 |  |

### `client/ui/TextNode.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TextNodeData` | 接口 | 18 |  |
| `TextFlowNode` | 类型 | 22 |  |
| `TEXT_NODE_SIZE` | 常量 | 25 | 新建文字块的默认大小；能缩到的最小值见 MIN_SIZE。 |
| `focusWhenShown(id)` | 函数 | 31 |  |
| `TextNode({…})` | 函数 | 35 |  |

### `client/ui/use-board-import.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `importedOf(value)` | 函数 | 26 | 后端、外壳回来的每份素材：相对路径，读得到宽高就带上。 |
| `kindOfAsset(src)` | 函数 | 46 | 素材按扩展名是哪种块。 |
| `gridOf(files, at, taken)` | 函数 | 61 | 放好的素材以 at 为中心排成网格，块的高按原图宽高比算。 |
| `useBoardImport({…})` | 函数 | 107 |  |

### `client/ui/use-canvas-file.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SaveState` | 类型 | 16 |  |
| `useCanvasFile({…})` | 函数 | 18 |  |

### `client/ui/VectorNode.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `VectorNodeData` | 接口 | 21 |  |
| `VectorFlowNode` | 类型 | 25 |  |
| `VectorNode({…})` | 函数 | 30 |  |

### `client/ui/video.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `clockOf(seconds)` | 函数 | 9 | 秒数写成「分:秒.十分之一秒」，时间条和提示里都这么写。 |
| `spanOf(trim, duration)` | 函数 | 17 | 这一段从几秒到几秒：没设时间条就是整段；结束超出时长按时长算。 |
| `stitchOrder(clips, edges)` | 函数 | 25 | 拼接顺序：有连线的顺着连线走（从没有来路的那段开始），其余按从左到右、从上到下。 |
| `grabFrame(url, time)` | 函数 | 82 | 截一帧：在 time 秒处画成 PNG，回 base64（不带 data: 前缀）和宽高。 |
| `posterOf(url, time)` | 函数 | 103 | 视频当前那一帧的封面（整张画布导出时用）。 |
| `stitchClips(clips, onProgress)` | 函数 | 112 | 几段接成一条：每段按时间条只放那一段，画面按第一段的宽高等比放进去，声音一起录。 onProgress 给 0~1；回 WebM 的 Blob。 |
| `base64OfBlob(blob)` | 函数 | 190 | Blob 转 base64（不带 data: 前缀），交外壳落盘用。 |

### `client/ui/VideoNode.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `VideoNodeData` | 接口 | 22 |  |
| `VideoFlowNode` | 类型 | 27 |  |
| `VideoNode({…})` | 函数 | 29 |  |

### `mcp/core.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SUPPORTED_PROTOCOL_VERSION` | 常量 | 8 |  |
| `TOOLS` | 常量 | 22 |  |
| `checkArgs(name, args)` | 函数 | 93 | 参数：多出来的字段和类型不对的当场回绝，写清该怎么写。 |
| `createCanvasMcp({…})` | 函数 | 125 | 建一个画布 MCP 服务：send(op, args) 把命令交给画布插件，回 {ok, ...}；连不上就抛错。 |

### `mcp/server.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createBaseSender({…})` | 函数 | 22 | 连一次基座，后面的命令都走这条；断了下一条命令重连。WebSocket 可注入，单测用假的。 |
| `main()` | 函数 | 98 |  |

### `server/agent.mjs`

成员读、改画布的纯函数：把画布.json 的内容讲给成员看，按成员给的一串动作改出新的一份。不碰文件；读写和排队由 server/index.mjs 做，画布工具（mcp/）经基座把动作送过来。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAX_ACTIONS` | 常量 | 7 | 一次最多改这么多步；再多拆成几次，免得一次改坏一大片。 |
| `MAX_TEXT` | 常量 | 9 | 一块文字最多这么多字。 |
| `blockName(type)` | 函数 | 34 | 块的中文叫法：界面和成员看到的是同一个词。 |
| `describeNode(node)` | 函数 | 39 | 讲给成员的一块：只给它用得上的，素材只给画布里的相对路径。 |
| `describeCanvas(name, canvas)` | 函数 | 62 |  |
| `applyActions(canvas, actions)` | 函数 | 96 | 按动作改一份画布。每步单独判：认不得、找不到块、参数不对的那步跳过并写清原因，别的照做。返回新画布和逐步结果；一步都没成时 changed 为 false，调用方就不存盘。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 91 |  |

### `server/store.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CANVAS_VERSION` | 常量 | 7 |  |
| `CANVAS_FILE` | 常量 | 8 |  |
| `ASSETS_DIR` | 常量 | 9 |  |
| `canvasNameValid(name)` | 函数 | 62 |  |
| `canvasPaths(root, name)` | 函数 | 66 |  |
| `parseCanvas(text)` | 函数 | 75 |  |
| `serializeCanvas(canvas)` | 函数 | 150 |  |
| `toAssetRelative(dir, absPath)` | 函数 | 167 |  |
| `toAssetAbsolute(dir, relPath)` | 函数 | 176 |  |
| `listCanvases(fs, root)` | 函数 | 186 |  |
| `loadCanvas(fs, root, name)` | 函数 | 211 |  |
| `saveCanvas(fs, root, name, canvas)` | 函数 | 221 |  |
| `createCanvas(fs, root, name)` | 函数 | 250 |  |
| `ASSET_GC_OLDER_THAN_MS` | 常量 | 281 | 素材默认保留一小时：刚导入的先留着，撤销删除时原件还在。 |
| `gcAssets(fs, paths, keepSet, {…})` | 函数 | 292 | 清掉画布「素材/」里没被任何节点引用、最后改动早于阈值的图片：经 fs.trash 送回收站，用户能还原。 keepSet 是节点 data.src 的相对路径（「素材/…」）；子目录一起看，目录本身不删。单张失败跳过并交给可选 log 留痕，原件保留；返回送走的是哪些相对路径。 |
| `renameCanvas(fs, root, from, to)` | 函数 | 395 | 改名：基座的文件能力没有「移动」，照「先建新的、拷齐、写好，再把旧的送回收站」做；中途哪一步没成，新文件夹删掉、旧的原样留着，不会两头都残缺。素材相对路径不变，节点不用改。 |
| `deleteCanvas(fs, root, name)` | 函数 | 442 | 删除：整个画布文件夹送进系统回收站，能从回收站还原；回收站用不了就不删、照实说。 |
