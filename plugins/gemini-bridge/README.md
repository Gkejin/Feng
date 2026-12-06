# Gemini 网页版（gemini-bridge）插件

装上风自带的 Chrome 扩展后，风就能用你自己的 Gemini 网页版账号帮你提问、做深度研究并取回答案，不花额外的钱，也不用把密码交给风。

## 已实现

| 功能 | 现状与为什么 |
| --- | --- |
| 设置页引导装扩展 | `client/ui/index.ts` 把「Gemini 网页版」挂到设置页，`client/ui/GeminiConnect.tsx` 是那一节：一句讲清装了扩展就能用自己账号提问、做研究、取回答，不额外花钱、不交密码；四步安装引导——复制扩展页地址粘到 Chrome 地址栏、打开开发者模式、点「加载已解压的扩展程序」选中风给的扩展文件夹、等几秒自动连上。连上后步骤收进「重新安装扩展的步骤」折叠里，要重装再展开。底部写明扩展只在 gemini.google.com 工作、不读别的网页和浏览记录，也提醒谷歌条款对代填没明说、有账号风险，自己权衡。 |
| 连接状态六种显示 | `client/ui/link.ts`、`client/ui/connection.ts`、`client/ui/GeminiConnect.tsx`：状态一行显示六种情况（正在看 / 还没检测到扩展 / 暂时没连上 / 已连上 / 没登录 / 页面出错），各配一句日常话；有问题先报问题，再按连没连上分。前端只收插件推来的状态，不轮询，连接或问题变了插件主动再发一次。断线时可点「重新检查」再看一眼（扩展自己会重连）；另有「复制扩展页地址」和「打开扩展文件夹」两个按钮，复制失败就提示手动输入 chrome://extensions。 |
| 交给模型用的四个工具 | `connector/mcp.mjs`、`connector/client.mjs`：`gemini_ask` 交题立刻返回编号，`gemini_result` 按编号瞄一眼状态，`gemini_wait` 盯着写完当场回全文（默认最多等 5 分钟、最多 9 分钟，到点还在写就回 running，再调一次接着等）。ask 可选 site：gemini（默认，长对话和深度研究）或 search（谷歌搜索 AI 模式，快问快答、回答带引用链接）；deepResearch 只对 gemini 有效，要十几到几十分钟。 |
| 占端口就用本机、被占就代问 | `connector/client.mjs`、`connector/bridge.mjs`：连接门面每次调用先试着占本机端口，占住就跑本机 bridge；端口被另一个连接器占了，就以客户端身份走本机 /gemini-client 请它代问。占端口那方退出后，下一次调用自动换回本机 bridge，不用重配。 |
| 排队、并发和限流 | `connector/bridge.mjs`：独立连接器默认最多同时跑 3 件（启动带 --max-tabs 或设 MAX_TABS 可改），排不上的排队，普通题 5 分钟、深度研究单独放宽超时；Gemini 或谷歌搜索提示限流时自动降成一次只跑一件，正在跑的不打断。扩展断开时排队和正在跑的都明确报错，不留查不到结果的编号。 |
| 口令校验只认本机 | `connector/bridge.mjs`、`server/index.mjs`：WebSocket 只开在 127.0.0.1，扩展带口令连 /gemini-bridge，口令用恒定时间比较，路径或口令不对就 4001 关掉；代问端点只认本机来源，口令只写进不进 Git 的引导文件、不进日志。 |
| 回答落盘、扩展放稳定目录 | `connector/config.mjs`、`connector/bridge.mjs`：没带 FENG_DATA_DIR 也照风找数据文件夹的同一办法（打包版跟着「程序」旁边的「数据」、开发版跟着仓库的「运行数据」）定位。回答默认落「我的/Gemini」，口令和配对留在「设置/插件数据/gemini-bridge」，都在风的数据文件夹里、和风自己起的连接器共用一份；都找不到才退回 Documents\Gemini。回答写成 Markdown 存到日期目录（含提示词、回答、引用链接、是否深度研究），文件名带站名和提示词前缀。扩展代码放风的数据文件夹里，便携版跟着风走、不落 C 盘用户目录；换版只换程序、按新版刷新扩展代码，但保留配对文件 bootstrap.js（抹掉它扩展就连不回来）。非默认端口起连接器会记日志说明不刷 bootstrap，避免临时端口把扩展引到没人听的地方。 |
| 后端连扩展和状态上报 | `server/index.mjs`：状态帧带 extensionDir、extensionReady、bootstrapReady 和连接器版本；占端口的连接器版本对不上就写明有旧连接器占着、不再静默代问，口令文件缺失也不误报 port-busy。风里的后端把连接状态和问题（没登录、页面出错）主动推给设置页，「连上过」标记落在插件私有数据目录，风重启后还认得。提供 service（连接器入口和启动配置），接 gemini-bridge/command 的 status；端口被独立连接器占着时本插件不改写引导文件。卸载时定时器和 WebSocket、provide 全释放。 |
| 深度研究先审方案再开跑 | `extension/src/content.js`、`extension/src/service-worker.js`、`connector/bridge.mjs`：送入题目后 Gemini 先给拟定方案（卡片上带「修改方案」「开始研究」两个按钮），内容脚本把方案正文回传，这件停在 `awaiting_plan`、标签页留着不关；调用方看完方案再定：要改就带意见发回同一个会话，Gemini 出新方案再回传一次（可以来回改多次）；认可就点「开始研究」，等最终报告写完落盘到「我的/Gemini」。等审核期间不按交题超时算（留两小时），改方案最多等 10 分钟出新方案。用户 2026-12-06 实测拍板：方案必须先给人看，不能替人点开始研究。 |
| 经 MCP 审方案 | `connector/mcp.mjs`、`connector/client.mjs`：深度研究出拟定方案后，`gemini_wait` 返回 `status: 'awaiting_plan'` 和方案正文；调用方看完方案调 `gemini_plan_action`（参数 id、action、feedback）定去向——action 为 revise 并带 feedback 就交给扩展改方案，新方案再回传、仍停在 awaiting_plan（可来回改多次）；为 start 就点「开始研究」，返回 status 为 running，再调 `gemini_wait` 等最终报告。门面和另三个工具同一套：占住端口走本机 `bridge.planAction`，端口被占就发 `op: 'plan'` 请对端代办；编号不在等审核、action 不是这两个值都在结果里回 `status: 'failed'` 和原因。为什么做：方案必须由调用方（人或模型）看过再拍板，MCP 侧得有对应的入口，不能只拿得到方案却没法回话。 |
| Chrome 扩展本体 | `extension/`：manifest v3，只在 gemini.google.com 和 google.com 搜索页注入内容脚本，service-worker 按引导文件连回本机连接器，内容脚本在页面上填提示词、点发送、把方案和回答、引用链接送回来；方案阶段不关标签页，收到 plan-action 再交给页面办。 |

## 结构

- `client/index.mjs`：iframe 入口留空，真正的界面是进程内界面插件，在 `client/ui/`。
- `client/ui/`：`index.ts` 挂到设置页，`GeminiConnect.tsx` 是那一节，`connection.ts` 管状态、复制地址、开文件夹、重新检查，`link.ts` 把连接情况归成六种状态。
- `connector/`：能单独跑的连接器。`index.mjs` 起 stdio 服务，`mcp.mjs` 定义四个工具，`client.mjs` 是门面（占端口或代问），`bridge.mjs` 是本机桥接（WebSocket、排队、限流、落盘、深度研究的方案审核与 `planAction`），`config.mjs` 管配置、口令、扩展目录和回答落盘。
- `server/index.mjs`：风里的后端，问连接器状态、核版本、上报扩展目录和准备情况、提供启动配置。
- `extension/`：风自带的 Chrome 扩展源码；上游说明见该目录里的 README，保持原样。

## 计划开发

- 暂无：深度研究的两段交互（回传方案、审方案、点开始研究）和四个 MCP 工具都已接上，设置页的引导和状态显示也齐了；新能力跟着扩展和连接器一起加。
