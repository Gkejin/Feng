# canvas

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/canvas`（包名 `@feng/plugin-canvas`）

左栏底部一个「画布」入口，打开是一整页无限画布：写字块、放图片、拉线连起来，图片能裁剪、按想要的格式和倍率导到文件夹，改动自己存好。

为什么这么做、怎么用：[README](../../../plugins/canvas/README.md)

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
