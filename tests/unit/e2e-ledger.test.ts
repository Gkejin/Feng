import { describe, expect, it } from 'vitest';
import {
  cardsToPublish,
  fingerprints,
  pending,
  resultsFromReport,
  runChuKa,
  type Ledger,
  type RepairCard,
  type TaskClient,
} from '../../scripts/e2e-ledger.mjs';

const declarations = new Map<string, string[] | '全部'>([
  ['tests/e2e/a.spec.ts', ['plugins/dispatch']],
  ['tests/e2e/b.spec.ts', '全部'],
]);
const base = new Map([
  ['tests/e2e/a.spec.ts', 'a1'],
  ['tests/e2e/b.spec.ts', 'b1'],
  ['plugins/dispatch/server/index.mjs', 'd1'],
  ['plugins/schedule/server/index.mjs', 's1'],
  ['apps/shell/main.ts', 'm1'],
  ['docs/x.md', 'x1'],
]);

describe('测过账本的指纹', () => {
  it('改文档不让任何测试失效', () => {
    const before = fingerprints(base, declarations);
    const after = fingerprints(new Map([...base, ['docs/x.md', 'x2']]), declarations);
    expect(after).toEqual(before);
  });

  it('改别的插件只让登记了「全部」的失效', () => {
    const before = fingerprints(base, declarations);
    const after = fingerprints(
      new Map([...base, ['plugins/schedule/server/index.mjs', 's2']]),
      declarations,
    );
    expect(after.get('tests/e2e/a.spec.ts')).toBe(before.get('tests/e2e/a.spec.ts'));
    expect(after.get('tests/e2e/b.spec.ts')).not.toBe(before.get('tests/e2e/b.spec.ts'));
  });

  it('改登记的那块、人人都用的代码或测试文件本身，都让它失效', () => {
    const before = fingerprints(base, declarations).get('tests/e2e/a.spec.ts');
    for (const [file, hash] of [
      ['plugins/dispatch/server/index.mjs', 'd2'],
      ['apps/shell/main.ts', 'm2'],
      ['tests/e2e/a.spec.ts', 'a2'],
    ] as const) {
      const after = fingerprints(new Map([...base, [file, hash]]), declarations);
      expect(after.get('tests/e2e/a.spec.ts')).not.toBe(before);
    }
  });

  it('只挑没记过、没过、指纹变了的', () => {
    const prints = fingerprints(base, declarations);
    const fingerprint = prints.get('tests/e2e/a.spec.ts') ?? '';
    const ledger: Ledger = { specs: { 'tests/e2e/a.spec.ts': { result: '过', fingerprint } } };
    expect(pending(prints, ledger)).toEqual(['tests/e2e/b.spec.ts']);
    ledger.specs['tests/e2e/a.spec.ts'] = { result: '没过', fingerprint };
    expect(pending(prints, ledger)).toEqual(['tests/e2e/a.spec.ts', 'tests/e2e/b.spec.ts']);
  });

  it('报告里一个文件有一条失败就算没过', () => {
    const byFile = resultsFromReport({
      suites: [
        {
          file: 'a.spec.ts',
          specs: [
            { file: 'a.spec.ts', tests: [{ results: [{ status: 'passed' }] }] },
            { file: 'a.spec.ts', tests: [{ results: [{ status: 'timedOut' }] }] },
          ],
        },
        {
          file: 'b.spec.ts',
          specs: [{ file: 'b.spec.ts', tests: [{ results: [{ status: 'passed' }] }] }],
        },
      ],
    });
    expect(byFile.get('tests/e2e/a.spec.ts')?.failed).toBe(true);
    expect(byFile.get('tests/e2e/b.spec.ts')?.failed).toBe(false);
  });
});

describe('没过端到端出修复卡', () => {
  const ledger: Ledger = {
    specs: {
      'tests/e2e/a.spec.ts': { result: '没过', at: '2026-12-10T00:00:00.000Z', commit: 'abc123' },
      'tests/e2e/b.spec.ts': {
        result: '过',
        fingerprint: 'x',
        at: '2026-12-09T00:00:00.000Z',
        commit: 'bbb',
      },
      'tests/e2e/c.spec.ts': { result: '没过', at: '2026-12-11T00:00:00.000Z', commit: 'def456' },
    },
  };
  const decl = new Map<string, string[] | '全部'>([
    ['tests/e2e/a.spec.ts', ['plugins/dispatch']],
    ['tests/e2e/b.spec.ts', '全部'],
    ['tests/e2e/c.spec.ts', '全部'],
  ]);

  it('只给没过且没在途同标题卡的出卡，字段照登记写', () => {
    const cards = cardsToPublish(ledger, decl, 'D:/repo');
    expect(cards.map((card) => card.title)).toEqual([
      '修端到端：tests/e2e/a.spec.ts',
      '修端到端：tests/e2e/c.spec.ts',
    ]);
    expect(cards[0]).toMatchObject({
      repoPath: 'D:/repo',
      writeScope: ['tests/e2e/a.spec.ts', 'plugins/dispatch'],
      verify: 'npx playwright test --config config/playwright.config.ts tests/e2e/a.spec.ts',
      heavy: true,
    });
    expect(cards[0]!.notes).toContain('abc123');
    expect(cards[0]!.stopWhen).toBeUndefined();
    expect(cards[1]!.writeScope).toEqual(['tests/e2e/c.spec.ts']);
    expect(cards[1]!.stopWhen).toBe('根因在写范围外就停下交回写明在哪');
  });

  it('同标题在途卡挡住，已结束的不挡', () => {
    const cards = cardsToPublish(ledger, decl, 'D:/repo', [
      { title: '修端到端：tests/e2e/a.spec.ts', status: 'claimed' },
      { title: '修端到端：tests/e2e/c.spec.ts', status: 'cancelled' },
    ]);
    expect(cards.map((card) => card.title)).toEqual(['修端到端：tests/e2e/c.spec.ts']);
  });

  it('假客户端：只列不发，发过一遍再跑不重复发', async () => {
    const tasks: { title: string; status: string }[] = [];
    const sent: RepairCard[] = [];
    const client: TaskClient = {
      list: () => Promise.resolve(tasks.slice()),
      publish: (card) => {
        sent.push(card);
        tasks.push({ title: card.title, status: 'open' });
        return Promise.resolve({});
      },
    };
    const logs: string[] = [];
    const log = (message: string) => {
      logs.push(message);
    };
    const preview = await runChuKa({
      root: 'D:/repo',
      ledger,
      declarations: decl,
      client,
      listOnly: true,
      log,
    });
    expect(preview.cards.map((card) => card.title)).toEqual([
      '修端到端：tests/e2e/a.spec.ts',
      '修端到端：tests/e2e/c.spec.ts',
    ]);
    expect(sent).toEqual([]);
    expect(logs.some((line) => line.includes('只列不发'))).toBe(true);
    const first = await runChuKa({ root: 'D:/repo', ledger, declarations: decl, client, log });
    expect(first.published).toEqual(preview.cards.map((card) => card.title));
    expect(sent.length).toBe(2);
    const second = await runChuKa({ root: 'D:/repo', ledger, declarations: decl, client, log });
    expect(second.published).toEqual([]);
    expect(second.blocked).toBe(2);
    expect(sent.length).toBe(2);
  });
});
