# Gemini 网页版（gemini-bridge）插件：用法与结构

> 从原 `plugins/gemini-bridge/README.md` 搬来；功能、要点和计划在 [docs/功能/gemini-bridge.json](../功能/gemini-bridge.json)。

## 结构

- `client/index.mjs`：iframe 入口留空，真正的界面是进程内界面插件，在 `client/ui/`。
- `client/ui/`：`index.ts` 挂到设置页，`GeminiConnect.tsx` 是那一节，`connection.ts` 管状态、复制地址、开文件夹、重新检查，`link.ts` 把连接情况归成六种状态。
- `connector/`：能单独跑的连接器。`index.mjs` 起 stdio 服务，`mcp.mjs` 定义四个工具，`client.mjs` 是门面（占端口、换端口或代问），`bridge.mjs` 是本机桥接（WebSocket、排队、限流、落盘、深度研究的方案审核与 `planAction`、后台开关浏览器、让扩展换新代码），`browser.mjs` 在后台开关 Chrome，`config.mjs` 管配置、口令、端口记录、扩展目录和版本、用完删会话的设置、回答落盘。
- `extension/src/`：`service-worker.js` 连连接器、开题目页、收尾关页和关浏览器；`content.js` 在 Gemini 页面上交题、取回答、删会话；`page-visible.js` 让后台题目页照常跑；`reload.html`、`reload.js` 是换新代码页。
- `server/index.mjs`：风里的后端，问连接器状态、核版本、上报扩展目录和准备情况、提供启动配置。
- `extension/`：风自带的 Chrome 扩展源码；上游说明见该目录里的 README，保持原样。
