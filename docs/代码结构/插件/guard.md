# guard

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/guard`（包名 `@feng/guard`）

给成员干的活装一道闸门：成员一碰到删除、强杀进程、`git push`、改全局配置、碰敏感文件、联网外发这类动作，当场拦下、写清楚为什么，并强制送进审批，不能悄悄执行。

为什么这么做、怎么用：[README](../../../plugins/guard/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 危险动作拦截 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | `settings:service` |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `audit/entry`（`server/index.mjs:53`）
- `guard/hit`（`server/index.mjs:130`）
- `approvals/command`（`server/index.mjs:136`）

订阅的事件（`ctx.on`）：

- `member/update`（`server/index.mjs:116`）
- `guard/command`（`server/index.mjs:144`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | M7 闸门后端阶段不做界面，客户端入口留空。 |

### `rules.mjs`

M7 统一危险动作闸门规则表：白名单 + 删除硬清单（一律改走回收站）+ 文件 denylist + 外发闸门。纯函数，不执行任何命令、不读用户目录；e2e 用 M5 假成员的事件串驱动。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GUARD_CATEGORIES` | 常量 | 6 | M7 统一危险动作闸门规则表：白名单 + 删除硬清单（一律改走回收站）+ 文件 denylist + 外发闸门。纯函数，不执行任何命令、不读用户目录；e2e 用 M5 假成员的事件串驱动。 |
| `normalizeAction(input)` | 函数 | 23 |  |
| `evaluateAction(input, options)` | 函数 | 70 | 闸门总开关：关掉时五类动作全部放行，用来证明确实是闸门在起作用。 |
| `parseMemberUpdate(payload)` | 函数 | 113 | 从 ACP session/update 的 tool_call 事件里提取动作。假成员把 toolCallId/title/command/paths 都放在 update 对象里，驱动归一后是 JSON 文本。 |
| `buildHit(action, decision, id)` | 函数 | 144 | 构造 guard/hit 事件里的 hit 对象。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default(ctx)` | 函数 | 107 |  |
