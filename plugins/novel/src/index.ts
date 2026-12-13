/**
 * 写小说插件的后台逻辑（给测试和别的代码引用）。风加载的入口是 server/index.mjs，界面入口是 client/ui/index.ts。
 */
export { attachNovel, scopedFiles, servicesFrom, fengGateway, DATA_FOLDER } from './feng/server.ts';
export type {
  AttachedNovel,
  FengCtx,
  FengResources,
  NovelBackend,
  ScopedFsLike,
  StartOptions,
} from './feng/server.ts';
export * from './feng/protocol.ts';
export { NovelService } from './service/service.ts';
export { METHODS, createDispatcher } from './service/channels.ts';
export type { CallResponse } from './service/channels.ts';
export { NovelStore, MemoryFiles } from './store/store.ts';
export type { StoreFiles, StoreOptions } from './store/store.ts';
export { HostCallClient, defaultLlmFactory, parseReply, toAnthropic } from './llm/gateway.ts';
export type { ModelGateway, HostCallResult, ModelCallPath } from './llm/gateway.ts';
export { OpenAiClient } from './llm/openai.ts';
export type { LlmClient, LlmFactory, ChatRequest, ChatResult } from './llm/types.ts';
export * from './core/types.ts';
