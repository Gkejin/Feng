# leak-check

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/leak-check`（包名 `@feng/plugin-leak-check`）

卸载验收探针

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 卸载验收探针 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | 无 |
| 要用的服务 | 无 |
| 权限 | `timer`、`file`、`net` |
| 插槽 | 无 |
| 派活命令 | 无 |

## 文件

### `client/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default` | 默认导出 |  |

### `server/index.mjs`

| 导出 | 种类 | 说明 |
| --- | --- | --- |
| `default(ctx, resources)` | 函数 | M4-主 卸载验收插件：装载时申请端口、文件句柄、定时器和事件监听各一份，把端口与资源计数写进 dataDir 的状态文件；prepare-dispose 逆序回收后写停止标记。 verify:leak 每轮装卸后据此数五项读数，必须回到装载前。 |
