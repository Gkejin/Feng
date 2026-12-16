# model-services

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`plugins/model-services`（包名 `@feng/plugin-model-services`）

你自己接入模型服务商、填密钥、给主会话和风这个成员各挑一个模型，风和成员就用你接的模型跑；不用自己接模型的用户可以把整个插件关掉，风照默认走。设置页那一节画在哪在本体（`apps/ui/src/components/settings/ModelServices.tsx`），插件只做后端和命令；密钥明文一直留在本体，插件只拿得到「存没存」「末几位」和测连通的结果。

## 功能

出处：[docs/功能/model-services.json](../../功能/model-services.json)。

| 功能 | 入口 | 端到端 | 手测 |
| --- | --- | --- | --- |
| 模型服务管理：添加与删除 Anthropic 或 OpenAI 兼容服务商，API 密钥由外壳加密存储只露末尾四位 | 设置页「模型服务」一节 | `model-services.spec.ts` | 无 |
| 模型服务测连通与按角色选模型：拉取模型列表测连通，分别为风成员、主会话和资料库语义检索指定模型 | 设置页「模型服务」一节 | `model-services.spec.ts` | 无 |

## 要点

- 接入服务商：`server/index.mjs` 的 `saveService` 收一条服务：名称、类型（Anthropic 或 OpenAI 兼容）、地址、可挑的模型列表、启用开关，缺一样或类型不对就退回并说明；地址结尾的斜杠和 Anthropic 多写的 `/v1` 由 `parseModelServices` 顺手抹平，请求时统一补，省得用户照着各家文档填错
- 新建编号与密钥编号：新建时编号按名字生成、撞了加序号（`newServiceId`），密钥编号由后端取「已有的最大值加一」（`nextSecretRef`）；改服务沿用原编号，编号传不进来，界面也就改不坏指向它的选用
- 清单坏了不拖垮整页：`buildView` 走 `parseModelServices`：编号不合规、类型不认识、地址不是 http(s)、密钥编号坏掉的条目跳过并写清是第几条为什么，编号或密钥编号重复的留前面那条，其余照常列出（`packages/contracts/src/model-services.ts`）
- 填密钥但插件不碰明文：新密钥只走外壳专用通道，插件侧连 `setKey` 都只回一句「新密钥只在外壳保存，不经插件命令」（`server/commands.mjs`）；插件要用的「存没存」「清掉」「测一下」都经 `askHost` 请本体代办（`server/index.mjs` 的 `createDeps` 与 `secretHost`），只传服务编号和模型名，回包只有状态和掩码末几位，明文从头到尾不在插件进程里
- 测连通、顺手取模型列表：`testService` 请本体领明文发一次请求，插件只拿 `{ ok, models, reason }`；请求只列模型、从不发提示词，所以点一下不花额度（`modelListRequest`）；地址不走 https 以外、密钥不对、地址不对、限流、服务商出错各给人话，不回显服务商原文免得带出密钥片段（`modelListFailure`）
- 给成员挑模型：`chooseModel` 给三处各存一条「服务编号/模型名」：主会话用哪个（`butler.model`）、风这个成员用哪个（`feng.model`）、知识问答按意思找用哪个嵌入模型（`knowledge.embeddingModel`）；空串就是回到默认，认不出的、服务关了的、模型不在清单里的当场退回；知识问答只认 OpenAI 兼容服务，因为 Anthropic 没有算向量的接口（`resolveModelChoice`）
- 删服务连带清干净：`removeService` 先请本体清密钥再删清单，指向它的主会话和风选用一并清空，不留「选了一个不存在的服务」这种半截状态
- 风和主会话的启动配置同步：`server/feng-launch.mjs` 的 `resolveFengLaunch` 按设置算出风、主会话两位各自的接口、地址和模型，`apiKey` 故意留空，由外壳按服务编号补明文后再推给基座；没选的那位给 null，意思就是清掉、走默认的 Magpie 路由组；基座重连或模型设置变了外壳发一条 `fengLaunch` 命令就能重算
- 命令进、状态出：`server/commands.mjs` 只认八个操作（列清单、保存、删除、设密钥、清密钥、测连通、选用、重算启动），别的回「不认识这个操作」；外壳给的 `requestId` 原样回显，结果放在 `result` 里，失败发一条带原因的 `model-services/state` 而不往外抛——宿主用 emit 不 await 监听器，抛出去只会变成没人接的错误
- 对外服务与随手卸载：`server/index.mjs` 的 `apply` 提供 `service`，除 `handle` 外还能直接叫 `list`/`save`/`remove`/`clearKey`/`test`/`choose`/`fengLaunch`，传编号字符串也行；关插件时收回 `provide` 和命令监听，重复释放不再动第二次，符合插件热加载的要求
- 按意思找能用的嵌入：插件挑好的嵌入模型由知识问答插件真去算向量：`packages/contracts/src/model-services.ts` 的 `embeddingRequest` 按每批 32 条调 OpenAI 兼容的 `/embeddings`，`embeddingsFrom` 按 index 取回向量、条数对不上就当作没取到，失败同样是按状态码给人话
- 添加模型服务照 Magpie 接入页的顺序：类型一排 OpenAI 兼容在前、默认选它，类型下面一句说明它是哪种写法；接着直接摆 Base URL、API 密钥、不用密钥、连接并取模型、要用的模型、示例（按类型写出风实际请求的接口，如 `POST …/chat/completions`）、名字。密钥存过以后框里不清空、提示写「已存 ····末四位」；新建时为测连通先存过一次的服务，点取消就连同密钥撤回，列表里不留没点保存的。只列外壳真能接的两种类型，Responses、Gemini 这类后端不认的写法不摆（走查 74）
- 知识问答选「和风一样」（`knowledge.chatModel`）：契约 `KNOWLEDGE_CHAT_REUSE_FENG` 就是 `feng`，空串表示只建索引；老版本存的 `feng` 和大小写、空格不一的写法由 `knowledgeChatChoiceOf` 在读的时候一律认成「和风一样」，设置不用迁移，服务端列表、选用和设置页三处都走它（`packages/contracts/src/model-services.ts`）

## 计划开发

- 暂无

用法与结构详见 [docs/模块/model-services.md](../../../docs/模块/model-services.md)。

## 插件清单

| 项 | 值 |
| --- | --- |
| 名称 | 模型服务 |
| 后端入口 | `server/index.mjs` |
| 前端入口 | 无 |
| 提供的服务 | `service` |
| 要用的服务 | `settings:service`、`butler:secret` |
| 权限 | `host:modelServicesSecret` |
| 插槽 | 无 |
| 派活命令 | 无 |

## 事件

发出的事件（`ctx.emit`）：

- `model-services/state`（`server/commands.mjs:42`）

订阅的事件（`ctx.on`）：

- `model-services/command`（`server/index.mjs:412`）

## 文件

### `server/commands.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `MODEL_SERVICES_PLUGIN_ID` | 常量 | 8 |  |
| `MODEL_SERVICES_COMMAND_EVENT` | 常量 | 9 |  |
| `MODEL_SERVICES_STATE_EVENT` | 常量 | 10 |  |
| `handleModelServicesCommand(ctx, service, payload)` | 函数 | 52 | 处理一条模型服务命令：先按旧 IPC 的口径认 op，再转给 service。结果按事件回执的惯例放在 result 里；失败发一条带错误文案的状态，不往外抛（宿主用 cordis emit 不会 await 监听器，抛出去只会变成无人接的拒绝）。 setKey 即使误送进来也只回错误，绝不转给服务、绝不碰明文。 |

### `server/feng-launch.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `FENG_LAUNCH_OP` | 常量 | 15 |  |
| `resolveFengLaunch(values, role)` | 函数 | 22 | 算出一位的启动配置；apiKey 恒为空，外壳按 serviceId 补明文后才推。 |
| `buildFengLaunchPayload(values)` | 函数 | 39 | 按基座认的顺序列出两位：null 表示清掉，风走默认。 |

### `server/index.mjs`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `buildModelListRequest(type, baseUrl, apiKey)` | 函数 | 148 | 只拼模型列表请求；明文只在本体测服务时用，插件侧只留这个纯构造函数。 |
| `handleModelServicesCommand(payload, deps)` | 函数 | 336 | 同一个入口承接所有操作；每个 op 自己校验参数，坏数据一律拒绝并说明。 |
| `default(ctx, resources)` | 函数 | 358 |  |
