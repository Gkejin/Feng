# 代码结构

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

风是 Electron 桌面应用：主进程（壳）拉起基座，基座按插件清单装插件，插件之间只经服务和事件往来；界面是 React，插件的界面在里面占位。下面按应用、包、插件列出每一块做什么，点进去看每个文件的说明和导出。

## 已实现

- **基座**：Electron 壳拉起基座，基座扫描清单装卸插件；插件经约定的服务和消息协作，后端放进独立进程，支持运行中装卸与热重载，关掉时释放进程、监听、定时器和文件占用。
- **后台服务**：基座脱离窗口常驻，关掉窗口后台照跑；同一个数据文件夹只起一个基座，地址和令牌写进运行时文件；MCP 和命令行连不上后台时自动拉起（设 `FENG_NO_AUTOSTART=1` 则只连已有后台），窗口打开时先连已在跑的后台、没有才起；关停前先收手，停止派新活、等在跑的轮次落盘再退。
- **群聊与界面**：React 三栏界面、群和会话、消息时间线、执行条、审批卡、任务清单、设置页、资料库、预览窗格和主题切换。
- **成员与执行**：Claude、Codex、Marvis 和内置辅助蜂群「风」经 ACP 或专用适配接入，Claude 由风直接拉起用户自己装的、原样不改的官方 claude 程序，用户在里面登自己的账号；有体检、审批闸门、派活规则、任务中心（每件能导出单件任务资料包；界面有「新任务」入口，就地展开写一句就能发，写得粗的交给主助手补全）、工作副本、定时任务和用量记录；工作副本写入快照可进统一撤回面板，危险档走审批，已合并改动明确标成不可回滚。任务中心也接给外面的 AI（Claude Code 这类）用：风开着时实时进出；风没开时能只读看任务，发布、改、作废、验收、退回、换人先记进数据文件夹「设置/任务中心待写.jsonl」，风下次打开自动补写。Gemini 网页版：改由谷歌 Chrome 里的风扩展接（在做），内置窗口因谷歌拒绝内嵌登录已删。Magpie：设置里「用 Magpie 换模型」复制插件文件夹位置，在 Magpie 里导入后风出现在它的智能体列表。Marvis 自动确认：风开着时，Marvis 里等你点的确认卡（你自己开的对话也算）由风自动点掉，你正看着时只点眼前这个对话，Marvis 窗口顶上挂着「风在帮你自动确认」；成员页「用风打开 Marvis」带上风连得上的方式打开它。
- **模型服务**：设置里接 Anthropic、OpenAI 兼容的模型服务，API 密钥由外壳加密保存、不回界面也不进日志，测连通只列模型不花额度；风成员和管家各自选用，没选就走默认。
- **资料库**：笔记关联成网、相关笔记跳转、图片按颜色和风格搜；问答先找出原文段落再交给管家答，按字面和按意思两路合排再用 RRF 合并（意思那路默认用本机 bge-small-zh 向量检索，向量只存本机，发出去的段落先打码；换模型或维度变了自动重建向量表）；各家 AI 经任务中心那条线也能搜笔记、读原文。
- **记忆与诊断**：本地知识库索引、三层记忆、按成员勾选规则、记忆面板、会话复查、引用、记忆远程 Git 同步（自填仓库地址、自动或手动推送、按步骤报错）、ACP 流量记录、管家和审计导出。第一次打开时「数据\我的」里有自己的记忆就直接接上；空的问一句，选自己已有的记忆文件夹，或建一份空白的（规则放「记忆」、自己接入的 MCP 放「MCP」）。
- **风改自己**：有源码的，派风改 Feng 源码，验收通过、改动并回去以后风排队跑整轮检查再出新版，「关于与更新」和任务中心里看得到在出、出好了还是没出成（说清卡在哪一步，能再出一次）；没源码的，风把插件写进「数据\设置\插件」、主题写进「数据\设置\主题」，第一次见到的插件在设置里打开才装，装上后改了代码自己重载，主题在「外观」里选、改了几秒内换上。风自带「改风」技能写清两条路怎么做；派活起风时还把「我的」里的技能和自己接入的 MCP 一起交给它。
- **辅助蜂群「风」**：工具开关、PTC 式 `run_code`、会话续接、上下文压缩、复读与空回复兜底、请求上限、MCP 官方 SDK 接入和自检；详见 [apps/风](apps/风/README.md)。
- **便携版与一键更新**：解压即用，根目录只有几十 KB 的启动器 `风.exe`、程序文件夹 `程序/` 和用户的 `数据/`；风自己查新版（也能设成手动），在后台拼好新版并逐个核校验值，重启时启动器整夹换上，新版起不来自动换回旧版；相对上一版只取改过的文件，更新全程不碰 `数据/`；首次打开建管家群并跑体检。详见 [启动器](apps/启动器/README.md)。

## 计划开发

- 刚开机第一次打开要 70 秒以上：把基座和各插件后端用 esbuild 打成单文件，少读几千个小文件（Electron 官方性能文档第 7 节的做法，VS Code 也这样做）。
- 托盘拆分：关界面和退出后台分开做。
- 开机只起后台，不弹窗口。
- 换版收手的启动器那一头：启动器换版前先请后台收手、超时再强杀，这一头还没接上。
- 各模块自己的后续项写在各自的 README 里。

## 应用

| 名称 | 位置 | 做什么 |
| --- | --- | --- |
| [base](应用/base.md) | `apps/base` | 基座：装卸插件、在插件之间传消息，给插件提供存档、定时器、受控执行这些共用服务 |
| [shell](应用/shell.md) | `apps/shell` | Electron 主进程：开窗口和托盘、拉起基座，把界面发来的命令按白名单转给插件 |
| [ui](应用/ui.md) | `apps/ui` | 主窗口界面：React 写的三栏布局，插件的界面在里面占位 |
| [知识库](应用/知识库.md) | `apps/知识库` | 本地知识库的索引引擎：扫描 Markdown、按标题切块、写入 SQLite FTS5 |
| [风](应用/风.md) | `apps/风` | 风：应用内置的辅助蜂群智能体，从 pi 1.5.2 改出，系统提示词照「系统提示词.json」拼，工具按设置开关 |

## 包

| 名称 | 位置 | 做什么 |
| --- | --- | --- |
| [agent-core](包/agent-core.md) | `packages/agent-core` | Agent 循环内核：风的智能体循环与类型，从 pi 1.5.2 改出，供各应用共用。 |
| [contracts](包/contracts.md) | `packages/contracts` | 各部分共用的类型、事件名和服务名，改了这里就是改了插件之间的约定 |
| [job-object](包/job-object.md) | `packages/job-object` | Windows 作业对象：成员和插件拉起的子进程跟着父进程一起结束，不留孤儿进程 |
| [redact](包/redact.md) | `packages/redact` | 日志和界面文字里的密钥打码，规则照 gitleaks |
| [store](包/store.md) | `packages/store` | SQLite 存档和迁移：群、审批、设置、记忆、派活规则、工作副本、任务中心各表的读写 |
| [usage](包/usage.md) | `packages/usage` | 用量口径共用的纯函数：按本地日期归日、金额文案 |

## 插件

| 插件 | 做什么 | 提供的服务 | 要用的服务 |
| --- | --- | --- | --- |
| [acp-driver](插件/acp-driver.md) | 通过 stdio 上的 JSON-RPC 管理 ACP 成员进程、会话和轮次。 | 无 | `member-registry:registry` |
| [approvals](插件/approvals.md) | 集中管理成员危险动作的审批卡。 | 无 | `approvals:store` |
| [butler](插件/butler.md) | 管家的修复工具和确认流程。 | `allowlist` | `settings:service`、`butler:secret` |
| [canvas](插件/canvas.md) | 左栏底部一个「画布」入口，打开是一整页无限画布：写字块、放图片、拉线连起来，图片能裁剪、按想要的格式和倍率导到文件夹，改动自己存好。 | `service` | `settings:service` |
| [dispatch](插件/dispatch.md) | 把任务中心里能领的活替成员领出来、起会话做完再交回去：挑人、名额、出稿、停下、卡死收尾、停摆判定和给各角色的 MCP 工具都在这，是任务中心真正干活的发动机。 | `service` | `member-registry:registry`、`settings:service`、`worktrees:store` |
| [dispatch-rules](插件/dispatch-rules.md) | 按任务标签、成员规则和并发情况计算派给谁、用什么模型，并给出中文理由。 | `service` | `dispatch-rules:store` |
| [gemini-bridge](插件/gemini-bridge.md) | 装上风自带的 Chrome 扩展后，风就能用你自己的 Gemini 网页版账号帮你提问、做深度研究并取回答案，不花额外的钱，也不用把密码交给风。 | `service` | 无 |
| [groups](插件/groups.md) | 管理群、会话、消息和群工作区。 | 无 | `groups:store` |
| [guard](插件/guard.md) | 给成员干的活装一道闸门：成员一碰到删除、强杀进程、`git push`、改全局配置、碰敏感文件、联网外发这类动作，当场拦下、写清楚为什么，并强制送进审批，不能悄悄执行。 | 无 | `settings:service` |
| [health](插件/health.md) | 按需检查应用、数据目录、Git、注册表中的已知成员和管家模型，逐行返回结论、修法与原始输出。 | `report` | 无 |
| [knowledge](插件/knowledge.md) | 把你定的一个文件夹里的笔记、图片和设计稿收进来，在本机按 SQLite 全文加标题索引找到最相关的原文，点开就能看；字面命中不足或点名 smart 时按需请主力对话模型扩词重排，问答也走同一位模型；各家 AI 和管家都能照你定的资料文件夹查笔记、读原文。 | `service` | `settings:service`、`butler:secret`、`model-services:service` |
| [leak-check](插件/leak-check.md) | 只给验收脚本 `npx pnpm verify:leak` 用，平时不启动——环境变量 `FENG_LEAK_CHECK` 没被脚本置成 `1` 时它直接返回，不占任何资源。 | 无 | 无 |
| [magpie-agent](插件/magpie-agent.md) | 让风出现在 Magpie 的智能体列表里，在 Magpie 里给风换模型。 | 无 | 无 |
| [member-antigravity](插件/member-antigravity.md) | Antigravity 成员：会话彻底删掉后清掉它为用户目录里这个会话文件夹存的对话记录 | `service` | 无 |
| [member-claude](插件/member-claude.md) | Claude 成员：风自己的 ACP 端拉起原样不改的官方 claude，登录体检命令和输出解析，删会话时清自己的对话记录 | 无 | 无 |
| [member-codex](插件/member-codex.md) | Codex 成员：生成 codex exec 的无界面启动参数、登录体检命令，解析命令输出，删会话时清自己的对话记录 | 无 | 无 |
| [member-feng](插件/member-feng.md) | 把自建辅助蜂群「风」接进群聊：起风自己的 ACP 端、登记成员，并在设置页读写风的系统提示词、开关风能接的外部工具。 | `service` | 无 |
| [member-marvis](插件/member-marvis.md) | 只经驱动接口用本机调试端口驱动用户自己开的 Marvis 界面完成派活、取回答和确认；成员本身没有独立界面，成员状态、确认卡和通知都走基座成员栏、审批队列与通知中心。 | `service` | `settings:service`、`member-registry:registry` |
| [member-registry](插件/member-registry.md) | 成员注册表：登记有哪些成员、各自怎么启动，派活和设置页都从这里认成员 | `registry` | 无 |
| [memory](插件/memory.md) | 记忆管理：便签读写、撤销、容量、首句拼装、引用回链、同步、体检与会话复盘。 | `citations`、`compose` | `memory:store`、`memory:rules`、`settings:service` |
| [model-services](插件/model-services.md) | 你自己接入模型服务商、填密钥、给管家和风各挑一个模型，风和成员就用你接的模型跑；不用自己接模型的用户可以把整个插件关掉，风照默认走。 | `service` | `settings:service`、`butler:secret` |
| [novel](插件/novel.md) | 左栏一个「写小说」入口，打开是一整页写作台：先定设定集和大纲，再按场景卡一场一场写，写完自动查前后矛盾和 AI 腔，定稿后把这一章带来的变化记回设定集。 | `service` | `settings:service` |
| [plugin-host](插件/plugin-host.md) | 插件宿主进程：基座把每个插件的后端放进单独的进程里跑，进程被杀时插件开的东西跟着消失 | 无 | 无 |
| [projects](插件/projects.md) | 左栏底部插件组一个「项目」入口，打开是一整页项目清单：登记电脑上任意位置的「开源项目」和「私人项目」，源码留在原处不搬动，风只记位置、分类和规矩；派活、工作副本这些插件按路径查分类，开源项目自动附加公开红线、并回前挡隐私。 | `registry` | 无 |
| [quick-memo](插件/quick-memo.md) | 任何软件里按快捷键（默认 Alt+Shift+N）、点托盘「随手记」或桌面边缘的小按钮，弹出一个置顶小框记一笔；回头在左栏插件组的「随手记」整页里筛选、编辑、汇总、转成任务。 | `service` | 无 |
| [render-run](插件/render-run.md) | 执行条的数据：把成员的 ACP 事件整理成一步步的执行记录，带还原、编辑重发、按步重跑 | 无 | 无 |
| [sample-panel](插件/sample-panel.md) | 示例面板是装卸、热加载和壳侧假事件的验收夹具：只做能被观察、能卸干净的最小能力，不接成员、不建库、不写群聊。 | `samplePanel` | 无 |
| [schedule](插件/schedule.md) | 定时任务：你定好「几点、做什么、派给谁」，到点风就自动把这件事派给那位成员干；电脑关着或睡着了错过的，开机或醒来按你选的规矩补上。 | 无 | `dispatch:service`、`dispatch:schedules-store` |
| [session-cleanup](插件/session-cleanup.md) | 设置页里的「清理帮手对话」：每天自动把派活用过、已经不用的帮手对话清掉，也能自己挑几条马上清；只碰风和 Marvis 干活留下的对话，用户在群里跟风聊天留下的会话和别的对话不列也不碰。 | `receipts` | `member-feng:service`、`member-antigravity:service`、`member-marvis:service` |
| [settings](插件/settings.md) | settings 只把设置项的分组、schema 和深链声明给宿主。 | `declarations` | 无 |
| [task-board](插件/task-board.md) | 任务中心整页（左栏底「任务中心」或命令面板「打开任务中心」进）：所有任务在一处看，要你处理的、卡住的、谁在做、排队的、做完的都实时。 | `center` | `task-center:store`、`settings:service` |
| [ui-frame](插件/ui-frame.md) | ui-frame 把 iframe 面板声明给宿主、提供插件侧消息桥 SDK，并承载提示词模板库和总体状态两件事：后端存模板、算状态，进程内界面（`client/ui/`）把状态画进底部状态栏、把模板交给设置页和输入框。 | `slots` | 无 |
| [undo-center](插件/undo-center.md) | 把工作副本的改动、恢复点、记忆撤回和归档对话放在一个对话框里看和撤；两个撤回引擎留在各自的插件，这里只经命令调它们。 | 无 | 无 |
| [worktrees](插件/worktrees.md) | 给改代码的活单独开一份工作副本，让成员在里面动手，主项目不被半成品弄脏；做完能看改动、并回去，也能在窗口内撤回、过期自动清理。 | 无 | `worktrees:store` |
