import type { parseMemoryStateEvent } from '@feng/contracts';

/** 记忆插件回包里各块数据的类型：记忆页的「检查」「同步」按这几样读。 */
type MemoryState = NonNullable<ReturnType<typeof parseMemoryStateEvent>>['state'];
export type MemoryHealthReport = NonNullable<MemoryState['health']>;
export type MemorySyncResult = NonNullable<MemoryState['sync']>;
export type MemorySessionReview = NonNullable<MemoryState['review']>;
export type MemoryMagpieCandidate = NonNullable<MemoryState['magpie']>[number];
export type MemoryClientStatus = NonNullable<MemoryState['clients']>[number];
export type MemoryRemoteSyncResult = NonNullable<MemoryState['remoteSync']>;
