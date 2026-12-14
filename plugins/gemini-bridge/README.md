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
| 回答落盘、扩展放稳定目录 | `connector/config.mjs`、`connector/bridge.mjs`：没带 FENG_DATA_DIR 也照风找数据文件夹的同一办法（打包版跟着「程序」旁边的「数据」、开发版跟着仓库的「运行数据」）定位。回答默认落「我的/Gemini」，口令和配对留在「设置/插件数据/gemini-bridge」，都在风的数据文件夹里、和风自己起的连接器共用一份；都找不到才退回 Documents\Gemini。回答写成 Markdown 存到日期目录（含提示词、回答、引用链接、是否深度研究），文件名带站名和提示词前缀。扩展代码放风的数据文件夹里，便携版跟着风走、不落 C 盘用户目录；换版只换程序、按新版刷新扩展代码，但保留配对文件 bootstrap.js（抹掉它扩展就连不回来）。配对文件只由占住扩展所指端口（默认 18765，或被占时换到并记下的端口）的连接器写，显式给别的端口临时起的连接器会记日志说明不刷 bootstrap，避免临时端口把扩展引到没人听的地方。 |
| 后端连扩展和状态上报 | `server/index.mjs`：状态帧带 extensionDir、extensionReady、bootstrapReady 和连接器版本；占端口的连接器版本对不上就写明有旧连接器占着、不再静默代问，口令文件缺失也不误报 port-busy。风里的后端把连接状态和问题（没登录、页面出错）主动推给设置页，「连上过」标记落在插件私有数据目录，风重启后还认得。提供 service（连接器入口和启动配置），接 gemini-bridge/command 的 status；端口被独立连接器占着时本插件不改写引导文件。卸载时定时器和 WebSocket、provide 全释放。 |
| 深度研究先审方案再开跑 | `extension/src/content.js`、`extension/src/service-worker.js`、`connector/bridge.mjs`：送入题目后 Gemini 先给拟定方案（卡片上带「修改方案」「开始研究」两个按钮），内容脚本把方案正文回传，这件停在 `awaiting_plan`、标签页留着不关；调用方看完方案再定：要改就带意见发回同一个会话，Gemini 出新方案再回传一次（可以来回改多次）；认可就点「开始研究」，等最终报告写完落盘到「我的/Gemini」。等审核期间不按交题超时算（留两小时），改方案最多等 10 分钟出新方案。原则：方案必须先经人工确认，不能自动代点开始研究。 |
| 经 MCP 审方案 | `connector/mcp.mjs`、`connector/client.mjs`：深度研究出拟定方案后，`gemini_wait` 返回 `status: 'awaiting_plan'` 和方案正文；调用方看完方案调 `gemini_plan_action`（参数 id、action、feedback）定去向——action 为 revise 并带 feedback 就交给扩展改方案，新方案再回传、仍停在 awaiting_plan（可来回改多次）；为 start 就点「开始研究」，返回 status 为 running，再调 `gemini_wait` 等最终报告。门面和另三个工具同一套：占住端口走本机 `bridge.planAction`，端口被占就发 `op: 'plan'` 请对端代办；编号不在等审核、action 不是这两个值都在结果里回 `status: 'failed'` 和原因。为什么做：方案必须由调用方（人或模型）看过再拍板，MCP 侧得有对应的入口，不能只拿得到方案却没法回话。 |
| Chrome 扩展本体 | `extension/`：manifest v3，只在 gemini.google.com 和 google.com 搜索页注入内容脚本，service-worker 按引导文件连回本机连接器，内容脚本在页面上填提示词、点发送、把方案和回答、引用链接送回来；方案阶段不关标签页，收到 plan-action 再交给页面办。 |
| 后台开关浏览器（程序强制） | `connector/browser.mjs`、`connector/bridge.mjs`：题来了扩展没连上，就从命令行在后台起 Chrome——窗口最小化、不抢焦点（WScript.Shell 样式 7），带后台不限速的三个启动开关；有题在排、在跑、在等审方案都不关；最后一件交回后空闲 15 秒，先让扩展确认里面没有用户自己的页，再关掉风自己起的那个 Chrome（标记文件记主进程号和创建时间，进程号被重用也认得出），用户自己开的 Chrome 一个页都不碰。只有写配对的连接器才开（扩展只连它，临时端口和单测拉起的进程开了也白开）；`--no-auto-browser` 或 `GEMINI_AUTO_BROWSER=0` 关掉这项；只认 Windows。为什么：保证无感在后台运行、不抢前台焦点，收回报告后由程序自动关闭浏览器节省内存，不靠人工记着关。 |
| 用完删会话 | `extension/src/content.js`、`connector/config.mjs`、`server/index.mjs`：默认每题取回答案后当即删掉 Gemini 里那条会话。不点界面：在页面里直接发 Gemini 网页自己删对话的那条请求（本站 batchexecute，RPC 编号 GzXR5e 是「删除对话」这个操作的名字，所有账号一样；参数是 c_ 开头的会话号，令牌、build 标签、会话标识从当前页面现读，只在本页用、不进流水、不发给连接器；出处见开源项目 HanaokaYuzu/Gemini-API 的 delete_chat）。接口回话认得出删成、被拒、看不懂三种，删不成写进流水。设置文件 `.连接器/设置.json` 的 keepChats 为真就留着（环境变量 GEMINI_KEEP_CHATS 优先），连接器每题现读；谷歌搜索 AI 模式没有会话可删。为什么：避免自动化查询在用户的 Gemini 历史里堆积杂乱会话，默认直接走接口清理，也提供开关改为保留。 |
| 端口自动选 | `connector/client.mjs`、`connector/config.mjs`、`server/index.mjs`：没指定端口时用记下的端口（没记过是 18765）；被别的程序占着就往后找 20 个空端口占住、记进 `.连接器/端口`，配对文件写新端口，扩展照它连，别的连接器和风的后台照记录找过来。占端口的先问一句 status，认出是连接器才代问。显式给了端口（`--port`、`PORT`）就不换，直接说清被别的程序占着。为什么：每台电脑占用的端口不一样，要换了电脑、换了账号都能用。 |
| 扩展换新代码 | `connector/config.mjs`、`connector/bridge.mjs`、`extension/src/reload.html`、`extension/src/reload.js`：Chrome 对解包扩展的后台脚本有缓存，扩展文件换了也照跑旧代码（2026-12-09 实测）。同步扩展时清单版本按代码指纹改成 1.0.0.N、写代码版本文件 `src/build.js`（写的是「版本+代码指纹」，稳定目录的清单丢了、版本号重数撞上旧号也认得出是旧代码；单测文件不进扩展、不算指纹），后台脚本握手报出来。Chrome 开着、报的对不上或为空：没题在跑就通知扩展后台自开换新代码页重载；扩展手上有题就回 `reload-deferred` 先不重载，连接器照常派题、题收完再补发。不认重载的老扩展（握手不报代码版本、或重载后还是旧代码）不再来回重载，连接器状态里带一句「重启一次 Chrome 才生效」。从没确认过新代码生效的，下次后台开浏览器先打开换新代码页让扩展重载；同一份代码只重载一次，只剩这一页时先垫空白页免得 Chrome 退出，垫的页记进 `chrome.storage.local`（重载会清掉 `storage.session`），浏览器重启时清，关浏览器时照样认作扩展自己的页一起关。 |
| 后台题目页照常跑 | `extension/src/page-visible.js`、`extension/src/content.js`：隐藏的页面里浏览器不跑动画和空闲回调，Gemini 的发送会卡住。只认风开的题目页：地址是后台开页时现写的一次性串 `#feng-job=<开页时间>-<32 位随机串>`，串十分钟内才认，用户在历史、补全、书签里翻出来的旧地址不生效；扩展重载后脚本在同一页上再跑一遍只生效一次。页面上读到的可见状态一直是「可见」、有焦点；真隐藏时动画回调用 16 毫秒一轮的定时器、空闲回调用 50 毫秒一轮的定时器顶上，余量按真跑掉的时间算、用完报 0（后台页的定时器被浏览器节流，实际每秒远不到 60 次，只保证回调会来）；转回可见或页面卸载时把这些定时器清掉，回调报错只记日志、不重抛成页面级错误。发送后几秒没发出去、题还在输入框里，就回车和点击交替再试，一共三次；发不出去时把页面上的提示框文字记进流水（不记回答正文，带邮箱、写着账号的不记）。 |
| 题号不串、断线不留孤儿页、调用方走了就退出 | `connector/bridge.mjs`、`extension/src/service-worker.js`、`connector/index.mjs`：题号带本次连接器的随机前缀，重启后旧标签页报回的旧题号对不上新题；扩展和连接器断线时丢掉手上的题并关掉它们的标签页；调用方关掉输入流，连接器自己退出、不留进程占着端口。 |

## 结构

- `client/index.mjs`：iframe 入口留空，真正的界面是进程内界面插件，在 `client/ui/`。
- `client/ui/`：`index.ts` 挂到设置页，`GeminiConnect.tsx` 是那一节，`connection.ts` 管状态、复制地址、开文件夹、重新检查，`link.ts` 把连接情况归成六种状态。
- `connector/`：能单独跑的连接器。`index.mjs` 起 stdio 服务，`mcp.mjs` 定义四个工具，`client.mjs` 是门面（占端口、换端口或代问），`bridge.mjs` 是本机桥接（WebSocket、排队、限流、落盘、深度研究的方案审核与 `planAction`、后台开关浏览器、让扩展换新代码），`browser.mjs` 在后台开关 Chrome，`config.mjs` 管配置、口令、端口记录、扩展目录和版本、用完删会话的设置、回答落盘。
- `extension/src/`：`service-worker.js` 连连接器、开题目页、收尾关页和关浏览器；`content.js` 在 Gemini 页面上交题、取回答、删会话；`page-visible.js` 让后台题目页照常跑；`reload.html`、`reload.js` 是换新代码页。
- `server/index.mjs`：风里的后端，问连接器状态、核版本、上报扩展目录和准备情况、提供启动配置。
- `extension/`：风自带的 Chrome 扩展源码；上游说明见该目录里的 README，保持原样。

## 计划开发

- 插件自己的设置页：风改成插件中心以后，Gemini 开启后出现在侧栏，点它进自己的页面，连接状态、装扩展步骤和「用完删掉 Gemini 里的会话」开关（后端命令 `set-keep-chats`、状态字段 keepChats 已备好）都搬过去，总设置页不再放这一节。等插件中心的参考包定稿后做。
- 删不成的会话记下编号，下次打开 Gemini 页时补删，保证不留在用户的记录里。
