/**
 * 资料库问答找到的段里，用户点了「不用这段」的：交给管家和存进记忆时不带它，序号跟着重排。
 * 只在这一次结果里有效，重新问（结果换了一份）就清掉；不记反馈、不降权，服务端不动。
 * 找不到时给的三条下一步也放这里。
 */

interface PassageLike {
  readonly path: string;
  readonly startLine: number;
}

/** 一段的身份：同一篇笔记从哪一行起。 */
export function passageKey(passage: PassageLike): string {
  return `${passage.path}:${passage.startLine}`;
}

export function toggleExcluded(excluded: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(excluded);
  if (!next.delete(key)) next.add(key);
  return next;
}

export function keptPassages<T extends PassageLike>(
  passages: readonly T[],
  excluded: ReadonlySet<string>,
): T[] {
  return passages.filter((passage) => !excluded.has(passageKey(passage)));
}

/** 「直接回答」「交给风回答」「存进记忆」「复制原文和出处」能不能点：至少留一段。 */
export function exitsAllowed(
  passages: readonly PassageLike[],
  excluded: ReadonlySet<string>,
): boolean {
  return keptPassages(passages, excluded).length > 0;
}

/** 全不用时两个出口旁边写的话。 */
export const KEEP_ONE = '至少留一段';

const NONE: ReadonlySet<string> = new Set();

/** 记下的「不用」是哪一次结果的：跟眼前这次对不上（重新问过、清空了）就当没有。 */
export function activeExclusions<A>(
  marked: { readonly ask: A | null; readonly keys: ReadonlySet<string> },
  current: A | null,
): ReadonlySet<string> {
  return current !== null && marked.ask === current ? marked.keys : NONE;
}

/** 一段也没找到时的三条下一步。 */
export const EMPTY_STEPS = {
  rephrase: '换个说法再问',
  rescan: '资料可能还没扫过：去「全部资料」点「刷新资料」',
  refolder: '资料不在这个文件夹：换一个文件夹',
} as const;
