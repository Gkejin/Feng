import { describe, expect, it } from 'vitest';
import { detailFromState, foldUnchanged, lineDiff, type DiffLine } from './line-diff';

// 撤回中心「看完整差异」：一条写入记录改之前、改之后的全文按行对比，就地展开在那一条下面。
const same = (text: string): DiffLine => ({ kind: 'same', text });
const removed = (text: string): DiffLine => ({ kind: 'removed', text });
const added = (text: string): DiffLine => ({ kind: 'added', text });

/** 对比结果拼回两边：没变的加删去的是改之前，没变的加加上的是改之后。 */
function sides(lines: readonly DiffLine[]): { before: string[]; after: string[] } {
  return {
    before: lines.filter((line) => line.kind !== 'added').map((line) => line.text),
    after: lines.filter((line) => line.kind !== 'removed').map((line) => line.text),
  };
}

describe('按行对比', () => {
  it('没变的、删去的、加上的按原顺序列；改一行算删一行加一行', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc\ny')).toEqual([
      same('a'),
      removed('b'),
      added('x'),
      same('c'),
      added('y'),
    ]);
  });

  it('\\r\\n 和 \\n 一样算，末尾那个换行不算多一行', () => {
    expect(lineDiff('a\r\nb\r\n', 'a\nb')).toEqual([same('a'), same('b')]);
  });

  it('改之前没有这个文件：全是加上的行', () => {
    expect(lineDiff('', 'a\nb')).toEqual([added('a'), added('b')]);
  });
});

describe('没变的行折起来', () => {
  const before = Array.from({ length: 20 }, (_, index) => `第 ${index} 行`);

  it('每处改动前后各留 3 行，其余连着的折成一块', () => {
    const after = before.map((line, index) => (index === 10 ? '改过的一行' : line));
    const blocks = foldUnchanged(lineDiff(before.join('\n'), after.join('\n')));

    expect(blocks.map((block) => [block.kind, block.start, block.lines.length])).toEqual([
      ['fold', 0, 7],
      ['lines', 7, 8],
      ['fold', 15, 6],
    ]);
    expect(blocks[1]?.lines.map((line) => line.kind)).toEqual([
      'same',
      'same',
      'same',
      'removed',
      'added',
      'same',
      'same',
      'same',
    ]);
  });

  it('两处改动之间只藏一行时不折，照常列出', () => {
    const after = before.map((line, index) => (index === 3 || index === 11 ? '改过' : line));
    const blocks = foldUnchanged(lineDiff(before.join('\n'), after.join('\n')));

    expect(blocks.map((block) => block.kind)).toEqual(['lines', 'fold']);
    expect(blocks[0]?.lines).toHaveLength(17);
  });
});

describe('展开区跟着工作副本的回包走', () => {
  it('回了全文就按行对比；改之前没有这个文件要另说', () => {
    const view = detailFromState('u-1', {
      op: 'undoDetail',
      errors: [],
      undoDetail: { id: 'u-1', beforeText: null, afterText: '第一行\n第二行\n' },
    });

    expect(view).toEqual({
      kind: 'ready',
      created: true,
      blocks: [{ kind: 'lines', start: 0, lines: [added('第一行'), added('第二行')] }],
    });
  });

  it('服务端回的人话照写，不加前缀', () => {
    expect(detailFromState('u-1', { op: 'undoDetail', errors: ['这条已经撤回过了'] })).toEqual({
      kind: 'failed',
      reason: '这条已经撤回过了',
    });
  });

  it('没展开、不是这个命令的回包、回的是别的记录，都不动', () => {
    const detail = { id: 'u-2', beforeText: 'a', afterText: 'b' };
    expect(detailFromState('', { op: 'undoDetail', errors: ['读不到'] })).toBeNull();
    expect(detailFromState('u-1', { op: 'undoHistory', errors: ['读不到'] })).toBeNull();
    expect(detailFromState('u-1', { op: 'undoDetail', errors: [], undoDetail: detail })).toBeNull();
  });
});

describe('256KB 的文件展开不卡', () => {
  const big = Array.from({ length: 6000 }, (_, index) => `第 ${index} 行：${'x'.repeat(30)}`);

  function timed(before: string, after: string): { lines: DiffLine[]; ms: number } {
    const started = performance.now();
    const lines = lineDiff(before, after);
    return { lines, ms: performance.now() - started };
  }

  it('改了几十处的大文件：200 毫秒内算完，拼得回两边', () => {
    const after = big.map((line, index) => (index % 100 === 50 ? `改过的第 ${index} 行` : line));
    const before = big.join('\n');
    expect(new TextEncoder().encode(before).length).toBeGreaterThanOrEqual(256 * 1024);

    const { lines, ms } = timed(before, after.join('\n'));
    expect(ms).toBeLessThan(200);
    expect(lines.filter((line) => line.kind === 'removed')).toHaveLength(60);
    expect(lines.filter((line) => line.kind === 'added')).toHaveLength(60);
    expect(sides(lines)).toEqual({ before: big, after });
  });

  it('整个换掉、满是重复行的大文件也在 200 毫秒内', () => {
    const replaced = big.map((line) => `新的${line}`);
    const braces = Array.from(
      { length: 6000 },
      (_, index) => ['{', '}', '', '  return;'][index % 4]!,
    );
    const shuffled = Array.from({ length: 6000 }, (_, index) => braces[(index * 7) % 6000]!);

    for (const [before, after] of [
      [big, replaced],
      [braces, shuffled],
    ] as const) {
      const { lines, ms } = timed(before.join('\n'), after.join('\n'));
      expect(ms).toBeLessThan(200);
      expect(sides(lines)).toEqual({ before: [...before], after: [...after] });
    }
  });
});
