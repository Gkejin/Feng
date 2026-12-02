# canvas

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/canvas`（包名 `@feng/plugin-canvas`）

画布

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 画布 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | `settings:service`、`butler:secret`、`model-services:service`、`gemini-bridge:service` |
| 权限 | `host:canvasFolder`、`host:canvasImport`、`host:canvasExportFolder` |
| 插槽 | 无 |
| 派活命令 | `canvasEdit` |

## 文件

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `mount()` | 函数 | iframe 入口留空：画布是进程内界面插件，在 client/ui/。 |

### `client/ui/index.ts`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 | 画布：主区一个页签的画板，第 0 轮先留空壳，界面贡献后面几轮再填。 |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default(ctx, resources)` | 函数 |  |
