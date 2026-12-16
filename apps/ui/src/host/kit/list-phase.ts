/**
 * 异步读的列表现在处在哪一步：还没读完是「加载中」，读完是空的才是「空」。
 * 2026-12-14 真机走查：记忆页、资料库打开时先说「还没有」「已读进 0 份」，十几秒后才列出来，像是没接上。
 * 各页按这一个判断分四态，不拿「列表还是空数组」当「空」。
 */
export type ListPhase = 'loading' | 'error' | 'empty' | 'ready';

export function listPhase(state: {
  /** 第一次读回来了没有（成功或失败都算回来了）。 */
  readonly loaded: boolean;
  /** 读失败的原因；没失败是空串或不给。 */
  readonly error?: string;
  readonly count: number;
}): ListPhase {
  if (state.error !== undefined && state.error !== '') return 'error';
  if (!state.loaded) return 'loading';
  return state.count > 0 ? 'ready' : 'empty';
}
