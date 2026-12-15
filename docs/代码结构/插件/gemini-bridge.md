# gemini-bridge

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/gemini-bridge`（包名 `@feng/plugin-gemini-bridge`）

装上风自带的 Chrome 扩展后，风就能用你自己的 Gemini 网页版账号帮你提问、做深度研究并取回答案，不花额外的钱，也不用把密码交给风。

## 功能

出处：[docs/功能/gemini-bridge.json](../../功能/gemini-bridge.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| Gemini 网页版连接页：查看与 Chrome 风扩展的连接状态、安装引导与「用完删掉会话」开关 | 左栏插件组「Gemini 网页版」、命令面板「打开 Gemini 网页版」 | `gemini-connect.spec.ts` | M-Gemini连接页 |
| Gemini 网页版 MCP 工具：经 Chrome 扩展用自己的 Gemini 网页版或谷歌 AI 模式提问、等待全文与发起/修订深度研究方案（gemini_ask、gemini_wait、gemini_result、gemini_plan_action） | Gemini MCP 服务工具（gemini_ask、gemini_wait、gemini_result、gemini_plan_action） | 无 | M-Gemini问答 |
| Gemini 网页版 MCP 工具上传附件：gemini_ask 带 files（本机文件绝对路径），经扩展在 Gemini 网页版或谷歌搜索 AI 模式里当附件上传，传完再发提示词 | Gemini MCP 服务工具 gemini_ask 的 files 参数 | 无 | M-Gemini附件 |

## 要点

- 设置页引导装扩展：`client/ui/index.ts` 把「Gemini 网页版」挂到设置页，`client/ui/GeminiConnect.tsx` 是那一节：一句讲清装了扩展就能用自己账号提问、做研究、取回答，不额外花钱、不交密码；四步安装引导——复制扩展页地址粘到 Chrome 地址栏、打开开发者模式、点「加载已解压的扩展程序」选中风给的扩展文件夹、等几秒自动连上。连上后步骤收进「重新安装扩展的步骤」折叠里，要重装再展开。底部写明扩展只在 gemini.google.com 工作、不读别的网页和浏览记录，也提醒谷歌条款对代填没明说、有账号风险，自己权衡。
- 连接状态六种显示：`client/ui/link.ts`、`client/ui/connection.ts`、`client/ui/GeminiConnect.tsx`：状态一行显示六种情况（正在看 / 还没检测到扩展 / 暂时没连上 / 已连上 / 没登录 / 页面出错），各配一句日常话；有问题先报问题，再按连没连上分。前端只收插件推来的状态，不轮询，连接或问题变了插件主动再发一次。断线时可点「重新检查」再看一眼（扩展自己会重连）；另有「复制扩展页地址」和「打开扩展文件夹」两个按钮，复制失败就提示手动输入 chrome://extensions。
- 交给模型用的四个工具：`connector/mcp.mjs`、`connector/client.mjs`：`gemini_ask` 交题立刻返回编号，`gemini_result` 按编号瞄一眼状态，`gemini_wait` 盯着写完当场回全文（默认最多等 5 分钟、最多 9 分钟，到点还在写就回 running，再调一次接着等）。ask 可选 site：gemini（默认，长对话和深度研究）或 search（谷歌搜索 AI 模式，快问快答、回答带引用链接）；deepResearch 只对 gemini 有效，要十几到几十分钟。
- 附件限制和分段传：`connector/attachments.mjs`、`connector/bridge.mjs`、`extension/src/service-worker.js`、`extension/src/attach.js`：`gemini_ask` 的 files 一次最多 10 个，单个不超过 50 MB、加起来不超过 100 MB；gemini 站认文档、代码、图片、音频、视频，search 站只认图片和 PDF。超出个数、大小、类型，路径不是绝对路径或找不到，交题当场报错不排队。派题时连接器才读文件，先发带附件清单的 ask，再把每个文件按 512 KB 一段发（单条消息不超过 1 MB）；扩展收齐、核对大小才把题交给页面，一分钟收不齐判失败。页面按段向后台要附件（后台只给这件自己开的标签页），依次试页面已有的文件框、粘贴、拖放，看附件卡片冒出来、转圈消失才填词发送；页面报上传失败、三种交法都没接住、到上传时限（60 秒起，每 MB 加 6 秒，最多 10 分钟）没传完，都当场判失败并写明中文原因。握手时扩展报认附件，不认的旧扩展、不认附件的旧连接器占着端口，带附件的题都直接判失败，不会只发提示词把附件丢掉。
- 占端口就用本机、被占就代问：`connector/client.mjs`、`connector/bridge.mjs`：连接门面每次调用先试着占本机端口，占住就跑本机 bridge；端口被另一个连接器占了，就以客户端身份走本机 /gemini-client 请它代问。占端口那方退出后，下一次调用自动换回本机 bridge，不用重配。
- 排队、并发和限流：`connector/bridge.mjs`：独立连接器默认最多同时跑 3 件（启动带 --max-tabs 或设 MAX_TABS 可改），排不上的排队，普通题 5 分钟、深度研究单独放宽超时；Gemini 或谷歌搜索提示限流时自动降成一次只跑一件，正在跑的不打断。扩展断开时排队和正在跑的都明确报错，不留查不到结果的编号。
- 口令校验只认本机：`connector/bridge.mjs`、`server/index.mjs`：WebSocket 只开在 127.0.0.1，扩展带口令连 /gemini-bridge，口令用恒定时间比较，路径或口令不对就 4001 关掉；代问端点只认本机来源，口令只写进不进 Git 的引导文件、不进日志。
- 回答落盘、扩展放稳定目录：`connector/config.mjs`、`connector/bridge.mjs`：没带 FENG_DATA_DIR 也照风找数据文件夹的同一办法（打包版跟着「程序」旁边的「数据」、开发版跟着仓库的「运行数据」）定位。回答默认落「我的/Gemini」，口令和配对留在「设置/插件数据/gemini-bridge」，都在风的数据文件夹里、和风自己起的连接器共用一份；都找不到才退回 Documents\Gemini。回答写成 Markdown 存到日期目录（含提示词、回答、引用链接、是否深度研究），文件名带站名和提示词前缀。扩展代码放风的数据文件夹里，便携版跟着风走、不落 C 盘用户目录；换版只换程序、按新版刷新扩展代码，但保留配对文件 bootstrap.js（抹掉它扩展就连不回来）。配对文件只由占住扩展所指端口（默认 18765，或被占时换到并记下的端口）的连接器写，显式给别的端口临时起的连接器会记日志说明不刷 bootstrap，避免临时端口把扩展引到没人听的地方。
- 后端连扩展和状态上报：`server/index.mjs`：状态帧带 extensionDir、extensionReady、bootstrapReady 和连接器版本；占端口的连接器版本对不上就写明有旧连接器占着、不再静默代问，口令文件缺失也不误报 port-busy。风里的后端把连接状态和问题（没登录、页面出错）主动推给设置页，「连上过」标记落在插件私有数据目录，风重启后还认得。提供 service（连接器入口和启动配置），接 gemini-bridge/command 的 status；端口被独立连接器占着时本插件不改写引导文件。卸载时定时器和 WebSocket、provide 全释放。
- 深度研究先审方案再开跑：`extension/src/content.js`、`extension/src/service-worker.js`、`connector/bridge.mjs`：送入题目后 Gemini 先给拟定方案（卡片上带「修改方案」「开始研究」两个按钮），内容脚本把方案正文回传，这件停在 `awaiting_plan`、标签页留着不关；调用方看完方案再定：要改就带意见发回同一个会话，Gemini 出新方案再回传一次（可以来回改多次）；认可就点「开始研究」，等最终报告写完落盘到「我的/Gemini」。等审核期间不按交题超时算（留两小时），改方案最多等 10 分钟出新方案。原则：方案必须先经人工确认，不能自动代点开始研究。
- 经 MCP 审方案：`connector/mcp.mjs`、`connector/client.mjs`：深度研究出拟定方案后，`gemini_wait` 返回 `status: 'awaiting_plan'` 和方案正文；调用方看完方案调 `gemini_plan_action`（参数 id、action、feedback）定去向——action 为 revise 并带 feedback 就交给扩展改方案，新方案再回传、仍停在 awaiting_plan（可来回改多次）；为 start 就点「开始研究」，返回 status 为 running，再调 `gemini_wait` 等最终报告。门面和另三个工具同一套：占住端口走本机 `bridge.planAction`，端口被占就发 `op: 'plan'` 请对端代办；编号不在等审核、action 不是这两个值都在结果里回 `status: 'failed'` 和原因。为什么做：方案必须由调用方（人或模型）看过再拍板，MCP 侧得有对应的入口，不能只拿得到方案却没法回话。
- Chrome 扩展本体：`extension/`：manifest v3，只在 gemini.google.com 和 google.com 搜索页注入内容脚本，service-worker 按引导文件连回本机连接器，内容脚本在页面上填提示词、点发送、把方案和回答、引用链接送回来；方案阶段不关标签页，收到 plan-action 再交给页面办。
- 后台开关浏览器（程序强制）：`connector/browser.mjs`、`connector/bridge.mjs`：题来了扩展没连上，就从命令行在后台起 Chrome——窗口最小化、不抢焦点（WScript.Shell 样式 7），带后台不限速的三个启动开关；有题在排、在跑、在等审方案都不关；最后一件交回后空闲 15 秒，先让扩展确认里面没有用户自己的页，再关掉风自己起的那个 Chrome（标记文件记主进程号和创建时间，进程号被重用也认得出），用户自己开的 Chrome 一个页都不碰。只有写配对的连接器才开（扩展只连它，临时端口和单测拉起的进程开了也白开）；`--no-auto-browser` 或 `GEMINI_AUTO_BROWSER=0` 关掉这项；只认 Windows。为什么：保证无感在后台运行、不抢前台焦点，收回报告后由程序自动关闭浏览器节省内存，不靠人工记着关。
- 用完删会话：`extension/src/content.js`、`connector/config.mjs`、`server/index.mjs`：默认每题取回答案后当即删掉 Gemini 里那条会话。不点界面：在页面里直接发 Gemini 网页自己删对话的那条请求（本站 batchexecute，RPC 编号 GzXR5e 是「删除对话」这个操作的名字，所有账号一样；参数是 c_ 开头的会话号，令牌、build 标签、会话标识从当前页面现读，只在本页用、不进流水、不发给连接器；出处见开源项目 HanaokaYuzu/Gemini-API 的 delete_chat）。接口回话认得出删成、被拒、看不懂三种，删不成写进流水。设置文件 `.连接器/设置.json` 的 keepChats 为真就留着（环境变量 GEMINI_KEEP_CHATS 优先），连接器每题现读；谷歌搜索 AI 模式没有会话可删。为什么：避免自动化查询在用户的 Gemini 历史里堆积杂乱会话，默认直接走接口清理，也提供开关改为保留。
- 端口自动选：`connector/client.mjs`、`connector/config.mjs`、`server/index.mjs`：没指定端口时用记下的端口（没记过是 18765）；被别的程序占着就往后找 20 个空端口占住、记进 `.连接器/端口`，配对文件写新端口，扩展照它连，别的连接器和风的后台照记录找过来。占端口的先问一句 status，认出是连接器才代问。显式给了端口（`--port`、`PORT`）就不换，直接说清被别的程序占着。为什么：每台电脑占用的端口不一样，要换了电脑、换了账号都能用。
- 扩展换新代码：`connector/config.mjs`、`connector/bridge.mjs`、`extension/src/reload.html`、`extension/src/reload.js`：Chrome 对解包扩展的后台脚本有缓存，扩展文件换了也照跑旧代码（2026-12-09 实测）。同步扩展时清单版本按代码指纹改成 1.0.0.N、写代码版本文件 `src/build.js`（写的是「版本+代码指纹」，稳定目录的清单丢了、版本号重数撞上旧号也认得出是旧代码；单测文件不进扩展、不算指纹），后台脚本握手报出来。Chrome 开着、报的对不上或为空：没题在跑就通知扩展后台自开换新代码页重载；扩展手上有题就回 `reload-deferred` 先不重载，连接器照常派题、题收完再补发。不认重载的老扩展（握手不报代码版本、或重载后还是旧代码）不再来回重载，连接器状态里带一句「重启一次 Chrome 才生效」。从没确认过新代码生效的，下次后台开浏览器先打开换新代码页让扩展重载；同一份代码只重载一次，只剩这一页时先垫空白页免得 Chrome 退出，垫的页记进 `chrome.storage.local`（重载会清掉 `storage.session`），浏览器重启时清，关浏览器时照样认作扩展自己的页一起关。
- 后台题目页照常跑：`extension/src/page-visible.js`、`extension/src/content.js`：隐藏的页面里浏览器不跑动画和空闲回调，Gemini 的发送会卡住。只认风开的题目页：地址是后台开页时现写的一次性串 `#feng-job=<开页时间>-<32 位随机串>`，串十分钟内才认，用户在历史、补全、书签里翻出来的旧地址不生效；扩展重载后脚本在同一页上再跑一遍只生效一次。页面上读到的可见状态一直是「可见」、有焦点；真隐藏时动画回调用 16 毫秒一轮的定时器、空闲回调用 50 毫秒一轮的定时器顶上，余量按真跑掉的时间算、用完报 0（后台页的定时器被浏览器节流，实际每秒远不到 60 次，只保证回调会来）；转回可见或页面卸载时把这些定时器清掉，回调报错只记日志、不重抛成页面级错误。发送后几秒没发出去、题还在输入框里，就回车和点击交替再试，一共三次；发不出去时把页面上的提示框文字记进流水（不记回答正文，带邮箱、写着账号的不记）。
- 网页报错当场判失败、页面不动了不干等：`extension/src/content.js`、`extension/src/ai-mode-content.js`：普通问答、深度研究（等方案、等审方案、等报告）和谷歌搜索 AI 模式的每个等待阶段每秒扫一遍页面，见到服务器负载上限、限流、网络中断、出错了（出了点问题、Something went wrong）、没登录就当场报失败，原因写成「代码：中文说明」（如 server-busy：页面提示服务器已达负载上限）。回答正文不按这些词扫（正常回答里会聊到 overloaded、出错了）：页面提示条随时扫，整页短字只在还没出回答、停止键也不在时扫，回答写完后整条回答从头就是一句报错（120 字内）才判失败。再兜一层：停止键不在、回答一点不变，普通问答 2 分钟、AI 模式 90 秒就报 stalled「页面不动了」；深度研究点了开始后可能几十分钟不出字，只在见过停止键、它又消失、页面上一个回答块都没有时 5 分钟报，其余靠 60 分钟总时限；普通问答正文开写后停止键一直在、回答 3 分钟一个字不涨也算（还没出字的思考阶段不算，交给 5 分钟总时限）。为什么：2026-12-14 Gemini 页面已报「服务器已达负载上限」，连接器却一直回「等回答写完」十几分钟。
- 题号不串、断线不留孤儿页、调用方走了就退出：`connector/bridge.mjs`、`extension/src/service-worker.js`、`connector/index.mjs`：题号带本次连接器的随机前缀，重启后旧标签页报回的旧题号对不上新题；扩展和连接器断线时丢掉手上的题并关掉它们的标签页；调用方关掉输入流，连接器自己退出、不留进程占着端口。

## 计划开发

- 插件自己的设置页：风改成插件中心以后，Gemini 开启后出现在侧栏，点它进自己的页面，连接状态、装扩展步骤和「用完删掉 Gemini 里的会话」开关（后端命令 `set-keep-chats`、状态字段 keepChats 已备好）都搬过去，总设置页不再放这一节。等插件中心的参考包定稿后做。
- 删不成的会话记下编号，下次打开 Gemini 页时补删，保证不留在用户的记录里。

用法与结构详见 [docs/模块/gemini-bridge.md](../../../docs/模块/gemini-bridge.md)。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | Gemini 网页版 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | `client/index.mjs` |
| 提供的服务 | `service` |
| 要用的服务 | 无 |
| 权限 | 无 |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `gemini-bridge/state`（`server/index.mjs:199`）

订阅的事件（`ctx.on`）：

- `gemini-bridge/command`（`server/index.mjs:468`）

## 文件

### `client/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `mount()` | 函数 | 2 | iframe 入口留空：「Gemini 网页版」是进程内界面插件，在 client/ui/。 |

### `client/ui/client-config.ts`

给别的 AI 客户端的连接器配置：启动配置整份由插件后端给（状态里的 connectorLaunch），这里只排成客户端能直接贴的 JSON 和 TOML，不自己拼路径。纯函数，单测直接引这份。规格见记忆仓库 项目/风/调研/界面参考/Gemini设置接连接器/Gemini设置接连接器.md「配置框里是什么」。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ConnectorLaunch` | 接口 | 8 | 连接器怎么起：风自己的程序当 Node 跑连接器入口，环境变量带风的数据文件夹。 |
| `SERVER_NAME` | 常量 | 15 | 服务名：和风派活给会话挂的那个、已有的配置同名，工具名不变。 |
| `launchOf(value)` | 函数 | 18 | 从状态帧里读启动配置；没带或形状不对（老后端）回 null，界面就不显示这一块。 |
| `jsonConfig(launch)` | 函数 | 38 | Claude Code、Antigravity 这类认的 JSON：mcpServers 下一项；反斜杠由 JSON.stringify 转义。 |
| `tomlString(value)` | 函数 | 47 | TOML 字符串：能用单引号字面量就用（Windows 路径不用转义）；带单引号或换行退回双引号转义写法。 |
| `tomlConfig(launch)` | 函数 | 56 | Codex 认的 TOML：config.toml 里一节 [mcp_servers.gemini]。 |

### `client/ui/connection.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GeminiLink` | 转出 | 29 | 从 ./link |
| `CopiedKind` | 类型 | 32 | 哪个复制按钮刚复制好：扩展页地址、JSON 配置、TOML 配置各管各的「已复制」。 |
| `ConnectionState` | 接口 | 34 |  |
| `EXTENSIONS_PAGE` | 常量 | 70 | Chrome 的扩展程序页：网页打不开 chrome:// 地址，只能让人粘贴进地址栏。 |
| `folderFailureText(raw)` | 函数 | 106 | 没打开扩展文件夹的那句：原因里已经说了怎么办就不再补，没说就请人再点一次那个按钮。 |
| `useConnection()` | 函数 | 120 |  |
| `recheck()` | 函数 | 130 | 问一次插件现在连没连上；扩展断了会自己重连，这里只是重新看一眼。 |
| `copyExtensionsPage()` | 函数 | 159 |  |
| `copyClientConfig(kind)` | 函数 | 164 | 复制给别的 AI 客户端的配置：json 给 Claude Code、Antigravity 这类，toml 给 Codex。 |
| `openExtensionFolder()` | 函数 | 171 |  |
| `setKeepChats(deleteAfterUse)` | 函数 | 189 | 翻「用完删掉 Gemini 里的会话」：先按新值显示并标切换中，等插件回状态帧或失败回执。 |
| `startConnection(host)` | 函数 | 210 |  |

### `client/ui/GeminiConnect.tsx`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GeminiPage()` | 函数 | 256 | 左栏「Gemini 网页版」点进来的整页，分四区（参考包 项目/风/调研/界面参考/Gemini网页版 第 3 节）：状态卡（主角，不加小标题）、使用设置、安装扩展、隐私和账号风险。页头「← 回到对话」和页名由外壳的整页外框给。装扩展四步只在从没连上过时摊开，别的状态收进折叠（还没收到状态时也收着，免得先摊开又塌回去）。 |

### `client/ui/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `default` | 默认导出 | 7 | Gemini 网页版：左栏底部一个入口，打开是一整页：连接状态、装 Chrome 扩展、「用完删掉会话」开关。 |

### `client/ui/keep-chats.ts`

「用完删掉 Gemini 里的会话」开关的状态怎么变：纯函数，界面和单测共用。后台的 keepChats 为 true 是留着会话；开关显示的是「用完删掉」，所以开关值 = !keepChats。规格见记忆仓库 项目/风/调研/界面参考/插件中心/插件中心.md 3.4「例：Gemini 网页版的页」。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `KeepChatsState` | 接口 | 7 | 「用完删掉 Gemini 里的会话」开关的状态怎么变：纯函数，界面和单测共用。后台的 keepChats 为 true 是留着会话；开关显示的是「用完删掉」，所以开关值 = !keepChats。规格见记忆仓库 项目/风/调研/界面参考/插件中心/插件中心.md 3.4「例：Gemini 网页版的页」。 |
| `KEEP_CHATS_EMPTY` | 常量 | 18 |  |
| `KEEP_CHATS_TIMEOUT_MS` | 常量 | 26 | 等后台回话最多等多久；过了就当没存上，翻回去。 |
| `keepChatsOfFrame(frame)` | 函数 | 29 | 状态帧里的 keepChats：不是布尔（老后端没带）当 false，也就是默认用完就删。 |
| `applyStatusFrame(state, frame)` | 函数 | 34 | 收到一帧状态（ok:true）：以它为准；是这次请求的回执就收掉「切换中」。 |
| `keepChatsFailureText(error)` | 函数 | 50 | 没存上的那句：后台给的原因已经带「没存上」就照写，没带就补上。 |
| `applyFailure(state, requestId, error)` | 函数 | 57 | 收到这次请求的失败回执（或等超时）：翻回原值，记下原因。 |
| `startToggle(state, deleteAfterUse, requestId)` | 函数 | 72 | 点了开关：先按新值显示并标「切换中」，记下原值；还没读到值或正在存时不动。 |
| `keepSwitchView(state)` | 函数 | 87 | 开关怎么画：开没开、能不能点、旁边写什么。 |

### `client/ui/link.ts`

连接状态怎么归类：纯函数，不依赖宿主，单测直接引这份。

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GeminiLink` | 类型 | 7 | 每种状态对应设置页一句状态文字；checking 是还没收到插件回话， port-busy 是风要用的本机连接被不是连接器的程序占着。 |
| `linkOf(connection, problem)` | 函数 | 17 | 有问题先报问题（没登录、页面出错、本机连接被占），没问题再按连没连上分。 |

### `client/ui/side-alert.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `SIDE_ALERT_SERVICE` | 常量 | 8 | 左栏「Gemini 网页版」入口上的警示小点：断线、没登录、页面出错、端口被占、扩展文件夹没备好时出，连上了、还在看、还没装过都不出。外壳按「<插件编号>.side-alert」这个服务名来取，形状见 SideAlertSource。 |
| `sideAlertOf(state)` | 函数 | 11 | 入口上那个小点的说法：读屏念成「Gemini 网页版，连接有问题」；没问题是空串。 |
| `SideAlertSource` | 接口 | 16 | 交给外壳的形状：取现在的说法，变了通知一声。 |

### `client/ui/status-text.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `StatusLines` | 接口 | 8 | 状态卡两行：第一行加粗说现象，第二行说原因和要做什么。 |
| `statusLines(state)` | 函数 | 65 | 连上了只说连上；别的 AI 工具带起的连接器连着时补一句，关掉风也不断。出问题时只报问题。占着端口的是旧版连接器时说清是什么、怎么让出来，不只说「端口被占」；风自己的连接器要等旧的退出后重开风才接得上，所以句尾叫人重开风。文字定稿见记忆仓库 项目/风/调研/界面参考/Gemini网页版/Gemini网页版.md 3.2。 |
| `toneOfState(state)` | 函数 | 94 | 状态点的语气：扩展文件夹没备好按警示，其余照连接状态。 |
| `canRecheck(state)` | 函数 | 99 | 断了、本机连接被占、扩展文件夹没备好时给「重新检查」；别的状态扩展自己会报上来。 |

### `connector/attachments.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MAX_FILES` | 常量 | 11 | 一次最多带几个附件：Gemini 网页版官方写的是一条提示最多 10 个文件。 |
| `MAX_FILE_BYTES` | 常量 | 13 | 单个附件上限。Gemini 官方单文件 100 MB（视频 2 GB），这里收紧：文件要整份过本机 WebSocket 和扩展再进页面。 |
| `MAX_TOTAL_BYTES` | 常量 | 15 | 一次所有附件加起来的上限。 |
| `FRAME_MAX_BYTES` | 常量 | 17 | 连接器和扩展之间单条消息的上限：大文件按段发，每段一条，任何一条都不超过它。 |
| `CHUNK_BYTES` | 常量 | 19 | 每段带多少原始字节：转成 base64 约 683 KB，加上帧头也远低于 FRAME_MAX_BYTES。 |
| `ASK_FILE_TYPE` | 常量 | 23 | 发附件分段的帧类型。扩展的 service-worker.js 是普通脚本、引不了这里，那边同名常量照这个值写。 |
| `FILES_FEATURE` | 常量 | 28 | 扩展握手时报的能力：带了它才认 ask 里的附件。不认的老扩展收到附件题会只发提示词、把附件丢掉，所以没报这个能力的扩展，带附件的题当场判失败。扩展那边同名常量照这个值写。 |
| `SITE_TYPES` | 常量 | 131 | 每个站认哪些扩展名、各按什么类型传。 gemini：文档、表格、演示、代码、图片、音频、视频、zip（官方写「支持大多数文件类型」，这里只放常用的）。 search：谷歌搜索 AI 模式在电脑上只说支持图片和 PDF。 |
| `describeLimits()` | 函数 | 154 | 给工具说明用的一段话：限制和类型都从上面的常量来，改一处说明跟着变。 |
| `uploadAllowanceMs(totalBytes)` | 函数 | 171 | 带附件的题多给的时限：按总大小算，扩展和页面那边用同一个数。 |
| `checkFiles(input, site)` | 函数 | 188 | 交题时就查附件：路径是不是绝对路径、文件在不在、是不是普通文件、类型和大小在不在限制里。合格回 { ok: true, files: [{ path, name, size, mime }] }，不合格回 { ok: false, error }（中文原因）。不读文件内容：内容等派题时再读，排队的题不占内存。 |
| `readAttachment(file)` | 函数 | 257 | 派题时读一个附件：交题后文件被改大、删掉或读不了都当场报错，不把半截文件传上去。回 Buffer；出错抛带中文原因的 Error。 |
| `chunkCount(size)` | 函数 | 273 | 一个文件要分几段。 |
| `fileFrames(jobId, index, data)` | 函数 | 281 | 把一个附件切成发给扩展的帧：{ type: 'ask-file', id, file, seq, data }，data 是这一段的 base64。每帧序列化后都不超过 FRAME_MAX_BYTES，超了说明常量配错了，直接抛错，不发半截。 |
| `fileMeta(file)` | 函数 | 302 | 发给扩展的 ask 帧里附件那一段：只带名字、类型、大小、段数，内容另按段发。 |

### `connector/bridge.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createBridge(options)` | 函数 | 145 |  |

### `connector/browser.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `BROWSER_MARK_FILE` | 常量 | 17 | 记「这个 Chrome 是风起的」的标记文件：连接器换人接班后也认得出该不该由它来关。 |
| `CHROME_BACKGROUND_FLAGS` | 常量 | 23 | 后台起 Chrome 带的开关：后台标签页的定时器不降频、渲染进程不降优先级、被挡住的窗口不当成隐藏。题目页在后台标签页里跑，不带这几条时页面计时器会被压到每秒一次甚至每分钟一次。 |
| `MINIMIZED_NO_ACTIVATE` | 常量 | 30 | WScript.Shell.Run 的窗口样式 7：最小化显示，当前活动窗口保持活动（不抢焦点、不跳到前台）。 |
| `findChromePath(env, exists)` | 函数 | 40 | 找 Chrome：GEMINI_CHROME_PATH 指定的优先，再按三个常见安装位置找。找不到回空串。 |
| `chromeCommandLine(chromePath, flags)` | 函数 | 60 | 交给 WScript.Shell.Run 的整条命令：Chrome 路径带双引号，后面跟开关。 |
| `launchScript(chromePath, flags)` | 函数 | 65 | 用 WScript.Shell.Run 起 Chrome 的 PowerShell 脚本：样式 7 = 最小化且不激活，不等它退出。 |
| `runFile(file, args, timeoutMs)` | 函数 | 75 |  |
| `listChromeProcesses(run)` | 函数 | 95 | 列出 chrome.exe 进程：[{ pid, parentPid, main, created, mine }]。 main = 命令行里没有 --type= 的浏览器主进程；created = 创建时间（Windows 文件时间，十进制串，超出整数精度所以不转数）； mine = 是不是当前 Windows 账户起的（别的账户开着 Chrome，当前用户这边还是没得用）。 |
| `chromeAlive(pid, created, run)` | 函数 | 127 | 这个进程还是不是当初起的那个 Chrome：进程号对上、名字是 chrome.exe，创建时间也要对上。进程号被系统重用给别的程序（或用户自己开的 Chrome）时创建时间对不上，就不会当成风起的去关。回 'alive'（就是那个 Chrome）、'gone'（没了或换成了别的程序）、'unknown'（查询失败，不确定）、 'unverified'（标记里没创建时间，认不准）：后两种都不算风起的，也不能拿它去结束进程。 |
| `createBrowserController(options)` | 函数 | 151 | 真机上的开关：bridge 只用 ensureOpen / isOurs / forget / ensureClosed / markedSync 这五样，单测换成假的，不碰真浏览器。 |

### `connector/client.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `createGateway(options)` | 函数 | 95 | 连接器的门面：能占住端口就用本机 bridge；端口被占就以客户端身份连对方的 /gemini-client 代问。每次调用都先试一次占端口，占端口的一方退出后，下一次调用就换回本机 bridge。 |
| `startGatewayStdio(gateway)` | 函数 | 498 | 工具层：工具名和参数沿用 mcp.mjs 的 TOOLS，接线是异步版——代问要过一次网络。 |

### `connector/config.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `DEFAULT_PORT` | 常量 | 17 |  |
| `DEFAULT_MAX_TABS` | 常量 | 18 |  |
| `DEFAULT_SITE` | 常量 | 19 |  |
| `BRIDGE_PATH` | 常量 | 20 |  |
| `REJECT_CLOSE_CODE` | 常量 | 21 |  |
| `TOKEN_BYTES` | 常量 | 22 |  |
| `NOT_CONNECTED_ERROR` | 常量 | 23 |  |
| `SOURCE_EXTENSION_DIR` | 常量 | 27 | 插件自带的扩展代码：同步到稳定目录的源头，换版后由它刷新。 |
| `CONNECTOR_VERSION` | 常量 | 29 | 连接器版本：和 connector/client.mjs 对 MCP 报的版本一致；状态帧据此认出旧连接器。 |
| `DEFAULT_SAVE_DIR` | 常量 | 31 | 找不到风的数据文件夹时，回答和口令/配对才回老地方。 |
| `DATA_MY_DIR_NAME` | 常量 | 33 | 用户自己的东西所在的「我的」：放规则、记忆、项目资料；程序不往里写（唯一例外是 Gemini 回答，见下）。 |
| `MY_GEMINI_DIR_NAME` | 常量 | 35 | 「我的」下面 Gemini 回答的默认目录名。 |
| `PACKAGED_DATA_ROOT_NAME` | 常量 | 37 | 打包后数据文件夹名，和 apps/shell/src/data-root.ts 同一套。 |
| `DEV_DATA_ROOT_NAME` | 常量 | 39 | 开发时数据文件夹名，和 apps/shell/src/data-root.ts 同一套。 |
| `PROGRAM_DIR_NAME` | 常量 | 41 | 便携版「程序」文件夹名，和 apps/shell/src/portable-layout.ts 同一套。 |
| `DATA_SETTINGS_DIR_NAME` | 常量 | 43 | 风的数据文件夹下面的「设置」：和 apps/shell/src/data-root.ts 同一布局。 |
| `DATA_PLUGIN_DIR_NAME` | 常量 | 45 | 「设置」下面的「插件数据」，再下面按插件编号分一层。 |
| `EXTENSION_SUBDIR_NAME` | 常量 | 47 | 插件数据里放扩展的那一层：<数据>/设置/插件数据/gemini-bridge/扩展。 |
| `EXTENSION_PACKAGE_NAME` | 常量 | 48 |  |
| `EXTENSION_HOME_NAME` | 常量 | 50 | 没有风时的回落：扩展目录在口令旁边的这两段下面。 |
| `dataFolderStateDir(dataFolder)` | 函数 | 53 | 风的数据文件夹下面、这个插件自己管的数据层（口令、配对、扩展）：设置/插件数据/gemini-bridge。 |
| `dataFolderExtensionDir(dataFolder)` | 函数 | 61 | 扩展的稳定目录：在风的数据文件夹里，Chrome 加载这一份，配对文件（src/bootstrap.js）也落在这儿。便携版的数据跟着风走，扩展就不落到 C 盘用户目录；换版只换「程序」，碰不到它。 |
| `dataFolderMyGeminiDir(dataFolder)` | 函数 | 69 | 风的用户默认回答目录：我的/Gemini。按规格，Gemini 回答默认落这里；口令和配对仍在 dataFolderStateDir，不跟着进「我的」。 |
| `extensionHomeDir(saveDir)` | 函数 | 74 | 没有风的数据文件夹时的回落：扩展跟口令放同一处。 |
| `dataFolderFromEnv(env)` | 函数 | 79 | 风的数据文件夹：风拉起连接器时随环境带下来；单独跑连接器时没有。 |
| `findDataFolder(env, options)` | 函数 | 90 | 照风找数据文件夹的同一办法补上没带 FENG_DATA_DIR 的那一路：打包后 exe 在「程序」里，数据在上一级的 数据\；平铺版在 exe 旁边的 数据\；开发时在仓库根目录下的 运行数据\（仓库根由连接器自身位置推）。都找不到才回 undefined。 options 只给单测注入，运行时用当前的 exe 和连接器位置。 |
| `defaultSaveDir(env, options)` | 函数 | 107 | 默认回答目录：先找风的数据文件夹，找到就是 我的/Gemini，找不到才用 Documents\Gemini。 |
| `defaultStateDir(env, options)` | 函数 | 113 | 默认口令/配对目录：找到风的数据文件夹就是 设置/插件数据/gemini-bridge，找不到才用 Documents\Gemini。 |
| `parseConfig(argv, env)` | 函数 | 128 |  |
| `tokenPath(stateDir)` | 函数 | 170 |  |
| `pluginSettingsPath(stateDir)` | 函数 | 178 | 插件设置（风设置页的开关写，连接器每次交题读）：keepChats 为 true 时用完留着 Gemini 里的会话；默认 false = 用完当即删掉，避免堆积自动化查询会话，需要留存可在设置里开启。 |
| `loadKeepChats(stateDir, env)` | 函数 | 183 | 用完留不留会话：GEMINI_KEEP_CHATS 给了就照它（1/true/yes/on 为留），否则读设置文件，读不到按默认删。 |
| `PORT_FALLBACK_SPAN` | 常量 | 198 | 默认端口被别的程序占着时最多往后试这么多个空端口。 |
| `portRecordPath(stateDir)` | 函数 | 204 | 这份数据在用的端口：默认 18765 被别的程序占着时，连接器自己换到空端口并记在这里，扩展照配对文件、同一台电脑上的其它连接器和风的设置页照这份记录找过来，用户不用设。 |
| `loadRecordedPort(stateDir)` | 函数 | 208 |  |
| `saveRecordedPort(stateDir, port)` | 函数 | 221 |  |
| `loadOrCreateToken(stateDir)` | 函数 | 240 |  |
| `pairedExtensionPath(stateDir)` | 函数 | 256 | 配对记录：和口令放同一个目录，记下首次连上的扩展来源。记录里连口令一起存，换口令后旧记录按 token 失配自动作废，下次连接重新配对。 |
| `loadPairedExtension(stateDir)` | 函数 | 260 |  |
| `savePairedExtension(stateDir, token, extensionId)` | 函数 | 279 |  |
| `writeBootstrap(extensionDir, port, token)` | 函数 | 288 |  |
| `buildStamp(version, fingerprint)` | 函数 | 327 | 握手比对用的代码版本：清单版本加代码指纹，「1.0.0.3+abc123def456」。只比清单版本不够：稳定目录里的清单丢了（被删、写坏），计数就从 1.0.0.1 重数，正好撞上 Chrome 里旧代码当年的版本号，握手会误当成新代码已生效；带上指纹，代码不同就对不上。 |
| `sameCodeBuild(a, b)` | 函数 | 339 | 两个代码版本（「清单版本+代码指纹」）是不是同一份代码：两边都带指纹就只比指纹，不比清单版本。清单版本只是逼 Chrome 重新注册用的计数，会因为稳定目录的清单被重写而回退（2026-12-15 冷启动：Chrome 报 1.0.0.4+b998d42a6b47，稳定目录是 1.0.0.1+b998d42a6b47，同一份代码被当成旧代码，白白重载一次，还提示用户重启 Chrome）。缺指纹的老写法照旧整串比。 |
| `writeBuildFile(extensionDir, build)` | 函数 | 353 | 写稳定目录的 src/build.js：self.FENG_BUILD = '<版本>+<指纹>'。内容没变不重写。 |
| `extensionIdOf(extensionDir)` | 函数 | 363 | 按清单里固定的 key 算扩展编号（Chrome 的算法：公钥 SHA-256 前 32 位十六进制换成 a–p）。 |
| `reloadPageUrl(extensionDir)` | 函数 | 375 | 换新代码页：Chrome 还在跑旧后台代码时，下次后台开 Chrome 拿它当起始页，让扩展重载换新。 |
| `RELOAD_DEFERRED_TYPE` | 常量 | 384 | 扩展手上有题、先不重载时回给连接器的那一帧的类型：连接器记下来，等题收完再补发 reload。扩展的 service-worker.js 是普通脚本、引不了这里，那边同名常量 RELOAD_DEFERRED_TYPE 照这个值写。 |
| `runningBuildPath(stateDir)` | 函数 | 387 | 记下 Chrome 里确实已经在跑的扩展代码版本（握手报上来的，版本加指纹），没跑上新版时下次开浏览器先换新。 |
| `loadRunningBuild(stateDir)` | 函数 | 391 |  |
| `saveRunningBuild(stateDir, version)` | 函数 | 399 |  |
| `extensionFingerprint(sourceDir)` | 函数 | 408 | 扩展代码指纹：源目录里除配对文件外每个文件的相对路径和内容，按路径排好取 SHA-256 前 12 位。 |
| `nextExtensionVersion(sourceVersion, previous, fingerprint)` | 函数 | 444 | 稳定目录里清单的版本：源清单版本后面加一段计数（1.0.0 → 1.0.0.N），代码指纹变了 N 加一。 Chrome 对版本号没变的解包扩展，重开浏览器也一直用注册时缓存的后台脚本（2026-12-09 实测：12-07 加的流水转发到 12-09 还没生效），版本一变才按新代码重新注册。 |
| `syncExtension(sourceDir, targetDir)` | 函数 | 458 | 把插件自带的扩展代码同步到稳定目录：换版只换「程序」里那份，稳定目录里的代码按新版刷新，配对文件原样留着。只覆盖内容变了的同名文件，不删稳定目录里多出来的东西。 |
| `sanitizeFileNamePart(text)` | 函数 | 522 |  |
| `isSite(value)` | 函数 | 536 |  |
| `siteLabel(site)` | 函数 | 541 | 文件名前缀和 Markdown 标题用的站名。 |
| `markdownPath(saveDir, prompt, now, site)` | 函数 | 545 |  |
| `saveAnswer(saveDir, fields, now)` | 函数 | 559 |  |

### `connector/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `resolveConnectorEnv(env)` | 函数 | 137 | 起连接器用的环境：风拉起连接器时带着 FENG_DATA_DIR，照它；没带就问浏览器实际加载的扩展在哪，认出已装风的数据文件夹就补成 FENG_DATA_DIR 用；都认不出来原样交回去，让 config.mjs 照老规矩回落（开发时的 运行数据、否则 Documents\\Gemini）。 |
| `fallbackNotice(stateDir)` | 函数 | 162 | 没认出已装风的数据文件夹时说一句：这次配对写到了哪儿、怎么改。 |
| `main()` | 函数 | 171 |  |

### `connector/mcp.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `TOOLS` | 常量 | 14 | 给模型用的工具表：交题、取编号瞄一眼、盯写完、审深度研究的拟定方案。 |

### `extension/src/ai-mode-content.js`

### `extension/src/attach.js`

### `extension/src/content.js`

风 · Gemini 助手 —— 页面内容脚本收到 service worker 的 ask：等输入框、填全文、点发送，等回答写完回 answer。深度研究是两段交互：先把 Gemini 拟定的方案回给调用方审核（plan），收到 plan-action 的 start 才点「开始研究」等最终报告，revise 则把意见发回同一会话等新方案。所有页面选择器集中在下面的 SELECTORS，Gemini 改版只改这一处。

### `extension/src/page-visible.js`

### `extension/src/reload.js`

### `extension/src/service-worker.js`

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `GEMINI_BRIDGE_PATH` | 常量 | 24 |  |
| `REJECT_CLOSE_CODE` | 常量 | 25 |  |
| `CONNECTED_FILE` | 常量 | 36 | 「连上过」标记落在插件私有数据目录；相对路径由 ctx.fs 按 dataDir 解析。 |
| `connectorEntryOf(pluginDir)` | 函数 | 47 | 设置页「给 AI 客户端接上连接器」那步要显示的入口：连接器程序的绝对路径。 |
| `extensionDirOf(dataFolder, saveDir)` | 函数 | 81 | 扩展稳定目录：dataFolder 是风的数据文件夹；找不到时回落到口令旁边，和连接器同一口径。 |
| `bootstrapPaths(extensionDir)` | 函数 | 87 | 引导文件位置只留纯计算；写盘由连接器负责，风这边不再改写引导文件。 |
| `default(ctx, resources)` | 函数 | 104 |  |
