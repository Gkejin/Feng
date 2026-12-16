/**
 * 管家模型那一行的真查连通：连得上写连的是哪，连不上写原因和修法，探活服务拿不到照旧「查不了」。
 * 一半在 runHealthCheck 直接注入探针，一半走体检服务接真服务（派活报 Magpie、模型服务测自建服务）；
 * 全程假执行器、假服务，一条真实命令都不跑、不真连网络。
 */
import { describe, expect, it } from 'vitest';

import {
  HEALTH_REPORT_EVENT,
  HEALTH_SERVICE_NAME,
  STATUS_OK,
  STATUS_PROBLEM,
  STATUS_UNKNOWN,
  runHealthCheck,
} from '../../plugins/health/check.mjs';
import type {
  CommandExecutor,
  ExecResult,
  HealthDependency,
  HealthItem,
  HealthReport,
  HealthRow,
  MarvisLookup,
} from '../../plugins/health/check.mjs';
import apply from '../../plugins/health/server/index.mjs';
import type { HealthPluginContext, HealthService } from '../../plugins/health/server/index.mjs';

const marvisMissing: MarvisLookup = { found: false, where: null, how: null };
/** 管家模型那一行的修法：连不上时卡片和原始输出都要写它。 */
const BUTLER_MODEL_FIX = '去设置 > 模型服务看看';

function ok(stdout: string): ExecResult {
  return { stdout, stderr: '', exitCode: 0, timedOut: false };
}

function failed(): ExecResult {
  return { stdout: '', stderr: '', exitCode: 1, timedOut: false };
}

/** 只回 Git 版本，其余一律跑不通：管家模型行只由注入的探针决定。 */
const fakeExecutor: CommandExecutor = (argv) =>
  Promise.resolve(argv[0] === 'git' ? ok('git version 2.45.1.windows.1\n') : failed());

function fakeEnvironment(): { PATH: string; PATHEXT: string } {
  return { PATH: '', PATHEXT: '.EXE' };
}

function makeDependencies(
  probeButlerModel?: NonNullable<HealthDependency['probeButlerModel']>,
): HealthDependency {
  return {
    members: [],
    executor: fakeExecutor,
    readEnvironment: fakeEnvironment,
    isFile: () => false,
    findMarvis: () => marvisMissing,
    now: () => 0,
    ...(probeButlerModel === undefined ? {} : { probeButlerModel }),
  };
}

function modelRowOf(report: HealthReport): HealthRow {
  const found = report.rows.find((row) => row.id === 'model');
  if (found === undefined) {
    throw new Error('报告里没有 model 行');
  }
  return found;
}

function installedOf(row: HealthRow): HealthItem {
  const found = row.checks.find((check) => check.name === 'installed');
  if (found === undefined) {
    throw new Error('model 行没有 installed 这一项');
  }
  return found;
}

interface Harness {
  readonly events: { readonly event: string; readonly payload: Record<string, unknown> }[];
  readonly provided: Map<string, HealthService>;
  readonly dispose: () => void;
}

function makePlugin(context: Record<string, unknown>): Harness {
  const events: { readonly event: string; readonly payload: Record<string, unknown> }[] = [];
  const provided = new Map<string, HealthService>();
  const ctx: HealthPluginContext = {
    ...context,
    emit(event, payload) {
      events.push({ event, payload });
    },
    on() {
      return () => undefined;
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
  return { events, provided, dispose };
}

async function runPlugin(context: Record<string, unknown>): Promise<{
  readonly report: HealthReport;
  readonly harness: Harness;
}> {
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

describe('管家模型那一行按探针结果写', () => {
  it('走本机 Magpie 连得上：记正常，写清连的是哪个地址', async () => {
    const report = await runHealthCheck(
      makeDependencies(() => ({
        ok: true,
        where: '本机 Magpie（http://127.0.0.1:3425）',
      })),
    );
    const row = modelRowOf(report);
    expect(row.status).toBe(STATUS_OK);
    expect(row.line).toContain('本机 Magpie（http://127.0.0.1:3425）');
    expect(row.fix).toBeNull();
    expect(installedOf(row).detail).toBe('连的是本机 Magpie（http://127.0.0.1:3425）');
  });

  it('改用自建模型服务连得上：记正常，写清连的是哪条服务', async () => {
    const report = await runHealthCheck(
      makeDependencies(() => ({ ok: true, where: '模型服务「我的服务」' })),
    );
    const row = modelRowOf(report);
    expect(row.status).toBe(STATUS_OK);
    expect(row.line).toBe('主会话的模型连得上，连的是模型服务「我的服务」');
  });

  it('连不上：记有问题，写原因和修法「去设置 > 模型服务看看」', async () => {
    const report = await runHealthCheck(
      makeDependencies(() => ({
        ok: false,
        reason: '本机 Magpie（http://127.0.0.1:3425）连不上，主会话这会儿派不出活',
      })),
    );
    const row = modelRowOf(report);
    expect(row.status).toBe(STATUS_PROBLEM);
    expect(row.line).toContain('本机 Magpie（http://127.0.0.1:3425）连不上');
    expect(row.line).toContain(BUTLER_MODEL_FIX);
    expect(row.fix).toBe(BUTLER_MODEL_FIX);
    expect(installedOf(row).detail).toContain('主会话这会儿派不出活');
    expect(installedOf(row).fix).toBe(BUTLER_MODEL_FIX);
  });

  it('探针抛错：记有问题，原因写进原始输出', async () => {
    const report = await runHealthCheck(
      makeDependencies(() => {
        throw new Error('测服务时密钥库打不开');
      }),
    );
    const row = modelRowOf(report);
    expect(row.status).toBe(STATUS_PROBLEM);
    expect(row.line).toContain('密钥库打不开');
    expect(row.fix).toBe(BUTLER_MODEL_FIX);
  });

  it('探活服务拿不到：照旧记查不了，不当成连不上', async () => {
    const report = await runHealthCheck(
      makeDependencies(() => ({
        ok: false,
        unavailable: true,
        detail: '派活和模型服务都没给检查口子',
      })),
    );
    const row = modelRowOf(report);
    expect(row.status).toBe(STATUS_UNKNOWN);
    expect(row.fix).toBeNull();
    expect(row.line).toContain('主会话的模型这次没查');
    expect(installedOf(row).detail).toContain('派活和模型服务都没给检查口子');
  });
});

describe('体检经服务真查管家模型', () => {
  it('派活说管家走 Magpie：探活结果进报告，广播出去的报告也是同一份', async () => {
    const { report, harness } = await runPlugin({
      'dispatch:service': {
        probeButlerModel: () =>
          Promise.resolve({ magpie: true, address: 'http://127.0.0.1:3425', up: true }),
      },
    });
    const row = modelRowOf(report);
    expect(row.status).toBe(STATUS_OK);
    expect(row.line).toBe('主会话的模型连得上，连的是本机 Magpie（http://127.0.0.1:3425）');
    const emitted = harness.events.find((entry) => entry.event === HEALTH_REPORT_EVENT);
    expect(emitted).toBeDefined();
    expect((emitted?.payload as { report?: HealthReport }).report).toBe(report);
  });

  it('派活说管家走 Magpie 但连不上：记有问题并带修法', async () => {
    const { report } = await runPlugin({
      'dispatch:service': {
        probeButlerModel: () =>
          Promise.resolve({ magpie: true, address: 'http://127.0.0.1:3425', up: false }),
      },
    });
    const row = modelRowOf(report);
    expect(row.status).toBe(STATUS_PROBLEM);
    expect(row.line).toContain('本机 Magpie（http://127.0.0.1:3425） 连不上');
    expect(row.fix).toBe(BUTLER_MODEL_FIX);
  });

  it('管家不走 Magpie：用模型服务测管家选用的那条服务，连得上写服务名', async () => {
    const tested: Record<string, unknown>[] = [];
    const { report } = await runPlugin({
      'dispatch:service': { probeButlerModel: () => Promise.resolve({ magpie: false }) },
      'model-services:service': {
        list: () =>
          Promise.resolve({
            services: [
              { id: 'mine', name: '我的服务', enabled: true },
              { id: 'off', name: '关掉的', enabled: false },
            ],
            butlerModel: 'mine/gpt-4o',
          }),
        test: (input: Record<string, unknown>) => {
          tested.push(input);
          return Promise.resolve({ ok: true, models: ['gpt-4o'] });
        },
      },
    });
    const row = modelRowOf(report);
    expect(row.status).toBe(STATUS_OK);
    expect(row.line).toBe('主会话的模型连得上，连的是模型服务「我的服务」');
    expect(tested).toEqual([{ id: 'mine', model: 'gpt-4o' }]);
  });

  it('自建服务测不通：原因原样写进报告，修法照旧', async () => {
    const { report } = await runPlugin({
      'dispatch:service': { probeButlerModel: () => Promise.resolve({ magpie: false }) },
      'model-services:service': {
        list: () =>
          Promise.resolve({
            services: [{ id: 'mine', name: '我的服务', enabled: true }],
            butlerModel: 'mine/gpt-4o',
          }),
        test: () => Promise.resolve({ ok: false, reason: '密钥不对' }),
      },
    });
    const row = modelRowOf(report);
    expect(row.status).toBe(STATUS_PROBLEM);
    expect(row.line).toContain('模型服务「我的服务」连不上：密钥不对');
    expect(row.fix).toBe(BUTLER_MODEL_FIX);
  });

  it('管家没选用模型服务：记查不了，不当成连不上', async () => {
    const { report } = await runPlugin({
      'dispatch:service': { probeButlerModel: () => Promise.resolve({ magpie: false }) },
      'model-services:service': {
        list: () => Promise.resolve({ services: [], butlerModel: '' }),
        test: () => Promise.resolve({ ok: true, models: [] }),
      },
    });
    const row = modelRowOf(report);
    expect(row.status).toBe(STATUS_UNKNOWN);
    expect(row.fix).toBeNull();
    expect(row.line).toContain('主会话的模型这次没查');
  });

  it('两个服务都拿不到：记查不了', async () => {
    const { report } = await runPlugin({});
    const row = modelRowOf(report);
    expect(row.status).toBe(STATUS_UNKNOWN);
    expect(row.fix).toBeNull();
    expect(row.line).toContain('没给检查口子');
  });
});
