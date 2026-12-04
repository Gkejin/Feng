# worktrees

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/worktrees`（包名 `@feng/worktrees`）

给改代码的活单独开一份工作副本，让成员在里面动手，主项目不被半成品弄脏；做完能看改动、并回去，也能在窗口内撤销、过期自动清理。

为什么这么做、怎么用：[README](../../../plugins/worktrees/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 代码工作副本后端 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `worktrees:store` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 |  |

### `git.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `GIT_PREFIX` | 常量 | 每条 git 命令都必须带的跨平台配置。 |
| `configureGitDeps(deps)` | 函数 | 插件入口把基座的 resources.exec / ctx.fs 注入进来；没有受控接口就不跑 git。 |
| `formatCommand(args)` | 函数 |  |
| `runGitWithStatus(args, options)` | 函数 | 保留退出码，给 merge-tree 的 0/1/其他三种结果分别处理。 |
| `runGit(args, options)` | 函数 | 不经过 shell，直接调用系统 git；失败时带命令参数、退出码和 stderr 末 20 行。 |
| `gitHead(repoPath)` | 函数 |  |
| `currentBranch(repoPath)` | 函数 |  |
| `listBranches(repoPath)` | 函数 |  |
| `parseWorktreeList(output)` | 函数 |  |
| `listWorktrees(repoPath)` | 函数 |  |
| `addWorktree(options)` | 函数 |  |
| `linkWorktreeDependencies(options)` | 函数 | 把主仓库各包已装的依赖链进工作副本，避免每次派活离线安装一遍。 |
| `removeWorktree(options)` | 函数 |  |
| `previewMerge(repoPath, targetBranch, worktreeBranch, options)` | 函数 | 合并前预演：0 干净，1 冲突，其他退出码按出错处理。 --name-only 下，冲突文件在第一行 tree 之后、第一个空行之前。 |
| `workingTreeChanges(repoPath)` | 函数 | 主仓库工作区未提交文件； porcelain 的每一行就是一个条目。 |
| `diffChanges(repoPath, targetBranch, worktreeBranch)` | 函数 | 改动对比：文件清单和逐文件增删行数，交主脑看，不改工作区。 |
| `mergeWorktree(options)` | 函数 | 真合并：只在不脏且预演干净时调用，不替用户提交或暂存。 |
| `undoMerge(options)` | 函数 | 撤销：24 小时窗口内且目标分支没有新提交，才 reset --keep 回合并前。 |
| `snapshotWorktree(worktreePath)` | 函数 | 把工作副本当前内容写成一棵 git tree：暂存区、已修改和未跟踪文件都收，忽略文件不收。先记下原索引再 add -A，写完 finally 读回原索引；检查点不偷改成员本来准备提交的暂存状态。 |
| `diffWorktreeTrees(worktreePath, leftTree, rightTree)` | 函数 | 两棵工作副本快照的差异文件；-z 避免空格和中文路径被截断。 |
| `restoreWorktreeCheckpoint(worktreePath, tree)` | 函数 | 回到检查点：工作区换成检查点那棵树，之后新建、没被忽略的文件删掉，被忽略的不动；最后把暂存区退回 HEAD，免得检查点里原本没跟踪的文件变成「已暂存」。 |
| `worktreeHasConflicts(worktreePath)` | 函数 |  |
| `gitTreeExists(worktreePath, tree)` | 函数 |  |
| `sameGitPath(left, right)` | 函数 |  |

### `paths.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `configurePathDeps(deps)` | 函数 | 插件入口调用；路径解析只借受控 exec.run 跑 git，不读作用域外文件。 |
| `resolvePathForRepo(input, base)` | 函数 | 把用户给的路径交给 git 解析并写进缓存，后续同步 normalizePath/relativeTo 直接命中。非 git 仓库路径保持原样，normalized=false；缓存只记路径，不冒充已规范化。 |
| `pathExistsForRepo(input, base)` | 函数 | 判存在也走受控 git；非仓库路径只能判定“不是 git 工作树”，不借作用域外 fs。 |
| `normalizePath(input, base, caseInsensitive)` | 函数 |  |
| `relativeTo(root, candidate)` | 函数 |  |
| `isInside(root, candidate, caseInsensitive)` | 函数 |  |
| `sanitizeBranchPart(taskId, maxLength)` | 函数 |  |
| `branchNameFor(taskId, usedBranches)` | 函数 |  |
| `taskDirectory(taskId)` | 函数 |  |
| `checkWritePath(options)` | 函数 |  |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default(ctx, resources)` | 函数 |  |

### `state.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `configureStateDeps(deps)` | 函数 | 对账用的 exists 也必须由插件入口注入的受控 ctx.fs 提供。 |
| `reconcileRecords(records, gitWorktrees, caseInsensitive, exists)` | 函数 | 把表里的记录和 `git worktree list --porcelain` 对上，磁盘已无或登记失效的标 missing。 |
| `formatErrors(errors)` | 函数 |  |

### `undo.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `UNDO_WINDOW_MS` | 常量 |  |
| `MAX_UNDO_SNAPSHOT_BYTES` | 常量 |  |
| `CHECKPOINT_RECORD_MARKER` | 常量 | 复用现有 undo 表存检查点与不可撤回动作；这两个哨兵只存在于 relative_path，不进界面。 |
| `NON_UNDOABLE_RECORD_MARKER` | 常量 |  |
| `sha256(text)` | 函数 |  |
| `isTextSnapshotSafe(text)` | 函数 | 二进制或被替换字符污染的内容不能按文本快照恢复，宁可不写也不留假快照。 |
| `snapshotTooLarge(text)` | 函数 |  |
| `MAX_DIFF_BYTES` | 常量 | 增删行数只给界面做「+N -M」提示，算不动就不写，不猜。 |
| `isBinaryText(text)` | 函数 | 含 NUL 的内容按二进制处理：行数没有意义，也不该拿它算差异。 |
| `lineDiffCounts(beforeText, afterText)` | 函数 | 按行算增删：先切掉公共前后缀，中间用最长公共子序列对齐，剩下的就是新增和删除的行数。 |
| `undoLineCounts(entry)` | 函数 | 撤销记录本身的增删行数：新建文件 removed 为 0，删除文件 added 为 0；算不动返回 null。 |
| `classifyWrite(beforeText)` | 函数 | 现有文件被覆盖才留上一版；新建文件记为 create，撤销时删掉本次新建的那一版。 |
| `undoLabel(entry)` | 函数 |  |
| `undoImpact(entry)` | 函数 |  |
| `canUndoWrite({…})` | 函数 | 撤销前的门槛：记录可用、副本还在且未合并、没过窗口、文件还在、当前内容还是风刚写的那一版。任何一条不满足都报错，不用 git 猜、也不碰用户未跟踪的文件。 |
| `buildUndoApprovalCard(entry, row, approvalId)` | 函数 | 危险档走现有审批队列：卡上写清对象、路径、影响和不批的后果。 |
| `isCheckpointRecord(entry)` | 函数 |  |
| `isNonUndoableRecord(entry)` | 函数 |  |
| `toCheckpointItem(entry)` | 函数 | 检查点条目给界面只带 tree 哈希和说明，不把快照内容推过 IPC。 |
| `toUndoItem(entry)` | 函数 | 给界面的条目只带预览和影响，不把整份文件内容推过 IPC。 |
| `buildCheckpointApprovalCard(checkpoint, row, approvalId, paths)` | 函数 | 检查点恢复也走现有危险档审批；卡上列出预览出来的全部绝对路径。 |
