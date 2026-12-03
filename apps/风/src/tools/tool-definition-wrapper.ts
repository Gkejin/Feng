import type {
  AgentTool,
  AgentToolResult,
  AgentToolUpdateCallback,
  AnyAgentTool,
} from '@feng/agent-core';
import type { Static, TSchema } from 'typebox';
import type { ExtensionToolContext, ToolDefinition } from './types.ts';

/**
 * An `AgentTool` with a TypeBox parameter schema whose `execute` and `prepareArguments` are typed by TypeBox's
 * `Static`, as the built-in tools are (pi-agent-core types `params` through pi-schema, which maps only the common
 * TypeBox kinds). Spreads into a `ToolDefinition` of the same schema.
 */
export type TypeBoxAgentTool<TParams extends TSchema = TSchema, TDetails = unknown> = Omit<
  AgentTool<TParams, TDetails>,
  'prepareArguments' | 'execute'
> & {
  prepareArguments?: (args: unknown) => Static<TParams>;
  execute: (
    toolCallId: string,
    params: Static<TParams>,
    signal?: AbortSignal,
    onUpdate?: AgentToolUpdateCallback<TDetails>,
  ) => Promise<AgentToolResult<TDetails>>;
};

/** Creates the context for one tool call. */
export type ToolContextFactory = (
  toolCallId: string,
  signal: AbortSignal | undefined,
) => ExtensionToolContext;

/** Wrap a ToolDefinition into an AgentTool for the core runtime. */
export function wrapToolDefinition<TParams extends TSchema = TSchema, TDetails = unknown>(
  definition: ToolDefinition<TParams, TDetails>,
  ctxFactory?: ToolContextFactory,
): TypeBoxAgentTool<TParams, TDetails> {
  return {
    name: definition.name,
    label: definition.label,
    description: definition.description,
    parameters: definition.parameters,
    ...(definition.outputSchema !== undefined ? { outputSchema: definition.outputSchema } : {}),
    ...(definition.constrainedSampling !== undefined
      ? { constrainedSampling: definition.constrainedSampling }
      : {}),
    ...(definition.prepareArguments !== undefined
      ? { prepareArguments: definition.prepareArguments }
      : {}),
    ...(definition.executionMode !== undefined
      ? { executionMode: definition.executionMode }
      : {}),
    execute: (toolCallId, params, signal, onUpdate, ctx?: ExtensionToolContext) =>
      definition.execute(
        toolCallId,
        params,
        signal,
        onUpdate,
        ctx ?? ctxFactory?.(toolCallId, signal),
      ),
  };
}

/** Wrap multiple ToolDefinitions into AgentTools for the core runtime. */
export function wrapToolDefinitions(
  definitions: ToolDefinition<TSchema, unknown>[],
  ctxFactory?: ToolContextFactory,
): AnyAgentTool[] {
  return definitions.map((definition) => wrapToolDefinition(definition, ctxFactory));
}

/**
 * Synthesize a minimal ToolDefinition from an AgentTool.
 *
 * This keeps AgentSession's internal registry definition-first even when a caller
 * provides plain AgentTool overrides that do not include prompt metadata or renderers.
 */
export function createToolDefinitionFromAgentTool(
  tool: AnyAgentTool,
): ToolDefinition<TSchema, unknown> {
  return {
    name: tool.name,
    label: tool.label,
    description: tool.description,
    parameters: tool.parameters,
    ...(tool.outputSchema !== undefined ? { outputSchema: tool.outputSchema } : {}),
    ...(tool.constrainedSampling !== undefined
      ? { constrainedSampling: tool.constrainedSampling }
      : {}),
    ...(tool.prepareArguments !== undefined ? { prepareArguments: tool.prepareArguments } : {}),
    ...(tool.executionMode !== undefined ? { executionMode: tool.executionMode } : {}),
    execute: async (toolCallId, params, signal, onUpdate) =>
      tool.execute(toolCallId, params as never, signal, onUpdate),
  };
}
