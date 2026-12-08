# undo-center

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/undo-center`（包名 `@feng/plugin-undo-center`）

把工作副本的改动、恢复点、记忆撤回和归档对话放在一个对话框里看和撤；两个撤回引擎留在各自的插件，这里只经命令调它们。

为什么这么做、怎么用：[README](../../../plugins/undo-center/README.md)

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

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 18 | 撤回中心：工作副本的改动、恢复点和记忆撤回都在一个对话框里，两个撤回引擎留在各自的插件，只经命令调。 |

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

撤回发出后到有结果（改回了、没成、不批、超时）之前，那一条算「等待批准」，按钮灰掉，免得再发第二张审批卡。以审批队列为准：工作副本插件发的卡编号是「wt-undo-<记录编号>-…」「wt-checkpoint-<恢复点编号>-…」，队列里有这条还没定的卡就是在等。刚点了确认、卡还没进队列的那一小段由界面自己记着，这一类撤回回了结果就放开；撤回中心关了再开，界面记的清空，只看队列。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `UndoKind` | 类型 | 8 | 撤回发出后到有结果（改回了、没成、不批、超时）之前，那一条算「等待批准」，按钮灰掉，免得再发第二张审批卡。以审批队列为准：工作副本插件发的卡编号是「wt-undo-<记录编号>-…」「wt-checkpoint-<恢复点编号>-…」，队列里有这条还没定的卡就是在等。刚点了确认、卡还没进队列的那一小段由界面自己记着，这一类撤回回了结果就放开；撤回中心关了再开，界面记的清空，只看队列。 |
| `pendingUndoApproval(cards, kind, id)` | 函数 | 25 | 这条撤回在审批队列里还没定的那张卡的编号；没有就是空串。 |
| `isAwaitingApproval(sent, cards, kind, id)` | 函数 | 37 |  |
| `withSent(sent, kind, id)` | 函数 | 46 |  |
| `withoutSent(sent, kind, id)` | 函数 | 54 |  |
| `releaseKind(sent, kind)` | 函数 | 64 | 这一类撤回回了结果：界面记的这一类全放开，还在等的由审批队列接着管。 |
| `finishedKind(op)` | 函数 | 69 | 工作副本状态里哪一步的结果算撤回有结果。 |

### `client/ui/UndoCenter.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `moreUndoText(total, shown)` | 函数 | 92 | 列表底部那行：后端总数比已显示的多时写「还有 N 条更早的记录」，全显示完就是空串、不出这行。 |
| `mergeUndoPage(shown, page, offset)` | 函数 | 101 | 后端每次只推一页撤回记录（undoOffset 起的那一页），这里拼回界面已显示的整串：第 0 页换掉最前面那段，已经翻出来的更早记录留着接在后面；更早的一页接在 offset 处；同一条只留一份。 |
| `UndoCenter()` | 函数 | 116 |  |

### `client/ui/UndoCenterDialog.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `openUndoCenter()` | 函数 | 15 |  |
| `closeUndoCenter()` | 函数 | 20 | 卸下插件时收回对话框，免得下次装上还开着。 |
| `UndoCenterDialog()` | 函数 | 25 | 撤回中心对话框：外壳原来在 App 里画的那层挪到插件自己的 app.overlay 贡献里。 |
