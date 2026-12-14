# member-registry

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-registry`（包名 `@feng/member-registry`）

成员编号、显示名、启动参数和成员适配器能力的单一登记处。它只产出启动配置与名单，不起会话、不执行成员命令、不读登录文件；真正拉起成员的是 `acp-driver` 等调用方。装载时经 `resources.exec.run` 查一次本机 `claude` 路径（`where claude`，超时按未注入处理），不让查不到导致装载失败。

## 功能

出处：[docs/功能/member-registry.json](../../功能/member-registry.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 成员管理：查看各成员安装与在岗状态、增删辅助蜂群成员、调节并发上限与定时休息、配置风的外部 MCP 工具 | 设置页「成员」一节 | `s34-member-registry.spec.ts`、`s34a6-shots.spec.ts`、`s34b2-duty.spec.ts`、`s34f2-flash.spec.ts`、`settings-members.spec.ts` | M-设置并发2 |
| Claude Code、Codex 与 Antigravity 真实命令行成员接入及官方登录入口 | 设置页「成员」一节（打开官方登录与在岗开关）、插件中心「成员」分类 | 无 | M-派活给Antigravity |

## 要点

- | 功能           | 现状与为什么                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
- | 默认成员       | 登记 `claude`、`codex`、`antigravity`、`antigravity-claude`、`fake`、`fake-member`。Antigravity 拉起官方的 `agy acp`，用户在 Antigravity 里自己登录；谷歌模型和 Claude 模型是它的两个额度池，各登记一个成员、各占一个并发名额，Claude 那池靠 `configDefaults` 开会话时切到 Sonnet 5.5 中档，本次点名的模型盖过默认。Claude 用 `member-claude/launch.mjs` 的 ACP 适配启动参数，并带 `sessionMeta`、登录状态与额度解析；Codex 用 `member-codex/launch.mjs` 的参数构造函数；两个 fake 指向 `tools/fake-agent/index.mjs`，标成只给测试用（`testOnly`），供测试与端到端用例使用 |
- | 查询与解析     | `createRegistry()` 提供 `register`、`get`、`has`、`list`、`onChange`、`resolveLaunch`、`resolveLaunchWithOverrides`；`list()` 只返回编号和显示名，启动参数不外泄给名单订阅者                                                                                                                                                                                                                                                                                                                                                                                               |
- | 单次覆盖       | `model`、`effort` 只在本次启动生效，不改写注册表默认值。Claude 走 ACP `configOverrides`，Codex 走 `-m`；不支持或忽略的键会明说原因，不静默改命令                                                                                                                                                                                                                                                                                                                                                                                                                           |
- | 服务与消息     | `provides: ["registry"]` 供同进程插件取启动配置；`member-registry/command` 收 `list`、`register`，别的插件（如 Marvis）可经消息登记；`member-registry/state` 在装载、有人要名单、名单变化时各报一次                                                                                                                                                                                                                                                                                                                                                                        |
- | 正式名单       | 报出去的名单（建群时能勾的成员）只在端到端换假成员（`FENG_E2E_FAKE_MEMBERS=1`）时带上假成员，正式用的人看不到「假成员（M5）」；风由派活插件装好时登记，所以一开机就勾得到                                                                                                                                                                                                                                                                                                                                                                                                  |
- | 变化通知与卸载 | 经消息登记或直接调服务登记都触发 `onChange`；卸载时退订监听、摘掉命令订阅、释放 `registry` 服务                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
- | 装载顺序       | 清单声明提供 `registry`，装载器把依赖它的插件排在其后，避免目录顺序排在前面的 `acp-driver`、`dispatch` 因缺服务被跳过                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
- | 成员增删       | 本插件没有界面：设置页成员组「+ 加一个执行成员」从体检认出的成员里挑，写进 `派活配置.json`，重启后还在；删一个成员时它有会话在跑，先确认、先停会话再移除，历史保留。名单存在派活配置里，注册表只管登记启动配置                                                                                                                                                                                                                                                                                                                                                             |

## 计划开发

- 登录状态与额度的真实命令冒烟没有并进装载流程，只能经受控执行器在单独环境验证，且要先经用户同意。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 成员管理 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `registry` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `member-registry/state`（`server/index.mjs:70`）
- `member-registry/command-result`（`server/index.mjs:77`）

订阅的事件（`ctx.on`）：

- `member-registry/command`（`server/index.mjs:100`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | M6 注册表不做界面：客户端入口留空，后续成员管理面板从这里挂。 |

### `registry.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `configureClaudeExecutable(value)` | 函数 | 18 | 插件入口把查到的本机 claude 路径注入进来；空值按未注入处理。 |
| `configureClaudeFromWhere(stdout)` | 函数 | 23 | `where claude` 的原样输出交进来，挑能直接起的那个（先 .exe 再 .cmd）。 |
| `fakeMemberLaunch()` | 函数 | 27 |  |
| `BUILTIN_MEMBER_IDS` | 常量 | 35 | 内置成员：默认登记表或各自成员插件登记的那几位。外部经消息登记、撤销都不许动它们；只有拿着 register 交回的那份撤销函数、或成员插件经 withdraw/reinstate 才能撤下或放回。 |
| `isBuiltinMemberId(id)` | 函数 | 46 |  |
| `createRegistry()` | 函数 | 66 |  |
| `defaultRegistry()` | 函数 | 288 | 默认注册表：两个真成员（只登记，不启动）+ M5 假成员（标成只给测试用）。 |
| `sharedRegistry` | 常量 | 349 | 进程内共享实例：acp-driver 与 render-run 进程内取同一份注册表。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `validateRegistration(memberId, definition)` | 函数 | 10 | 校验经消息登记的自定义成员：编号、command、args 类型不对或想盖内置成员，都退回并写清原因。 |
| `validateUnregistration(memberId)` | 函数 | 34 | 校验经消息撤销的成员：编号得是非空字符串，内置成员一律不许外部撤。 |
| `visibleMembers(registry, env)` | 函数 | 58 | 报出去的名单：只给测试用的假成员只在端到端换假成员时才报，正式用的人建群时看不到。 |
| `default(ctx, resources)` | 函数 | 65 |  |
