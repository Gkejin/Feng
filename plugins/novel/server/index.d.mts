import type { FengCtx } from '../src/feng/server.ts';

/** 插件入口：接上命令和推送，返回卸载函数。resources 里可以换掉 askHost（测试用）。 */
export default function apply(ctx: FengCtx, resources?: Record<string, unknown>): () => void;
