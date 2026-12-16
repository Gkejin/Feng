# undo-center

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/undo-center`（包名 `@feng/plugin-undo-center`）

把工作副本的改动、恢复点、记忆撤回和归档对话放在一个对话框里看和撤；两个撤回引擎留在各自的插件，这里只经命令调它们。

## 功能

出处：[docs/功能/undo-center.json](../../功能/undo-center.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 撤回中心：在一个窗口按来源筛选查看前后对比，撤回工作副本改动、回退检查点或撤回记忆，已并回条目明确标出不可撤回 | 命令面板「打开撤回中心」、右栏「改动文件」点击行、撤回提示条「看撤回中心」 | `worktree-undo-center.spec.ts`、`knowledge-center.spec.ts` | 无 |

## 要点

- 一个入口一处看：装上插件就登记命令 `undo-center.open`「打开撤回中心」，关键词里还收「撤回、撤销、恢复、归档、记忆」，命令面板和右栏「改动文件」组都点这一条开；对话框画在插件自己的 `app.overlay` 贡献里，不占外壳（`client/ui/index.ts`、`client/ui/UndoCenterDialog.tsx`）
- 关插件就收干净：卸下插件时注销命令、把对话框收回（`client/ui/index.ts` 的 `startUndoCenter` 返回的清理函数和 `closeUndoCenter`），热加载之后不会留一个开着的空弹窗
- 工作副本改动：每条写清哪个成员（名单里查不到写「未知成员」）、哪件任务（任务中心里还有这件就写标题，不露编号）、做了什么（工具名写成「改文件」「跑命令」这类动作，英文名放悬停）、什么时候、改了哪个文件（正文写相对路径，完整路径放悬停）、影响是什么，普通写入还列改之前和改之后的片段；越界那种外部改动只标「不可撤回」，不给前后对照（`client/ui/UndoCenter.tsx` 的「工作副本改动」一段）
- 工作副本改动按页翻：后端一页只推 200 条和总数，列表底部写「还有 N 条更早的记录」，点「再看更早的」按页接着取；界面把已显示的和新取的拼起来，之后来的第 0 页只换最前面那段、翻出来的更早记录留着，同一条只留一份；翻出来的照常能撤回（`client/ui/UndoCenter.tsx` 的 `moreUndoText`、`mergeUndoPage`、`loadOlder`，后端 `plugins/worktrees/server/index.mjs` 的 `undoHistoryPage`）
- 能不能撤说得清：动作一律叫「撤回」，跟插件名字一致；只有「可撤 + 没过撤回期限 + 工作副本还在用」才给「撤回…」，点了先在行里说清后果，再点「确认撤回」，危险的一次交给「审批」；并回了、撤过了、失效了、过了期限各有各的说法，都不是才笼统写「不可撤回」（`client/ui/UndoCenter.tsx` 的 `undoable`、`client/ui/undo-copy.ts` 的 `undoStateLabel`）
- 恢复点先预览再回：恢复点每条写成员、工具、时间，只有还能用才给「预览回到这里」；预览就地展开在那一条下面，同一时间只开一条，再点写「收起」；列出回到这个点会退回哪些文件、要不要审批、被挡住就写明原因，确认时带着预览那一刻的版本号（`expectedCurrentTree`）回传，文件在这之间被改过就拒绝（`client/ui/UndoCenter.tsx` 的 `previewCheckpoint`、`togglePreview`、`undoCheckpoint`，后端在 `plugins/worktrees/server/index.mjs`）
- 恢复点按任务分组、按页翻：恢复点按任务分组，组按组里最新一条排、新的在前，组内也是新的在前，组头写任务标题和「N 个恢复点」，没挂在任务上的归「没挂在任务上的恢复点」；这件任务最早那条标「这件开始前」（服务端在全部恢复点里算的 `firstOfTask`）。后端一页只推 200 个和总数，列表底写「还有 N 个更早的恢复点」，点「再看更早的恢复点」接着取，翻出来的老条目并进已有的组，组头不重复（`client/ui/checkpoint-groups.ts`，后端 `checkpointHistoryPage`）
- 看完整差异：能撤的写入记录在「改之前／改之后」下面给「看完整差异」，就地展开按行对比：删的行写「−」、加的行写「+」，没变的行只留改动前后各 3 行、中间折成「没变的 N 行」；读不到写服务端回的那句话，能再读一次（`client/ui/line-diff.ts`、`client/ui/UndoCenter.tsx` 的 `UndoDiff`，后端 `undoDetail`）
- 按任务、成员、时间筛：顶上四个筛选（任务、成员、开始时间、结束时间），下拉选项从手上的记录里收，成员写名字，任务有标题写标题；只筛工作副本改动和恢复点两张表（`client/ui/UndoCenter.tsx` 的 `matches`）
- 记忆撤回：列出记忆里还能反悔的改动（改哪条、谁改的、什么时候、改成了什么），点「回到上一版…」先说清现在的内容会被换掉，再点「确认改回」按这条记录的版本号撤；别人抢先改过就报出原因、请刷新再试，不硬盖（`client/ui/UndoCenter.tsx` 的 `undoMemory`，接口在 `plugins/memory/server/index.mjs` 的 `undoHistory` 和 `undo`）
- 归档对话恢复：列出归档的对话，点「恢复对话」把它送回对话组，恢复成功用普通提示条说「已恢复对话」（`client/ui/UndoCenter.tsx` 的 `restoreSession`）
- 不骗人说没有：还没读回来写「正在读…」而不是「没有」；刷新时按钮写「正在刷新…」并灰掉，防连点；报错一律「没能…：原因」并说下一步，两份清单都没读到时两句都留着；失败用红色提示条，送出去等审批和做成了用普通提示条，两者分开显示（`client/ui/UndoCenter.tsx` 的 `loaded`、`refreshing`、`error`、`notice`）

## 计划开发

- 记忆撤回跟着筛选走：顶上的任务、成员、时间只筛工作副本那两张表，记忆撤回和归档对话还是整份列出（`UndoCenter.tsx` 里 `memory.map`、`archived.map` 不过 `matches`），记录一多只能自己翻
- 记忆撤回显示改前原文：每条只显示改后内容的前 120 字；写入前的原文（`beforeText`）后端已经给了，界面还没用上
- 列表长了怎么翻：工作副本改动和恢复点已按页翻；记忆撤回和归档对话两张表还是整份渲染，没有分页也没有折叠，只能靠筛选把范围缩到看得清

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 撤回中心 |
| 后端入口 | 无 |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | 无 |
| 权限 | 无 |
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
| `default` | 转出 | 2 | 从 ./ui/index.ts |

### `client/ui/checkpoint-groups.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `NO_TASK_GROUP` | 常量 | 9 | 没挂在任务上的那一组的组头。 |
| `FIRST_OF_TASK_TAG` | 常量 | 12 | 这件任务在全部恢复点里最早那条的标签：回到它就是回到这件开工前。 |
| `CheckpointGroup` | 接口 | 16 |  |
| `groupCheckpoints(items)` | 函数 | 28 | 按任务分组：组按组里最新一条排、新的在前；组内新的在前；时间一样的照原来的先后。 |
| `checkpointGroupTitle(taskId, title)` | 函数 | 47 | 组头写什么：读得到任务标题写标题，读不到写「任务 编号」（跟上面的任务筛选一样），没挂任务的写那一组的名字。 |
| `checkpointCountText(count)` | 函数 | 53 | 组头右边那个数：这一组列出来的条数。 |
| `checkpointTag(item)` | 函数 | 58 | 这条要不要加「这件开始前」：服务端在全部恢复点里算的 firstOfTask，没挂任务的不标；不标是空串。 |
| `moreCheckpointText(total, shown)` | 函数 | 65 | 列表底那行：总数比已翻出来的多就写「还有 N 个更早的恢复点」，全翻完是空串、不出这行。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 18 | 撤回中心：工作副本的改动、恢复点和记忆撤回都在一个对话框里，两个撤回引擎留在各自的插件，只经命令调。 |

### `client/ui/line-diff.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DiffLine` | 接口 | 10 |  |
| `lineDiff(before, after)` | 函数 | 132 | 逐行比：照原来的顺序列出没变的、删去的、加上的。beforeText 为 null（改之前没有这个文件）时传空串。 |
| `DiffBlock` | 类型 | 187 | 展开区的一块：照常列出的几行，或者折起来的一串没变的行；start 是这块第一行在整份对比里的位置。 |
| `foldUnchanged(lines, context)` | 函数 | 195 | 没变的行只留每处改动前后各 context 行，其余连着的折成一块，点了再展开。只藏一行时不折：换成一个「没变的 1 行」按钮也不省地方。 |
| `DETAIL_LOADING` | 常量 | 231 | 读全文时展开区写的那句。 |
| `DetailView` | 类型 | 237 | 展开区现在是什么样：在读、读不到（写服务端回的那句人话；命令本身没发出去时 retry 为 true，给「再读一次」）、读到了（按行对比，改之前没有这个文件另说一句）。 |
| `detailFromState(openId, state)` | 函数 | 246 | 工作副本推来一份状态，对正展开的那条有什么用：没展开、不是 undoDetail 的回包、回的是别的记录，都回 null 不动；报错照写服务端那句人话（服务端回的就是给人看的话，不另加前缀）；回了全文就算按行对比、折好没变的行。 |

### `client/ui/memory-files.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `isMemoryFileItem(item)` | 函数 | 9 | 记忆页保存文件前留下的旧版：撤回中心「记忆」一节也列，找回走记忆插件自己的 restoreFileVersion，不走工作副本审批。 |
| `memoryItemLine(item)` | 函数 | 14 | 一条记忆撤回记录正文那行：文件写路径和开头片段，便签照旧。 |
| `restoreFilePayload(item, documentVersion, requestId)` | 函数 | 24 | 写回旧版的命令：带上现在这份的版本号，别处刚改过就回冲突，不悄悄盖掉。 |
| `MEMORY_FILE_CONFIRM` | 常量 | 39 | 确认那一句：文件写回前现状也会先存一版，回去以后还能再换回来。 |

### `client/ui/undo-clock.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `msUntilNextDeadline(deadlines, now)` | 函数 | 8 | 撤回中心开着时，最近一个还没到的撤回期限还有多久到（多等 1 毫秒，确保重画时已经过期）；到点重画一次，把过了期的「撤回…」「预览回到这里」收掉。都过期了或没有记录回 null。 |

### `client/ui/undo-copy.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `UNDO_AWAITING` | 常量 | 4 | 撤回发出后、还没批准或回结果时，那一行写的状态。 |
| `UNDO_SENT_NOTICE` | 常量 | 7 | 单条撤回发出后提示条的说法。 |
| `CHECKPOINT_SENT_NOTICE` | 常量 | 10 | 回到恢复点发出后提示条的说法。 |
| `WORKTREE_GONE` | 常量 | 13 | 记录还标着可撤、工作副本却已收起（并回、丢弃、找不到）时的说法：没有「撤回…」按钮，不能再写「可撤回」。 |
| `undoStateLabel(item, expired, worktreeActive)` | 函数 | 21 | 撤回中心每一条写入记录的状态说明。普通写入一离开「可撤」状态 undoable 就是 false：先按状态说清是并回了、撤过了还是失效了，都不是才笼统写「不可撤回」。2026-11-30 查到先看 undoable 时，合并、撤过的条目全写成了「不可撤回」。动作一律叫「撤回」，跟插件名字定稿「撤回中心」一致；写入记录现在都是危险档，撤回要先过审批。 |
| `checkpointStateLabel(item, expired, worktreeActive)` | 函数 | 37 | 检查点的状态说明：回到这个点会连同它之后的步骤一起撤回。 |
| `GO_APPROVE` | 常量 | 51 | 等待批准那一行和「已发出」提示条上的按钮：直达那张审批卡。 |
| `GO_APPROVE_FAILED` | 常量 | 54 | 点「去批准」时任务中心没装或没开着。 |

### `client/ui/undo-focus.ts`

右栏「改动文件」点了某一行，撤回中心打开后怎么把那一条摆到眼前：看得见就定位；被当前筛选筛掉就换成它那个任务、其余筛选清掉再定位；列表里没有（后端一页只推最近 200 条）就在列表上方说一句；列表还没读到先等。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `UndoFilters` | 接口 | 7 | 右栏「改动文件」点了某一行，撤回中心打开后怎么把那一条摆到眼前：看得见就定位；被当前筛选筛掉就换成它那个任务、其余筛选清掉再定位；列表里没有（后端一页只推最近 200 条）就在列表上方说一句；列表还没读到先等。 |
| `EMPTY_FILTERS` | 常量 | 15 |  |
| `NOT_IN_RECENT` | 常量 | 17 |  |
| `FilterableUndo` | 接口 | 19 |  |
| `matchesFilters(item, filters)` | 函数 | 27 | 一条改动在这组筛选下看不看得见：跟撤回中心列表的筛法一致。 |
| `UndoFocusPlan` | 类型 | 38 |  |
| `undoFocusPlan(id, items, filters, loaded)` | 函数 | 44 |  |

### `client/ui/undo-pending.ts`

撤回发出后到有结果（改回了、没成、不批、超时）之前，那一条算「等待批准」，按钮灰掉，免得再发第二张审批卡。以工作副本状态为准：等批准期间撤回记录、恢复点条目带 pendingApprovalId（那张审批卡的编号），有就是在等，「去批准」也按它定位那张卡。刚点了确认、状态还没带上编号的那一小段由界面自己记着，这一类撤回回了结果就放开；撤回中心关了再开，界面记的清空，只看状态。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `UndoKind` | 类型 | 8 | 撤回发出后到有结果（改回了、没成、不批、超时）之前，那一条算「等待批准」，按钮灰掉，免得再发第二张审批卡。以工作副本状态为准：等批准期间撤回记录、恢复点条目带 pendingApprovalId（那张审批卡的编号），有就是在等，「去批准」也按它定位那张卡。刚点了确认、状态还没带上编号的那一小段由界面自己记着，这一类撤回回了结果就放开；撤回中心关了再开，界面记的清空，只看状态。 |
| `PendingLike` | 接口 | 11 | 撤回记录或恢复点条目里跟等批准有关的那一段。 |
| `pendingUndoApproval(item)` | 函数 | 20 | 这条撤回正在等的那张审批卡的编号；没在等是空串。 |
| `isAwaitingApproval(sent, item, kind, id)` | 函数 | 24 |  |
| `withSent(sent, kind, id)` | 函数 | 33 |  |
| `withoutSent(sent, kind, id)` | 函数 | 41 |  |
| `releaseKind(sent, kind)` | 函数 | 51 | 这一类撤回回了结果：界面记的这一类全放开，还在等的由审批队列接着管。 |
| `finishedKind(op)` | 函数 | 56 | 工作副本状态里哪一步的结果算撤回有结果。 |

### `client/ui/UndoCenter.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `moreUndoText(total, shown)` | 函数 | 159 | 列表底部那行：后端总数比已显示的多时写「还有 N 条更早的记录」，全显示完就是空串、不出这行。 |
| `mergeUndoPage(shown, page, offset)` | 函数 | 168 | 后端每次只推一页撤回记录（undoOffset 起的那一页），这里拼回界面已显示的整串：第 0 页换掉最前面那段，已经翻出来的更早记录留着接在后面；更早的一页接在 offset 处；同一条只留一份。 |
| `UndoCenter()` | 函数 | 276 |  |

### `client/ui/UndoCenterDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `openUndoCenter()` | 函数 | 15 |  |
| `closeUndoCenter()` | 函数 | 20 | 卸下插件时收回对话框，免得下次装上还开着。 |
| `UndoCenterDialog()` | 函数 | 25 | 撤回中心对话框：外壳原来在 App 里画的那层挪到插件自己的 app.overlay 贡献里。 |
