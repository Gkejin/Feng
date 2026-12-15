# worktrees

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/worktrees`（包名 `@feng/worktrees`）

给改代码的活单独开一份工作副本，让成员在里面动手，主项目不被半成品弄脏；做完能看改动、并回去，也能在窗口内撤回；过了撤回期洗干净留着给同仓库的下一件活复用，留着的有上限。

## 功能

出处：[docs/功能/worktrees.json](../../功能/worktrees.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 工作副本隔离与越界写拦截：改代码的任务在独立副本执行，白名单外写入弹越界披露卡批准后才放行，支持清理副本 | 任务中心代码任务执行流程与越界披露卡 | `m10-worktrees.spec.ts`、`worktree-undo-center.spec.ts` | 无 |

## 要点

- 开工建副本：按任务建一条 `pa/` 分支和一份独立目录，同一任务重复建只会拿回已有登记；同仓库有空闲副本就 `git worktree move` 挪过来、从起点提交建这件的分支接着用（强制检出、再清一遍只留依赖目录、确认干净才给新任务），没有才新检出一份；建完顺手把主仓库各包已装的 node_modules 链进去，免得每次离线重装。出处：`server/index.mjs` 的 `createRecord`（563 行起）、`git.mjs` 的 `addWorktree`（182 行起）和 `linkWorktreeDependencies`（193 行起）。
- 看改动与预演：能列文件清单和逐文件增删行数；合并前先用 `git merge-tree` 预演，有冲突就把冲突文件写出来、把登记标成待决定，不真并。出处：`server/index.mjs` 的 `listRecords`（629 行起）、`previewRecord`（948 行起）和 `diff` 命令分支（1350 行起），`git.mjs` 的 `diffChanges`（352 行起）、`previewMerge`（320 行起）。
- 并回原项目：只在预演干净、主仓库当前分支就是要并回的分支、且没有未提交改动时才 `merge --no-ff`，不替用户暂存提交；并完记下并回前后版本和 24 小时撤回截止。出处：`server/index.mjs` 的 `mergeRecord`（968 行起），`git.mjs` 的 `mergeWorktree`（366 行起）和 `workingTreeChanges`（343 行起）。
- 撤回并回：24 小时内、原项目在并回后没有新提交才 `reset --keep` 退回并回前；条件不满足就拒绝，不猜用户新改动。出处：`server/index.mjs` 的 `undoRecord`（998 行起），`git.mjs` 的 `undoMerge`（391 行起）。
- 删除与放弃：手动删副本会先删目录、清 git 登记、删 `pa/` 分支，Windows 上删不掉会退避重试；刚并回还在撤回期的不让手动删；放弃那份只清真副本、留登记用于回放。出处：`server/index.mjs` 的 `removeRecord`（1738 行起）、`discardRecord`（1778 行起），`git.mjs` 的 `removeWorktree`（325 行起）。
- 护住主仓依赖：副本里装过依赖时，pnpm 会把主仓根和各包 node_modules 的顶层或 `@scope` 链接改指进副本，删副本主仓就编译不了。收副本、删副本、到期清理和启动对账删孤儿目录前都先查：解析进副本的只改回主仓同名路径，记审计、在任务上留提醒、发一条提示；主仓没有同名路径或改不回来就整份不删，交回原因。删目录前先只拆副本里的符号链接和目录联接本身，不沿链接进主仓。出处：`deps-guard.mjs` 的 `findHijackedDependencyLinks`（75 行起）、`repairHijackedDependencyLinks`（121 行起）、`unlinkWorktreeLinks`（187 行起）、`prepareWorktreeRemoval`（227 行起），`server/index.mjs` 的 `reportDependencyRepair`（679 行起）、`guardMainDependencies`（707 行起）。
- 写入留快照：副本内写文件先留 git tree 检查点，再记写入前文本、哈希和增删行数；二进制、超过 256 KB 的不留假快照、直接拒写。出处：`server/index.mjs` 的 `checkRecordPath`（1207 行起）、`createCheckpointRecord`（335 行起），`git.mjs` 的 `snapshotWorktree`（429 行起），`undo.mjs` 的 `isTextSnapshotSafe`、`snapshotTooLarge`（21、25 行起）。
- 撤回单条写入：记录、副本状态、窗口、路径、当前内容哈希全对上才撤；危险档先走审批卡，批准到执行之间再核一次，防止盖掉别人后来的改动。出处：`server/index.mjs` 的 `undoWriteRecord`（1036 行起），`undo.mjs` 的 `canUndoWrite`（150 行起）、`buildUndoApprovalCard`（173 行起）。
- 回到检查点：开工和受控工具调用前都打检查点；撤回前先预览会退回哪些文件，确认时带预览那刻的版本值，文件被改过就拒绝，恢复也走审批。出处：`server/index.mjs` 的 `createCheckpointRecord`（335 行起）、`buildCheckpointPreview`（435 行起）、`undoCheckpointRecord`（468 行起），`git.mjs` 的 `diffWorktreeTrees`（440 行起）、`restoreWorktreeCheckpoint`（455 行起），`undo.mjs` 的 `buildCheckpointApprovalCard`（290 行起）。
- 路径白名单与越界披露：副本内还要命中任务给的白名单才让写；白名单外要求在审批队列弹披露卡，批准后才写，这类越界写只登记不可撤回，不假装能退。出处：`server/index.mjs` 的 `checkRecordPath`（1207 行起）、`requestDisclosure`（1119 行起），`paths.mjs` 的 `checkWritePath`（261 行起），`server/index.mjs` 的 `recordNonUndoableRecord`（365 行起）。
- 启动对账：启动时清掉数据目录里库上已无登记的副本目录，清前先记下它指着的源仓库，删完跑 `git worktree prune`；表读不出来、表是空的就不删，只报提示。对账在后台排进命令队列跑，不挡插件装载；对账里的 git 遇到 `.git/index.lock` 立刻放弃、下次启动再试，平时的命令照旧最多等 10 分钟。出处：`server/index.mjs` 的 `reconcileWorktreeDirectories`（1340 行起）、`runStartupReconcile`（2647 行起），`git.mjs` 的 `withGitLockRetry`（96 行起），`state.mjs` 的 `reconcileRecords`（24 行起）。
- 清死登记：建副本半路被中止会留下目录已没、却带着 `initializing` 锁的 git 登记，`prune` 跳过锁定项，`git worktree list` 越堆越多。启动对账时只对「在副本数据目录里、目录已不在、锁定原因正好是 initializing」的登记先 `unlock` 再 `prune`，发一行提示；目录还在或别的锁定原因一律不动。出处：`dead-registrations.mjs` 的 `pruneDeadInitializingWorktrees`（23 行起），`server/index.mjs` 的 `reconcileDeadRegistrations`（2615 行起）。
- 到期收副本：启动时和每小时各查一次，并回副本过了撤回期先洗干净（扔掉没提交的东西和被忽略的构建产物、测试结果，只留依赖目录 node_modules）挪进数据目录的「工作副本-空闲」留给同仓库的下一件活，原 `pa/` 分支删掉；主仓依赖链接指着它或挪不动的照老办法整份删。成功都清登记并把撤回记录标失效；删失败留原因下一拍再试。空闲的最多留 3 份（所有仓库合计），超了收最旧的。出处：`server/index.mjs` 的 `expireMergedWorktrees`、`parkExpiredWorktree`、`trimIdleWorktrees` 和末尾定时器，`idle-pool.mjs`。
- 串行命令与卸载收尾：命令统一排队跑，避免连点删除时几个 git 抢锁；等审批的 promise、监听和到期定时器在插件卸载时都收掉。出处：`server/index.mjs` 的 `enqueueCommand`（1309 行起）、审批监听清理（174 行起）、定时器清理（1456 行起）。

## 计划开发

- 并回后的撤回后端已能 `reset --keep`，但撤回中心界面还没接这个一键撤回入口：它只调 `undoWrite`、`previewUndoCheckpoint`、`undoCheckpoint`（`server/index.mjs` 的 `undoRecord` 998 行起；`plugins/undo-center/client/ui/UndoCenter.tsx`）。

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

- `worktrees/state`（`server/index.mjs:535`）
- `worktrees/path`（`server/index.mjs:630`）
- `audit/entry`（`server/index.mjs:639`）
- `approvals/command`（`server/index.mjs:1115`）

订阅的事件（`ctx.on`）：

- `approvals/state`（`server/index.mjs:361`）
- `approvals/decision`（`server/index.mjs:386`）
- `plugin/unloaded`（`server/index.mjs:413`）：审批插件卸载或热加载时，在等的撤回立即按不批结掉并提醒，别让界面一直转圈。
- `worktrees/command`（`server/index.mjs:2527`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 2 |  |

### `dead-registrations.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `INITIALIZING_LOCK_REASON` | 常量 | 13 | git 写这把锁时用的原因；只认这一个，用户自己 `git worktree lock` 的都留着。 |
| `pruneDeadInitializingWorktrees(options)` | 函数 | 23 | repoPaths：要查的源仓库；roots：工作副本数据目录的几种写法（作用域内路径、真实路径），第一个是作用域内路径，判目录在不在时用它拼；exists 查不出来（抛错）按「还在」算，宁可不动。 |
| `formatDeadRegistrationNotice(cleaned)` | 函数 | 99 | 对账日志那一行：清了几条、在哪几个源仓库。 |

### `deps-guard.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `isInsideDirectory(root, child, caseInsensitive)` | 函数 | 22 | child 是否就是 root 或在 root 里面；按字面比，调用方传进来的都已是真实路径。 |
| `findHijackedDependencyLinks(options)` | 函数 | 75 | 找出主仓根和各包 node_modules 里解析进这份副本的链接。 directories 是登记了 package.json 的目录（根记成 ''）；fs 要能读主仓（只读）和副本。 |
| `repairHijackedDependencyLinks(options)` | 函数 | 121 | 把解析进副本的主仓依赖链接改回主仓同名路径：副本里 X 换成主仓里的 X。主仓只读，改链接借副本自己那条依赖联接（副本/<目录>/node_modules → 主仓/<目录>/node_modules）落到主仓；先核对那条联接确实指着主仓同一个 node_modules，主仓同名路径确实在、且不在副本里，才拆旧链建新链。包目录整个 node_modules 被改写的、以及条目不是目录的，没法安全改回，留给调用方报出来。 |
| `unlinkWorktreeLinks(options)` | 函数 | 187 | 删副本目录前先只拆掉副本里所有符号链接和目录联接本身，链接后面的内容（主仓依赖等）一概不进。判链接：条目的真实路径不等于「父目录真实路径 + 条目名」，或真实路径解不出来（断链、指到作用域外）。拆不掉的返回在 errors 里，调用方据此不删目录。 |
| `prepareWorktreeRemoval(options)` | 函数 | 227 | 删副本前的整套防护：先把主仓里被改指向副本的依赖链接改回来，再拆副本里的链接。主仓还有改不回来的链接时不拆、不删，交回 blocked，免得删完主仓编译断掉。 |
| `formatRepairNotice(repaired)` | 函数 | 274 | 给日志和任务提醒的一句话：改回了哪些依赖链接。 |

### `git.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GIT_PREFIX` | 常量 | 10 | 每条 git 命令都必须带的跨平台配置。 |
| `configureGitDeps(deps)` | 函数 | 17 | 插件入口把基座的 resources.exec / ctx.fs 注入进来；没有受控接口就不跑 git。 |
| `formatCommand(args)` | 函数 | 53 |  |
| `STARTUP_LOCK_RETRY` | 常量 | 83 | 启动对账用：撞锁当场放弃、不等，留给下次启动或用户操作再试。 |
| `withGitLockRetry(lockRetry, fn)` | 函数 | 96 | 在 fn 里跑的 runGit / runGitWithStatus 按 lockRetry 等锁；单次调用传的选项仍优先。 |
| `runGitWithStatus(args, options)` | 函数 | 123 | 保留退出码，给 merge-tree 的 0/1/其他三种结果分别处理。 |
| `runGit(args, options)` | 函数 | 162 | 不经过 shell，直接调用系统 git；失败时带命令参数、退出码和 stderr 末 20 行。 |
| `gitHead(repoPath)` | 函数 | 171 |  |
| `currentBranch(repoPath)` | 函数 | 175 |  |
| `listBranches(repoPath)` | 函数 | 179 |  |
| `parseWorktreeList(output)` | 函数 | 199 |  |
| `listWorktrees(repoPath)` | 函数 | 231 |  |
| `addWorktree(options)` | 函数 | 235 |  |
| `workspaceDirectories(repoPath)` | 函数 | 246 | 仓库里登记了 package.json 的各个目录（根目录记成 ''），即各包 node_modules 所在处。 |
| `linkWorktreeDependencies(options)` | 函数 | 261 | 把主仓库各包已装的依赖链进工作副本，避免每次派活离线安装一遍。 |
| `removeWorktree(options)` | 函数 | 325 |  |
| `previewMerge(repoPath, targetBranch, worktreeBranch, options)` | 函数 | 443 | 合并前预演：0 干净，1 冲突，其他退出码按出错处理。 --name-only 下，冲突文件在第一行 tree 之后、第一个空行之前。 |
| `mergeTargetIntoWorktree(worktreePath, targetBranch)` | 函数 | 469 | 并回预演撞冲突时，把目标分支的最新提交合进这份工作副本（合到副本当前分支）。退出码 1 是预期里的冲突：冲突标记正好留给原成员去解，返回 { merged: false, conflicts: true }；其他退出码（副本里已有没结的合并等）才抛错，由调用方把原因带回去。只在副本里跑，不碰主仓。 |
| `workingTreeChanges(repoPath, paths)` | 函数 | 482 | 主仓库工作区未提交文件； porcelain 的每一行就是一个条目。给了 paths 就只查这些路径。 |
| `filesChangedInBranch(repoPath, targetBranch, branch)` | 函数 | 495 | 这次并回会动到的文件：主线...分支 三点差，正好是分支相对主线改过的路径。 |
| `mergeBlockingChanges(repoPath, targetBranch, branch)` | 函数 | 509 | 会挡住这次并回的未提交改动：只看主线...分支列出的那几个文件在主仓里脏没脏。主仓别处常年有别的活留下的改动（docs/代码结构/ 等），按整个仓库判就一件都合不进去。 |
| `branchExtraCommits(repoPath, mainBranch, branch)` | 函数 | 521 | 分支里有没有主线之外的提交：git rev-list 主线..分支 有输出就算有。命令失败按“有”算（保守不清），调用方据此保留旧副本并提醒。 |
| `diffChanges(repoPath, targetBranch, worktreeBranch)` | 函数 | 532 | 改动对比：文件清单和逐文件增删行数，交主脑看，不改工作区。 |
| `mergeWorktree(options)` | 函数 | 546 | 真合并：只在不脏且预演干净时调用，不替用户提交或暂存。 |
| `undoMerge(options)` | 函数 | 598 | 撤销：24 小时窗口内且目标分支没有新提交，才 reset --keep 回合并前。 |
| `snapshotWorktree(worktreePath)` | 函数 | 636 | 把工作副本当前内容写成一棵 git tree：暂存区、已修改和未跟踪文件都收，忽略文件不收。先记下原索引再 add -A，写完 finally 读回原索引；检查点不偷改成员本来准备提交的暂存状态。 |
| `diffWorktreeTrees(worktreePath, leftTree, rightTree)` | 函数 | 647 | 两棵工作副本快照的差异文件；-z 避免空格和中文路径被截断。 |
| `restoreWorktreeCheckpoint(worktreePath, tree)` | 函数 | 662 | 回到检查点：工作区换成检查点那棵树，之后新建、没被忽略的文件删掉，被忽略的不动；最后把暂存区退回 HEAD，免得检查点里原本没跟踪的文件变成「已暂存」。 |
| `worktreeHasConflicts(worktreePath)` | 函数 | 668 |  |
| `gitTreeExists(worktreePath, tree)` | 函数 | 673 |  |
| `sameGitPath(left, right)` | 函数 | 680 |  |

### `idle-pool.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `IDLE_DIRECTORY` | 常量 | 18 | 插件数据目录下放空闲副本的目录名。 |
| `IDLE_CAP` | 常量 | 20 | 最多留几份空闲副本（所有仓库合计）：超了收最旧的。 |
| `idleName(now)` | 函数 | 25 | 新收进来的空闲副本的目录名：时间打头，同一毫秒收多份时靠序号分开。 |
| `sortIdleNames(names)` | 函数 | 31 | 目录名从旧到新排；不是本模块起的名字（时间打头）不认，原样不碰。 |
| `overCap(names, cap)` | 函数 | 36 | 超了上限要收掉的那几份（最旧的在前）。 |
| `parkWorktree({…})` | 函数 | 47 | 把并回过、撤回期也过了的副本收成空闲：扔掉没提交的东西和被忽略的产物（只留依赖目录），切到分离头指针，挪进空闲目录。原来的 pa/ 分支由调用方挪完后删（已并回，删了不丢东西）。挪之前哪一步失败就抛，调用方照老办法整份删掉。 idleRoot 要已经建好（git 挪目录不建上层）。deps.runGit(args, { cwd })。 |
| `takeIdleWorktree({…})` | 函数 | 62 | 给新任务找一份同仓库的空闲副本挪过去用：从新到旧试，挪成了就在那里从起点提交建这件的分支。找不到同仓库的或都挪不动给 null，调用方照老办法新建。挪过去之后建分支失败就抛（带上已挪到的位置），调用方把那个目录按删副本处理掉再新建。 deps：list(idleRoot) 列目录名、sourceRepoOf(dir) 读它属于哪个源仓库、runGit(args, { cwd })。 |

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
| `UNDO_PAGE_SIZE` | 常量 | 94 | 撤回中心一页的条数：状态只带最新这一页和总数，更早的记录按 offset 分页取，免得记录越攒越多时状态一次推几十万条，也免得旧记录被写死的上限挡住看不到。 |
| `expireDeadlineOf(row, taskMerge)` | 函数 | 174 | 过期判定用的截止：登记写了就照写；没写就按任务合并时间；再没有就按登记时间，都加一天。合并走任务中心那批老登记没写 mergedAt，得靠任务的合并时间才够得着撤销期。 |
| `centerTaskIdOf(taskId)` | 函数 | 189 | 任务中心派活建的工作副本，登记的任务号前面带这一段（和派活插件 center-wiring 的 WORKTREE_PREFIX 一致），拿去和任务中心的任务号比之前先去掉；别的登记原样返回。 |
| `planStaleCopyCleanup(rows, tasks, extraCommitsOf)` | 函数 | 210 | 启动对账挑出要清的旧副本：任务已通过或已作废、还登记着副本、且分支没有主线之外的提交。已并回的交给 expireMergedWorktrees 按撤回窗口处理，这里不碰，免得刚合并就被清掉。 extraCommitsOf(row) 返回分支相对主线有没有新提交；抛错按“有”算，保守不清。 |
| `formatStaleCopyNotice(kept, removedCount)` | 函数 | 254 | 旧副本对账提醒：清掉的数量 + 留着的任务号和分支名。 |
| `markUndoneWithRetry(store, id, undoneAt)` | 函数 | 274 | 落盘后写撤回状态：写失败先重试两次，两次重试仍失败就返回 null，让调用方提醒文件已回退但记录没改过来。不引入新的状态值：成功仍是 undone，失败只是没写成。 |
| `whenStartupReconciled(ctx)` | 函数 | 292 | 等这次装载的后台启动对账跑完；没装载过或已跑完都立即返回，从不抛错。 |
| `default(ctx, resources)` | 函数 | 296 |  |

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
