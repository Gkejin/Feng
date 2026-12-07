/** 记忆页的深链：#/memory/<种类>/<编码过的值>，可带 /L<行号>；值编码过，里面不会有裸斜杠。 */

export interface MemoryPageTarget {
  /** feng：风的系统提示词的一段（值是段名），或「整份」预览。 */
  readonly kind: 'block' | 'rule' | 'project' | 'feng';
  readonly value: string;
  /** 体检「定位」带来的行号：打开文档后选中这一行。 */
  readonly line?: number;
}

export function memoryHash(kind: MemoryPageTarget['kind'], value: string, line?: number): string {
  return `#/memory/${kind}/${encodeURIComponent(value)}${line === undefined ? '' : `/L${line}`}`;
}

export function parseMemoryHash(hash: string): MemoryPageTarget | null | undefined {
  const matched = /^#\/memory(?:\/(block|rule|project|feng)\/([^/]+)(?:\/L(\d+))?)?$/.exec(hash);
  if (matched === null) return undefined;
  if (matched[1] === undefined || matched[2] === undefined) return null;
  const line = matched[3] === undefined ? undefined : Number(matched[3]);
  let value: string;
  try {
    value = decodeURIComponent(matched[2]);
  } catch {
    // 手敲或截断的地址解不开，当作只打开记忆页，不让整页报错。
    return null;
  }
  return {
    kind: matched[1] as MemoryPageTarget['kind'],
    value,
    ...(line === undefined || line < 1 ? {} : { line }),
  };
}

/** 第几行在整段文字里从哪到哪；行号超出就落到最后一行。 */
export function lineRange(text: string, line: number): { start: number; end: number } {
  const lines = text.split('\n');
  const index = Math.min(Math.max(line, 1), lines.length) - 1;
  let start = 0;
  for (let at = 0; at < index; at += 1) start += (lines[at] ?? '').length + 1;
  return { start, end: start + (lines[index] ?? '').length };
}
