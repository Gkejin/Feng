# Gemini 连接器规格逐条对照（摸底 2026-12-04）

对照对象：用户数据里《Gemini网页版怎么接.md》的「规格」11 条，逐条核代码现状。行号基准：本仓库当前工作副本。规格原文说的「两个工具」在代码里是三个（多一个 gemini_wait，属超集）。

插件根 plugins/gemini-bridge/README.md 不存在，只有 extension/README.md（安装与扩展 ID 说明），已读后者。

## 11 条逐条判定

| # | 条目 | 判定 | 证据（文件:行） | 没做的缺什么 |
|---|------|------|----------------|--------------|
| 1 | 形态：extension/ + 独立 connector/，MCP stdio，提供 gemini_ask/gemini_result，不依赖基座、不改注册表 | 已做 | connector/index.mjs:5-12、client.mjs:230-258（StdioServerTransport）、mcp.mjs:8-57（工具定义）、manifest.json:1-27；connector/ 只 import ws、@modelcontextprotocol/sdk 与本地模块，manifest 无 native messaging | 无。多出的 gemini_wait 是超集；plugin 根仍留 client/、server/ 外壳，归第 9 条 |
| 2 | 连接：扩展主动连 127.0.0.1 固定端口；多连接器先起占端口当总站、后起转交，同时只一个跟扩展说话 | 已做 | config.mjs:8（18765）、bridge.mjs:97（listen 回环）、service-worker.js:339（扩展主动 new WebSocket）、client.mjs:52-55,157-174（占端口/relay）、bridge.mjs:333-366（/gemini-client 转发）、bridge.mjs:86,254-265（单一 current） | 无 |
| 3 | 配对：口令生成存用户文件夹长期不变、写进不进 Git 的引导文件、带口令连接、恒定时间比较、只绑回环、校验来源是本扩展 | 已做 | config.mjs:96-110（tokenPath/loadOrCreateToken）、112-125（writeBootstrap）、extension/.gitignore:2、service-worker.js:67-71、bridge.mjs:36-41（timingSafeEqual）、97（回环）、377-380（来源校验） | 来源只校验 chrome-extension:// 前缀 + token，没硬编码扩展 ID；token 只有本扩展引导文件里有，实际已挡住，加固见卡 4 |
| 4 | 回答存哪：提示词/全文/引用链接存 Markdown、按日期放用户文件夹、默认文档/Gemini、可用设置改、风用户默认我的/Gemini | 部分做 | config.mjs:20（Documents/Gemini）、68（--save-dir/SAVE_DIR）、183-236（markdownPath/saveAnswer）、bridge.mjs:283-289 | 风的用户默认放 我的/Gemini 没做：parseConfig 无此分支，server/index.mjs:86-89 不传 connectorSaveDir（仅测试传），main.ts:578 明确「程序不往我的写」；风用户实际仍存 Documents/Gemini（卡 1） |
| 5 | 保活：扩展每 20 秒心跳 + chrome.alarms 30 秒兜底重连 | 已做 | service-worker.js:12（HEARTBEAT_MS=20000）、92-97（setInterval ping）、385-391（periodInMinutes:0.5）、393-400（onAlarm 重连） | 无 |
| 6 | 两个站：Gemini 网页版 + 谷歌搜索 AI 模式，gemini_ask 加 site 参数、不填默认 Gemini | 已做 | mcp.mjs:17-22（site 参数）、config.mjs:10,174-181（默认 gemini）、manifest.json:12-23（两个 content script）、service-worker.js:16-18,199、content.js 与 ai-mode-content.js | 代码侧无缺。「主会话不改本机文件的活先交这里」的分工规则在用户记忆里，不在本仓库代码 |
| 7 | 动作：像人操作页面、深度研究开关照人点、取回全文+引用链接、一件一标签页默认 3 并排队、同页一次一件 | 已做 | content.js:199-239（真实鼠标事件）、304-454（深度研究三级菜单+确认）、489-525（正文/链接）、611-689（等写完取回）、706-720（busy/重复守卫）、bridge.mjs:130-151（pump/排队）、service-worker.js:197-213（一件一页）、config.mjs:9（默认 3） | 无。静止窗口 Gemini 3 秒、搜索 1 秒、深度研究 60 秒，均 ≥ 规格的 1 秒 |
| 8 | 并发取舍：默认 3、参数可改、被限流自动退回 1 并在回答写明 | 已做 | config.mjs:9,70,75（默认/--max-tabs/MAX_TABS）、bridge.mjs:130-151,26,303-307（退回 1 + 「已改成一次只跑一件」）、content.js:541-542,621-658、ai-mode-content.js:452-453,487-488,510（fail rate-limited） | 无 |
| 9 | 风里只留引导：设置页改安装步骤+连接器在不在线；任务中心 MCP 不再自带 gemini_ask/gemini_result | 部分做 | 前半已做：GeminiConnect.tsx:27-113、SettingsNav.tsx:18、client/ui/index.ts:12；后半没做：core.mjs:48,466,480,625,1507-1513、server.mjs:31,41,60,422 仍保留 gemini 工具 | 任务中心 MCP 仍自带 gemini_ask/gemini_result、没删；设置页安装步骤只讲装扩展、缺「给 AI 客户端接上连接器」，「在不在线」显示的是风插件后端(server/index.mjs:80+)状态、不是独立连接器（卡 2、卡 3） |
| 10 | 装法：新版 Chrome 不认 --load-extension，手动装——开发者模式→加载已解压扩展程序 | 已做 | extension/README.md:3、GeminiConnect.tsx:43-56（两步按钮与文案）；manifest.json 无自动安装 | 无 |
| 11 | 失败：没装/没连上/没登录/页面改版/被限流都停下报原因、不重试轰炸 | 已做 | config.mjs:14（NOT_CONNECTED_ERROR）、bridge.mjs:184-186、service-worker.js:328-331,370-382（backoff 重连是连接重连非重交题目）、content.js:538（not-logged-in）、541-542（rate-limited）、ai-mode-content.js:459、link.ts:9、核对清单文档（页面改版 page-changed） | 无 |

合计：已做 9 条、部分做 2 条（第 4、9 条）、没做 0 条。用户重点核的 8 个点里，选站参数/深度研究/默认 3 与限流退回 1/20 秒心跳与 30 秒 alarms/恒定时间比较与只绑回环/三件套 Markdown 存储/装法/失败处理都已实现；只有「风用户默认 我的/Gemini」和「任务中心 MCP 卸载 gemini 工具」没落地。

## 剩下要做（可直接拆卡）

1. 卡 1（第 4 条）风用户回答改存 我的/Gemini：改 plugins/gemini-bridge/connector/config.mjs（parseConfig 从 FENG_DATA_DIR 推 <数据>/我的/Gemini 作 saveDir 默认）与 plugins/gemini-bridge/server/index.mjs（传入 connectorSaveDir）；需就 main.ts:578「程序不往我的写」的约定开一个例外。
2. 卡 2（第 9 条）任务中心 MCP 卸载 gemini 工具：改 plugins/dispatch/mcp/core.mjs（删 GEMINI_TOOL_NAMES、gemini_ask/gemini_result 定义、geminiCommandFor、1507-1513 分发与 gems 回调）与 plugins/dispatch/mcp/server.mjs（删 gemini 超时/转发）及对应单测，提交前跑受影响 e2e、verify:leak、docs:gen。
3. 卡 3（第 9 条）设置页补全引导：改 plugins/gemini-bridge/client/ui/GeminiConnect.tsx 加「给 AI 客户端接上连接器」步骤，改 plugins/gemini-bridge/client/ui/connection.ts（配 server/index.mjs 的 status）把「在不在线」接到独立连接器而非插件后端。
4. 卡 4（第 3 条加固，优先级低）来源校验精确到本扩展 ID：改 plugins/gemini-bridge/connector/bridge.mjs:377-380，把 chrome-extension:// 前缀换成比对固定 ID dkfjckffdmlmjhciddfibbopjpnllnmd（token 已兜住，属锦上添花）。
