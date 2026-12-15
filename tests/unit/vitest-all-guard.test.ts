import { describe, expect, it } from 'vitest';
import { ALL_UNITS_HINT, assertUnitFilter, runsAllUnits } from '../../scripts/vitest-all-guard.mjs';

describe('根目录 vitest 全量保护', () => {
  it('run 不带文件就算全跑；带文件、--changed、related、监视模式都不算', () => {
    expect(runsAllUnits(['run'])).toBe(true);
    expect(runsAllUnits(['run', '--maxWorkers', '4', '--coverage=false'])).toBe(true);
    expect(runsAllUnits(['run', '--exclude', 'x/**', '-t', '某条'])).toBe(true);
    expect(runsAllUnits(['run', 'tests/unit/a.test.ts'])).toBe(false);
    expect(runsAllUnits(['run', '--config', 'config/vitest.config.ts', 'a.test.ts'])).toBe(false);
    expect(runsAllUnits(['run', '--changed', 'HEAD~1'])).toBe(false);
    expect(runsAllUnits(['related', 'a.ts', '--run'])).toBe(false);
    expect(runsAllUnits(['watch'])).toBe(false);
    expect(runsAllUnits(['tests/unit/a.test.ts'])).toBe(false);
  });

  it('不写 run 时：终端里是监视模式不拦，非终端（脚本、代理）照样全跑要拦，写了 --run 也拦', () => {
    expect(runsAllUnits([], { interactive: true })).toBe(false);
    expect(runsAllUnits([], { interactive: false })).toBe(true);
    expect(runsAllUnits(['--run'], { interactive: true })).toBe(true);
  });

  it('空清单（$(git grep …) 算空）就报错带提示；设 FENG_ALL_UNITS=1 放行', () => {
    const argv = ['node', 'vitest.mjs', 'run'];
    expect(() => assertUnitFilter({ argv, env: {}, interactive: false })).toThrow(ALL_UNITS_HINT);
    expect(() =>
      assertUnitFilter({ argv, env: { FENG_ALL_UNITS: '1' }, interactive: false }),
    ).not.toThrow();
    expect(() =>
      assertUnitFilter({ argv: [...argv, 'tests/unit/a.test.ts'], env: {}, interactive: false }),
    ).not.toThrow();
  });
});
