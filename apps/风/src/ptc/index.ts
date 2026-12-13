// 风的 ptc 模式对外入口。真运行时第二步接 PtcRuntime.run 即可，不用改这里的桥和工具定义。
export { createFakeRuntime, splitStatements, splitTopLevel } from './fake-runtime.ts';
export { resolveWorkMode } from './mode.ts';
export {
  createQuickJsRuntime,
  DEFAULT_MEMORY_LIMIT_BYTES,
  type QuickJsRuntimeOptions,
} from './quickjs-runtime.ts';
export {
  createRunCodeToolDefinition,
  summarizeArgs,
  transpileTypeScript,
  truncateToBytes,
  type RunCodeResultDetails,
  type RunCodeToolOptions,
} from './run-code.ts';
export {
  buildRunCodeDescription,
  generateTypeDeclarations,
  schemaToTs,
  toolToDeclaration,
} from './type-declarations.ts';
export {
  DEFAULT_MAX_RETURN_BYTES,
  DEFAULT_PER_CALL_TIMEOUT_MS,
  DEFAULT_TOTAL_TIMEOUT_MS,
  DEFAULT_WORK_MODE,
  DIRECT_NATIVE_CALL_MESSAGE,
  MAX_TIMEOUT_MS,
  RUN_CODE_TOOL_NAME,
  RUNTIME_NOT_CONNECTED_MESSAGE,
  type ProgramToolOutput,
  type PtcRuntime,
  type PtcRunRequest,
  type PtcRunResult,
  type PtcSubcallEvent,
  type PtcToolBinding,
  type WorkMode,
} from './types.ts';
