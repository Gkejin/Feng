# agent-core

<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->

位置：`packages/agent-core`（包名 `@feng/agent-core`）

Agent 循环内核：风的智能体循环与类型，从 pi 1.5.2 改出，供各应用共用。

## 文件

### `src/agent-loop.ts`

Agent loop that works with AgentMessage throughout. Transforms to Message[] only at the LLM call boundary.

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `AgentEventSink` | 类型 | 37 |  |
| `DEFAULT_AGENT_IDENTITY` | 常量 | 43 | Request identity of agent loops: pi-ai's defaults with provider attribution to pi. `AgentLoopConfig.identity` overrides it field by field. |
| `agentLoop(prompts, context, config, signal, streamFn)` | 函数 | 62 | Start an agent loop with a new prompt message. The prompt is added to the context and events are emitted for it. |
| `agentLoopContinue(context, config, signal, streamFn)` | 函数 | 95 | Continue an agent loop from the current context without adding a new message. Used for retries - context already has user message or tool results. |
| `runAgentLoop(prompts, context, config, emit, signal, streamFn)` | 函数 | 126 |  |
| `runAgentLoopContinue(context, config, emit, signal, streamFn)` | 函数 | 159 |  |
| `ToolCallHooks` | 类型 | 766 | The `beforeToolCall` and `afterToolCall` hooks of {@link AgentLoopConfig}. |
| `RunToolCallOptions` | 接口 | 880 | Options for {@link runToolCall}. |
| `runToolCall(toolCall, options)` | 函数 | 901 | Run one tool call through the same steps as a model-issued call: argument preparation, schema validation, `beforeToolCall`, execution, and `afterToolCall`. Emits no events and adds no messages. Tools that call other tools use this so the hooks (for example permission checks) apply to those calls too. |

### `src/agent.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `QueueMode` | 转出 | 37 | 从 ./types.ts |
| `AgentInitialState` | 类型 | 82 | Initial state for {@link Agent}. `systemPrompt` and `tools` become the leading system message unless `messages` already starts with one. |
| `AgentOptions` | 接口 | 121 | Options for constructing an {@link Agent}. |
| `Agent` | 类 | 206 | Stateful wrapper around the low-level agent loop. |

### `src/index.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `Agent` | 转出 | 7 | 从 ./agent.ts |
| `agentLoop、agentLoopContinue、runAgentLoop、runAgentLoopContinue、runToolCall` | 转出 | 8 | 从 ./agent-loop.ts |
| `EMPTY_PROJECT_RULES、PROJECT_RULES_FILE、PROJECT_RULES_MAX_BYTES、collectProjectRules、findRepoRoot、projectRuleDirs` | 转出 | 15 | 从 ./project-rules.ts |
| `ProjectRuleFile、ProjectRules` | 转出 | 23 | 从 ./project-rules.ts |
| `streamProxy` | 转出 | 24 | 从 ./proxy.ts |
| `getDefaultStreamFn、setDefaultStreamFn` | 转出 | 25 | 从 ./stream-fn.ts |
| `AgentContext、AgentEvent、AgentLoopConfig、AgentMessage、AgentState、AgentTool、AgentToolResult、AgentToolUpdateCallback、AnyAgentTool、AnyApiModel、FinishTurn、PrepareRequest、QueueMode、StreamFn、ToolExecutionMode` | 转出 | 26 | 从 ./types.ts |

### `src/project-rules.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `PROJECT_RULES_FILE` | 常量 | 10 | 沿路认的项目规则文件名，和 Codex、Claude Code 一样叫 AGENTS.md。 |
| `PROJECT_RULES_MAX_BYTES` | 常量 | 13 | 单个规则文件最多读这么多字节：再长会挤掉真正要干活的上下文，超出部分截断并注明。 |
| `ProjectRuleFile` | 接口 | 16 | 沿路读到的一份规则文件。 |
| `ProjectRules` | 接口 | 28 | 一次开会话读到的全部项目规则。 |
| `EMPTY_PROJECT_RULES` | 常量 | 35 |  |
| `findRepoRoot(start)` | 函数 | 38 | 从工作目录往上找 git 仓库根（`.git` 是目录，worktree 里是文件）；找不到返回 undefined。 |
| `projectRuleDirs(cwd)` | 函数 | 49 | 沿路要看的目录：仓库根 → 当前目录；不在仓库里就只看当前目录这一层。 |
| `collectProjectRules(cwd)` | 函数 | 99 | 读工作目录沿路的项目规则：仓库根在前、近的在后，每份前面一行出处。一份都没有就返回空串，不报错。 |

### `src/proxy.ts`

Proxy stream function for apps that route LLM calls through a server. The server manages auth and proxies requests to LLM providers.

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `ProxyAssistantMessageEvent` | 类型 | 22 | Proxy event types - server sends these with partial field stripped to reduce bandwidth. |
| `ProxyStreamOptions` | 接口 | 63 |  |
| `streamProxy(model, context, options)` | 函数 | 113 |  |

### `src/stream-fn.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `setDefaultStreamFn(streamFn)` | 函数 | 11 | Configure the fallback used by Agent and low-level loops when callers omit streamFn. |
| `getDefaultStreamFn()` | 函数 | 15 |  |

### `src/truthy-or.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `truthyOr(value, fallback)` | 函数 | 6 | Preserve the original truthy-fallback behavior without `\|\|`. |

### `src/types.ts`

| 导出 | 种类 | 行号 | 说明 |
| --- | --- | --- | --- |
| `AnyApiModel` | 类型 | 20 | Explicit, any-free replacements for pi's permissive generic defaults. |
| `AnyToolResult` | 类型 | 21 |  |
| `StreamFn` | 类型 | 37 | Stream function used by the agent loop. `Models.streamSimple` satisfies this shape. |
| `ToolExecutionMode` | 类型 | 51 | Configuration for how tool calls from a single assistant message are executed. |
| `QueueMode` | 类型 | 59 | Controls how many queued user messages are injected when the agent loop reaches a queue drain point. |
| `AgentToolCall` | 类型 | 62 | A single tool call content block emitted by an assistant message. |
| `BeforeToolCallResult` | 接口 | 70 | Result returned from `beforeToolCall`. |
| `AfterToolCallResult` | 接口 | 96 | Partial override returned from `afterToolCall`. |
| `BeforeToolCallContext` | 接口 | 111 | Context passed to `beforeToolCall`. |
| `AfterToolCallContext` | 接口 | 123 | Context passed to `afterToolCall`. |
| `AgentTurnContext` | 接口 | 139 | Context passed to completed-turn callbacks. |
| `AgentTurnDecision` | 类型 | 151 | Decision returned by {@link FinishTurn}. Returning undefined preserves normal scheduling. |
| `FinishTurn` | 类型 | 159 | Called after a completed assistant turn and all of its tool-result messages, but before `turn_end`. On a normal turn, `{ action: "continue" }` ensures one next provider request. Tool-result, steering, or follow-up scheduling can satisfy that request and adds no extra request; otherwise the loop continues once with the current context. Error and aborted responses remain hard exits. |
| `AgentLoopTurnUpdate` | 接口 | 165 | Replacement runtime state used by the agent loop before starting another provider request. |
| `PrepareRequestContext` | 接口 | 177 | Runtime state available immediately before a conversational provider request. |
| `AgentRequestUpdate` | 类型 | 184 | Replacement runtime state for the provider request being prepared. |
| `PrepareRequest` | 类型 | 190 | Called immediately before every conversational provider request, including the first. Pending messages have already been appended and emitted when this callback runs. |
| `PrepareNextTurnContext` | 类型 | 195 |  |
| `AgentLoopConfig` | 接口 | 197 |  |
| `ThinkingLevel` | 类型 | 359 | Thinking/reasoning level for models that support it. Note: "xhigh" and "max" are only supported by selected model families. Use model thinking-level metadata from |
| `CustomAgentMessages` | 接口 | 377 |  |
| `AgentMessage` | 类型 | 393 |  |
| `AgentState` | 接口 | 401 | Public agent state. |
| `AgentToolResult` | 接口 | 443 | Final or partial result produced by a tool. |
| `AgentToolCallOutcome` | 接口 | 468 | Final outcome of a tool call after hooks ran. |
| `AgentToolUpdateCallback` | 类型 | 482 | Callback used by tools to stream partial execution updates. |
| `AgentToolParams` | 类型 | 488 | The arguments type of a tool with parameter schema `TParameters`: pi-schema's `Static<TParameters>` (the builders' type, TypeBox's for the common TypeBox kinds, else `unknown`), and `unknown` for `AnyAgentTool`. |
| `AgentTool` | 接口 | 494 | Tool definition used by the agent runtime. `parameters` is any JSON Schema object; see {@link AgentToolParams} for the type `execute` receives. |
| `AnyAgentTool` | 接口 | 533 | A tool whose argument schema is opaque to the runtime; no `any` needed at call sites. |
| `AgentContext` | 接口 | 548 | Context snapshot passed into the low-level agent loop. |
| `AgentEvent` | 类型 | 562 | Events emitted by the Agent for UI updates. |
