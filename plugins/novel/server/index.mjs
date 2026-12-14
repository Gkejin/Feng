/**
 * 「写小说」插件后端入口：收 novel/command，经 novel/state 回执，生成中的片段经 novel/event 推。
 * 存稿只走 ctx.fs()（数据文件夹下的「写小说」）；带密钥的模型请求一律请外壳代发（host:modelServicesCall）。
 * 逻辑写在 ../src 的 TS 里：开发时 Node 剥类型直接跑，发版时 esbuild 打进这一份。
 */
import { askHost } from '@feng/contracts';
import { attachNovel } from '../src/feng/server.ts';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 请外壳代办：单测经 resources.askHost 注入假代办，真实运行用契约里的 askHost 走 host/request。 */
function hostAskerOf(ctx, resources) {
  return isRecord(resources) && typeof resources['askHost'] === 'function'
    ? resources['askHost']
    : (op, args) => askHost(ctx, op, args);
}

export default function apply(ctx, resources) {
  const res = isRecord(resources) ? resources : {};
  const attached = attachNovel(ctx, res, { askHost: hostAskerOf(ctx, res) });

  // 空服务占位，供外壳识别插件提供的能力；界面走事件，不靠 service 调用。
  const stopProvide = typeof res['provide'] === 'function' ? res['provide']('service', {}) : null;

  return async () => {
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') stopProvide.dispose();
    await attached.dispose();
  };
}
