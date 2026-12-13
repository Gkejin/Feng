export {
  type BashOperations,
  type BashSpawnContext,
  type BashSpawnHook,
  type BashToolDetails,
  type BashToolInput,
  type BashToolOptions,
  createBashTool,
  createBashToolDefinition,
  createLocalBashOperations,
} from './bash.ts';
// ptc 模式唯一的模型可见工具。 ToolName / allToolNames 仍只列原生 6 个：run_code 由模式决定，
// 不是 --tools 里能开的第 7 个工具。
export {
  createRunCodeToolDefinition,
  type RunCodeResultDetails,
  type RunCodeToolOptions,
} from '../ptc/run-code.ts';
export {
  DEFAULT_MAX_RETURN_BYTES,
  DEFAULT_PER_CALL_TIMEOUT_MS,
  DEFAULT_TOTAL_TIMEOUT_MS,
  DEFAULT_WORK_MODE,
  DIRECT_NATIVE_CALL_MESSAGE,
  RUNTIME_NOT_CONNECTED_MESSAGE,
  RUN_CODE_TOOL_NAME,
  resolveWorkMode,
  type ProgramToolOutput,
  type PtcRuntime,
  type PtcRunRequest,
  type PtcRunResult,
  type PtcSubcallEvent,
  type PtcToolBinding,
  type WorkMode,
} from '../ptc/index.ts';
export {
  createEditTool,
  createEditToolDefinition,
  type EditOperations,
  type EditToolDetails,
  type EditToolInput,
  type EditToolOptions,
} from './edit.ts';
export { withFileMutationQueue } from './file-mutation-queue.ts';
export {
  createLsTool,
  createLsToolDefinition,
  type LsOperations,
  type LsToolDetails,
  type LsToolInput,
  type LsToolOptions,
} from './ls.ts';
export {
  createLocalPowerShellOperations,
  createPowerShellTool,
  createPowerShellToolDefinition,
  type PowerShellOperations,
  type PowerShellSpawnContext,
  type PowerShellSpawnHook,
  type PowerShellToolDetails,
  type PowerShellToolInput,
  type PowerShellToolOptions,
} from './powershell.ts';
export {
  createReadTool,
  createReadToolDefinition,
  type ReadOperations,
  type ReadToolDetails,
  type ReadToolInput,
  type ReadToolOptions,
  ReadDedupCache,
} from './read.ts';
export {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  READ_MAX_BYTES,
  READ_MAX_LINES,
  SHELL_MAX_BYTES,
  SHELL_MAX_LINES,
  formatSize,
  type TruncationOptions,
  type TruncationResult,
  truncateHead,
  truncateLine,
  truncateTail,
} from './truncate.ts';
export {
  createWriteTool,
  createWriteToolDefinition,
  type WriteOperations,
  type WriteToolInput,
  type WriteToolOptions,
} from './write.ts';

import type { AnyAgentTool } from '@feng/agent-core';
import type { TSchema } from 'typebox';
import type { ToolDefinition } from './types.ts';
import { type BashToolOptions, createBashTool, createBashToolDefinition } from './bash.ts';
import { createEditTool, createEditToolDefinition, type EditToolOptions } from './edit.ts';
import { createLsTool, createLsToolDefinition, type LsToolOptions } from './ls.ts';
import {
  createPowerShellTool,
  createPowerShellToolDefinition,
  type PowerShellToolOptions,
} from './powershell.ts';
import { createReadTool, createReadToolDefinition, type ReadToolOptions } from './read.ts';
import { createWriteTool, createWriteToolDefinition, type WriteToolOptions } from './write.ts';

export type Tool = AnyAgentTool;
export type ToolDef = ToolDefinition<TSchema, unknown>;
export type ToolName = 'read' | 'bash' | 'powershell' | 'edit' | 'write' | 'ls';
export const allToolNames: Set<ToolName> = new Set<ToolName>([
  'read',
  'bash',
  'powershell',
  'edit',
  'write',
  'ls',
]);

export interface ToolsOptions {
  read?: ReadToolOptions;
  bash?: BashToolOptions;
  powershell?: PowerShellToolOptions;
  write?: WriteToolOptions;
  edit?: EditToolOptions;
  ls?: LsToolOptions;
}

export function createToolDefinition(
  toolName: ToolName,
  cwd: string,
  options?: ToolsOptions,
): ToolDef {
  switch (toolName) {
    case 'read':
      return createReadToolDefinition(cwd, options?.read);
    case 'bash':
      return createBashToolDefinition(cwd, options?.bash);
    case 'powershell':
      return createPowerShellToolDefinition(cwd, options?.powershell);
    case 'edit':
      return createEditToolDefinition(cwd, options?.edit);
    case 'write':
      return createWriteToolDefinition(cwd, options?.write);
    case 'ls':
      return createLsToolDefinition(cwd, options?.ls);
    default:
      throw new Error(`Unknown tool name: ${String(toolName)}`);
  }
}

export function createTool(toolName: ToolName, cwd: string, options?: ToolsOptions): Tool {
  switch (toolName) {
    case 'read':
      return createReadTool(cwd, options?.read);
    case 'bash':
      return createBashTool(cwd, options?.bash);
    case 'powershell':
      return createPowerShellTool(cwd, options?.powershell);
    case 'edit':
      return createEditTool(cwd, options?.edit);
    case 'write':
      return createWriteTool(cwd, options?.write);
    case 'ls':
      return createLsTool(cwd, options?.ls);
    default:
      throw new Error(`Unknown tool name: ${String(toolName)}`);
  }
}

export function createCodingToolDefinitions(cwd: string, options?: ToolsOptions): ToolDef[] {
  return [
    createReadToolDefinition(cwd, options?.read),
    createBashToolDefinition(cwd, options?.bash),
    createEditToolDefinition(cwd, options?.edit),
    createWriteToolDefinition(cwd, options?.write),
  ];
}

export function createReadOnlyToolDefinitions(cwd: string, options?: ToolsOptions): ToolDef[] {
  return [createReadToolDefinition(cwd, options?.read), createLsToolDefinition(cwd, options?.ls)];
}

export function createAllToolDefinitions(
  cwd: string,
  options?: ToolsOptions,
): Record<ToolName, ToolDef> {
  return {
    read: createReadToolDefinition(cwd, options?.read),
    bash: createBashToolDefinition(cwd, options?.bash),
    powershell: createPowerShellToolDefinition(cwd, options?.powershell),
    edit: createEditToolDefinition(cwd, options?.edit),
    write: createWriteToolDefinition(cwd, options?.write),
    ls: createLsToolDefinition(cwd, options?.ls),
  };
}

export function createCodingTools(cwd: string, options?: ToolsOptions): Tool[] {
  return [
    createReadTool(cwd, options?.read),
    createBashTool(cwd, options?.bash),
    createEditTool(cwd, options?.edit),
    createWriteTool(cwd, options?.write),
  ];
}

export function createReadOnlyTools(cwd: string, options?: ToolsOptions): Tool[] {
  return [createReadTool(cwd, options?.read), createLsTool(cwd, options?.ls)];
}

export function createAllTools(cwd: string, options?: ToolsOptions): Record<ToolName, Tool> {
  return {
    read: createReadTool(cwd, options?.read),
    bash: createBashTool(cwd, options?.bash),
    powershell: createPowerShellTool(cwd, options?.powershell),
    edit: createEditTool(cwd, options?.edit),
    write: createWriteTool(cwd, options?.write),
    ls: createLsTool(cwd, options?.ls),
  };
}
