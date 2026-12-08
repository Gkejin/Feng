# plugin-host

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/plugin-host`（包名 `@feng/plugin-host`）

插件宿主进程：基座把每个插件的后端放进单独的进程里跑，进程被杀时插件开的东西跟着消失

## 事件

发出的事件（`ctx.emit`）：

无。

订阅的事件（`ctx.on`）：

无。

## 文件

### `main.ts`
