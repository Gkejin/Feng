import { describe, expect, it } from 'vitest';

/** 载荷层是 .mjs，测试里显式写一份签名，免得 ESLint 把整条链当 any。 */
interface FinishedTask {
  id: string;
  status: 'accepted' | 'cancelled' | 'open';
  updatedAt: number;
  finishedAt: number | null;
}

interface PageResult {
  page: number;
  pageSize: number;
  total: number;
  tasks: FinishedTask[];
}

interface PayloadApi {
  finishedPageOf: (
    this: void,
    view: { tasks: FinishedTask[] },
    page?: number,
    pageSize?: number,
  ) => PageResult;
}

const { finishedPageOf } = (await import(
  new URL('../../plugins/task-board/state-payload.mjs', import.meta.url).href
)) as unknown as PayloadApi;

/** 造一件已结束的件：updatedAt 代表创建/更新时刻，finishedAt 是做完的时刻。 */
function finished(id: string, updatedAt: number, finishedAt: number): FinishedTask {
  return { id, status: 'cancelled', updatedAt, finishedAt };
}

/** t1 创建最早却做得最晚；t2、t3 依次更早做完；t4 没结束，不该混进来。 */
const VIEW: { tasks: FinishedTask[] } = {
  tasks: [
    finished('t1', 1_000, 9_300),
    finished('t2', 1_001, 9_100),
    finished('t3', 1_002, 9_200),
    { id: 't4', status: 'open', updatedAt: 9_400, finishedAt: null },
  ],
};

describe('已结束件第 1 页按结束时刻取', () => {
  it('创建早但刚做完的件排在第 1 页最前，页内按结束时刻降序', () => {
    const page1 = finishedPageOf(VIEW, 1, 2);
    expect(page1.total).toBe(3);
    expect(page1.tasks.map((task) => task.id)).toEqual(['t1', 't3']);
  });

  it('翻页不重不漏：逐页取遍正好是全部已结束件，各出现一次', () => {
    const total = finishedPageOf(VIEW, 1, 2).total;
    const collected: string[] = [];
    for (let page = 1; ; page += 1) {
      const result = finishedPageOf(VIEW, page, 2);
      expect(result.total).toBe(total);
      if (result.tasks.length === 0) break;
      collected.push(...result.tasks.map((task) => task.id));
    }
    expect(collected).toEqual(['t1', 't3', 't2']);
    expect(new Set(collected).size).toBe(total);
  });

  it('切片前排序不改动原始 view.tasks 的顺序', () => {
    const before = VIEW.tasks.map((task) => task.id);
    finishedPageOf(VIEW, 1, 2);
    expect(VIEW.tasks.map((task) => task.id)).toEqual(before);
  });
});
