# worktrees

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/worktrees`（包名 `@feng/worktrees`）

给改代码的活单独开一份工作副本，让成员在里面动手，主项目不被半成品弄脏；做完能看改动、并回去，也能在窗口内撤回、过期自动清理。

为什么这么做、怎么用：[README](../../../plugins/worktrees/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 工作副本 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `worktrees:store` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `worktrees/state`（`server/index.mjs:518`）
- `worktrees/path`（`server/index.mjs:613`）
- `audit/entry`（`server/index.mjs:622`）
- `approvals/command`（`server/index.mjs:1013`）

订阅的事件（`ctx.on`）：

- `approvals/state`（`server/index.mjs:344`）
- `approvals/decision`（`server/index.mjs:369`）
- `plugin/unloaded`（`server/index.mjs:396`）：审批插件卸载或热加载时，在等的撤回立即按不批结掉并提醒，别让界面一直转圈。
- `worktrees/command`（`server/index.mjs:2240`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 2 |  |

### `git.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GIT_PREFIX` | 常量 | 8 | 每条 git 命令都必须带的跨平台配置。 |
| `configureGitDeps(deps)` | 函数 | 15 | 插件入口把基座的 resources.exec / ctx.fs 注入进来；没有受控接口就不跑 git。 |
| `formatCommand(args)` | 函数 | 51 |  |
| `runGitWithStatus(args, options)` | 函数 | 99 | 保留退出码，给 merge-tree 的 0/1/其他三种结果分别处理。 |
| `runGit(args, options)` | 函数 | 135 | 不经过 shell，直接调用系统 git；失败时带命令参数、退出码和 stderr 末 20 行。 |
| `gitHead(repoPath)` | 函数 | 144 |  |
| `currentBranch(repoPath)` | 函数 | 148 |  |
| `listBranches(repoPath)` | 函数 | 152 |  |
| `parseWorktreeList(output)` | 函数 | 162 |  |
| `listWorktrees(repoPath)` | 函数 | 192 |  |
| `addWorktree(options)` | 函数 | 196 |  |
| `linkWorktreeDependencies(options)` | 函数 | 207 | 把主仓库各包已装的依赖链进工作副本，避免每次派活离线安装一遍。 |
| `removeWorktree(options)` | 函数 | 280 |  |
| `previewMerge(repoPath, targetBranch, worktreeBranch, options)` | 函数 | 373 | 合并前预演：0 干净，1 冲突，其他退出码按出错处理。 --name-only 下，冲突文件在第一行 tree 之后、第一个空行之前。 |
| `mergeTargetIntoWorktree(worktreePath, targetBranch)` | 函数 | 399 | 并回预演撞冲突时，把目标分支的最新提交合进这份工作副本（合到副本当前分支）。退出码 1 是预期里的冲突：冲突标记正好留给原成员去解，返回 { merged: false, conflicts: true }；其他退出码（副本里已有没结的合并等）才抛错，由调用方把原因带回去。只在副本里跑，不碰主仓。 |
| `workingTreeChanges(repoPath, paths)` | 函数 | 412 | 主仓库工作区未提交文件； porcelain 的每一行就是一个条目。给了 paths 就只查这些路径。 |
| `filesChangedInBranch(repoPath, targetBranch, branch)` | 函数 | 425 | 这次并回会动到的文件：主线...分支 三点差，正好是分支相对主线改过的路径。 |
| `mergeBlockingChanges(repoPath, targetBranch, branch)` | 函数 | 439 | 会挡住这次并回的未提交改动：只看主线...分支列出的那几个文件在主仓里脏没脏。主仓别处常年有别的活留下的改动（docs/代码结构/ 等），按整个仓库判就一件都合不进去。 |
| `branchExtraCommits(repoPath, mainBranch, branch)` | 函数 | 451 | 分支里有没有主线之外的提交：git rev-list 主线..分支 有输出就算有。命令失败按“有”算（保守不清），调用方据此保留旧副本并提醒。 |
| `diffChanges(repoPath, targetBranch, worktreeBranch)` | 函数 | 462 | 改动对比：文件清单和逐文件增删行数，交主脑看，不改工作区。 |
| `mergeWorktree(options)` | 函数 | 476 | 真合并：只在不脏且预演干净时调用，不替用户提交或暂存。 |
| `undoMerge(options)` | 函数 | 528 | 撤销：24 小时窗口内且目标分支没有新提交，才 reset --keep 回合并前。 |
| `snapshotWorktree(worktreePath)` | 函数 | 566 | 把工作副本当前内容写成一棵 git tree：暂存区、已修改和未跟踪文件都收，忽略文件不收。先记下原索引再 add -A，写完 finally 读回原索引；检查点不偷改成员本来准备提交的暂存状态。 |
| `diffWorktreeTrees(worktreePath, leftTree, rightTree)` | 函数 | 577 | 两棵工作副本快照的差异文件；-z 避免空格和中文路径被截断。 |
| `restoreWorktreeCheckpoint(worktreePath, tree)` | 函数 | 592 | 回到检查点：工作区换成检查点那棵树，之后新建、没被忽略的文件删掉，被忽略的不动；最后把暂存区退回 HEAD，免得检查点里原本没跟踪的文件变成「已暂存」。 |
| `worktreeHasConflicts(worktreePath)` | 函数 | 598 |  |
| `gitTreeExists(worktreePath, tree)` | 函数 | 603 |  |
| `sameGitPath(left, right)` | 函数 | 610 |  |

### `paths.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `configurePathDeps(deps)` | 函数 | 41 | 插件入口调用；路径解析只借受控 exec.run 跑 git，不读作用域外文件。 |
| `resolvePathForRepo(input, base)` | 函数 | 98 | 把用户给的路径交给 git 解析并写进缓存，后续同步 normalizePath/relativeTo 直接命中。非 git 仓库路径保持原样，normalized=false；缓存只记路径，不冒充已规范化。 |
| `pathExistsForRepo(input, base)` | 函数 | 129 | 判存在也走受控 git；非仓库路径只能判定“不是 git 工作树”，不借作用域外 fs。 |
| `normalizePath(input, base, caseInsensitive)` | 函数 | 138 |  |
| `relativeTo(root, candidate)` | 函数 | 147 |  |
| `isInside(root, candidate, caseInsensitive)` | 函数 | 153 |  |
| `sanitizeBranchPart(taskId, maxLength)` | 函数 | 229 |  |
| `branchNameFor(taskId, usedBranches)` | 函数 | 239 |  |
| `taskDirectory(taskId)` | 函数 | 251 |  |
| `checkWritePath(options)` | 函数 | 261 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `UNDO_PAGE_SIZE` | 常量 | 74 | 撤回中心一页的条数：状态只带最新这一页和总数，更早的记录按 offset 分页取，免得记录越攒越多时状态一次推几十万条，也免得旧记录被写死的上限挡住看不到。 |
| `expireDeadlineOf(row, taskMerge)` | 函数 | 154 | 过期判定用的截止：登记写了就照写；没写就按任务合并时间；再没有就按登记时间，都加一天。合并走任务中心那批老登记没写 mergedAt，得靠任务的合并时间才够得着撤销期。 |
| `centerTaskIdOf(taskId)` | 函数 | 169 | 任务中心派活建的工作副本，登记的任务号前面带这一段（和派活插件 center-wiring 的 WORKTREE_PREFIX 一致），拿去和任务中心的任务号比之前先去掉；别的登记原样返回。 |
| `planStaleCopyCleanup(rows, tasks, extraCommitsOf)` | 函数 | 190 | 启动对账挑出要清的旧副本：任务已通过或已作废、还登记着副本、且分支没有主线之外的提交。已并回的交给 expireMergedWorktrees 按撤回窗口处理，这里不碰，免得刚合并就被清掉。 extraCommitsOf(row) 返回分支相对主线有没有新提交；抛错按“有”算，保守不清。 |
| `formatStaleCopyNotice(kept, removedCount)` | 函数 | 234 | 旧副本对账提醒：清掉的数量 + 留着的任务号和分支名。 |
| `markUndoneWithRetry(store, id, undoneAt)` | 函数 | 254 | 落盘后写撤回状态：写失败先重试两次，两次重试仍失败就返回 null，让调用方提醒文件已回退但记录没改过来。不引入新的状态值：成功仍是 undone，失败只是没写成。 |
| `default(ctx, resources)` | 函数 | 268 |  |

### `state.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `configureStateDeps(deps)` | 函数 | 7 | 对账用的 exists 也必须由插件入口注入的受控 ctx.fs 提供。 |
| `reconcileRecords(records, gitWorktrees, caseInsensitive, exists)` | 函数 | 23 | 把表里的记录和 `git worktree list --porcelain` 对上，磁盘已无或登记失效的标 missing。 |
| `formatErrors(errors)` | 函数 | 51 |  |

### `undo.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `UNDO_WINDOW_MS` | 常量 | 9 |  |
| `MAX_UNDO_SNAPSHOT_BYTES` | 常量 | 10 |  |
| `CHECKPOINT_RECORD_MARKER` | 常量 | 12 | 复用现有 undo 表存检查点与不可撤回动作；这两个哨兵只存在于 relative_path，不进界面。 |
| `NON_UNDOABLE_RECORD_MARKER` | 常量 | 13 |  |
| `sha256(text)` | 函数 | 16 |  |
| `isTextSnapshotSafe(text)` | 函数 | 21 | 二进制或被替换字符污染的内容不能按文本快照恢复，宁可不写也不留假快照。 |
| `snapshotTooLarge(text)` | 函数 | 25 |  |
| `MAX_DIFF_BYTES` | 常量 | 30 | 增删行数只给界面做「+N -M」提示，算不动就不写，不猜。 |
| `isBinaryText(text)` | 函数 | 35 | 含 NUL 的内容按二进制处理：行数没有意义，也不该拿它算差异。 |
| `lineDiffCounts(beforeText, afterText)` | 函数 | 71 | 按行算增删：先切掉公共前后缀，中间用最长公共子序列对齐，剩下的就是新增和删除的行数。 |
| `undoLineCounts(entry)` | 函数 | 110 | 撤销记录本身的增删行数：新建文件 removed 为 0，删除文件 added 为 0；算不动返回 null。 |
| `classifyWrite(beforeText)` | 函数 | 127 | 现有文件被覆盖才留上一版；新建文件记为 create，撤销时删掉本次新建的那一版。 |
| `undoLabel(entry)` | 函数 | 131 |  |
| `undoImpact(entry)` | 函数 | 136 |  |
| `canUndoWrite({…})` | 函数 | 152 | 撤销前的门槛：记录可用、副本还在且未合并、没过窗口、文件还在、当前内容还是风刚写的那一版。任何一条不满足都报错，不用 git 猜、也不碰用户未跟踪的文件。例外：文件已经回到写入前那一版（新建文件的写入前状态就是「文件不在」），说明上次写回成功而记录没标上，回 needsRelabel 让调用方只补标记录，不再报「文件后来又被改过」。 |
| `buildUndoApprovalCard(entry, row, approvalId)` | 函数 | 184 | 危险档走现有审批队列：卡上写清对象、路径、影响和不批的后果。 |
| `isCheckpointRecord(entry)` | 函数 | 219 |  |
| `isNonUndoableRecord(entry)` | 函数 | 223 |  |
| `toCheckpointItem(entry)` | 函数 | 228 | 检查点条目给界面只带 tree 哈希和说明，不把快照内容推过 IPC。 |
| `toUndoItem(entry)` | 函数 | 250 | 给界面的条目只带预览和影响，不把整份文件内容推过 IPC。 |
| `buildCheckpointApprovalCard(checkpoint, row, approvalId, paths)` | 函数 | 303 | 检查点恢复也走现有危险档审批；卡上列出预览出来的全部绝对路径。 |
