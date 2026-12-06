/**
 * 体检应用本体行接真实连通探针：server/index.mjs 注入 probeApp，
 * 用插件上下文里现成的基座快照请求（settings:service.snapshotBestValid）实测。
 * 全程假执行器、假设置服务，一条真实命令都不跑。
 */
import { describe, expect, it } from 'vitest';

import {
  HEALTH_REPORT_EVENT,
  HEALTH_SERVICE_NAME,
  STATUS_OK,
  STATUS_PROBLEM,
  STATUS_UNKNOWN,
} from '../../plugins/health/check.mjs';
import type {
  CommandExecutor,
  ExecResult,
  HealthItem,
  HealthReport,
  HealthRow,
  MarvisLookup,
} from '../../plugins/health/check.mjs';
import apply from '../../plugins/health/server/index.mjs';
import type { HealthPluginContext, HealthService } from '../../plugins/health/server/index.mjs';

const marvisMissing: MarvisLookup = { found: false, where: null, how: null };

function ok(stdout: string): ExecResult {
  return { stdout, stderr: '', exitCode: 0, timedOut: false };
}

interface Harness {
  readonly events: { readonly event: string; readonly payload: Record<string, unknown> }[];
  readonly provided: Map<string, HealthService>;
  readonly listeners: Map<string, (payload: Record<string, unknown>) => unknown>;
  readonly dispose: () => void;
}

function makePlugin(context: Record<string, unknown>): Harness {
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const provided = new Map<string, HealthService>();
  const listeners = new Map<string, (payload: Record<string, unknown>) => unknown>();
  const ctx: HealthPluginContext = {
    ...context,
    emit(event, payload) {
      events.push({ event, payload });
    },
    on(event, handler) {
      listeners.set(event, handler);
      return () => {
        listeners.delete(event);
      };
    },
  };
  const dispose = apply(ctx, {
    provide(name, value) {
      provided.set(name, value);
      return {
        dispose: () => {
          provided.delete(name);
        },
      };
    },
  });
  return { events, provided, listeners, dispose };
}

/** 只回 Git 版本，其余一律跑不通：应用本体行只由注入的探针决定，不受成员检查干扰。 */
const fakeExecutor: CommandExecutor = (argv) =>
  Promise.resolve(
    argv[0] === 'git'
      ? ok('git version 2.45.1.windows.1\n')
      : { stdout: '', stderr: '', exitCode: 1, timedOut: false },
  );

function fakeEnvironment(): { PATH: string; PATHEXT: string } {
  return { PATH: '', PATHEXT: '.EXE' };
}

function appRowOf(report: HealthReport): HealthRow {
  const found = report.rows.find((row) => row.id === 'app');
  if (found === undefined) {
    throw new Error('报告里没有 app 行');
  }
  return found;
}

function installedOf(row: HealthRow): HealthItem {
  const found = row.checks.find((check) => check.name === 'installed');
  if (found === undefined) {
    throw new Error('app 行没有 installed 这一项');
  }
  return found;
}

async function runPlugin(
  context: Record<string, unknown>,
): Promise<{ readonly report: HealthReport; readonly harness: Harness }> {
  const harness = makePlugin(context);
  const service = harness.provided.get(HEALTH_SERVICE_NAME);
  if (service === undefined) {
    throw new Error(`没登记 ${HEALTH_SERVICE_NAME} 服务`);
  }
  const report = await service.runHealthCheck({
    executor: fakeExecutor,
    readEnvironment: fakeEnvironment,
    isFile: () => false,
    findMarvis: () => marvisMissing,
  });
  return { report, harness };
}

describe('应用本体行接真实连通探针', () => {
  it('基座快照请求回通：应用本体行记「正常」，广播出去的报告也是同一份', async () => {
    const { report, harness } = await runPlugin({
      'settings:service': { snapshotBestValid: () => '{"theme":"dark"}' },
    });

    const row = appRowOf(report);
    expect(row.status).toBe(STATUS_OK);
    expect(row.line).toBe('应用本体已经起来了，界面和数据都连得上');
    expect(installedOf(row).detail).toBe('快照请求通了，界面和数据都连得上');

    const emitted = harness.events.find((entry) => entry.event === HEALTH_REPORT_EVENT);
    expect(emitted).toBeDefined();
    expect((emitted?.payload as { report?: HealthReport }).report).toBe(report);
  });

  it('基座快照请求抛错：应用本体行记「有问题」，带原因和修法', async () => {
    const { report } = await runPlugin({
      'settings:service': {
        snapshotBestValid: () => {
          throw new Error('设置库打不开');
        },
      },
    });

    const row = appRowOf(report);
    expect(row.status).toBe(STATUS_PROBLEM);
    expect(row.line).toBe('应用本体连不上：设置库打不开');
    expect(installedOf(row).detail).toContain('设置库打不开');
    expect(row.fix).not.toBeNull();
  });

  it('拿不到基座设置服务：记「查不了」，不当成连上了', async () => {
    const { report } = await runPlugin({});

    const row = appRowOf(report);
    expect(row.status).toBe(STATUS_UNKNOWN);
    expect(row.status).not.toBe(STATUS_OK);
    expect(row.line).toContain('没查到');
  });
});
