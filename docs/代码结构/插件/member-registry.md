# member-registry

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-registry`（包名 `@feng/member-registry`）

成员注册表：登记有哪些成员、各自怎么启动，派活和设置页都从这里认成员

为什么这么做、怎么用：[README](../../../plugins/member-registry/README.md)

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
