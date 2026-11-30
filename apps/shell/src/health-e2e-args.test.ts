import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readDispatchConfig } from './dispatch-config';
import { parseMemberHealthReport, shouldClearHealthOnUnload } from './member-health';

const ELECTRON_MODULE = { app: {}, shell: {}, nativeImage: {} };
const REPORT = {
  checkedAt: 1,
  rows: [
    {
      id: 'claude',
      label: 'Claude Code',
      status: '正常',
      line: 'Claude Code：正常',
      fix: null,
      checks: [
        {
          name: 'installed',
          status: '正常',
          detail: '已找到',
          fix: null,
          executablePath: null,
          version: null,
        },
      ],
    },
  ],
};

/** Playwright 的 ElectronApplication.evaluate 走 JSHandle.evaluateExpression：
 * 回调第一个参数是 Electron 模块句柄，用户参数在第二个。 */
function evaluateInMain<Arg, Result>(
  callback: (electron: unknown, arg: Arg) => Result,
  arg: Arg,
): Result {
  return callback(ELECTRON_MODULE, arg);
}

describe('S34a2 主进程体检注入参数', () => {
  it('热重载会清掉旧结论，主进程真实卸载路径必须调用同一判断', () => {
    expect(shouldClearHealthOnUnload('热重载')).toBe(true);
    expect(shouldClearHealthOnUnload('基座关闭')).toBe(true);
    expect(shouldClearHealthOnUnload('插件退出')).toBe(true);
    const mainSource = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');
    expect(mainSource).toContain('shouldClearHealthOnUnload(event.reason)');
  });
  it('收到 health/report 后立刻取配置快照，health 必须是同一份报告', () => {
    const root = mkdtempSync(join(tmpdir(), 's34a2-health-args-'));
    const file = join(root, '派活配置.json');
    writeFileSync(
      file,
      JSON.stringify({
        派活名额: {
          成员: [
            { 名称: '风', 上限: 1 },
            { 名称: 'Marvis', 上限: 1 },
          ],
        },
      }),
      'utf8',
    );
    try {
      let latestHealthReport: ReturnType<typeof parseMemberHealthReport> = null;
      const inject = (_electron: unknown, report: unknown): void => {
        latestHealthReport = parseMemberHealthReport(report);
      };
      evaluateInMain(inject, REPORT);
      const snapshot = readDispatchConfig(file, Date.now(), latestHealthReport);
      expect(snapshot.health).toEqual(REPORT);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
