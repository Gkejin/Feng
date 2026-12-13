import { describe, expect, it } from 'vitest';

import type {
  HealthCheckItem,
  HealthLevel,
  HealthReportView,
  HealthRowView,
  HealthStatusText,
} from '../../host/contracts/health';
import {
  acceptProgress,
  acceptReport,
  beginCheck,
  canRecheck,
  createHealthStore,
  EMPTY_HEALTH_STATE,
  failCheck,
  headMeta,
  levelOf,
  nextAction,
  sortRows,
  summaryLine,
  toneOf,
} from './store';

function item(
  partial: Partial<HealthCheckItem> & Pick<HealthCheckItem, 'name' | 'status'>,
): HealthCheckItem {
  return {
    detail: '',
    fix: null,
    executablePath: null,
    version: null,
    ...partial,
  };
}

function row(
  id: string,
  status: HealthStatusText,
  level: HealthLevel,
  line: string,
  checks: readonly HealthCheckItem[] = [],
): HealthRowView {
  return { id, label: id, level, status, line, fix: null, checks };
}

function report(rows: readonly HealthRowView[], durationMs = 1800): HealthReportView {
  return { checkedAt: new Date(2026, 0, 1, 8, 41).getTime(), durationMs, rows, skipped: [] };
}

describe('体检视图模型', () => {
  it('三态按后端级别映射成四态图标', () => {
    const base = row('x', '正常', 'required', 'x：正常');
    expect(toneOf({ ...base, status: '正常' })).toBe('ok');
    expect(toneOf({ ...base, status: '有问题', level: 'required' })).toBe('bad');
    expect(toneOf({ ...base, status: '有问题', level: 'suggested' })).toBe('warn');
    expect(toneOf({ ...base, status: '查不了', level: 'optional' })).toBe('unknown');
  });

  it('级别直接用后端字段，不按成员编号另算', () => {
    const marvis = row('marvis', '正常', 'optional', 'Marvis：正常');
    expect(levelOf(marvis)).toBe('optional');
    expect(levelOf(row('claude', '正常', 'required', 'Claude Code：正常'))).toBe('required');
  });

  it('排序：必需在上，同级要处理在上，同类保持后端顺序', () => {
    const rows = [
      row('s-normal', '正常', 'suggested', 'a：正常'),
      row('r-normal', '正常', 'required', 'b：正常'),
      row('o-problem', '有问题', 'optional', 'c：有问题'),
      row('s-problem', '有问题', 'suggested', 'd：有问题'),
      row('r-problem', '有问题', 'required', 'e：有问题'),
    ];
    expect(sortRows(rows).map((entry) => entry.id)).toEqual([
      'r-problem',
      'r-normal',
      's-problem',
      's-normal',
      'o-problem',
    ]);
  });

  it('汇总句三种写法', () => {
    expect(summaryLine(report([row('marvis', '正常', 'required', 'Marvis：正常')]))).toBe(
      '都正常，可以干活',
    );
    expect(
      summaryLine(
        report([
          row('data-dir', '有问题', 'required', '数据目录没有读写权限，历史和文件存不下'),
          row('claude', '有问题', 'suggested', 'Claude Code 装了，但还没登录，现在用不了它'),
        ]),
      ),
    ).toBe('2 项要处理，其中 1 项不处理也能用：数据目录没有读写权限，历史和文件存不下');
    expect(
      summaryLine(
        report([
          row('git', '有问题', 'suggested', 'Git 没装，工作副本功能用不了'),
          row('claude', '有问题', 'suggested', 'Claude Code 装了，但还没登录，现在用不了它'),
        ]),
      ),
    ).toBe('2 项要处理，其中 2 项不处理也能用：Git 没装，工作副本功能用不了');
    expect(
      summaryLine(
        report([row('data-dir', '有问题', 'required', '数据目录没有读写权限，历史和文件存不下')]),
      ),
    ).toBe('1 项要处理：数据目录没有读写权限，历史和文件存不下');
    // 只是可选成员没装：不算要处理，只顺带说一句
    const notInstalled = row(
      'codex',
      '有问题',
      'suggested',
      '这台电脑上还没装 Codex，装完就能一起干活',
      [item({ name: 'installed', status: '有问题' })],
    );
    expect(toneOf(notInstalled)).toBe('unknown');
    expect(summaryLine(report([notInstalled]))).toBe(
      '都正常，可以干活；还有 1 位成员没装，想用时再装',
    );
    expect(
      summaryLine(
        report([
          notInstalled,
          row('data-dir', '有问题', 'required', '数据目录没有读写权限，历史和文件存不下'),
        ]),
      ),
    ).toBe('1 项要处理：数据目录没有读写权限，历史和文件存不下');
  });

  it('头行用后端的用时与查完时刻，正在查写 N/M', () => {
    const ready = acceptReport(EMPTY_HEALTH_STATE, report([]));
    expect(headMeta(ready)).toBe('0 项 · 08:41 查完 · 用时 1 秒');
    // 用时按整秒写，过一分钟写成几分几秒，不出现 1.8 秒这种小数
    expect(headMeta(acceptReport(EMPTY_HEALTH_STATE, report([], 214_000)))).toBe(
      '0 项 · 08:41 查完 · 用时 3 分 34 秒',
    );
    const checking = beginCheck(EMPTY_HEALTH_STATE);
    expect(headMeta(checking)).toBe('正在查…');
    const progress = acceptProgress(checking, {
      done: 3,
      total: 7,
      row: row('claude', '有问题', 'suggested', 'Claude Code：有问题'),
    });
    expect(headMeta(progress)).toBe('正在查 3/7');
    expect(headMeta(failCheck(EMPTY_HEALTH_STATE, '体检插件没有回话'))).toBe('没能做完体检');
    expect(failCheck(EMPTY_HEALTH_STATE, '').error).toBe('');
  });

  it('空报告是旧结论作废：回到还没体检，不写读不懂', () => {
    const ready = acceptReport(EMPTY_HEALTH_STATE, report([]));
    const cleared = acceptReport(ready, null);
    expect(cleared.phase).toBe('idle');
    expect(cleared.report).toBeNull();
    expect(cleared.error).toBe('');
    expect(headMeta(cleared)).toBe('还没体检');
  });

  it('收到脏报告不炸，字段缺失按安全值收下', () => {
    expect(acceptReport(EMPTY_HEALTH_STATE, '坏数据').phase).toBe('failed');
    expect(acceptReport(EMPTY_HEALTH_STATE, { rows: '坏数据' }).error).toBe('体检报告读不懂');
    const accepted = acceptReport(EMPTY_HEALTH_STATE, {
      checkedAt: 1000,
      durationMs: 2500,
      rows: [
        {
          id: 'marvis',
          label: 'Marvis',
          level: 'required',
          status: '正常',
          line: 'Marvis：正常',
          extra: '忽略',
        },
      ],
      skipped: [{ id: 'fake', label: '假成员' }],
      extra: true,
    });
    expect(accepted.phase).toBe('ready');
    expect(accepted.report?.durationMs).toBe(2500);
    expect(accepted.report?.rows[0]?.level).toBe('required');
    expect(accepted.progress).toBeNull();
  });

  it('阶段切换：开始查、进度、失败', () => {
    const store = createHealthStore();
    expect(store.getState().phase).toBe('idle');
    const checking = beginCheck(EMPTY_HEALTH_STATE);
    expect(checking.phase).toBe('checking');
    const next = acceptProgress(checking, {
      done: 2,
      total: 5,
      row: row('codex', '有问题', 'suggested', 'Codex：有问题'),
    });
    expect(next.progress?.done).toBe(2);
    expect(next.progress?.total).toBe(5);
    expect(acceptProgress(next, { done: -1, total: 5 })).toBe(next);
    const failed = failCheck(next, '没跑成');
    expect(failed.phase).toBe('failed');
    expect(failed.error).toBe('没跑成');
    expect(failed.report).toBeNull();
  });

  it('下一步按登录、安装、换数据目录给标签', () => {
    expect(
      nextAction(
        row('claude', '有问题', 'suggested', 'Claude Code：有问题', [
          item({ name: 'login', status: '有问题' }),
        ]),
      ),
    ).toEqual({ label: '去登录', kind: 'login' });
    // 别家没登录这里拉不起登录，只给重新检查
    expect(
      nextAction(
        row('qoder', '有问题', 'suggested', 'Qoder 装了，但还没登录', [
          item({ name: 'login', status: '有问题' }),
        ]),
      ),
    ).toEqual({ label: '重新检查', kind: 'retry' });
    expect(
      nextAction(
        row('codex', '有问题', 'suggested', 'Codex：有问题', [
          item({ name: 'installed', status: '有问题' }),
        ]),
      ),
    ).toEqual({ label: '看怎么装', kind: 'install' });
    expect(
      nextAction(
        row('data-dir', '有问题', 'required', '数据目录：有问题', [
          item({ name: 'installed', status: '有问题' }),
        ]),
      ),
    ).toEqual({ label: '换个数据目录', kind: 'path' });
  });
});

describe('重新检查防连点', () => {
  it('正在查时不能再点重新检查，免得清掉进度再发一遍体检；查完、没查过、没查成都能点', () => {
    expect(canRecheck(beginCheck(EMPTY_HEALTH_STATE))).toBe(false);
    expect(canRecheck(EMPTY_HEALTH_STATE)).toBe(true);
    expect(canRecheck(failCheck(EMPTY_HEALTH_STATE, '体检插件没有回话'))).toBe(true);
  });
});
