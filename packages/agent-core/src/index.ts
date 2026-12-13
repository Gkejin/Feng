/**
 * @feng/agent-core 的公开入口（按「风拆包摸底」第 5.2 节收窄导出）。
 * 只导出管家与风实际用到的值与类型；内部项（DEFAULT_AGENT_IDENTITY、AgentEventSink、
 * RunToolCallOptions、ProxyAssistantMessageEvent 等）不对外，需要时再单独放开。
 */

export { Agent } from './agent.ts';
export {
  agentLoop,
  agentLoopContinue,
  runAgentLoop,
  runAgentLoopContinue,
  runToolCall,
} from './agent-loop.ts';
export {
  EMPTY_PROJECT_RULES,
  PROJECT_RULES_FILE,
  PROJECT_RULES_MAX_BYTES,
  collectProjectRules,
  findRepoRoot,
  projectRuleDirs,
} from './project-rules.ts';
export type { ProjectRuleFile, ProjectRules } from './project-rules.ts';
export { streamProxy } from './proxy.ts';
export { getDefaultStreamFn, setDefaultStreamFn } from './stream-fn.ts';
export type {
  AgentContext,
  AgentEvent,
  AgentLoopConfig,
  AgentMessage,
  AgentState,
  AgentTool,
  AgentToolResult,
  AgentToolUpdateCallback,
  AnyAgentTool,
  AnyApiModel,
  FinishTurn,
  PrepareRequest,
  QueueMode,
  StreamFn,
  ToolExecutionMode,
} from './types.ts';
