# canvas

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/canvas`（包名 `@feng/plugin-canvas`）

左栏底部一个「画布」入口，打开是一整页无限画布：写字块、放图片、拉线连起来，图片能裁剪、按想要的格式和倍率导到文件夹，改动自己存好。

## 功能

出处：[docs/功能/canvas.json](../../功能/canvas.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 对话里的图片路径右键「放进画布」直接导入画布 | 中栏时间线图片路径右键菜单「放进画布」 | `chat-image-to-canvas.spec.ts` | 无 |
| 画布：新建和切换无限白板，摆放文字块与图片、裁剪图片、自动保存，导出图片并作为草稿发回群聊 | 左栏插件组「画布」、命令面板「打开画布」 | `canvas-accept-shots.spec.ts`、`canvas-export-send-back.spec.ts`、`chat-image-to-canvas.spec.ts`、`layout.spec.ts` | M-画布加文字 |

## 要点

- | 功能             | 现状与为什么                                                                                                                                                                                                                                                                                                       |
- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
- | 整页画布与入口   | `client/ui/index.ts` 把画布挂到左栏页面入口，点开是 `client/ui/CanvasPage.tsx` 的一整页无限画布；左边一列画布清单，右边是当前这张。                                                                                                                                                                       |
- | 新建和切换画布   | 清单里点「新建画布」当场起名，名字不合规当场说清；点清单里某张就切过去。`server/index.mjs` 接 `canvas.list`、`canvas.create`，`server/store.mjs` 把画布按更新时间排序、同名不给建。                                                                                                                     |
- | 文字块           | `client/ui/TextNode.tsx` 顶上一条是拖动把手，下面整块能写字、选字、滚动，在里面操作不会拖动画布；选中后四角能缩放，最小 160×88。写要求、风格参考就放这儿。                                                                                                                                                 |
- | 图片块           | `client/ui/ImageNode.tsx` 按原比例显示，缩放锁住比例不把图拉变形；`client/ui/assets.ts` 把本机图片经后端读成 data URL 给界面用，同一张只读一次，换画布清空。                                                                                                                                             |
- | 裁剪与撤销       | 选中图片点「裁剪」开 `client/ui/CropDialog.tsx`：拖框移动、拉四角改大小、方向键微调（按 Shift 步子更大），「还原原图」再确认才生效。裁剪框按原图比例记（`client/ui/crop.ts`），原图不动；`client/ui/ImageNode.tsx` 记一步裁剪历史，「撤销」能一步步退回去，关掉画布就清空。                             |
- | 选图片放进来     | 工具条点「图片」走 `server/index.mjs` 的 `canvas.import` 请外壳弹窗选图；能读宽高的就按宽高摆，没放进来的逐张说原因（比如超过 20 张、单张超过 50 MB、不是图片）。                                                                                                                                          |
- | 粘贴和拖入图片   | Ctrl+V 或直接把文件拖进来，`client/ui/CanvasPage.tsx` 把图片字节经 `host.backend.putCanvasAsset` 交外壳落进素材文件夹，绕开命令通道 64 KB 上限；网页图拖不进来会当场提示右键复制再粘贴。`client/ui/paste.ts` 按张判类型、归拢跳过原因。                                                                     |
- | 多图一次摆好     | `client/ui/CanvasPage.tsx` 把一批图排成最多 4 列的网格、留 24 的缝，正好压着已有的东西就往右下错开；放好整批选中，顺手能一起挪走或按 Delete 删掉。                                                                                                                                                       |
- | 粘贴文字变文字块 | 在画布空白处 Ctrl+V 文字，`client/ui/CanvasPage.tsx` 就地建一个文字块；焦点在输入框或文字块里时字归它，画布不抢（`client/ui/paste.ts`）。                                                                                                                                                                 |
- | 连线和删除       | 从一块右边的点拉到另一块左边就连上（`client/ui/CanvasPage.tsx` 的连线条），Backspace/Delete 删选中的块和线；`client/ui/api.ts` 读回来时把指向不存在块的线丢掉。                                                                                                                                            |
- | 自动保存         | `client/ui/CanvasPage.tsx` 改动停 0.8 秒存一次，连续改只存最后一次，切走、关页立刻补存；右上角一直写着「正在保存 / 已自动保存 / 没存上」，没存上能点「再存一次」。`server/index.mjs` 同一张画布的保存排队，`server/store.mjs` 先写临时文件再改名，避免写坏。                                               |
- | 存档和路径安全   | `server/store.mjs` 用「画布.json」存版本、名字、时间、块和线；名字最多 60 字，不许带路径符、`..`、系统保留名；图片只认画布下「素材/」里的相对路径，带 `..` 或绝对路径的一律不要，`client/ui/api.ts` 读回时也会丢掉不认得的内容和坏坐标。                                                                  |
- | 旧素材清理       | 打开一张画布时 `server/index.mjs` 请 `server/store.mjs` 把「素材/」里没被任何节点引用、最后改动超过一小时的图经 `scopedFs.trash` 送回收站；还在用的和刚导入的不动，清理失败只记日志不挡开图，保存时不删，撤销删除还来得及。 |
- | 导出图片         | 工具条点「导出」开 `client/ui/ExportDialog.tsx`：能选「选中的」或「全部」，PNG/JPG/WebP、1/2/3 倍，自己起文件名（Windows 不认的字符自动换掉）；`client/ui/export.ts` 按裁剪框画到新画布，最长边超 8192 就等比缩回、原图不动，JPG 透明处铺白；后端请外壳弹文件夹写盘并按张报结果。                      |
- | 画布导航         | `client/ui/CanvasPage.tsx` 用点阵背景、缩放控件和缩略图；空画布不显示缩略图，缩放范围 0.1 到 4 倍，读完画布自动对准内容。                                                                                                                                                                                  |
- | 命令回执和报错   | `client/ui/api.ts` 发命令带 requestId，按同一个 id 认回执，15 秒不回当超时；错误码翻成中文（名字不合规、同名、找不到、文件坏了等），不认识的原样带上方便对日志；`server/index.mjs` 用 `canvas/state` 事件回每条命令。                                                                                      |

## 计划开发

- 用 AI 生成、改画布：`plugins/canvas/package.json` 已经报了 `canvasEdit` 派活命令，也把模型服务、Gemini 桥、管家密钥列为可选依赖，但后端路由里没有这条命令、界面也没有入口；`client/ui/index.ts` 那句「后面几轮加图片、导出、生成」里只剩「生成」没做。
- 导出文字块：`client/ui/ExportDialog.tsx` 写明这一版只导图片，文字块还不导出。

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

- `plugin/log`（`server/index.mjs:38`）
- `canvas/state`（`server/index.mjs:43`）

订阅的事件（`ctx.on`）：

- `canvas/command`（`server/index.mjs:300`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | iframe 入口留空：画布是进程内界面插件，在 client/ui/。 |

### `client/ui/api.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `replyTimeoutOf(op)` | 函数 | 14 | 一条命令最多等多久回执：导入、导出按人选文件的工夫算，别的按读写本机文件算。 |
| `CanvasSummary` | 接口 | 18 |  |
| `Crop` | 接口 | 29 | 裁剪框：按原图宽高的比例记（0~1），换了分辨率也对得上；原图不动。 |
| `StoredNode` | 类型 | 37 | 画布里一块东西，和 画布.json 里 nodes 一项同形。 |
| `StoredEdge` | 接口 | 52 |  |
| `StoredCanvas` | 接口 | 58 |  |
| `Reply` | 类型 | 63 |  |
| `CONFLICT_TEXT` | 常量 | 81 | 存盘撞上别处先存过时的那句话：已经换成最新的，刚才没存上的几步丢了。 |
| `errorText(code)` | 函数 | 84 | 后端回的错误码换成一句人话；不认识的原样带上，方便对日志。 |
| `replyOf(event, requestId)` | 函数 | 104 | 从 canvas/state 事件里认出某个 requestId 的回执；不是这一条返回 null。 |
| `summariesOf(value)` | 函数 | 116 |  |
| `cropOf(value)` | 函数 | 125 | 裁剪框四个数都得在 0~1 里、宽高大于 0、不出原图；不合格当没裁。 |
| `assetPathOf(value)` | 函数 | 141 | 素材路径只认「素材/」下的相对路径，带 .. 或绝对路径的不要。 |
| `canvasOf(value)` | 函数 | 149 | 读回来的画布只留界面认得的：未知类型、缺 id、坐标不是数、图片路径不对的都丢掉。 |
| `ask(host, op, fields)` | 函数 | 200 | 发一条命令，等它的回执；超时、发不出去都回 ok:false，不抛。 |

### `client/ui/assets.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CanvasScope` | 接口 | 9 |  |
| `CanvasScopeContext` | 常量 | 14 |  |
| `useCanvasScope()` | 函数 | 16 |  |
| `useAsset(path)` | 函数 | 52 | 取一张素材；读到前是 null。 |
| `readAsset(scope, path)` | 函数 | 69 | 不在组件里时取一张素材（导出用）；读不到就抛错，错误里写原因。 |

### `client/ui/CanvasPage.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CanvasPage()` | 函数 | 177 |  |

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
| `renderImage(url, crop, scale, format)` | 函数 | 71 | 画一张：取裁剪框那块，按倍率画到新画布，编码成 base64（不带 data: 前缀）。 |

### `client/ui/ExportDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ExportOutcome` | 接口 | 13 |  |
| `ExportedFiles` | 接口 | 21 | 导出写好的那一批：几张、哪个文件夹、每张的完整路径，和后面要补的说明（没有是空串）。 |
| `exportFailureText(raw)` | 函数 | 54 | 导出没成的那句：原因里已经说了怎么办（再试、稍后、重启、换个…）就不再补，没说就请人再点一次。 |
| `exportedPath(folder, name)` | 函数 | 65 | 外壳回的 written 只有文件名（canvas-export.ts 写进 folder 下的那个名字）：拼回完整路径，「在文件夹中显示」「发回群聊」都要完整路径。分隔符跟着文件夹路径走。 |
| `COPY_ONE_ONLY` | 常量 | 72 | 复制到剪贴板只收一张：多张时按钮灰着，悬停说这一句。 |
| `copyState(count)` | 函数 | 75 | 复制按钮能不能点、悬停写什么：只导一张时能点。 |
| `ExportDialog({…})` | 函数 | 87 |  |

### `client/ui/ExportedLine.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ExportedLine({…})` | 函数 | 5 | 导出结果那一行：「已导出 N 张到」+ 能点的文件夹路径 + 在文件夹中显示 + 发回群聊。 |

### `client/ui/ImageNode.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ImageNodeData` | 接口 | 20 |  |
| `ImageFlowNode` | 类型 | 24 |  |
| `IMAGE_NODE_WIDTH` | 常量 | 27 | 新放进来的图默认宽 320，高按原图比例。 |
| `UNDO_HINT` | 常量 | 30 | 撤销不存历史：悬停说清只在这次有效、要回原图去哪儿。 |
| `ImageNode({…})` | 函数 | 44 |  |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 7 | 画布：左栏底部一个入口，打开是一整页无限画布；第一版放文字块，后面几轮加图片、导出、生成。 |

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
| `placedNote(placed, skipped)` | 函数 | 29 | 放图结果的一行提示：全成是 ok；有没放进来的是 warn，按原因归拢直说，不让人猜（「2 张超过 50 MB、1 个不是图片」）。 |
| `DragKind` | 类型 | 41 | 拖进来的东西里有没有图片：拖动途中只看得到类型，看不到文件名。 |
| `dragKindOf(transfer)` | 函数 | 43 |  |
| `base64Of(file)` | 函数 | 54 |  |
| `isEditable(target)` | 函数 | 65 | 焦点在输入框、文字块里时粘贴的文字归它，画布不抢；剪贴板里是图片时画布照接（文字框放不了图）。 |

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

### `client/ui/switch-lock.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `IMPORT_SWITCH_NOTE` | 常量 | 6 | 画布正在导入图片（点「图片」选文件，或粘贴、拖入）时不让换画布：图片已经进了这张画布的素材文件夹，中途换走，节点就落不到画布上了。导完或没成都放开；留在当前这张不算换。 |
| `switchBlocked(target, current, importing)` | 函数 | 8 |  |

### `client/ui/TextNode.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TextNodeData` | 接口 | 15 |  |
| `TextFlowNode` | 类型 | 18 |  |
| `TEXT_NODE_SIZE` | 常量 | 21 | 新建文字块的默认大小；能缩到的最小值见 MIN_SIZE。 |
| `TextNode({…})` | 函数 | 24 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx, resources)` | 函数 | 82 |  |

### `server/store.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CANVAS_VERSION` | 常量 | 7 |  |
| `CANVAS_FILE` | 常量 | 8 |  |
| `ASSETS_DIR` | 常量 | 9 |  |
| `canvasNameValid(name)` | 函数 | 61 |  |
| `canvasPaths(root, name)` | 函数 | 65 |  |
| `parseCanvas(text)` | 函数 | 74 |  |
| `serializeCanvas(canvas)` | 函数 | 149 |  |
| `toAssetRelative(dir, absPath)` | 函数 | 166 |  |
| `toAssetAbsolute(dir, relPath)` | 函数 | 175 |  |
| `listCanvases(fs, root)` | 函数 | 185 |  |
| `loadCanvas(fs, root, name)` | 函数 | 210 |  |
| `saveCanvas(fs, root, name, canvas)` | 函数 | 220 |  |
| `createCanvas(fs, root, name)` | 函数 | 249 |  |
| `ASSET_GC_OLDER_THAN_MS` | 常量 | 280 | 素材默认保留一小时：刚导入的先留着，撤销删除时原件还在。 |
| `gcAssets(fs, paths, keepSet, {…})` | 函数 | 291 | 清掉画布「素材/」里没被任何节点引用、最后改动早于阈值的图片：经 fs.trash 送回收站，用户能还原。 keepSet 是节点 data.src 的相对路径（「素材/…」）；子目录一起看，目录本身不删。单张失败跳过并交给可选 log 留痕，原件保留；返回送走的是哪些相对路径。 |
