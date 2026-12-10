# settings

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/settings`（包名 `@feng/plugin-settings`）

settings 只把设置项的分组、schema 和深链声明给宿主。

为什么这么做、怎么用：[README](../../../plugins/settings/README.md)

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 设置 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `declarations` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

无。

订阅的事件（`ctx.on`）：

无。

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `CLIENT_DESCRIPTIONS` | 常量 | 3 |  |
| `default` | 默认导出 | 5 |  |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SETTING_GROUPS` | 常量 | 8 | 分组按使用频率排；组名用名词，不带「设置」后缀。 |
| `SETTINGS_DECLARATIONS` | 常量 | 115 |  |
| `SETTINGS_INDEX` | 常量 | 124 | 深链只指向设置项 id；界面拿到 `#/settings/<id>` 后自行滚动定位。 |
| `SETTINGS_DECLARATIONS_VIEW` | 常量 | 135 |  |
| `default(_ctx, resources)` | 函数 | 140 |  |
