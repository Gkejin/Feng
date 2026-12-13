import { describe, expect, it } from 'vitest';
import { outOfScope, scopesOverlap } from '../../plugins/task-board/center.mjs';
import { clashPathOf } from '../../plugins/dispatch/center-dispatch.mjs';

const REPO = 'D:/仓库';
const LEDGER = 'docs/测试状态/账本.json';
const STATUS = 'docs/测试状态/测试状态.md';

describe('任务中心：测过账本两份不算写范围撞车', () => {
  it('两件只在账本两份上重叠：不撞', () => {
    expect(
      scopesOverlap(
        { repoPath: REPO, writeScope: [LEDGER, STATUS] },
        { repoPath: REPO, writeScope: [STATUS, 'docs/测试状态/账本.json'] },
      ),
    ).toBe(false);
  });

  it('账本写成反斜杠、大小写不同也跳过', () => {
    expect(
      scopesOverlap(
        { repoPath: REPO, writeScope: ['docs\\测试状态\\账本.json'] },
        { repoPath: REPO, writeScope: [LEDGER] },
      ),
    ).toBe(false);
  });

  it('除了账本还共用别的文件：照旧算撞', () => {
    expect(
      scopesOverlap(
        { repoPath: REPO, writeScope: [LEDGER, 'plugins/task-board/center/scope.mjs'] },
        { repoPath: REPO, writeScope: [STATUS, 'plugins/task-board/center/scope.mjs'] },
      ),
    ).toBe(true);
  });

  it('写整个 docs/测试状态 目录的照旧算撞', () => {
    expect(
      scopesOverlap(
        { repoPath: REPO, writeScope: ['docs/测试状态'] },
        { repoPath: REPO, writeScope: [LEDGER] },
      ),
    ).toBe(true);
  });

  it('整仓写范围照旧和账本撞', () => {
    expect(
      scopesOverlap({ repoPath: REPO, writeScope: [''] }, { repoPath: REPO, writeScope: [STATUS] }),
    ).toBe(true);
  });

  it('出范围判定不跳过账本：没列却改了账本照样报出范围', () => {
    expect(outOfScope({ writeScope: ['src/a.ts'] }, [LEDGER, 'src/a.ts'])).toEqual([LEDGER]);
  });

  it('列了账本的件改账本不算出范围', () => {
    expect(outOfScope({ writeScope: [LEDGER] }, [LEDGER])).toEqual([]);
  });
});

describe('任务中心：写范围里的源文件盖住同名类型声明', () => {
  it('写了 driver.mjs 时改 driver.d.mts 不算出范围', () => {
    expect(
      outOfScope({ writeScope: ['plugins/acp-driver/driver.mjs'] }, [
        'plugins/acp-driver/driver.d.mts',
      ]),
    ).toEqual([]);
  });
  it('改别的类型声明照旧出范围', () => {
    expect(
      outOfScope({ writeScope: ['plugins/acp-driver/driver.mjs'] }, [
        'plugins/acp-driver/other.d.mts',
      ]),
    ).toEqual(['plugins/acp-driver/other.d.mts']);
  });
  it('写的是目录时不额外放行同目录声明以外的文件', () => {
    expect(
      outOfScope({ writeScope: ['plugins/acp-driver'] }, ['plugins/acp-driver/driver.d.mts']),
    ).toEqual([]);
  });
});

describe('派活报撞车文件：测过账本两份跳过', () => {
  it('撞在账本上、另有一条真文件：报真文件', () => {
    expect(clashPathOf([LEDGER, 'src/a.ts'], [STATUS, 'src/a.ts'])).toBe('src/a.ts');
  });

  it('只和账本重叠：不报账本', () => {
    expect(clashPathOf([LEDGER], [LEDGER])).toBe('');
  });

  it('对方写的是整个 docs/测试状态 目录：照旧报出账本那条', () => {
    expect(clashPathOf(['docs/测试状态'], [LEDGER])).toBe(LEDGER);
  });

  it('别的文件照旧报占着那件写的那条原文', () => {
    expect(clashPathOf(['src/a'], ['src/a/b.ts'])).toBe('src/a/b.ts');
  });
});
