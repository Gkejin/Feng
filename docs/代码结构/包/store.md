# store

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`packages/store`（包名 `@feng/store`）

SQLite 存档和迁移：群、审批、设置、记忆、派活规则、工作副本、任务中心各表的读写

## 文件

### `audit-chain.cjs`

### `scripts/copy-migrations.mjs`

### `src/approvals.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `APPROVALS_STORE_SERVICE` | 常量 | 7 | 审批卡和计划落盘：基座按 002、016 两个迁移的表存，审批插件经这个服务读写。重启后未决卡全部读回，已决卡只读最近 50 张；更早的已决卡留在库里备查，不读进内存。 |
| `StoredApprovalCard` | 接口 | 13 | 一张卡或一份计划，连同它所在的成员会话；卡和计划的形状由审批插件定，原样存、原样读回。「最近」按最后写入的时刻算：没变的卡不要重写，不然会排到前面去。 |
| `StoredApprovalPlan` | 接口 | 18 |  |
| `ApprovalsSnapshot` | 接口 | 23 |  |
| `ApprovalsLoadOptions` | 接口 | 29 |  |
| `ApprovalsStore` | 接口 | 35 |  |
| `createApprovalsStore(store)` | 函数 | 84 |  |

### `src/backup.ts`

库的整份备份（体检 C6 前半）：VACUUM INTO 直接导出一个独立的库文件，主库坏了还能拿它顶回去。导出的文件是重排过的库：WAL 里的内容并了进去，拿普通连接就能打开。备份、留几份、隔多久备一次都放在这里，接进基座是另外一件事。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BackupSchedule` | 类型 | 12 | 备份档位：每小时、每天、每周。传给出备份的函数决定隔多久才再备一份。 |
| `BACKUP_INTERVALS` | 常量 | 15 | 三档各自的间隔（毫秒）：1 小时、1 天、1 周。 |
| `DEFAULT_BACKUP_SCHEDULE` | 常量 | 22 | 默认档位：每周。没点档位的调用方按这一档走。 |
| `BACKUP_INTERVAL_MS` | 常量 | 31 | 默认档位（每周）的间隔：给老调用方一个不变的出口。 |
| `DEFAULT_BACKUP_KEEP` | 常量 | 34 | 手上留几份：最新的一份坏了还能往前退两次。 |
| `BackupResult` | 类型 | 36 |  |
| `MaybeBackupResult` | 类型 | 41 | 没到点就不备：path 为 null 表示最新的那份还没到档位间隔。 |
| `backupDatabase(db, dir, keep, schedule)` | 函数 | 164 | 备一份：VACUUM INTO 先写 settings-<日期时间>.db.tmp，验活通过才改名成正式备份，再删到只剩 keep 份。落盘前先验活：直接写正式名字的话，导出的库坏了就会顶着「最新备份」的名字留下来，还会按份数把好备份轮转掉。验不过就删掉 .tmp、一份旧备份都不动，把原因回给调用方。出什么错都回 { ok: false, error }，不抛：备份失败不该把正在跑的基座带下去。 |
| `maybeBackup(db, dir, now, keep, schedule)` | 函数 | 215 | 到点才备：dir 里最新一份比所选档位的间隔还新就不做，反复开库只备第一份。判断用文件的修改时间而不是名字里的时间：备份文件被人复制、挪回来时名字不可信，修改时间才是它落盘的时刻。 |

### `src/db.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Store` | 接口 | 9 |  |
| `WalCheckpointResult` | 接口 | 18 | 一次 WAL 检查点的结果：busy 为真时有别的连接正在读写，日志没能全部并回。 |
| `checkpointWal(db)` | 函数 | 32 | 把 WAL 日志并回数据库文件并截短日志（走查 104：数据仓库提交前做一次，库文件本身就是最新的）。别的进程正占着库时 SQLite 回 busy，不抛错：调用方照旧提交，库文件停在上一个完整的时刻。 |
| `OpenStoreOptions` | 接口 | 54 |  |
| `latestMigrationVersion(migrationsDir)` | 函数 | 183 | 迁移目录里最新一份迁移的编号：跑完迁移，库的 user_version 就是它。测试拿它核对，不在各处写死编号。 |
| `openStore(path, migrationsDir, options)` | 函数 | 403 |  |

### `src/dispatch-rules.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createDispatchRulesStore(store)` | 函数 | 17 |  |

### `src/groups.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GROUPS_STORE_SERVICE` | 常量 | 7 | 群与消息落盘：基座按 004、008、012、015 几个迁移的表存群、会话、消息和群服务别的状态，群服务经这个服务读写，重启不丢。 |
| `GroupRecord` | 接口 | 10 | 群：roster 是成员名单原样（编号、显示名、状态等），roles 是群里启用的角色。时间都是毫秒时间戳。 |
| `GroupSessionRecord` | 接口 | 19 |  |
| `GroupMessageRecord` | 接口 | 37 | 时间线上的一条：固定列之外的字段整份放进 extra，读回来原样摊开。 |
| `GroupExtraRecord` | 接口 | 50 | 群服务别的状态（排队等发、草稿、收件箱、用量、压缩记录、预览）：按类别和编号各存一份，形状由群服务定。 |
| `GroupsSnapshot` | 接口 | 56 |  |
| `GroupsStore` | 接口 | 67 | 写入一律按编号覆盖。会话所属的群、消息所属的会话还不在库里时不写，返回 false：没进群的临时会话（派活等老路子）只留在内存里，跟落盘之前一样。 |
| `createGroupsStore(store)` | 函数 | 158 |  |

### `src/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `openStore、OpenStoreOptions、Store` | 转出 | 1 | 从 ./db |
| `createWriteGuard、diskFaultCode、STORE_HALTED_CODE、DiskFault、WriteGuard` | 转出 | 2 | 从 ./write-guard |
| `createSettingsService、SettingsService、SettingsServiceOptions、SettingResult、SetManyResult、StartupReport` | 转出 | 9 | 从 ./settings |
| `createWorktreeStore、WORKTREES_STORE_SERVICE、WorktreeStore、WorktreeMergeUpdate、WorktreeUndoRecord、WorktreeUndoStateUpdate` | 转出 | 17 | 从 ./worktrees |
| `createMemoryStore、MEMORY_STORE_SERVICE、DEFAULT_MEMORY_LIMIT_BYTES、DEFAULT_MEMORY_LIMIT_LINES、MemoryStore、MemoryStoreDependencies、MemoryRedactor、MemorySecretFinder` | 转出 | 25 | 从 ./memory |
| `createSchedulesStore、SCHEDULES_STORE_SERVICE、ScheduleRecord、ScheduleRunRecord、SchedulesStore` | 转出 | 35 | 从 ./schedules |
| `createDispatchRulesStore、DISPATCH_RULES_STORE_SERVICE、DispatchRulesRecord、DispatchRulesStore` | 转出 | 42 | 从 ./dispatch-rules |
| `createTaskCenterStore、TASK_CENTER_STORE_SERVICE、TaskCenterEventRecord、TaskCenterLoaded、TaskCenterProbeStamp、TaskCenterStore` | 转出 | 48 | 从 ./task-center |
| `backupDatabase、maybeBackup、BACKUP_INTERVALS、BACKUP_INTERVAL_MS、DEFAULT_BACKUP_KEEP、DEFAULT_BACKUP_SCHEDULE、BackupResult、BackupSchedule、MaybeBackupResult` | 转出 | 56 | 从 ./backup |
| `listBackups、pickLatestGood、restoreFromBackup、RestoreResult` | 转出 | 67 | 从 ./restore |
| `createGroupsStore、GROUPS_STORE_SERVICE、GroupExtraRecord、GroupRecord、GroupSessionRecord、GroupMessageRecord、GroupsSnapshot、GroupsStore` | 转出 | 68 | 从 ./groups |
| `APPROVALS_STORE_SERVICE、createApprovalsStore、ApprovalsLoadOptions、ApprovalsSnapshot、ApprovalsStore、StoredApprovalCard、StoredApprovalPlan` | 转出 | 78 | 从 ./approvals |
| `checkpointWal、openStore、OpenStoreOptions、Store、WalCheckpointResult` | 转出 | 1 | 从 ./db |
| `createWriteGuard、diskFaultCode、STORE_HALTED_CODE、DiskFault、WriteGuard` | 转出 | 8 | 从 ./write-guard |
| `createSettingsService、SettingsService、SettingsServiceOptions、SettingResult、SetManyResult、StartupReport` | 转出 | 15 | 从 ./settings |
| `createWorktreeStore、WORKTREES_STORE_SERVICE、WorktreeStore、WorktreeMergeUpdate、WorktreeUndoRecord、WorktreeUndoStateUpdate` | 转出 | 23 | 从 ./worktrees |
| `createMemoryStore、MEMORY_STORE_SERVICE、DEFAULT_MEMORY_LIMIT_BYTES、DEFAULT_MEMORY_LIMIT_LINES、MemoryStore、MemoryStoreDependencies、MemoryRedactor、MemorySecretFinder` | 转出 | 31 | 从 ./memory |
| `createSchedulesStore、SCHEDULES_STORE_SERVICE、ScheduleRecord、SchedulesStore` | 转出 | 41 | 从 ./schedules |
| `createDispatchRulesStore、DISPATCH_RULES_STORE_SERVICE、DispatchRulesRecord、DispatchRulesStore` | 转出 | 47 | 从 ./dispatch-rules |
| `createTaskCenterStore、TASK_CENTER_STORE_SERVICE、TaskCenterEventRecord、TaskCenterLoaded、TaskCenterProbeStamp、TaskCenterStore` | 转出 | 53 | 从 ./task-center |
| `backupDatabase、maybeBackup、BACKUP_INTERVALS、BACKUP_INTERVAL_MS、DEFAULT_BACKUP_KEEP、DEFAULT_BACKUP_SCHEDULE、BackupResult、BackupSchedule、MaybeBackupResult` | 转出 | 61 | 从 ./backup |
| `listBackups、pickLatestGood、restoreFromBackup、RestoreResult` | 转出 | 72 | 从 ./restore |
| `createGroupsStore、GROUPS_STORE_SERVICE、GroupExtraRecord、GroupRecord、GroupSessionRecord、GroupMessageRecord、GroupsSnapshot、GroupsStore` | 转出 | 73 | 从 ./groups |
| `APPROVALS_STORE_SERVICE、createApprovalsStore、ApprovalsLoadOptions、ApprovalsSnapshot、ApprovalsStore、StoredApprovalCard、StoredApprovalPlan` | 转出 | 83 | 从 ./approvals |

### `src/memory.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MEMORY_STORE_SERVICE` | 常量 | 13 |  |
| `DEFAULT_MEMORY_LIMIT_BYTES` | 常量 | 14 |  |
| `DEFAULT_MEMORY_LIMIT_LINES` | 常量 | 15 |  |
| `MemoryRedactor` | 类型 | 43 |  |
| `MemorySecretFinder` | 类型 | 44 |  |
| `MemoryStore` | 接口 | 46 |  |
| `MemoryStoreDependencies` | 接口 | 122 |  |
| `createMemoryStore(store, dependencies)` | 函数 | 128 |  |

### `src/restore.ts`

坏库自动恢复：主库打不开时从备份目录倒着找一份验过 quick_check 的备份顶回去。坏库不直接删：连 WAL 一起改名留档，真出事还能人工翻回来。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `RestoreResult` | 接口 | 14 | 恢复结果：哪份备份顶了上来、什么时候恢复的。 |
| `listBackups(dir)` | 函数 | 20 | 备份目录里所有正式备份的完整路径，按名字（UTC 时间戳）倒序：最新在前。 |
| `pickLatestGood(dir)` | 函数 | 49 | 从最新一份往回找，第一份通过 quick_check 的就是能用的；一份都没有回 null。 |
| `restoreFromBackup(dbPath, backupPath)` | 函数 | 67 | 拿好备份顶回坏库：坏的 db 和 -wal 连同同一时间戳改名留档，-shm 直接删，再把备份复制成 db。先确认备份存在再动坏库；留档和替换之间不做事务，任何一步失败都把错抛给调用方。 |

### `src/schedules.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createSchedulesStore(store)` | 函数 | 109 |  |

### `src/settings.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SettingResult` | 接口 | 12 |  |
| `SetManyResult` | 接口 | 18 |  |
| `SkippedSetting` | 接口 | 23 |  |
| `RestoreResult` | 接口 | 29 |  |
| `StartupReport` | 接口 | 34 |  |
| `SettingsService` | 接口 | 39 |  |
| `SettingsServiceOptions` | 接口 | 54 |  |
| `createSettingsService(store, options)` | 函数 | 73 |  |

### `src/task-center.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TaskCenterSaveTask` | 接口 | 19 | 存档按编号整份写回的任务：至少要编号和更新时间，别的字段原样存。 |
| `TASK_CENTER_META_CONFLICT` | 常量 | 26 | meta 那一行在冲突列表里的记法（meta 是单行，没有任务编号）。 |
| `TaskCenterSaveExpected` | 接口 | 29 | 一批按旧行版本做条件写（CAS）的期望值：填了哪件就只比对哪件，没填的整行覆盖（老调用方行为）。 |
| `TaskCenterSaveResult` | 类型 | 40 | 存一批的结果：都写进去了回 ok；有旧 rev 对不上的回冲突，整个事务回滚、一件都没写。 meta 那一行冲突时，conflicts 里放 {@link TASK_CENTER_META_CONFLICT}。 |
| `TaskCenterProbeStamp` | 接口 | 48 | 库的轻量戳：meta 那一行的 rev（没存过算 0）、任务行数、各任务行 rev 之和。一条 SQL 取齐，不读 data 大字段；三样全一样就认为库自上次读过之后没人动过。 |
| `TaskCenterLoadedWithRevs` | 接口 | 55 | load 出来的东西，另带每行读出来时的 rev，save 用它做条件写。 |
| `TaskCenterAppliedStore` | 接口 | 63 | 存档 + 已应用台账：同一个请求只应用一次，重放时先问 isApplied。 |
| `createTaskCenterStore(store)` | 函数 | 121 |  |

### `src/worktrees.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `WorktreeRecordWithNote` | 类型 | 13 | M18：列表记录附带工作副本备注。 |
| `WorktreeUndoRecord` | 类型 | 16 | 落盘的是完整快照；给界面的 WorktreeUndoItem 只带预览和影响说明。 |
| `WorktreeUndoStateUpdate` | 接口 | 26 |  |
| `WorktreeUndoPage` | 接口 | 33 | 撤回记录分页：limit 不给就整表读，offset 跳过最新的若干条去取更早的。 |
| `WorktreeUndoCount` | 接口 | 49 | 撤回记录计数的口径：和分页一样能排除恢复点这类借同一张表存的条目。 |
| `WorktreeMergeUpdate` | 接口 | 55 |  |
| `WorktreeStore` | 接口 | 63 |  |
| `createWorktreeStore(store)` | 函数 | 216 |  |

### `src/write-guard.ts`

数据盘读写出错就停写：移动硬盘中途拔掉、盘满、变成只读时，SQLite 每条写都会再报一次错，接着往里写只会把库写坏。这里在库连接外包一层：头一次碰到「盘出了问题」的错就记下、通知一次，之后所有写（run、exec）直接拒掉不碰盘；读照常试，内存里已有的内容不受影响。停写后不自己恢复：等壳确认盘回来了，整个基座重拉，换一条新连接。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DiskFault` | 接口 | 30 |  |
| `diskFaultCode(error)` | 函数 | 45 | 是盘出了问题就给出错误码名，不是（语法错、约束冲突、忙）给 null。 |
| `STORE_HALTED_CODE` | 常量 | 55 |  |
| `WriteGuard` | 接口 | 57 |  |
| `WriteGuardOptions` | 接口 | 64 |  |
| `createWriteGuard(options)` | 函数 | 75 |  |
