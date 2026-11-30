# member-registry

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/member-registry`（包名 `@feng/member-registry`）

成员注册表：登记有哪些成员、各自怎么启动，派活和设置页都从这里认成员

为什么这么做、怎么用：[README](../../../plugins/member-registry/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 成员注册表 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `registry` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `mount()` | 函数 | M6 注册表不做界面：客户端入口留空，后续成员管理面板从这里挂。 |

### `registry.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `configureClaudeExecutable(value)` | 函数 | 插件入口把查到的本机 claude 路径注入进来；空值按未注入处理。 |
| `configureClaudeFromWhere(stdout)` | 函数 | `where claude` 的原样输出交进来，挑能直接起的那个（先 .exe 再 .cmd）。 |
| `fakeMemberLaunch()` | 函数 |  |
| `createRegistry()` | 函数 |  |
| `defaultRegistry()` | 函数 | 默认注册表：两个真成员（只登记，不启动）+ M5 假成员（标成只给测试用）。 |
| `sharedRegistry` | 常量 | 进程内共享实例：acp-driver 与 render-run 进程内取同一份注册表。 |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `visibleMembers(registry, env)` | 函数 | 报出去的名单：只给测试用的假成员只在端到端换假成员时才报，正式用的人建群时看不到。 |
| `default(ctx, resources)` | 函数 |  |
