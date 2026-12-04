# 代码工作副本（worktrees）插件

给改代码的活单独开一份工作副本，让成员在里面动手，主项目不被半成品弄脏；做完能看改动、并回去，也能在窗口内撤销、过期自动清理。

## 已实现

| 功能 | 现状与为什么 |
| --- | --- |
| 开工建副本 | 按任务建一条 `pa/` 分支和一份独立目录，同一任务重复建只会拿回已有登记；建完顺手把主仓库各包已装的 node_modules 链进去，免得每次离线重装。出处：`server/index.mjs` 的 `createRecord`（563 行起）、`git.mjs` 的 `addWorktree`（182 行起）和 `linkWorktreeDependencies`（193 行起）。 |
| 看改动与预演 | 能列文件清单和逐文件增删行数；合并前先用 `git merge-tree` 预演，有冲突就把冲突文件写出来、把登记标成待决定，不真并。出处：`server/index.mjs` 的 `listRecords`（629 行起）、`previewRecord`（948 行起）和 `diff` 命令分支（1350 行起），`git.mjs` 的 `diffChanges`（352 行起）、`previewMerge`（320 行起）。 |
| 并回原项目 | 只在预演干净、主仓库当前分支就是要并回的分支、且没有未提交改动时才 `merge --no-ff`，不替用户暂存提交；并完记下并回前后版本和 24 小时撤销截止。出处：`server/index.mjs` 的 `mergeRecord`（968 行起），`git.mjs` 的 `mergeWorktree`（366 行起）和 `workingTreeChanges`（343 行起）。 |
| 撤回并回 | 24 小时内、原项目在并回后没有新提交才 `reset --keep` 退回并回前；条件不满足就拒绝，不猜用户新改动。出处：`server/index.mjs` 的 `undoRecord`（998 行起），`git.mjs` 的 `undoMerge`（391 行起）。 |
| 删除与放弃 | 手动删副本会先删目录、清 git 登记、删 `pa/` 分支，Windows 上删不掉会退避重试；刚并回还在撤销期的不让手动删；放弃那份只清真副本、留登记用于回放。出处：`server/index.mjs` 的 `removeRecord`（861 行起）、`discardRecord`（899 行起），`git.mjs` 的 `removeWorktree`（257 行起）。 |
| 写入留快照 | 副本内写文件先留 git tree 检查点，再记写入前文本、哈希和增删行数；二进制、超过 256 KB 的不留假快照、直接拒写。出处：`server/index.mjs` 的 `checkRecordPath`（1207 行起）、`createCheckpointRecord`（335 行起），`git.mjs` 的 `snapshotWorktree`（429 行起），`undo.mjs` 的 `isTextSnapshotSafe`、`snapshotTooLarge`（21、25 行起）。 |
| 撤回单条写入 | 记录、副本状态、窗口、路径、当前内容哈希全对上才撤；危险档先走审批卡，批准到执行之间再核一次，防止盖掉别人后来的改动。出处：`server/index.mjs` 的 `undoWriteRecord`（1036 行起），`undo.mjs` 的 `canUndoWrite`（150 行起）、`buildUndoApprovalCard`（173 行起）。 |
| 回到检查点 | 开工和受控工具调用前都打检查点；撤销前先预览会退回哪些文件，确认时带预览那刻的版本值，文件被改过就拒绝，恢复也走审批。出处：`server/index.mjs` 的 `createCheckpointRecord`（335 行起）、`buildCheckpointPreview`（435 行起）、`undoCheckpointRecord`（468 行起），`git.mjs` 的 `diffWorktreeTrees`（440 行起）、`restoreWorktreeCheckpoint`（455 行起），`undo.mjs` 的 `buildCheckpointApprovalCard`（290 行起）。 |
| 路径白名单与越界披露 | 副本内还要命中任务给的白名单才让写；白名单外要求在审批队列弹披露卡，批准后才写，这类越界写只登记不可撤回，不假装能退。出处：`server/index.mjs` 的 `checkRecordPath`（1207 行起）、`requestDisclosure`（1119 行起），`paths.mjs` 的 `checkWritePath`（261 行起），`server/index.mjs` 的 `recordNonUndoableRecord`（365 行起）。 |
| 启动对账 | 启动时清掉数据目录里库上已无登记的副本目录，清前先记下它指着的源仓库，删完跑 `git worktree prune`；表读不出来、表是空的就不删，只报提示。出处：`server/index.mjs` 的 `reconcileWorktreeDirectories`（717 行起）、`state.mjs` 的 `reconcileRecords`（24 行起）。 |
| 到期自动清理 | 启动时和每小时各查一次，并回副本过了撤销期就走删除流程，删成功清登记并把撤销记录标失效；删失败留原因下一拍再试。出处：`server/index.mjs` 的 `expireMergedWorktrees`（794 行起）和末尾定时器（1435 行起）。 |
| 串行命令与卸载收尾 | 命令统一排队跑，避免连点删除时几个 git 抢锁；等审批的 promise、监听和到期定时器在插件卸载时都收掉。出处：`server/index.mjs` 的 `enqueueCommand`（1309 行起）、审批监听清理（174 行起）、定时器清理（1456 行起）。 |

## 计划开发

- 并回后的撤销后端已能 `reset --keep`，但撤回中心界面还没接这个一键撤销入口：它只调 `undoWrite`、`previewUndoCheckpoint`、`undoCheckpoint`（`server/index.mjs` 的 `undoRecord` 998 行起；`plugins/undo-center/client/ui/UndoCenter.tsx`）。
