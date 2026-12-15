import { describe, expect, it } from 'vitest';
import {
  draftOf,
  emptyDraft,
  expiryText,
  payloadOf,
  planLine,
  promoLine,
  resourceOf,
  resourcesOf,
  sourceLine,
  summaryLine,
  type ResourceView,
} from './model';

/** 界面认的形状要跟后端真回的一样：这里直接用后端那份纯函数造数据，不手写假的。 */
const serverModel = (await import(new URL('../../server/model.mjs', import.meta.url).href)) as {
  todayKey(now?: number): string;
  checkInput(
    value: unknown,
  ): { ok: true; fields: Record<string, unknown> } | { ok: false; error: string };
  sortResources(resources: unknown[], today: string): Record<string, unknown>[];
};

const NOW = new Date(2031, 4, 10, 12, 0, 0).getTime();
const TODAY = serverModel.todayKey(NOW);

function shift(days: number): string {
  const [year, month, day] = TODAY.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function fromServer(input: Record<string, unknown>, id = 'r1'): ResourceView {
  const checked = serverModel.checkInput(input);
  if (!checked.ok) throw new Error(checked.error);
  const [sorted] = serverModel.sortResources([{ ...checked.fields, id, updatedAt: 5 }], TODAY);
  const view = resourceOf(sorted);
  if (view === null) throw new Error('界面没认出后端回的那条');
  return view;
}

describe('我的资源界面：解析后端回的清单', () => {
  it('后端排好的一条，界面一个字段不丢', () => {
    const view = fromServer({
      name: '甲会员',
      plan: '专业版',
      price: '20 美元',
      cycle: 'month',
      date: shift(2),
      dateKind: 'expire',
      benefits: [{ what: '额度', quota: '10', howTo: '设置里领', aiUsers: ['Claude'] }],
      promos: [{ what: '加量', start: shift(-1), untilStopped: true }],
      source: '官网',
      checkedOn: TODAY,
    });
    expect(view).toMatchObject({
      id: 'r1',
      cycle: 'month',
      dateKind: 'expire',
      status: 'active',
      updatedAt: 5,
      expiry: { kind: 'soon', daysLeft: 2 },
      benefits: [{ what: '额度', aiUsers: ['Claude'] }],
      promos: [{ what: '加量', untilStopped: true }],
    });
    expect(expiryText(view)).toBe('2 天后到期');
    expect(planLine(view)).toBe('专业版 · 20 美元 / 月付');
    expect(sourceLine(view)).toBe(`来源：官网 · 核对于 ${TODAY}`);
  });

  it('坏字段按空值，没编号或没名字的整条跳过，不是数组当空', () => {
    const list = resourcesOf([
      { id: 'a', name: '甲', cycle: 'daily', status: 'gone', date: '明天', expiry: { kind: 'x' } },
      { id: '', name: '乙' },
      { id: 'c', name: '' },
      7,
    ]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      cycle: '',
      status: 'active',
      date: '',
      expiry: { kind: 'none', daysLeft: null },
    });
    expect(resourcesOf({ resources: [] })).toEqual([]);
  });

  it('到期那句：今天、已过几天、暂停、已过期、没写日子', () => {
    expect(expiryText(fromServer({ name: '甲', date: TODAY }))).toBe('今天续费');
    expect(expiryText(fromServer({ name: '甲', date: shift(-3) }))).toBe('续费日已过 3 天');
    expect(expiryText(fromServer({ name: '甲', date: shift(1), status: 'paused' }))).toBe('暂停中');
    expect(expiryText(fromServer({ name: '甲', status: 'expired' }))).toBe('已过期');
    expect(expiryText(fromServer({ name: '甲' }))).toBe('没写日子');
  });

  it('活动起止和已结束', () => {
    const base = { what: '活动', start: shift(-9), end: shift(-1), untilStopped: false };
    expect(promoLine(base, TODAY)).toBe(`活动（${shift(-9)} 到 ${shift(-1)}），已结束`);
    expect(promoLine({ ...base, untilStopped: true }, TODAY)).toBe(
      `活动（${shift(-9)} 起，到你说停为止）`,
    );
    expect(promoLine({ ...base, start: '', untilStopped: true }, TODAY)).toBe(
      '活动（到你说停为止）',
    );
    expect(promoLine({ ...base, start: '', end: '' }, TODAY)).toBe('活动');
  });

  it('小结：快到期和日子已过的一起数', () => {
    const list = [
      fromServer({ name: '甲', date: shift(1) }, 'a'),
      fromServer({ name: '乙', date: shift(-1) }, 'b'),
      fromServer({ name: '丙', date: shift(30) }, 'c'),
    ];
    expect(summaryLine(list)).toBe('共 3 条，2 条快到期或日子已过');
    expect(summaryLine(list.slice(2))).toBe('共 1 条');
    expect(summaryLine([])).toBe('');
  });
});

describe('我的资源界面：表单草稿', () => {
  it('草稿发出去后端认：空行丢掉，AI 名字按逗号顿号拆开去重，到你说停为止不带结束日', () => {
    const payload = payloadOf({
      ...emptyDraft(),
      name: '  甲会员 ',
      date: shift(5),
      benefits: [
        { what: '额度', quota: '', howTo: '', aiUsers: 'Claude、Gemini, Claude，' },
        { what: ' ', quota: '', howTo: '', aiUsers: '' },
      ],
      promos: [
        { what: '加量', start: shift(-1), end: shift(9), untilStopped: true },
        { what: '', start: '', end: '', untilStopped: false },
      ],
    });
    expect(payload).toMatchObject({
      name: '甲会员',
      benefits: [{ what: '额度', aiUsers: ['Claude', 'Gemini'] }],
      promos: [{ what: '加量', end: '', untilStopped: true }],
    });
    expect(serverModel.checkInput(payload).ok).toBe(true);
  });

  it('编辑时把一条变回草稿，再发出去内容不变', () => {
    const input = {
      name: '甲',
      plan: '年付',
      price: '100 元',
      cycle: 'year',
      date: shift(40),
      dateKind: 'renew',
      status: 'paused',
      benefits: [{ what: '额度', quota: '每月 10', howTo: '领', aiUsers: ['Claude', 'Gemini'] }],
      promos: [{ what: '活动', start: shift(1), end: shift(3), untilStopped: false }],
      source: '账单',
      checkedOn: TODAY,
    };
    const view = fromServer(input);
    expect(draftOf(view).benefits[0]?.aiUsers).toBe('Claude、Gemini');
    expect(payloadOf(draftOf(view))).toEqual(input);
  });
});
