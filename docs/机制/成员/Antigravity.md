---
标题: Antigravity 的两个额度池
分类: 成员
关键词: [Antigravity, antigravity-claude, agy, ACP, 额度池, 并发名额, 体检, 派活配置, member-antigravity]
代码位置:
  - plugins/member-registry/registry.mjs
  - plugins/member-registry/README.md
  - plugins/acp-driver/driver.mjs
  - plugins/acp-driver/server/index.mjs
  - plugins/member-antigravity/server/index.mjs
  - plugins/member-antigravity/history.mjs
  - plugins/health/check.mjs
  - plugins/dispatch/server/index.mjs
  - plugins/dispatch/quota-account.mjs
  - plugins/dispatch-rules/server/index.mjs
  - apps/shell/main.ts
  - apps/shell/src/dispatch-config.ts
  - packages/contracts/src/dispatch-quota.ts
  - packages/contracts/src/error-guidance.ts
测试:
  - tests/unit/member-registry.test.ts
  - tests/unit/member-registry-antigravity-model.test.ts
  - tests/unit/dispatch-member-quota.test.ts
  - tests/unit/dispatch-rules-server.test.ts
  - tests/unit/member-icons.test.ts
  - tests/e2e/s34-member-registry.spec.ts
  - packages/contracts/src/dispatch-quota.test.ts
  - packages/contracts/src/error-guidance.test.ts
最后核对: 2026-12-10 4089110
---

# Antigravity 的两个额度池

> 这份文档讲代码现在怎么跑，不写计划和设想。改了这份文档提到的代码，就顺手改这里并把「最后核对」换成新提交号。
> 每个事实都带 `文件:行`；行号对不上时以代码为准，改文档。

## 一句话

Antigravity 命令行（`agy acp`）同一个可执行文件里跑着两套模型额度——谷歌模型池和 Claude 模型池。为了让两池能分别排队、分别挡并发、分别记在岗与休息，成员注册表把同一份启动命令登记成两个成员编号：`antigravity`（谷歌池）和 `antigravity-claude`（Claude 池），各占一个并发名额（`plugins/member-registry/registry.mjs:212`）。两池的登录、版本、额度都只能在 Antigravity 自己的窗口里看，风这边只有一个把这几项标成「查不了」的体检行，和一个群会话删掉后替它清会话记录的小插件。

## 什么时候触发

- 派活点名 `antigravity` 或 `antigravity-claude`：任务中心、群会话点名这池时，走 `startAndPrompt`（`plugins/dispatch/server/index.mjs:2660`）→ `emitAcp('start')`（`:1905`）发 `acp/command`；两池各自按自己的编号排队、占名额。
- 体检跑成员检查：`checkMember`（`plugins/health/check.mjs:606`）按成员编号查装没装；`antigravity` 走 `:613` 开始的特例文案，`antigravity-claude` 不在 `HEALTH_TARGETS` 里（`:47` 只有 `antigravity`），体检把它跳过（没收录的成员跳过，`plugins/health/check.mjs:653-656`）。
- 群会话彻底删掉：groups 插件发 `groups/session-deleted`（`plugins/groups/server/index.mjs:604`），member-antigravity 订阅（`plugins/member-antigravity/server/index.mjs:68`），按 `MEMBER_IDS = ['antigravity', 'antigravity-claude']`（`:17`）认两池，删对应会话目录在 Antigravity 里的对话记录。
- 不从这里进来的路：两池不走 member-claude / member-codex 的启动适配（那是独立成员），也不进设置页的成员列表（`apps/ui/src/components/settings/member-registry.ts:40` 只列 `antigravity` 一个）；`antigravity-claude` 只能被派活点名用到。

## 怎么走

1. 登记：`defaultRegistry` 里 `registry.register('antigravity', …)`（`plugins/member-registry/registry.mjs:217`）和 `registry.register('antigravity-claude', …)`（`:225`）；两条都是 `command: 'agy'`、`args: ['acp']`（`:219-220`、`:227-228`），各自带一份 `configDefaults`：谷歌池 `model: 'gemini-4-neon'`、`thought_level: 'high'`（`:223`），Claude 池 `model: 'claude-sonnet-5-5'`、`thought_level: 'medium'`（`:231`）；`:212-216` 的注释写明「谷歌模型和 Claude 模型是 Antigravity 里两个额度池，各登记成一个成员、各占一个并发名额」，以及两池都不吃 agy 自己的默认模型。以前谷歌池没有 `configDefaults`，开会话跟着 agy 设置里的默认模型走；默认模型是 Claude 时派给「谷歌池」的活实际烧 Claude 池，用完还把谷歌池一起挡了，所以现在也按 ACP 会话配置明确切到谷歌模型。
2. 启动参数解析：`resolveLaunchWithOverrides`（`plugins/member-registry/registry.mjs:86-113`）把成员自带的 `configDefaults` 拼进 `configOverrides`（`:91-98`），本次点名的 `model`、`thought_level` 盖过默认（`:109`）；两池都走 `overrideVia: 'acp'`（`:218`、`:224`），即覆盖项通过 ACP 会话配置下发，不改启动命令。
3. 派活起会话：`startAndPrompt`（`plugins/dispatch/server/index.mjs:2660`）→ `emitAcp('start')`（`:1905-1916`）发 `acp/command` 事件；acp-driver 把命令挂在 `acp/command` 上（`plugins/acp-driver/driver.mjs:2075`，入口 `plugins/acp-driver/server/index.mjs:93`）→ `ensureSession` / `start`（`plugins/acp-driver/driver.mjs:1600-1640`）。
4. 起进程：`start` 里从注册表取解析结果，合并 `configOverrides`（`plugins/acp-driver/driver.mjs:1692-1701`），`resources.job.spawn('agy', ['acp'], …)`（`:1727`）；会话对象记下 `configOverrides`（`:1762`）。没显式给工作目录的会话站在 `<数据文件夹>/会话/<会话编号>`（`plugins/acp-driver/driver.mjs:81`、`:101`，常量 `:88`；acp-driver 入口把默认工作目录设为数据文件夹 `plugins/acp-driver/server/index.mjs:41-42`）。
5. 两池各挡各的：并发、休息、在岗、额度全按成员编号分开记——`limitOf`（`plugins/dispatch/server/index.mjs:2267`）、`restingUntil`（`:2236`）、`dutyOf`（`:2230`）、`applyHealthReport` 按行 `id` 挡额度（`:1763-1785`）。
6. 名额与额度来源：外壳读 `派活配置.json`（`apps/shell/main.ts:539` 默认路径，`:543` 换路径）→ 读过的按文件 mtime 留缓存（`:553-565`）→ 同一指纹 10 秒内只推一次（`QUOTA_REPUSH_MS = 10_000`，`apps/shell/main.ts:572`）→ `sendM7PluginCommand('dispatch', …, { op: 'memberQuota', quota })`（`:587`）；派活插件收下后 `state.memberQuota = parseDispatchQuota(record['quota'])`（`plugins/dispatch/server/index.mjs:3639`，契约解析 `packages/contracts/src/dispatch-quota.ts:202`）。
7. 会话记录清理（member-antigravity 插件的唯一功能）：groups 删会话（`plugins/groups/server/index.mjs:604`）→ `forgetSession` 先认两池、算出会话目录（`plugins/member-antigravity/server/index.mjs:47-57`，目录规则 `sessionDirOf` `:22-27`）→ `removeAntigravitySessionRecords`（`plugins/member-antigravity/history.mjs:68`）读 `<家目录>/.gemini/antigravity-cli/history.jsonl`（`:84`），用 `antigravityConversationIds` 筛出 `workspace` 正好等于会话目录的对话编号（`:46-62`，`samePath` `:32-37`）→ 只删 `conversations/<编号>.db`、`-wal`、`-shm` 和 `brain/<编号>`（`:90-96`），每条路径再兜一层 `isInsideDir` 检查（`:97-103`）。

## 数据

| 读写什么 | 在哪 | 谁写 | 谁读 |
| --- | --- | --- | --- |
| 成员登记（label / command / args / overrideKeys / configDefaults） | 内存 Map `members` | `defaultRegistry()`（`plugins/member-registry/registry.mjs:210` 起，两池 `:214`、`:221`） | acp-driver 取启动参数（`plugins/acp-driver/driver.mjs:1692-1701`）、派活取单次覆盖（`plugins/dispatch/server/index.mjs:1881-1899`） |
| 派活配置.json（每个成员的 limit / rest / duty / windows） | `<数据目录>/设置/派活配置.json`（`apps/shell/main.ts:539`） | 成员设置页写文件 | 外壳读（`apps/shell/main.ts:553-565`）→ 派活插件（`plugins/dispatch/server/index.mjs:3639`） |
| 两档额度重置时刻 five_hour / weekly | `派活配置.json` 的 `members[].windows`（`packages/contracts/src/dispatch-quota.ts:33-43`） | 只有 claude（`plugins/member-claude/agent/stream-json.mjs:271-277`）和 codex（`plugins/member-codex/launch.mjs:121-130`）会写；Antigravity 两池没有写入方 | 设置界面、派活（读 `state.memberQuota`） |
| Antigravity 会话记录 | `<家目录>/.gemini/antigravity-cli/{history.jsonl, conversations/<编号>.db, brain/<编号>}`（`plugins/member-antigravity/history.mjs:5-9`、`:17`） | agy 命令行自己写 | member-antigravity 删会话时只读 `history.jsonl`、再删对应文件（`plugins/member-antigravity/history.mjs:84-96`） |
| 账号摘要（12 位） | 内存，记进 `members[id].windows.*.account`（`plugins/dispatch/quota-account.mjs:2-4`） | quota-account 从 `app_storage.json` 的 `agy.onboarding.lastLoginUsername` 算（`plugins/dispatch/quota-account.mjs:35-39`） | 派活与设置界面按账号隔离额度重置时刻 |

## 数值

| 项 | 值 | 定在哪 | 为什么 |
| --- | --- | --- | --- |
| 每池并发名额 | 默认 2；配置范围 1–8 | `limitOf` 没配置时给 2（`plugins/dispatch/server/index.mjs:2267-2272`，兜底常量 `plugins/dispatch/concurrency.mjs:24`）；派活规则里 antigravity 默认 `maxConcurrent: 2`（`plugins/dispatch-rules/server/index.mjs:152`）；范围 1–8 写在配置说明（`apps/shell/src/dispatch-config.ts:41`） | 两池各自计数互不挤占，各占一个并发名额（`plugins/member-registry/registry.mjs:212`）；改大会增加同时会话 |
| 版本命令超时 | 10 秒 | `VERSION_TIMEOUT_MS = 10000`（`plugins/health/check.mjs:18`） | 只对会跑版本命令的成员生效；antigravity 直接不跑 |
| 派活配置推送去重 | 同一指纹 10 秒内只推一次 | `QUOTA_REPUSH_MS = 10_000`（`apps/shell/main.ts:572`，判断 `:581`） | 避免外壳和派活插件你来我往刷屏 |
| 谷歌池默认会话配置 | model `gemini-4-neon`、thought_level `high`（在 agy 模型表里拼成 `gemini-4-neon-high`） | `plugins/member-registry/registry.mjs:223` | 开会话明确切到 Gemini 4 Neon 高档：Google 的 Antigravity 公告把 Neon 放在 Carbon（最深的长程活）与 Hydrogen（快的日常活）之间，有它的套餐里新对话默认就用它；不选 agy 默认模型是为了不误烧 Claude 池。本次点名模型盖过默认（`:93-98`、`:109`） |
| Claude 池默认会话配置 | model `claude-sonnet-5-5`、thought_level `medium`（在 agy 模型表里拼成 `claude-sonnet-5-5-medium`） | `plugins/member-registry/registry.mjs:231` | 开会话默认中档；本次点名模型盖过默认（`:93-98`、`:109`） |
| 账号摘要长度 | SHA-256 前 12 位 | `DIGEST_LENGTH = 12`（`plugins/dispatch/quota-account.mjs:19-20`） | 够区分账号又不把原值漏出去 |
| history.jsonl 的 workspace 匹配 | 归一化后完全相同才算 | `samePath`（`plugins/member-antigravity/history.mjs:32-37`） | 用户自己项目的目录不误删 |

## 出岔子怎么办

| 情况 | 怎么处理 | 用户看到什么 | 文件:行 |
| --- | --- | --- | --- |
| 正常 | agy acp 正常拉起 ACP 会话；体检只按 PATH 找到 agy 判命令行装没装 | 体检行「Antigravity 命令行（agy）装了；登录和额度在 Antigravity 桌面版窗口里看」 | `plugins/health/check.mjs:59`、`:741-750` |
| 没装 | 体检 installed 记「有问题」，行文案「这台电脑上还没装 Antigravity 命令行（agy），装好命令行就能一起干活；桌面版另算」；派活点名它时 spawn 失败抛错 | 成员页看怎么装（installFix 指向官方安装页）；任务中心那件记失败 | `plugins/health/check.mjs:741-750`；`plugins/acp-driver/driver.mjs:1727-1739` |
| 额度拿不到 | 体检额度行恒报「查不了」（`target.quotaDetail`），且不参与定行状态（counted 只剩 installed/version/login） | 设置里额度行显示「查不了：额度在 Antigravity 自己的窗口里看」 | `plugins/health/check.mjs:47-57`、`:610-611` |
| 会话中途进程退出 | 会话标记为失效，再命中就报「成员进程已退出，会话已失效」并打 `sessionUnavailable` | 派活把卡放回队列重排 | `plugins/acp-driver/driver.mjs:1611-1616`、`:1159` |
| 点名池并发满 / 休息 / 不在岗 | 排进 `deferredDispatches`，每拍重试；分别发 concurrency / rest / duty 通知 | 任务中心显示排队原因 | `plugins/dispatch/server/index.mjs:2277-2321` |
| 删会话记录失败 | catch 住，记一条 warn，不打断会话 | 日志一条「Antigravity 记录清理没做成」 | `plugins/member-antigravity/server/index.mjs:58-63` |
| 记录路径越界 | `isInsideDir` 拦下，记 warn、进 skipped，文件不动 | 日志，文件保持原样 | `plugins/member-antigravity/history.mjs:97-103` |

## 边界

- 只按 PATH 找 `agy` 判命令行装没装，桌面版不在体检范围；不跑版本、登录、额度命令（`plugins/health/check.mjs:49-60`）——官方没给命令行查法，不编。
- 不碰 agy 的登录与设置：启动只传 `agy acp` 加会话配置，两池的默认模型都只经 ACP 会话覆盖下发（`plugins/member-registry/registry.mjs:219-220`、`:223`、`:231`）；账号摘要只读 `app_storage.json` 的一个字段（`plugins/dispatch/quota-account.mjs:35-39`）。
- 两池不共享并发名额：各自一个编号、各自一个 limit（`plugins/member-registry/registry.mjs:212`；`plugins/dispatch/server/index.mjs:2267-2272`）。
- 只删 `workspace` 正好等于本次会话文件夹的记录，用户自己平时开项目留下的对话一概不碰（`plugins/member-antigravity/history.mjs:46-62`、`:90-96`）。
- 两个池共用一个命令行（`agy`）；`antigravity-claude` 不参与体检、不在设置成员列表、派活规则也不点名它（`plugins/health/check.mjs:49`；`apps/ui/src/components/settings/member-registry.ts:60`；`plugins/dispatch-rules/server/index.mjs:147` 只列 antigravity）；它只能被派活点名用到，头像按前缀认成 Antigravity（`apps/ui/src/host/kit/member-icons.ts:12-13`）。

## 怎么验

- 单测：`npx vitest run --config config/vitest.config.ts tests/unit/member-registry.test.ts tests/unit/dispatch-member-quota.test.ts tests/unit/dispatch-rules-server.test.ts tests/unit/member-icons.test.ts --coverage=false`
- 契约：`npx vitest run --config config/vitest.config.ts packages/contracts/src/dispatch-quota.test.ts packages/contracts/src/error-guidance.test.ts --coverage=false`
- 端到端：`npx playwright test --config config/playwright.config.ts tests/e2e/s34-member-registry.spec.ts`
- 手查：设置页成员区看 Antigravity 行是「Antigravity 命令行（agy）装了；登录和额度在 Antigravity 桌面版窗口里看」；群里分别点名 `antigravity` 和 `antigravity-claude` 各起一次会话，确认两条会话独立排队、互不挤占名额；把 `<数据文件夹>/会话/<编号>` 删掉，确认 `<家目录>/.gemini/antigravity-cli` 里该会话的 `conversations/<编号>.db` 和 `brain/<编号>` 被删、用户自己项目的记录还在。

## 已知问题和改进候选

- 额度拿不到：Antigravity 没有命令行额度查询办法，体检恒报「查不了」（`plugins/health/check.mjs:49`、`:55`）；`error-guidance.ts` 里有能认 Antigravity「Resets in XhYmZs」的 `parseQuotaReset`（`packages/contracts/src/error-guidance.ts:334`、`:338`、`:388`），但全仓没有任何调用方，两池的 five_hour / weekly 重置时刻只有 claude（`plugins/member-claude/agent/stream-json.mjs:271-277`）和 codex（`plugins/member-codex/launch.mjs:121-130`）会写。改进候选：把 `parseQuotaReset` 接进 antigravity 的报错路径，给两池各自写 windows —— 会动 `plugins/member-antigravity` 和外壳写 `派活配置.json` 的逻辑。
- `antigravity-claude` 登记了但没有体检行、不在设置成员列表（`plugins/health/check.mjs:47`；`apps/ui/src/components/settings/member-registry.ts:40`），用户只能靠派活点名认识这池。改进候选：体检与设置页补上第二池 —— 会动 `check.mjs` 的 `HEALTH_TARGETS` 和 UI 的 `REGISTRY_MEMBERS`。
- 账号摘要只认 `antigravity` 一池（`plugins/dispatch/quota-account.mjs:35-39` 没有 `antigravity-claude` 项），第二池换账号后额度重置时刻无法按账号隔离。
- 会话清理只认 `history.jsonl` 里写了 `conversationId` 的行，没写编号的对话记不到（`plugins/member-antigravity/history.mjs:46-62`；插件 README 的「计划开发」同述，`plugins/member-registry/README.md` 见 `:9` 附近）。

## 相关

- 上下游机制：派活依赖注册表出的启动参数与单次覆盖（`plugins/member-registry/registry.mjs:76-120`）；体检行的额度状态是派活「额度挡活」的输入（`plugins/dispatch/server/index.mjs:1763-1785`）；群会话删除是 member-antigravity 的触发源（`plugins/groups/server/index.mjs:604`）。
- 代码地图：[插件 member-antigravity](../../代码结构/插件/member-antigravity.md)、[插件 member-registry](../../代码结构/插件/member-registry.md)
- 插件说明书：`plugins/member-antigravity/README.md`、`plugins/member-registry/README.md`
- 契约与设置项：`派活配置.json`（说明在 `apps/shell/src/dispatch-config.ts:41`）、`DispatchQuota`（`packages/contracts/src/dispatch-quota.ts:16-43`）、`groups/session-deleted`（`packages/contracts/src/groups.ts:15`）