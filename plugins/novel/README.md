# 写小说（novel）插件

左栏一个「写小说」入口，打开是一整页写作台：先定设定集和大纲，再按场景卡一场一场写，写完自动查前后矛盾和 AI 腔，定稿后把这一章带来的变化记回设定集。模型用风「设置 → 模型服务」里已经配好的服务，插件自己不碰密钥。

## 已实现

| 功能 | 现状与为什么 |
| ---- | ------------ |
| 页面入口 | `client/ui/index.ts` 用 `definePlugin` 挂到 `app.page`，图标 `pencil`；`client/ui/NovelPage.tsx` 经 `useHost()` 拿宿主，整页是 `client/ui/NovelApp.tsx`。界面只引 `react` 和 `@host`，颜色全用风的主题变量，跟着护眼、纸、墨几套主题走。 |
| 命令和回执 | `client/ui/client.ts` 经 `host.backend.command` 发 `novel.call`（带 method、params、requestId），后端 `src/feng/server.ts` 收 `novel/command`，按 `src/service/channels.ts` 的白名单分发，结果经 `novel/state` 按 requestId 回。普通调用 60 秒不回算超时，写作、审稿这类长调用 30 分钟。 |
| 64 KB 上限 | 基座 ws 单条消息不能超过 64 KB。请求和回执超过 32 KB 就切段（`novel.part` / `state.part`），`src/feng/protocol.ts` 按 requestId 拼回，切段不拆开汉字和表情；写作中的流式片段太大也切开发。 |
| 流式出字 | 后端用 `ctx.emit('novel/event', …)` 推片段、保存、分段进度、完成和出错，界面 `host.events.on('novel/event')` 收。 |
| 模型接入 | `src/feng/server.ts` 读 `model-services` 服务的清单（读不到就读设置里的 `models.services`），只认 OpenAI 兼容和 Anthropic 两种；带密钥的服务经 `askHost('modelServicesCall')` 由外壳带上密钥发出；不要密钥的 OpenAI 兼容服务（比如本机跑的模型）插件直接连，能流式、不用分段。插件的数据、日志、界面里都没有密钥。设置里选一个模型服务和模型，就是一份配置；五个角色（执笔、策划、记录员、审稿、改写）可以各用一份。 |
| 分段写长场景 | 经外壳的模型调用不流式、30 秒超时，一次写不了太长。`src/service/service.ts` 把超过「每段字数」的场景拆成几段接着写，每段都带上前文和场景卡，界面显示写到第几段。 |
| 设定集与事实账本 | 人物（带说话方式）、地点、势力、物品、概念；每个条目的事实带章节边界，写第 N 章时只给模型看第 N 章开始前成立的事实，读者还不知道的秘密单独标出（`src/core/facts.ts`）。 |
| 大纲与场景卡 | 卷、章、场景；策划可续写章纲、把一章拆成场景。场景卡写视角、地点、时间、目标、阻碍、结果、必须出现、此时不能揭示、出场人物、相关伏笔、目标字数。 |
| 上下文组装 | `src/core/context.ts` 按优先级把场景卡、设定、前文摘要、伏笔装进提示词，超了从低优先级裁；「上下文」页能看到每一项占多少 token，能钉住或去掉。 |
| 执笔 | 按场景卡写、续写、先出三个开头再挑；随时停，停下也会保存。思考过程（`<think>` 或 `reasoning_content`）不会写进正文。 |
| 检查 | `src/core/analysis/` 本地查 AI 腔（套话、模板句、高频词、直说情绪、升华结尾、句式单调、跨章复读、照抄样本）和一致性（死人说话、名单外人物、没登记的新名词、字数、漏写、提前揭示）；审稿模型找设定矛盾和视角越界；标出的句子能批量交给改写，先看改动再替换。 |
| 定稿回写 | 一章写完，记录员列出这一章带来的变化（摘要、人物状态、新条目、伏笔推进或回收），确认后才写进设定集。 |
| 版本 | 每次生成、改写、恢复都存一版（每场留最近 50 版），可查看和恢复。 |
| 用量和预算 | 每次调用记 token；配置里填了价格就算花费，可设每日上限，到了就停。 |
| 存档 | `src/store/store.ts` 只经 `ctx.fs()` 写插件数据目录下的「写小说/」：`meta.json`（模型配置、用量）、`novels/`（作品和设定）、`chapters/`（每章的场景正文）、`versions/`（历史版本）。先写临时文件再改名；改动停 0.8 秒合并写一次，关插件前写完。读到坏文件挪进 `broken/` 并记日志，其余照常打开。 |
| 装卸 | `server/index.mjs` 的 `apply` 同步登记监听，存档在后台读；卸载时停掉所有生成、写完存档再退出，可反复热装热卸。 |

## 计划开发

- 本体接线：插件要的命令通道和事件放行还不在风的本体里，见同目录外的 `feng-core-novel.patch`（契约包登记 `novel/command`、`novel/state`、`novel/event`，外壳加 `host:novel-command` 和 op 白名单，预加载加 `novelCommand`，界面宿主的 `BACKEND_CHANNELS` 加 `novel`，根 `typecheck` 加本插件的 tsconfig）。不打这份补丁，页面能打开，但发出的命令没有通道。
- 真流式：外壳的 `modelServicesCall` 现在不流式、30 秒超时，所以长场景靠分段写。外壳以后支持流式或可调超时，分段可以去掉。
- 用风自己的组件：界面现在是插件自带的一套小组件（`client/ui/kit.tsx`），以后换成宿主 kit 里对应的按钮、输入框和弹窗。
- 界面冒烟测试只在单独试用环境里跑（要 jsdom，风根目录没装），没在真实窗口里看过排版。
