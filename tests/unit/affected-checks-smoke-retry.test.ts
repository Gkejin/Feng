import { describe, expect, it } from 'vitest';
import {
  failedSpecsFromReport,
  retryFailedSmoke,
  runE2eSpecs,
  smokeRunEnv,
} from '../../scripts/affected-checks.mjs';

const LAYOUT = 'tests/e2e/layout.spec.ts';
const ALL_PLUGINS = 'tests/e2e/all-plugins-start.spec.ts';

describe('测试版冒烟端到端：串行跑，失败的文件单独重跑一次', () => {
  it('冒烟端到端串行跑：没设 FENG_E2E_WORKERS 时设成 1，显式设了就照用，不改传进来的环境', () => {
    const base = { PATH: 'C:/bin' };
    const env = smokeRunEnv(base);

    expect(env['FENG_E2E_WORKERS']).toBe('1');
    expect(env['PATH']).toBe('C:/bin');
    expect(base).toEqual({ PATH: 'C:/bin' });
    expect(smokeRunEnv({ FENG_E2E_WORKERS: '3' })['FENG_E2E_WORKERS']).toBe('3');
  });

  it('从 Playwright JSON 报告里取没过的文件：嵌套 suites 逐层看 ok，过了的不算，报告缺字段给空', () => {
    const report = {
      suites: [
        {
          title: '端到端',
          file: LAYOUT,
          specs: [
            { title: '布局', ok: false, file: LAYOUT },
            { title: '另一条', ok: true, file: LAYOUT },
          ],
          suites: [
            {
              title: '子组',
              specs: [
                { title: '深一层', ok: false, file: ALL_PLUGINS },
                { title: '深一层第二条', ok: false, file: ALL_PLUGINS },
              ],
            },
          ],
        },
      ],
    };

    expect(failedSpecsFromReport(report)).toEqual([ALL_PLUGINS, LAYOUT]);
    expect(failedSpecsFromReport({})).toEqual([]);
    expect(failedSpecsFromReport(null)).toEqual([]);
  });

  it('第一次跑没过、单独重跑过了 → 算过，并写明哪条第一次超时、重跑过了', () => {
    const calls: string[][] = [];
    const result = runE2eSpecs([LAYOUT], {
      retryFailed: true,
      run: (args) => {
        calls.push([...args]);
        return args.includes('--workers=1') ? 0 : 1;
      },
      failedSpecs: () => [LAYOUT],
    });

    expect(result.status).toBe(0);
    expect(result.recovered).toEqual([LAYOUT]);
    expect(result.stillFailing).toEqual([]);
    expect(result.lines).toEqual([
      `${LAYOUT} 第一次跑没过（多为并行争名额跑满超时），单独 --workers=1 重跑过了，算过`,
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual([
      'test',
      '--config',
      'config/playwright.config.ts',
      '--workers=1',
      LAYOUT,
    ]);
  });

  it('重跑还不过 → 判不过，写明哪条重跑还是没过，重跑过的仍算过', () => {
    const result = runE2eSpecs([ALL_PLUGINS, LAYOUT], {
      retryFailed: true,
      run: (args) => (args.includes('--workers=1') && args.includes(ALL_PLUGINS) ? 0 : 1),
      failedSpecs: () => [ALL_PLUGINS, LAYOUT],
    });

    expect(result.status).toBe(1);
    expect(result.recovered).toEqual([ALL_PLUGINS]);
    expect(result.stillFailing).toEqual([LAYOUT]);
    expect(result.lines).toEqual([
      `${ALL_PLUGINS} 第一次跑没过（多为并行争名额跑满超时），单独 --workers=1 重跑过了，算过`,
      `${LAYOUT} 第一次跑没过（多为并行争名额跑满超时），单独 --workers=1 重跑还是没过，判不过`,
    ]);
  });

  it('第一次就全过：不重跑，也不多写一行', () => {
    const calls: string[][] = [];
    const result = runE2eSpecs([LAYOUT], {
      retryFailed: true,
      run: (args) => {
        calls.push([...args]);
        return 0;
      },
      failedSpecs: () => [LAYOUT],
    });

    expect(result).toEqual({ status: 0, recovered: [], stillFailing: [], lines: [] });
    expect(calls).toEqual([['test', '--config', 'config/playwright.config.ts', LAYOUT]]);
  });

  it('正式发布不重跑：一次跑完，失败直接判不过', () => {
    const calls: string[][] = [];
    const result = runE2eSpecs([LAYOUT], {
      retryFailed: false,
      run: (args) => {
        calls.push([...args]);
        return 1;
      },
      failedSpecs: () => [LAYOUT],
    });

    expect(result.status).toBe(1);
    expect(result.recovered).toEqual([]);
    expect(result.stillFailing).toEqual([]);
    expect(result.lines).toEqual([]);
    expect(calls).toEqual([['test', '--config', 'config/playwright.config.ts', LAYOUT]]);
  });

  it('retryFailedSmoke：按文件逐个重跑，交回哪些重跑过了、哪些还不过', () => {
    const seen: string[] = [];
    const outcome = retryFailedSmoke([LAYOUT, ALL_PLUGINS], (spec) => {
      seen.push(spec);
      return spec === ALL_PLUGINS ? 0 : 1;
    });

    expect(seen).toEqual([LAYOUT, ALL_PLUGINS]);
    expect(outcome.passed).toBe(false);
    expect(outcome.recovered).toEqual([ALL_PLUGINS]);
    expect(outcome.stillFailing).toEqual([LAYOUT]);
  });
});
