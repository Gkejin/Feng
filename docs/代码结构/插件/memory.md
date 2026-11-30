# memory

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/memory`（包名 `@feng/memory`）

记忆后端：记忆块读写、撤销、容量、首句拼装、引用回链、同步、体检与会话复盘。

为什么这么做、怎么用：[README](../../../plugins/memory/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 记忆管理、同步、体检与会话复查后端 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `citations`、`compose` |
| 要用的服务 | `memory:store`、`memory:rules`、`settings:service` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default()` | 函数 | M11 记忆面板只给后端状态留接口，界面阶段再做面板。 |

### `ignored-conclusions.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `IGNORED_CONCLUSIONS_FILE` | 常量 |  |
| `parseIgnoredConclusions(text)` | 函数 | 坏文件按空清单处理：忽略记录只是偏好，不能让复查因它崩掉。 |
| `readIgnoredConclusions(fs, dataDir)` | 函数 |  |
| `ignoreConclusions(fs, dataDir, ids)` | 函数 |  |
| `filterIgnoredSuggestions(suggestions, ignoredIds)` | 函数 |  |

### `local-sync.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `detectClients(ctx, settingsValues)` | 函数 |  |
| `disabledSync(directory)` | 函数 |  |
| `buildSyncContent(blocks)` | 函数 | 本机同步文件和远程仓库共用同一份正文，避免两边格式走散。 |
| `syncMemory(ctx, memoryStore, settingsValues)` | 函数 |  |

### `remote-sync.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `REMOTE_FILE_NAME` | 常量 | 远程工作副本里只放这一个文件；文件名与本机同步文件一致，便于用户自己看。 |
| `REMOTE_WORKDIR_NAME` | 常量 | 工作副本放在插件私有数据目录下，不碰用户的同步目录和真实仓库。 |
| `parseRemoteUrl(raw)` | 函数 | 地址校验：只收明确的 Git 地址写法，带用户名、口令或令牌的一律拒绝。返回 code 供体检和界面区分「没填」「带凭据」「写法不认识」。 |
| `hintForGitFailure(text)` | 函数 | 按 git 的报错分诊，界面直接用这句话告诉用户改哪里。 |
| `remoteProblem(message, hint, at)` | 函数 | 插件没拿到受控执行或数据目录时也回同一形状，界面不用分两套。 |
| `syncMemoryToRemote(deps, options)` | 函数 | 跑一次远程同步。所有预期失败都收进 steps 里回包，不抛异常；调用方负责串行调用，避免同一工作副本上并发抢 .git/index.lock。 |

### `rules-health.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `checkRuleDocuments(documents, exists, options)` | 函数 | options.rootEntries：规则文件所在目录第一层的文件和文件夹名，反引号里的相对路径第一段要对得上才查。 |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default(ctx, resources)` | 函数 |  |

### `session-review.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `msUntilHour(hour, now)` | 函数 | 离下一次到这个钟点（整点）还有多久；今天这个钟点已经过了就排到明天。 |
| `reviewOptionsFrom(settingsValues)` | 函数 | 复查的参数：回看几天、几个会话说过算反复；设置里没写或写坏了按默认 7 天、3 个会话。 |
| `REVIEW_FILE_LIMIT` | 常量 | 一次复查最多读几份会话。 |
| `pickRecentSessionFiles(entries, now, lookbackDays, limit)` | 函数 | 挑这次要读的会话文件：只要回看范围里改动过的，最新的排前面，最多 limit 份。 entries：[{ name, modifiedAt }]，modifiedAt 是文件最后改动的时刻（毫秒）。 |
| `reviewSessions(sessions, now, options)` | 函数 |  |

### `state.mjs`

M11 记忆三层纯逻辑：成员设置、记忆块键、首句拼装与容量阈值。这里不读盘、不执行命令；调用方把规则文本和设置值作为纯数据传进来。

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `shareAcrossGroups(settings)` | 函数 |  |
| `loadRules(settings)` | 函数 |  |
| `memoryStorageGroupId(scope, groupId, settings)` | 函数 | group 记忆按群存；member 记忆按设置决定是「成员编号」还是「成员编号+群编号」。 |
| `CITATION_NOTE` | 常量 | M19 引用说明原文：首条消息末尾固定追加，前端只渲染、不改字。 |
| `composeFirstMessage(input)` | 函数 |  |
| `createCitationService(memoryStore)` | 函数 | M19 引用回链服务：只读记忆块，不删不改。块没了、行号超了、版本变了都不抛错，回包里带能回到的最近版本。 |
| `checkCapacity(text, limitBytes, limitLines)` | 函数 | 写前容量检查：超任一上限直接拒，报错里带超了多少。 |
