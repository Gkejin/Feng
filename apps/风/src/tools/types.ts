// 风的工具定义：只留工具真正用到的字段，顶替 pi 的 extensions/types.ts（2358 行，大半是插件和终端界面用的）。
import type { ConstrainedSamplingConfig } from '@earendil-works/pi-ai';
import type { Static, TSchema } from 'typebox';
import type { AgentToolResult, AgentToolUpdateCallback, ToolExecutionMode } from '@feng/agent-core';

/** 一次工具调用拿到的上下文：风只给工作目录。 */
export interface ToolContext {
  cwd: string;
}

/** 沿用 pi 工具源码里的类型名，免得逐个文件改名。 */
export type ExtensionContext = ToolContext;
export type ExtensionToolContext = ToolContext;

export interface ToolDefinition<TParams extends TSchema = TSchema, TDetails = unknown> {
  name: string;
  label: string;
  description: string;
  /** pi 原来拼进系统提示词的一句话；风不发系统提示词，留着只为工具源码少改。 */
  promptSnippet?: string;
  promptGuidelines?: string[];
  parameters: TParams;
  constrainedSampling?: false | ConstrainedSamplingConfig;
  prepareArguments?: (args: unknown) => Static<TParams>;
  outputSchema?: TSchema;
  executionMode?: ToolExecutionMode;
  execute(
    toolCallId: string,
    params: Static<TParams>,
    signal: AbortSignal | undefined,
    onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
    ctx?: ToolContext,
  ): Promise<AgentToolResult<TDetails>>;
}
