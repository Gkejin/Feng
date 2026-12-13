/**
 * 插件自己的状态和服务对外的数据都用这一套仓库：插件不直接依赖 zustand，换实现只改这里。
 */
import type { StoreApi } from 'zustand/vanilla';

export { createStore } from 'zustand/vanilla';
export { useStore } from 'zustand';
export { useShallow } from 'zustand/react/shallow';
export type { StoreApi };

/** 服务对外给的仓库：能读当前值、能订阅变化，改不了。 */
export type ReadonlyStore<T> = Pick<StoreApi<T>, 'getState' | 'getInitialState' | 'subscribe'>;
