/**
 * 两段全文按行对比，没变的行只留改动前后各 3 行，中间折起来。撤回中心「看完整差异」和右栏「审阅」的上一轮共用。
 * 跟设置「风的固定规矩」那份 lineDiff 同一个输出（没变、删去、加上按原顺序列），但要扛 256KB 的文件：
 * 先剥掉首尾相同的行，剩下的小段整张表算最长公共子序列，大段先按两边各只出现一次的行切开再算，
 * 实在切不开就整段算删去再加上，不让界面卡住。原先放在撤回中心插件里，右栏也要用，挪进界面工具箱经 @host 给。
 */

export interface DiffLine {
  readonly kind: 'same' | 'added' | 'removed';
  readonly text: string;
}

/** 一小段能整张表算的上限（两边行数相乘）：表用 4 字节一格，这个数大约 8MB、几毫秒算完。 */
const TABLE_LIMIT = 2_000_000;

/** 拆成行：\r\n 和 \n 都认；末尾那个换行不算多出一行空行。 */
function linesOf(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/u);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** 两边的行换成编号：同样的行同一个编号，后面比较只比数。 */
function numbered(a: readonly string[], b: readonly string[]): [Int32Array, Int32Array] {
  const ids = new Map<string, number>();
  const idOf = (line: string): number => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    return id;
  };
  return [Int32Array.from(a, idOf), Int32Array.from(b, idOf)];
}

/** 一段要算的范围：改之前 [a0, a1)、改之后 [b0, b1)；或者一串照原样写出的没变的行（按改之前的行号）。 */
type Job =
  | { readonly kind: 'range'; a0: number; a1: number; b0: number; b1: number }
  | { readonly kind: 'same'; readonly from: number; readonly to: number };

/** 在两边各只出现一次的行里，挑出前后顺序两边一致的最长一串（耐心排序），当切段的锚。 */
function uniqueAnchors(
  a: Int32Array,
  a0: number,
  a1: number,
  b: Int32Array,
  b0: number,
  b1: number,
): [number, number][] {
  const countA = new Map<number, number>();
  const atA = new Map<number, number>();
  for (let i = a0; i < a1; i += 1) {
    const id = a[i]!;
    countA.set(id, (countA.get(id) ?? 0) + 1);
    atA.set(id, i);
  }
  const countB = new Map<number, number>();
  for (let j = b0; j < b1; j += 1) countB.set(b[j]!, (countB.get(b[j]!) ?? 0) + 1);
  const pairs: [number, number][] = [];
  for (let j = b0; j < b1; j += 1) {
    const id = b[j]!;
    if (countA.get(id) === 1 && countB.get(id) === 1) pairs.push([atA.get(id)!, j]);
  }
  // pairs 已按改之后的行号排好，在改之前的行号上找最长递增的一串。
  const tails: number[] = [];
  const previous = new Int32Array(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k += 1) {
    const value = pairs[k]![0];
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[tails[middle]!]![0] < value) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[k] = tails[low - 1]!;
    tails[low] = k;
  }
  const anchors: [number, number][] = [];
  for (let k = tails.length === 0 ? -1 : tails[tails.length - 1]!; k >= 0; k = previous[k]!) {
    anchors.push(pairs[k]!);
  }
  return anchors.reverse();
}

/** 小段整张表算最长公共子序列，照原顺序写出没变、删去、加上；改一行算删一行、加一行。 */
function tableDiff(
  a: Int32Array,
  a0: number,
  a1: number,
  b: Int32Array,
  b0: number,
  b1: number,
  push: (kind: DiffLine['kind'], index: number) => void,
): void {
  const n = a1 - a0;
  const m = b1 - b0;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[a0 + i] === b[b0 + j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[a0 + i] === b[b0 + j]) {
      push('same', a0 + i);
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      push('removed', a0 + i);
      i += 1;
    } else {
      push('added', b0 + j);
      j += 1;
    }
  }
  for (; i < n; i += 1) push('removed', a0 + i);
  for (; j < m; j += 1) push('added', b0 + j);
}

/** 逐行比：照原来的顺序列出没变的、删去的、加上的。beforeText 为 null（改之前没有这个文件）时传空串。 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const aLines = linesOf(before);
  const bLines = linesOf(after);
  const [a, b] = numbered(aLines, bLines);
  const out: DiffLine[] = [];
  const push = (kind: DiffLine['kind'], index: number): void => {
    out.push({ kind, text: kind === 'added' ? bLines[index]! : aLines[index]! });
  };
  // 用一摞待办代替递归：切出来的段很多时也不会把调用栈撑爆；按原顺序倒着压进去，弹出来就是正序。
  const jobs: Job[] = [{ kind: 'range', a0: 0, a1: a.length, b0: 0, b1: b.length }];
  while (jobs.length > 0) {
    const job = jobs.pop()!;
    if (job.kind === 'same') {
      for (let i = job.from; i < job.to; i += 1) push('same', i);
      continue;
    }
    let { a0, a1, b0, b1 } = job;
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) {
      push('same', a0);
      a0 += 1;
      b0 += 1;
    }
    const tailEnd = a1;
    while (a1 > a0 && b1 > b0 && a[a1 - 1] === b[b1 - 1]) {
      a1 -= 1;
      b1 -= 1;
    }
    if (a1 < tailEnd) jobs.push({ kind: 'same', from: a1, to: tailEnd });
    const n = a1 - a0;
    const m = b1 - b0;
    if (n > 0 && m > 0 && n * m <= TABLE_LIMIT) {
      tableDiff(a, a0, a1, b, b0, b1, push);
      continue;
    }
    const anchors = n > 0 && m > 0 ? uniqueAnchors(a, a0, a1, b, b0, b1) : [];
    if (anchors.length === 0) {
      for (let i = a0; i < a1; i += 1) push('removed', i);
      for (let j = b0; j < b1; j += 1) push('added', j);
      continue;
    }
    let nextA = a1;
    let nextB = b1;
    for (let k = anchors.length - 1; k >= 0; k -= 1) {
      const [anchorA, anchorB] = anchors[k]!;
      jobs.push({ kind: 'range', a0: anchorA + 1, a1: nextA, b0: anchorB + 1, b1: nextB });
      jobs.push({ kind: 'same', from: anchorA, to: anchorA + 1 });
      nextA = anchorA;
      nextB = anchorB;
    }
    jobs.push({ kind: 'range', a0, a1: nextA, b0, b1: nextB });
  }
  return out;
}

/** 展开区的一块：照常列出的几行，或者折起来的一串没变的行；start 是这块第一行在整份对比里的位置。 */
export type DiffBlock =
  | { readonly kind: 'lines'; readonly start: number; readonly lines: readonly DiffLine[] }
  | { readonly kind: 'fold'; readonly start: number; readonly lines: readonly DiffLine[] };

/**
 * 没变的行只留每处改动前后各 context 行，其余连着的折成一块，点了再展开。
 * 只藏一行时不折：换成一个「没变的 1 行」按钮也不省地方。
 */
export function foldUnchanged(lines: readonly DiffLine[], context = 3): DiffBlock[] {
  const keep = new Uint8Array(lines.length);
  let lastChange = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.kind !== 'same') lastChange = i;
    if (i - lastChange <= context) keep[i] = 1;
  }
  let nextChange = Number.POSITIVE_INFINITY;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i]!.kind !== 'same') nextChange = i;
    if (nextChange - i <= context) keep[i] = 1;
  }
  const blocks: DiffBlock[] = [];
  let start = 0;
  while (start < lines.length) {
    const kept = keep[start] === 1;
    let end = start;
    while (end < lines.length && (keep[end] === 1) === kept) end += 1;
    const run = lines.slice(start, end);
    const folds = !kept && run.length > 1;
    const last = blocks[blocks.length - 1];
    if (!folds && last?.kind === 'lines') {
      blocks[blocks.length - 1] = {
        kind: 'lines',
        start: last.start,
        lines: [...last.lines, ...run],
      };
    } else {
      blocks.push({ kind: folds ? 'fold' : 'lines', start, lines: run });
    }
    start = end;
  }
  return blocks;
}
