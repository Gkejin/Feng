import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { SMOKE_E2E } from '../../scripts/affected-checks.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cardsToPublish,
  cloudResults,
  featureTier,
  featureTouched,
  manualChecklist,
  featureCoverage,
  fileHashes,
  fingerprints,
  listInFlightTasks,
  manualFingerprints,
  mergeIntoMain,
  mergeLedgerEntries,
  pending,
  readCommittedDeclarations,
  restoreCopyResult,
  runCopy,
  stashCopyResult,
  pendingManual,
  queryLedger,
  smokePassed,
  readLedger,
  record,
  recordManual,
  resultsFromReport,
  runChuKa,
  splitFingerprints,
  summaryMarkdown,
  taskCenterToken,
  withLock,
  type Feature,
  type Ledger,
  type ManualEntry,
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
  it('只挑没记过、没过、自己那份指纹变了的；只动共用代码、冒烟组已过就不列', () => {
    const split = splitFingerprints(base, declarations);
    const ownA = split.own.get('tests/e2e/a.spec.ts') ?? '';
    const ledger: Ledger = {
      specs: {
        'tests/e2e/a.spec.ts': { result: '过', ownFingerprint: ownA, coreFingerprint: split.core },
      },
    };
    expect(pending(split, ledger, { smokePassed: true })).toEqual(['tests/e2e/b.spec.ts']);
    // 只动共用代码、冒烟组没在当前共用指纹上过：普通套件不列，只列冒烟组
    const stale: Ledger = {
      specs: {
        'tests/e2e/a.spec.ts': {
          result: '过',
          ownFingerprint: ownA,
          coreFingerprint: 'old-core',
        },
      },
    };
    expect(pending(split, stale, { smokePassed: false })).toEqual([
      'tests/e2e/a.spec.ts',
      'tests/e2e/b.spec.ts',
    ]);
    // 旧账本条目没分开的当成要重测
    const legacy: Ledger = {
      specs: { 'tests/e2e/a.spec.ts': { result: '过', fingerprint: 'old-combined' } },
    };
    expect(pending(split, legacy, { smokePassed: true })).toEqual([
      'tests/e2e/a.spec.ts',
      'tests/e2e/b.spec.ts',
    ]);
    ledger.specs['tests/e2e/a.spec.ts'] = {
      result: '没过',
      ownFingerprint: ownA,
      coreFingerprint: split.core,
    };
    expect(pending(split, ledger, { smokePassed: true })).toEqual([
      'tests/e2e/a.spec.ts',
      'tests/e2e/b.spec.ts',
    ]);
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
  it('报告里重试才过的用例算过，条数按用例数算（复审 R19）', () => {
    const byFile = resultsFromReport({
      suites: [
        {
          file: 'a.spec.ts',
          specs: [
            {
              file: 'a.spec.ts',
              tests: [{ results: [{ status: 'failed' }, { status: 'passed' }] }],
            },
          ],
        },
        {
          file: 'b.spec.ts',
          specs: [
            {
              file: 'b.spec.ts',
              tests: [{ results: [{ status: 'failed' }, { status: 'failed' }] }],
            },
          ],
        },
      ],
    });
    expect(byFile.get('tests/e2e/a.spec.ts')).toEqual({ failed: false, count: 1 });
    expect(byFile.get('tests/e2e/b.spec.ts')).toEqual({ failed: true, count: 1 });
  });
});

describe('并入副本账本', () => {
  const at = (day: string) => `2026-12-${day}T00:00:00.000Z`;
  const mine: Ledger = {
    specs: {
      'tests/e2e/a.spec.ts': { result: '过', fingerprint: 'a1', at: at('08'), commit: 'old' },
    },
  };
  it('本仓没有的套直接并入，不改入参', () => {
    const other: Ledger = {
      specs: {
        'tests/e2e/new.spec.ts': {
          result: '过',
          fingerprint: 'n1',
          at: at('09'),
          commit: 'new',
        },
      },
    };
    const before = JSON.stringify([mine, other]);
    const { ledger, merged } = mergeLedgerEntries(mine, other);
    expect(merged).toEqual(['tests/e2e/new.spec.ts']);
    expect(Object.keys(ledger.specs).sort()).toEqual([
      'tests/e2e/a.spec.ts',
      'tests/e2e/new.spec.ts',
    ]);
    expect(ledger.specs['tests/e2e/new.spec.ts']).toEqual(other.specs['tests/e2e/new.spec.ts']);
    expect(JSON.stringify([mine, other])).toBe(before);
  });
  it('另一份 at 更晚就用另一份的条目', () => {
    const other: Ledger = {
      specs: {
        'tests/e2e/a.spec.ts': { result: '没过', fingerprint: 'a2', at: at('09'), commit: 'newer' },
      },
    };
    const { ledger, merged } = mergeLedgerEntries(mine, other);
    expect(merged).toEqual(['tests/e2e/a.spec.ts']);
    expect(ledger.specs['tests/e2e/a.spec.ts']).toEqual(other.specs['tests/e2e/a.spec.ts']);
  });
  it('另一份 at 更早就留本仓的', () => {
    const other: Ledger = {
      specs: {
        'tests/e2e/a.spec.ts': { result: '没过', fingerprint: 'a0', at: at('07'), commit: 'older' },
      },
    };
    const { ledger, merged } = mergeLedgerEntries(mine, other);
    expect(merged).toEqual([]);
    expect(ledger.specs['tests/e2e/a.spec.ts']).toEqual(mine.specs['tests/e2e/a.spec.ts']);
    expect(Object.keys(ledger.specs)).toEqual(['tests/e2e/a.spec.ts']);
  });
  it('at 解析不了的按最早算，盖不了有时间的一条', () => {
    const other: Ledger = {
      specs: {
        'tests/e2e/a.spec.ts': { result: '没过', fingerprint: 'bad', at: '不是时间', commit: 'x' },
      },
    };
    const kept = mergeLedgerEntries(mine, other);
    expect(kept.merged).toEqual([]);
    expect(kept.ledger.specs['tests/e2e/a.spec.ts']).toEqual(mine.specs['tests/e2e/a.spec.ts']);
    const mineBad: Ledger = {
      specs: {
        'tests/e2e/a.spec.ts': {
          result: '过',
          fingerprint: 'a1',
          at: '不是时间',
          commit: 'old',
        },
      },
    };
    const otherGood: Ledger = {
      specs: {
        'tests/e2e/a.spec.ts': {
          result: '没过',
          fingerprint: 'a2',
          at: at('10'),
          commit: 'newer',
        },
      },
    };
    const taken = mergeLedgerEntries(mineBad, otherGood);
    expect(taken.merged).toEqual(['tests/e2e/a.spec.ts']);
    expect(taken.ledger.specs['tests/e2e/a.spec.ts']).toEqual(
      otherGood.specs['tests/e2e/a.spec.ts'],
    );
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
  it('视觉基线那套没过也不出卡：要主会话看过截图才更新基线', () => {
    const withVisual: Ledger = {
      ...ledger,
      specs: {
        ...ledger.specs,
        'tests/e2e/visual.spec.ts': {
          result: '没过',
          at: '2026-12-11T00:00:00.000Z',
          commit: 'aaa111',
        },
      },
    };
    const cards = cardsToPublish(withVisual, decl, 'D:/repo');
    expect(cards.some((card) => card.writeScope.includes('tests/e2e/visual.spec.ts'))).toBe(false);
  });

  it('只给没过且没在途修复卡的出卡，写范围只有测试文件，字段照登记写', () => {
    const cards = cardsToPublish(ledger, decl, 'D:/repo');
    expect(cards.map((card) => card.title)).toEqual([
      '修端到端：tests/e2e/a.spec.ts',
      '修端到端：tests/e2e/c.spec.ts',
    ]);
    expect(cards[0]).toMatchObject({
      repoPath: 'D:/repo',
      writeScope: ['tests/e2e/a.spec.ts'],
      verify: 'npx playwright test --config config/playwright.config.ts tests/e2e/a.spec.ts',
      goal: '这几套在当前主线单跑全过；先判失败是测试跟不上已有意改过的产品，还是产品坏了',
      pinnedMember: 'feng',
      taskType: '测试',
      heavy: true,
      stopWhen: '根因在写范围外的产品代码',
    });
    expect(cards[0]!.steps).toEqual([
      '副本里没有编好的产物，先 npx pnpm build',
      '单跑复现：npx playwright test --config config/playwright.config.ts tests/e2e/a.spec.ts',
      '对照产品代码和 git log 判断：是测试跟不上已有意改过的产品，还是产品坏了',
      '测试跟不上就改测试；产品坏了停下交回，写清文件、行号、怎么坏、建议怎么改',
      '全过后跑 node scripts/e2e-ledger.mjs 跑 tests/e2e/a.spec.ts 记账；按路径只提交改过的测试，docs/测试状态/ 两份不提交（在副本里做的，派活程序摘回时把账并进主仓）',
    ]);
    expect(cards[0]!.steps.some((step) => step.includes('提交改过的测试和 docs/测试状态/'))).toBe(
      false,
    );
    expect(cards[0]!.notes).toContain('abc123');
    expect(cards[0]!.notes).toContain('不改 tests/e2e/visual.spec.ts 和视觉基线');
    expect(cards[0]!.notes).toContain('不用 git stash/reset/checkout');
    expect(cards[1]!.writeScope).toEqual(['tests/e2e/c.spec.ts']);
  });
  it('在途卡的标题或写范围里有这套测试文件就挡住，已结束的不挡', () => {
    const cards = cardsToPublish(ledger, decl, 'D:/repo', [
      { title: '另一件在途的活', writeScope: ['tests/e2e/a.spec.ts'], status: 'claimed' },
      { title: '修端到端：tests/e2e/c.spec.ts', status: 'cancelled' },
    ]);
    expect(cards.map((card) => card.title)).toEqual(['修端到端：tests/e2e/c.spec.ts']);
  });
  it('写范围里的在途卡在第二页也挡住：六种状态翻页查全、按编号去重', async () => {
    const calls: { status?: unknown; detail?: unknown; cursor?: unknown }[] = [];
    const call = (name: string, args: Record<string, unknown>) => {
      expect(name).toBe('task_list');
      calls.push(args);
      const { status, cursor } = args as { status?: string; cursor?: string };
      if (status !== 'claimed') return Promise.resolve({ tasks: [] });
      if (cursor === undefined) {
        return Promise.resolve({
          tasks: [{ id: 'a', title: '另一件事', status: 'claimed', writeScope: [] }],
          nextCursor: '1',
        });
      }
      return Promise.resolve({
        tasks: [
          {
            id: 'b',
            title: '另一件在途的活',
            status: 'claimed',
            writeScope: ['tests/e2e/a.spec.ts'],
          },
          {
            id: 'b',
            title: '另一件在途的活',
            status: 'claimed',
            writeScope: ['tests/e2e/a.spec.ts'],
          },
        ],
      });
    };
    const tasks = await listInFlightTasks(call);
    expect(calls.map((args) => [args.status, args.detail, args.cursor])).toEqual([
      ['open', 'full', undefined],
      ['claimed', 'full', undefined],
      ['claimed', 'full', '1'],
      ['submitted', 'full', undefined],
      ['stuck', 'full', undefined],
      ['replan', 'full', undefined],
      ['lost', 'full', undefined],
    ]);
    expect(tasks.map((task) => task.id)).toEqual(['a', 'b']);
    const published: RepairCard[] = [];
    const client: TaskClient = {
      list: () => Promise.resolve(tasks),
      publish: (card) => {
        published.push(card);
        return Promise.resolve({});
      },
    };
    const result = await runChuKa({
      root: 'D:/repo',
      ledger,
      declarations: decl,
      client,
      listOnly: true,
      log: () => undefined,
    });
    expect(result.cards.map((card) => card.title)).toEqual(['修端到端：tests/e2e/c.spec.ts']);
    expect(result.blocked).toBe(1);
    expect(published).toEqual([]);
  });
  it('同块按覆盖范围第一条归组，每张最多 4 套', () => {
    const specs = ['z1', 'z2', 'z3', 'z4', 'z5'].map((n) => `tests/e2e/${n}.spec.ts`);
    const many: Ledger = {
      specs: Object.fromEntries(specs.map((spec) => [spec, { result: '没过' as const }])),
    };
    const groups = new Map<string, string[]>(specs.map((spec) => [spec, ['plugins/dispatch']]));
    const cards = cardsToPublish(many, groups, 'D:/repo');
    expect(cards).toHaveLength(2);
    expect(cards[0]!.title).toBe(`修端到端：${specs.slice(0, 4).join('、')}`);
    expect(cards[1]!.title).toBe(`修端到端：${specs[4]}`);
    expect(cards[0]!.writeScope).toEqual(specs.slice(0, 4));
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

describe('从基座地址文件取任务中心令牌', () => {
  it('用传进来的数据文件夹读令牌，注入的助手拿到空进程；没给就报错', async () => {
    interface EnsureOptions {
      dataRoot: string;
      repoRoot: string;
      env: Record<string, string | undefined>;
      timeoutMs: number;
      launch: () => { exitCode: number; kill(): void };
    }
    const seen: EnsureOptions[] = [];
    const tokenValue = `tok-${'from-address-file'}`;
    const fake = (options: EnsureOptions) => {
      seen.push(options);
      return Promise.resolve({ address: { token: tokenValue } });
    };
    const token = await taskCenterToken({
      dataRoot: 'D:/某数据文件夹',
      repoRoot: 'D:/repo',
      env: { FENG_X: '1' },
      ensureBasePipeAddress: fake,
    });
    expect(token).toBe(tokenValue);
    expect(seen[0]!.dataRoot).toBe('D:/某数据文件夹');
    expect(seen[0]!.repoRoot).toBe('D:/repo');
    expect(seen[0]!.timeoutMs).toBe(15_000);
    expect(seen[0]!.launch()).toMatchObject({ exitCode: 1 });
    await expect(taskCenterToken({ dataRoot: '  ', ensureBasePipeAddress: fake })).rejects.toThrow(
      '要连任务中心，给 FENG_DATA_DIR',
    );
  });
});

describe('手测也记账、按指纹判重测', () => {
  const hashes = new Map([
    ['tests/e2e/a.spec.ts', 'a1'],
    ['plugins/dispatch/server/index.mjs', 'd1'],
    ['apps/shell/main.ts', 'm1'],
  ]);
  const manual: Record<string, ManualEntry> = {
    'M-并发': {
      说明: '设置页把并发改成 2，派活只同时跑 2 件',
      覆盖: ['plugins/dispatch'],
      fingerprint: '',
      结果: '过',
      at: '2026-12-10T00:00:00.000Z',
      commit: 'abc',
    },
  };

  it('记手测后覆盖代码没变不进待测，改了就进；上次没过的也进', () => {
    const prints = manualFingerprints(hashes, manual);
    expect(prints.core).toMatch(/^[0-9a-f]{16}$/u);
    const own = prints.own.get('M-并发') ?? '';
    expect(own).not.toBe('');
    const ledger: Ledger = {
      specs: {},
      manual: {
        'M-并发': { ...manual['M-并发']!, ownFingerprint: own, coreFingerprint: prints.core },
      },
    };
    expect(pendingManual(manualFingerprints(hashes, ledger.manual), ledger)).toEqual([]);
    const changed = new Map([...hashes, ['plugins/dispatch/server/index.mjs', 'd2']]);
    expect(pendingManual(manualFingerprints(changed, ledger.manual), ledger)).toEqual(['M-并发']);
    ledger.manual!['M-并发'] = { ...ledger.manual!['M-并发']!, 结果: '没过' };
    expect(pendingManual(manualFingerprints(hashes, ledger.manual), ledger)).toEqual(['M-并发']);
  });

  it('手测指纹拆 own/core：改人人都用的代码 own 不变、core 变', () => {
    const prints = manualFingerprints(hashes, manual);
    const changed = new Map([...hashes, ['apps/shell/main.ts', 'm2']]);
    const after = manualFingerprints(changed, manual);
    expect(after.core).not.toBe(prints.core);
    expect(after.own.get('M-并发')).toBe(prints.own.get('M-并发'));
  });

  it('只 core 变了：冒烟组在当前 core 上过了就不列手测，没过就列', () => {
    const before = manualFingerprints(hashes, manual);
    const changed = new Map([...hashes, ['apps/shell/main.ts', 'm2']]);
    const after = manualFingerprints(changed, manual);
    const ledger: Ledger = {
      specs: {},
      manual: {
        'M-并发': {
          ...manual['M-并发']!,
          ownFingerprint: before.own.get('M-并发') ?? '',
          coreFingerprint: before.core,
        },
      },
    };
    expect(pendingManual(after, ledger, { smokePassed: true })).toEqual([]);
    expect(pendingManual(after, ledger, { smokePassed: false })).toEqual(['M-并发']);
    const ownChanged = manualFingerprints(
      new Map([...changed, ['plugins/dispatch/server/index.mjs', 'd2']]),
      manual,
    );
    expect(pendingManual(ownChanged, ledger, { smokePassed: true })).toEqual(['M-并发']);
  });

  it('旧账本只有合并指纹的手测照旧进待测', () => {
    const prints = manualFingerprints(hashes, manual);
    const legacy: Ledger = {
      specs: {},
      manual: { 'M-并发': { ...manual['M-并发']!, fingerprint: 'old-combined' } },
    };
    expect(pendingManual(prints, legacy, { smokePassed: true })).toEqual(['M-并发']);
  });

  it('记手测落盘 own/core 两份指纹', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-ledger-test-'));
    try {
      const split = manualFingerprints(hashes, manual);
      const own = split.own.get('M-并发') ?? '';
      const entry: ManualEntry = {
        ...manual['M-并发']!,
        ownFingerprint: own,
        coreFingerprint: split.core,
      };
      recordManual(dir, 'M-并发', entry);
      const reread = readLedger(dir);
      expect(reread.manual?.['M-并发']?.ownFingerprint).toBe(own);
      expect(reread.manual?.['M-并发']?.coreFingerprint).toBe(split.core);
      expect(reread.manual?.['M-并发']?.结果).toBe('过');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('汇总有手测节、功能覆盖节、生成提交和时间，没测试的功能排最前', () => {
    const mprints = manualFingerprints(hashes, manual);
    const ledger: Ledger = {
      specs: {},
      manual: {
        'M-并发': {
          ...manual['M-并发']!,
          ownFingerprint: mprints.own.get('M-并发') ?? '',
          coreFingerprint: mprints.core,
        },
      },
    };
    const features: Feature[] = [
      { 功能: '派活上限', 入口: '设置页', 端到端: [], 手测: ['M-并发'] },
      { 功能: '完全没测的功能', 入口: '某页', 端到端: [], 手测: [] },
    ];
    const md = summaryMarkdown(
      ledger,
      { own: new Map(), core: 'x', smoke: [] },
      {
        manualPrints: mprints,
        features,
        commit: 'deadbeef',
        generatedAt: '2026-12-10T03:00:00.000Z',
      },
    );
    expect(md).toContain('## 手测');
    expect(md).toContain('## 功能覆盖');
    expect(md).toContain('生成于 2026-12-10T03:00:00.000Z（UTC），提交 deadbeef');
    const none = md.indexOf('| 完全没测的功能 |');
    const tested = md.indexOf('| 派活上限 |');
    expect(none).toBeGreaterThan(-1);
    expect(tested).toBeGreaterThan(-1);
    expect(none).toBeLessThan(tested);
    expect(md).toContain('| M-并发 |');
    expect(md).toContain(
      '| M-并发 | 设置页把并发改成 2，派活只同时跑 2 件 | 过（代码没变） | 过 | abc | 否 |',
    );
  });

  it('汇总手测只 core 变了：冒烟组过了不重测、没过写待冒烟组重测', () => {
    const before = manualFingerprints(hashes, manual);
    const changed = new Map([...hashes, ['apps/shell/main.ts', 'm2']]);
    const after = manualFingerprints(changed, manual);
    const ledger: Ledger = {
      specs: {},
      manual: {
        'M-并发': {
          ...manual['M-并发']!,
          ownFingerprint: before.own.get('M-并发') ?? '',
          coreFingerprint: before.core,
        },
      },
    };
    const split = { own: new Map(), core: 'x', smoke: [] };
    const safe = summaryMarkdown(ledger, split, { manualPrints: after, smokePassed: true });
    expect(safe).toContain(
      '| M-并发 | 设置页把并发改成 2，派活只同时跑 2 件 | 过（代码没变） | 过 | abc | 否 |',
    );
    expect(safe).toContain('只动了共用代码、冒烟组已过 1 条');
    const unsafe = summaryMarkdown(ledger, split, { manualPrints: after, smokePassed: false });
    expect(unsafe).toContain(
      '| M-并发 | 设置页把并发改成 2，派活只同时跑 2 件 | 过，共用代码已改，待冒烟组重测 | 过 | abc | 是 |',
    );
  });

  it('查一个关键词同时查到端到端、手测和功能，各自带状态', () => {
    const decl = new Map<string, string[] | '全部'>([
      ['tests/e2e/settings.spec.ts', ['apps/ui/src/components/settings']],
    ]);
    const h = new Map([
      ['tests/e2e/settings.spec.ts', 's1'],
      ['apps/ui/src/components/settings/Members.tsx', 'u1'],
    ]);
    const prints = splitFingerprints(h, decl);
    const m: Record<string, ManualEntry> = {
      'M-设置': {
        说明: 'settings 页把并发改成 2',
        覆盖: ['apps/ui/src/components/settings'],
        fingerprint: '',
        结果: '过',
      },
    };
    const mprints = manualFingerprints(h, m);
    const ledger: Ledger = {
      specs: {
        'tests/e2e/settings.spec.ts': {
          result: '过',
          ownFingerprint: prints.own.get('tests/e2e/settings.spec.ts') ?? '',
          coreFingerprint: prints.core,
        },
      },
      manual: {
        'M-设置': {
          ...m['M-设置']!,
          ownFingerprint: mprints.own.get('M-设置') ?? '',
          coreFingerprint: mprints.core,
        },
      },
    };
    const features: Feature[] = [
      {
        功能: 'settings 成员',
        入口: 'settings 页',
        端到端: ['settings.spec.ts'],
        手测: ['M-设置'],
      },
    ];
    const rows = queryLedger({
      keyword: 'settings',
      prints,
      manualPrints: mprints,
      ledger,
      declarations: decl,
      features,
    });
    expect(new Set(rows.map((r) => r.类型))).toEqual(new Set(['端到端', '手测', '功能']));
    expect(rows.find((r) => r.类型 === '端到端')?.状态).toBe('过且代码没变');
    expect(rows.find((r) => r.类型 === '手测')?.状态).toBe('过且代码没变');
    expect(rows.find((r) => r.类型 === '功能')?.状态).toBe('过且代码没变');
  });

  it('并入副本账本不丢手测：新编号并进来、时间更晚的盖掉旧的，不改入参', () => {
    const mine: Ledger = {
      specs: {},
      manual: {
        M1: {
          说明: '旧',
          覆盖: [],
          fingerprint: 'f1',
          结果: '过',
          at: '2026-12-08T00:00:00.000Z',
        },
      },
    };
    const other: Ledger = {
      specs: {},
      manual: {
        M1: {
          说明: '新',
          覆盖: [],
          fingerprint: 'f2',
          结果: '没过',
          at: '2026-12-10T00:00:00.000Z',
        },
        M2: {
          说明: '手测二',
          覆盖: [],
          fingerprint: 'f3',
          结果: '过',
          at: '2026-12-10T00:00:00.000Z',
        },
      },
    };
    const before = JSON.stringify([mine, other]);
    const { ledger, merged } = mergeLedgerEntries(mine, other);
    expect(merged).toEqual(['手测：M1', '手测：M2']);
    expect(Object.keys(ledger.manual ?? {}).sort()).toEqual(['M1', 'M2']);
    expect(ledger.manual?.['M1']?.说明).toBe('新');
    expect(ledger.manual?.['M2']?.说明).toBe('手测二');
    expect(JSON.stringify([mine, other])).toBe(before);
  });

  it('记手测写进账本，换会话读同一份', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-ledger-test-'));
    try {
      const entry: ManualEntry = {
        说明: '设置页并发改成 2',
        覆盖: ['plugins/dispatch'],
        fingerprint: 'fp1',
        结果: '过',
        at: '2026-12-10T00:00:00.000Z',
        commit: 'abc',
      };
      recordManual(dir, 'M-落盘', entry);
      const reread = readLedger(dir);
      expect(reread.manual?.['M-落盘']).toEqual(entry);
      expect(reread.specs).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('功能关联的一条过一条没过，功能状态取最差', () => {
    const prints = {
      own: new Map([['tests/e2e/a.spec.ts', 'f']]),
      core: 'c',
      smoke: [],
    };
    const ledger: Ledger = {
      specs: {
        'tests/e2e/a.spec.ts': { result: '过', ownFingerprint: 'f', coreFingerprint: 'c' },
      },
      manual: {
        M1: { 说明: '手测', 覆盖: [], ownFingerprint: 'f', coreFingerprint: 'c', 结果: '没过' },
      },
    };
    const cov = featureCoverage(
      { 功能: 'X', 入口: 'Y', 端到端: ['a.spec.ts'], 手测: ['M1'] },
      prints,
      { own: new Map([['M1', 'f']]), core: 'c', smoke: [] },
      ledger,
    );
    expect(cov.状态).toBe('没过');
    expect(cov.要不要重测).toBe('是');
    expect(cov.条数).toBe(2);
  });

  it('功能覆盖里手测只是 core 变了、冒烟组已过就算过且代码没变', () => {
    const prints = { own: new Map(), core: 'c', smoke: [] };
    const manualPrints = { own: new Map([['M1', 'f']]), core: 'new-core', smoke: [] };
    const ledger: Ledger = {
      specs: {},
      manual: {
        M1: { 说明: '手测', 覆盖: [], ownFingerprint: 'f', coreFingerprint: 'c', 结果: '过' },
      },
    };
    const feature: Feature = { 功能: 'X', 入口: 'Y', 手测: ['M1'] };
    expect(featureCoverage(feature, prints, manualPrints, ledger, true).要不要重测).toBe('否');
    expect(featureCoverage(feature, prints, manualPrints, ledger, false).要不要重测).toBe('是');
  });
});

describe('共用代码指纹与冒烟组兜底', () => {
  const smokeSpecs = SMOKE_E2E.slice(0, 2);
  const decl = new Map<string, string[] | '全部'>([
    ['tests/e2e/a.spec.ts', ['plugins/dispatch']],
    ['tests/e2e/b.spec.ts', ['plugins/schedule']],
    [smokeSpecs[0]!, ['plugins/dispatch']],
    [smokeSpecs[1]!, '全部'],
  ]);
  const hashes = new Map([
    ['tests/e2e/a.spec.ts', 'a1'],
    ['tests/e2e/b.spec.ts', 'b1'],
    [smokeSpecs[0]!, 's1'],
    [smokeSpecs[1]!, 's2'],
    ['plugins/dispatch/server/index.mjs', 'd1'],
    ['plugins/schedule/server/index.mjs', 'sc1'],
  ]);

  function allPassed(coreFp: string) {
    const split = splitFingerprints(hashes, decl);
    const specs: Ledger['specs'] = {};
    for (const spec of decl.keys()) {
      specs[spec] = {
        result: '过',
        ownFingerprint: split.own.get(spec) ?? '',
        coreFingerprint: coreFp === 'current-core' ? split.core : coreFp,
      };
    }
    return { split, ledger: { specs } as Ledger };
  }

  it('只动共用代码、冒烟组已过：普通套件不进待测', () => {
    const { split, ledger } = allPassed('current-core');
    expect(pending(split, ledger, { smokePassed: true })).toEqual([]);
  });

  it('冒烟组没过：只列冒烟组那几套', () => {
    const { split, ledger } = allPassed('stale-core');
    expect(pending(split, ledger, { smokePassed: false })).toEqual(smokeSpecs);
  });

  it('改了套件自己覆盖的文件：进待测（只列命中的那几套）', () => {
    const { ledger } = allPassed('current-core');
    const changed = new Map([...hashes, ['plugins/dispatch/server/index.mjs', 'd2']]);
    const splitChanged = splitFingerprints(changed, decl);
    expect(pending(splitChanged, ledger, { smokePassed: true }).sort()).toEqual(
      ['tests/e2e/a.spec.ts', smokeSpecs[0]!, smokeSpecs[1]!].sort(),
    );
  });

  it('「待测 --全」照旧全列：只动共用代码也全列', () => {
    const { split, ledger } = allPassed('stale-core');
    void split;
    expect(pending(split, ledger, { all: true, smokePassed: false }).sort()).toEqual(
      [...decl.keys()].sort(),
    );
  });

  it('smokePassed 只认冒烟组在当前共用指纹上都过且自己那份没变', () => {
    const { split, ledger } = allPassed('current-core');
    expect(smokePassed(split, ledger)).toBe(true);
    const broken: Ledger = {
      ...ledger,
      specs: {
        ...ledger.specs,
        [smokeSpecs[1]!]: {
          result: '过',
          ownFingerprint: split.own.get(smokeSpecs[1]!) ?? '',
          coreFingerprint: 'old',
        },
      },
    };
    expect(smokePassed(split, broken)).toBe(false);
  });

  it('出卡标题超长不失败：只列套数、文件名写进补充说明', async () => {
    const specs: string[] = [];
    for (let i = 0; i < 6; i++) specs.push('tests/e2e/very-long-name-' + i + '.spec.ts');
    const many: Ledger = {
      specs: Object.fromEntries(specs.map((s) => [s, { result: '没过' as const }])),
    };
    const groups = new Map(specs.map((s) => [s, ['plugins/dispatch']]));
    const cards = cardsToPublish(many, groups, 'D:/repo');
    expect(cards).toHaveLength(2);
    for (const card of cards) expect(card.title.length).toBeLessThanOrEqual(120);
    expect(cards[0]!.title).toBe('修端到端：4 套端到端');
    expect(cards[0]!.notes).toContain(specs[0]!);
    const sent: RepairCard[] = [];
    let fails = 0;
    const client: TaskClient = {
      list: () => Promise.resolve([]),
      publish: (card) => {
        fails++;
        if (fails === 1) return Promise.reject(new Error('炸了'));
        sent.push(card);
        return Promise.resolve({});
      },
    };
    const logs: string[] = [];
    const result = await runChuKa({
      root: 'D:/repo',
      ledger: many,
      declarations: groups,
      client,
      log: (m) => logs.push(m),
    });
    expect(sent).toHaveLength(1);
    expect(logs.some((l) => l.includes('出卡失败'))).toBe(true);
    expect(result.published).toHaveLength(1);
  });

  it('汇总不出叠字：只动共用代码、冒烟组已过的仍写「过（代码没变）」', () => {
    const { split, ledger } = allPassed('stale-core');
    const md = summaryMarkdown(ledger, split, { smokePassed: true });
    expect(md).not.toContain('过过');
    expect(md).toContain('| 过（代码没变） |');
  });
});

describe('覆盖登记只认 HEAD 已提交的 spec', () => {
  const entry = () => ({ result: '过' as const, ownFingerprint: 'f1', coreFingerprint: 'c1' });
  const scratch = () => mkdtempSync(join(tmpdir(), 'e2e-ledger-head-'));
  const git = (args: string[], dir: string) =>
    execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  it('工作区多一份未提交、覆盖行不合法的 spec：跳过它，其余照常列待测、账本正常并回', () => {
    const dir = scratch();
    try {
      git(['init', '-q'], dir);
      git(['config', 'user.email', 'someone@example.com'], dir);
      git(['config', 'user.name', '某人'], dir);
      mkdirSync(join(dir, 'tests/e2e'), { recursive: true });
      mkdirSync(join(dir, 'plugins/dispatch'), { recursive: true });
      mkdirSync(join(dir, 'docs/测试状态'), { recursive: true });
      writeFileSync(join(dir, 'plugins/dispatch/index.mjs'), 'ok', 'utf8');
      writeFileSync(join(dir, 'tests/e2e/a.spec.ts'), '// 覆盖：plugins/dispatch\n', 'utf8');
      writeFileSync(join(dir, 'docs/测试状态/账本.json'), JSON.stringify({ specs: {} }), 'utf8');
      git(
        ['add', 'docs/测试状态/账本.json', 'plugins/dispatch/index.mjs', 'tests/e2e/a.spec.ts'],
        dir,
      );
      git(['commit', '-qm', 'init'], dir);
      writeFileSync(
        join(dir, 'tests/e2e/zz-tmp.spec.ts'),
        '// 覆盖：plugins/knowledge（临时排查，不提交）\n',
        'utf8',
      );
      const read = readCommittedDeclarations(dir);
      expect(read.skipped).toEqual(['tests/e2e/zz-tmp.spec.ts']);
      expect(read.problems).toEqual([]);
      expect(read.declarations.get('tests/e2e/a.spec.ts')).toEqual(['plugins/dispatch']);
      expect(read.declarations.has('tests/e2e/zz-tmp.spec.ts')).toBe(false);
      const split = splitFingerprints(fileHashes(dir), read.declarations);
      expect(pending(split, readLedger(dir))).toEqual(['tests/e2e/a.spec.ts']);
      const patch = { specs: { 'tests/e2e/a.spec.ts': entry() } };
      mergeIntoMain(dir, patch);
      expect(readLedger(dir).specs['tests/e2e/a.spec.ts']?.result).toBe('过');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('已提交的一份覆盖行不合法：只标这一份登记有误，其余照常进待测', () => {
    const dir = scratch();
    try {
      git(['init', '-q'], dir);
      git(['config', 'user.email', 'someone@example.com'], dir);
      git(['config', 'user.name', '某人'], dir);
      mkdirSync(join(dir, 'tests/e2e'), { recursive: true });
      mkdirSync(join(dir, 'plugins/dispatch'), { recursive: true });
      mkdirSync(join(dir, 'docs/测试状态'), { recursive: true });
      writeFileSync(join(dir, 'plugins/dispatch/index.mjs'), 'ok', 'utf8');
      writeFileSync(join(dir, 'tests/e2e/a.spec.ts'), '// 覆盖：plugins/dispatch\n', 'utf8');
      writeFileSync(
        join(dir, 'tests/e2e/bad.spec.ts'),
        '// 覆盖：plugins/knowledge（临时排查，不提交）\n',
        'utf8',
      );
      writeFileSync(join(dir, 'docs/测试状态/账本.json'), JSON.stringify({ specs: {} }), 'utf8');
      git(
        [
          'add',
          'docs/测试状态/账本.json',
          'plugins/dispatch/index.mjs',
          'tests/e2e/a.spec.ts',
          'tests/e2e/bad.spec.ts',
        ],
        dir,
      );
      git(['commit', '-qm', 'init'], dir);
      const read = readCommittedDeclarations(dir);
      expect(read.skipped).toEqual([]);
      expect(read.problems).toHaveLength(1);
      expect(read.problems[0]).toContain('tests/e2e/bad.spec.ts 登记有误');
      expect([...read.declarations.keys()]).toEqual(['tests/e2e/a.spec.ts']);
      const split = splitFingerprints(fileHashes(dir), read.declarations);
      expect(pending(split, readLedger(dir))).toEqual(['tests/e2e/a.spec.ts']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('工作区改了覆盖行也不算：只读 HEAD 里已提交的那一版', () => {
    const dir = scratch();
    try {
      git(['init', '-q'], dir);
      git(['config', 'user.email', 'someone@example.com'], dir);
      git(['config', 'user.name', '某人'], dir);
      mkdirSync(join(dir, 'tests/e2e'), { recursive: true });
      mkdirSync(join(dir, 'plugins/dispatch'), { recursive: true });
      writeFileSync(join(dir, 'plugins/dispatch/index.mjs'), 'ok', 'utf8');
      writeFileSync(join(dir, 'tests/e2e/a.spec.ts'), '// 覆盖：plugins/dispatch\n', 'utf8');
      git(['add', 'plugins/dispatch/index.mjs', 'tests/e2e/a.spec.ts'], dir);
      git(['commit', '-qm', 'init'], dir);
      writeFileSync(
        join(dir, 'tests/e2e/a.spec.ts'),
        '// 覆盖：plugins/knowledge（临时排查）\n',
        'utf8',
      );
      const read = readCommittedDeclarations(dir);
      expect(read.problems).toEqual([]);
      expect(read.declarations.get('tests/e2e/a.spec.ts')).toEqual(['plugins/dispatch']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('副本跑并回失败留原始结果', () => {
  const entry = () => ({
    result: '过' as const,
    ownFingerprint: 'own-1',
    coreFingerprint: 'core-1',
    at: '2026-12-11T00:00:00.000Z',
    commit: 'abcdef123456',
  });

  it('并回失败时结果留在盘上，新命令补并后账本里能看到那条结果', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-ledger-restore-'));
    const g = (args: string[]) =>
      execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    try {
      g(['init', '-q']);
      g(['config', 'user.email', 'someone@example.com']);
      g(['config', 'user.name', '某人']);
      mkdirSync(join(dir, 'tests/e2e'), { recursive: true });
      mkdirSync(join(dir, 'docs/测试状态'), { recursive: true });
      mkdirSync(join(dir, 'plugins/dispatch'), { recursive: true });
      writeFileSync(join(dir, 'plugins/dispatch/index.mjs'), 'ok', 'utf8');
      writeFileSync(join(dir, 'tests/e2e/a.spec.ts'), '// 覆盖：plugins/dispatch\n', 'utf8');
      writeFileSync(join(dir, 'docs/测试状态/账本.json'), JSON.stringify({ specs: {} }), 'utf8');
      g(['add', 'docs/测试状态/账本.json', 'plugins/dispatch/index.mjs', 'tests/e2e/a.spec.ts']);
      g(['commit', '-qm', 'init']);
      const head = g(['rev-parse', 'HEAD']).trim();
      const target = join(dir, '副本');
      const logs: string[] = [];
      const results = { 'tests/e2e/a.spec.ts': entry() };
      const saved = stashCopyResult(dir, results, head, 5, 1700000000000);
      expect(existsSync(saved)).toBe(true);
      const savedParsed = JSON.parse(readFileSync(saved, 'utf8')) as Record<string, unknown>;
      expect(savedParsed['specs']).toEqual(results);
      let clock = 0;
      await runCopy({
        root: dir,
        dir: target,
        groupSize: 11,
        deps: {
          git: (args: string[]) => g(args).trim(),
          install: () => {
            return;
          },
          build: () => {
            return;
          },
          mergeIntoMain: () => {
            throw new Error('主仓账本被占，并回失败');
          },
          runTests: ({ reportPath }: { reportPath: string }) => {
            writeFileSync(
              reportPath,
              JSON.stringify({
                suites: [
                  {
                    file: 'a.spec.ts',
                    specs: [{ file: 'a.spec.ts', tests: [{ results: [{ status: 'passed' }] }] }],
                  },
                ],
              }),
              'utf8',
            );
            return { status: 0, tail: '' };
          },
          log: (m: string) => logs.push(m),
          now: () => clock++,
        },
      }).then(
        () => {
          throw new Error('并回失败应该抛出');
        },
        (error: Error) => {
          expect(error.message).toContain('并回失败');
        },
      );
      expect(logs.some((line) => line.includes('补并 '))).toBe(true);
      expect(readLedger(dir).specs['tests/e2e/a.spec.ts']).toBeUndefined();
      const { merged } = restoreCopyResult(dir, saved);
      expect(merged).toEqual(['tests/e2e/a.spec.ts']);
      expect(readLedger(dir).specs['tests/e2e/a.spec.ts']).toEqual(entry());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('账本读盘出错不冲掉历史', () => {
  const entry = () => ({ result: '过' as const, at: '2026-12-10T00:00:00.000Z', commit: 'abc' });
  const ledgerPath = (dir: string) => join(dir, 'docs/测试状态/账本.json');
  const pendingPath = (dir: string) => join(dir, '.cache/测过账本-待补记.json');

  it('账本是半截 JSON：record 抛错、账本原样不动，这次结果进待补记，修好后并回去', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-ledger-test-'));
    try {
      mkdirSync(join(dir, 'docs/测试状态'), { recursive: true });
      const broken = '{"specs": {"tests/e2e/a.spec.ts": ';
      writeFileSync(ledgerPath(dir), broken, 'utf8');
      expect(() => record(dir, { 'tests/e2e/b.spec.ts': entry() })).toThrow(/读不到账本/);
      expect(readFileSync(ledgerPath(dir), 'utf8')).toBe(broken);
      const pending = JSON.parse(readFileSync(pendingPath(dir), 'utf8')) as Record<string, unknown>;
      const pendingSpecs = pending['specs'] as Record<string, unknown>;
      expect(pendingSpecs).toBeTypeOf('object');
      expect(Object.keys(pendingSpecs)).toEqual(['tests/e2e/b.spec.ts']);
      writeFileSync(
        ledgerPath(dir),
        JSON.stringify({ specs: { 'tests/e2e/a.spec.ts': entry() }, manual: {} }),
        'utf8',
      );
      record(dir, { 'tests/e2e/c.spec.ts': entry() });
      expect(Object.keys(readLedger(dir).specs).sort()).toEqual([
        'tests/e2e/a.spec.ts',
        'tests/e2e/b.spec.ts',
        'tests/e2e/c.spec.ts',
      ]);
      expect(existsSync(pendingPath(dir))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('云端并入（onlyNewer）只写本机没有或本机记得更早的，本机后来跑过的不被旧结果盖掉（复审 R20）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-ledger-test-'));
    try {
      const at = (day: string) => `2026-12-${day}T00:00:00.000Z`;
      mkdirSync(join(dir, 'docs/测试状态'), { recursive: true });
      writeFileSync(
        ledgerPath(dir),
        JSON.stringify({
          specs: {
            // 本机在提交 B 上修好后 15 号记成过：比云端 14 号那次晚。
            'tests/e2e/fixed.spec.ts': { result: '过', at: at('15'), commit: 'bbb' },
            // 本机 13 号记的旧结果：比云端那次早，该被云端更新。
            'tests/e2e/old.spec.ts': { result: '没过', at: at('13'), commit: 'zzz' },
          },
          manual: {},
        }),
        'utf8',
      );
      const cloud = (result: '过' | '没过') => ({
        result,
        at: at('14'),
        commit: 'aaa',
        来源: '云端',
      });
      const written = record(
        dir,
        {
          'tests/e2e/fixed.spec.ts': cloud('没过'),
          'tests/e2e/old.spec.ts': cloud('过'),
          'tests/e2e/new.spec.ts': cloud('过'),
        },
        { onlyNewer: true },
      );
      expect(written).toEqual(['tests/e2e/new.spec.ts', 'tests/e2e/old.spec.ts']);
      const specs = readLedger(dir).specs;
      expect(specs['tests/e2e/fixed.spec.ts']).toMatchObject({ result: '过', commit: 'bbb' });
      expect(specs['tests/e2e/old.spec.ts']).toMatchObject({ result: '过', commit: 'aaa' });
      expect(specs['tests/e2e/new.spec.ts']).toMatchObject({ result: '过', commit: 'aaa' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('账本文件不存在：record 照常新建，换会话能读回', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-ledger-test-'));
    try {
      expect(existsSync(ledgerPath(dir))).toBe(false);
      record(dir, { 'tests/e2e/new.spec.ts': entry() });
      const ledger = readLedger(dir);
      expect(ledger.specs['tests/e2e/new.spec.ts']).toEqual(entry());
      expect(ledger.manual).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('两个进程同时记账：两条都在，谁也不盖谁', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-ledger-test-'));
    try {
      const scriptUrl = new URL('../../scripts/e2e-ledger.mjs', import.meta.url).href;
      const note = (spec: string) => {
        const results = { [spec]: entry() };
        const code =
          `import(${JSON.stringify(scriptUrl)})` +
          `.then(m => m.record(${JSON.stringify(dir)}, ${JSON.stringify(results)}))` +
          '.then(() => process.exit(0))' +
          '.catch(e => { console.error(e.message || e); process.exit(1); })';
        return new Promise<void>((resolve, reject) => {
          const child = spawn(process.execPath, ['-e', code], { windowsHide: true });
          child.on('error', reject);
          child.on('exit', (code) =>
            code === 0 ? resolve() : reject(new Error(`子进程退出 ${code}`)),
          );
        });
      };
      await Promise.all([note('tests/e2e/p1.spec.ts'), note('tests/e2e/p2.spec.ts')]);
      expect(Object.keys(readLedger(dir).specs).sort()).toEqual([
        'tests/e2e/p1.spec.ts',
        'tests/e2e/p2.spec.ts',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('账本普通锁的持有进程判活', () => {
  const lockPath = (dir: string) => join(dir, '.cache/测过账本.lock');

  function lockDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-ledger-lock-'));
    mkdirSync(join(dir, '.cache'), { recursive: true });
    return dir;
  }

  it('锁里是已退出进程的号：不等到一分钟，当场接管', () => {
    const dir = lockDir();
    try {
      writeFileSync(
        lockPath(dir),
        JSON.stringify({ pid: 2_000_000_000, startedAt: '2026-12-13T00:00:00.000Z' }),
        'utf8',
      );
      const value = withLock(dir, () => '拿到了');
      expect(value).toBe('拿到了');
      expect(existsSync(lockPath(dir))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('锁里是活着的进程号：照旧等满一分钟再报错', () => {
    const dir = lockDir();
    try {
      writeFileSync(
        lockPath(dir),
        JSON.stringify({ pid: process.pid, startedAt: '2026-12-13T00:00:00.000Z' }),
        'utf8',
      );
      let clock = 0;
      let sleeps = 0;
      expect(() =>
        withLock(dir, () => '不该拿到', {
          now: () => clock,
          timeoutMs: 60_000,
          sleep: (ms) => {
            clock += ms;
            sleeps += 1;
          },
        }),
      ).toThrow(/一分钟没放开/);
      expect(sleeps).toBeGreaterThan(0);
      expect(clock).toBeGreaterThan(60_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('旧格式空锁读不出进程号：照旧等满一分钟再接管', () => {
    const dir = lockDir();
    try {
      writeFileSync(lockPath(dir), '', 'utf8');
      let clock = 0;
      const value = withLock(dir, () => '接管了', {
        now: () => clock,
        timeoutMs: 60_000,
        sleep: (ms) => {
          clock += ms;
        },
      });
      expect(value).toBe('接管了');
      expect(clock).toBeGreaterThan(60_000);
      expect(existsSync(lockPath(dir))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('云端并入与手测单', () => {
  const split = splitFingerprints(base, declarations);
  it('云端逐条结果按那次提交的指纹记账，没跑完的不记', () => {
    const jsonl = [
      JSON.stringify({ kind: 'plan', file: 'tests/e2e/a.spec.ts', planned: 1 }),
      JSON.stringify({ file: 'tests/e2e/a.spec.ts', status: 'passed' }),
      JSON.stringify({ kind: 'plan', file: 'tests/e2e/b.spec.ts', planned: 2 }),
      JSON.stringify({ file: 'tests/e2e/b.spec.ts', status: 'failed' }),
    ].join('\n');
    const results = cloudResults({
      jsonlTexts: [jsonl],
      prints: split,
      headSha: '0123456789abcdef',
      at: '2026-12-14T00:00:00Z',
    });
    expect(Object.keys(results)).toEqual(['tests/e2e/a.spec.ts']);
    expect(results['tests/e2e/a.spec.ts']).toMatchObject({
      result: '过',
      ownFingerprint: split.own.get('tests/e2e/a.spec.ts'),
      coreFingerprint: split.core,
      commit: '0123456789ab',
      来源: '云端',
    });
  });

  it('手测单列没在真机测过的功能（端到端过了也列），按改到的单元筛', () => {
    const ownA = split.own.get('tests/e2e/a.spec.ts') ?? '';
    const ledger: Ledger = {
      specs: {
        'tests/e2e/a.spec.ts': { result: '过', ownFingerprint: ownA, coreFingerprint: split.core },
      },
    };
    const features = [
      { 功能: '派活', 入口: '任务中心', 端到端: ['a.spec.ts'], 手测: [], 单元: 'plugins/dispatch' },
      { 功能: '定时', 入口: '定时页', 端到端: [], 手测: [], 单元: 'plugins/schedule' },
    ];
    const args = {
      features,
      ledger,
      prints: split,
      manualPrints: manualFingerprints(base, {}),
      smokeOk: true,
    };
    expect(
      manualChecklist({ ...args, touched: null }).map((item) => `${item.档}:${item.功能}`),
    ).toEqual(['自动过:派活', '没测过或要重测:定时']);
    expect(
      manualChecklist({ ...args, touched: ['plugins/schedule/server/index.mjs'] }).map(
        (item) => item.功能,
      ),
    ).toEqual(['定时']);
  });

  it('手测单按改动筛时，单元界面写在 apps/ui 里、或只改了挂着的端到端，也算改到（复审 2026-12-15）', () => {
    const features = [
      { 功能: '设置搜索', 入口: '设置页', 端到端: [], 手测: [], 单元: 'plugins/settings' },
      { 功能: '派活', 入口: '任务中心', 端到端: ['a.spec.ts'], 手测: [], 单元: 'plugins/dispatch' },
      { 功能: '定时', 入口: '定时页', 端到端: [], 手测: [], 单元: 'plugins/schedule' },
    ];
    const args = {
      features,
      ledger: { specs: {} } as Ledger,
      prints: split,
      manualPrints: manualFingerprints(base, {}),
      smokeOk: true,
    };
    const names = (touched: string[]) =>
      manualChecklist({ ...args, touched }).map((item) => item.功能);
    expect(names(['apps/ui/src/components/settings/SettingsPage.tsx'])).toEqual(['设置搜索']);
    expect(names(['tests/e2e/a.spec.ts'])).toEqual(['派活']);
    expect(names(['apps/ui/src/components/status/NoticeBar.tsx'])).toEqual([]);
    expect(featureTouched(features[2]!, ['plugins/schedule/server/index.mjs'])).toBe(true);
    // 单元名是别的单元的前缀时不串（plugins/settings 不算 plugins/settings-x）。
    expect(featureTouched(features[0]!, ['plugins/settings-x/a.ts'])).toBe(false);
  });
});

describe('功能分档', () => {
  const split = splitFingerprints(base, declarations);
  const ownA = split.own.get('tests/e2e/a.spec.ts') ?? '';
  const manualPrints = manualFingerprints(base, { 'M-1': { 覆盖: ['plugins/dispatch'] } });
  const ledger: Ledger = {
    specs: {
      'tests/e2e/a.spec.ts': { result: '过', ownFingerprint: ownA, coreFingerprint: split.core },
    },
    manual: {
      'M-1': {
        说明: '真机点过',
        覆盖: ['plugins/dispatch'],
        结果: '过',
        ownFingerprint: manualPrints.own.get('M-1') ?? '',
        coreFingerprint: manualPrints.core,
      },
    },
  };
  it('端到端过只算自动过，真机手测过才算真机过，写了认可才算你认可', () => {
    const tier = (feature: Feature) => featureTier(feature, split, manualPrints, ledger, true);
    expect(tier({ 功能: 'x', 入口: 'y', 端到端: [], 手测: [] })).toBe('没测过或要重测');
    expect(tier({ 功能: 'x', 入口: 'y', 端到端: ['a.spec.ts'], 手测: [] })).toBe('自动过');
    expect(tier({ 功能: 'x', 入口: 'y', 端到端: ['a.spec.ts'], 手测: ['M-1'] })).toBe('真机过');
    expect(tier({ 功能: 'x', 入口: 'y', 端到端: [], 手测: ['M-1'], 认可: '2026-12-14' })).toBe(
      '你认可',
    );
  });
});
