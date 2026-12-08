import { describe, expect, it } from 'vitest';
import {
  fingerprints,
  pending,
  resultsFromReport,
  type Ledger,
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
