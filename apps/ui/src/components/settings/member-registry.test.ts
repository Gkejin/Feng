import { describe, expect, it } from 'vitest';
import type { MemberHealthReportView } from '@feng/contracts';
import {
  dispatchSaveFailureMessage,
  healthRowOf,
  installedState,
  memberDescription,
  REGISTRY_MEMBERS,
} from './member-registry';

function report(
  id: string,
  installed: '正常' | '有问题',
  login: '正常' | '有问题' | '查不了' = '正常',
): MemberHealthReportView {
  return {
    checkedAt: 1,
    rows: [
      {
        id,
        label: id,
        status: installed,
        line: '',
        fix: installed === '有问题' ? '按官方说明安装' : null,
        checks: [
          {
            name: 'installed',
            status: installed,
            detail: '',
            fix: null,
            executablePath: null,
            version: null,
          },
          {
            name: 'login',
            status: login,
            detail: '',
            fix: null,
            executablePath: null,
            version: null,
          },
        ],
      },
    ],
  };
}

describe('派活配置写入失败话术', () => {
  it('找不到文件给文件不见了的后果', () => {
    expect(
      dispatchSaveFailureMessage(
        new Error('ENOENT: no such file or directory, open C:\\x\\派活配置.json'),
      ),
    ).toBe('成员配置文件不见了，这次改动没存上，设置已恢复原样。');
  });

  it('没权限给权限后果', () => {
    expect(dispatchSaveFailureMessage('EACCES: permission denied')).toBe(
      '没有权限写成员配置文件，这次改动没存上，设置已恢复原样。',
    );
    expect(dispatchSaveFailureMessage('EPERM: operation not permitted')).toBe(
      '没有权限写成员配置文件，这次改动没存上，设置已恢复原样。',
    );
  });

  it('被占用给占用后果', () => {
    const busy =
      '成员配置文件正被别的程序占着，这次改动没存上，设置已恢复原样；稍等一会儿再改一次。';
    expect(dispatchSaveFailureMessage('EBUSY: resource busy')).toBe(busy);
    expect(dispatchSaveFailureMessage('配置正被别处写，请重试')).toBe(busy);
  });

  it('其他错误给通用后果', () => {
    expect(dispatchSaveFailureMessage("Error invoking remote method 'dispatch:patch'")).toBe(
      '成员配置没写进去，这次改动没存上，设置已恢复原样；稍后再改一次。',
    );
  });
});

describe('成员注册表视图', () => {
  it('固定两层顺序且没有 Haiku', () => {
    expect(REGISTRY_MEMBERS.map((member) => [member.tier, member.name])).toEqual([
      ['主力层', 'Claude Code'],
      ['主力层', 'Codex'],
      ['主力层', 'Antigravity'],
      ['辅助蜂群', '风'],
      ['辅助蜂群', 'Marvis'],
    ]);
  });

  it('没出体检结论时说明正在查', () => {
    expect(memberDescription(REGISTRY_MEMBERS[0]!, null)).toBe('正在查能不能干活…');
  });

  it('没装时禁用并给人话说明', () => {
    const member = REGISTRY_MEMBERS[0]!;
    const row = healthRowOf(report('claude', '有问题'), member);
    expect(installedState(row)).toBe(false);
    expect(memberDescription(member, row)).toBe('这台电脑上还没装，装完就能一起干活');
  });

  it('Antigravity 和别的主力一样：装了能干活，没装提示去装', () => {
    const antigravity = REGISTRY_MEMBERS.find((member) => member.id === 'antigravity')!;
    expect(
      memberDescription(antigravity, healthRowOf(report('antigravity', '正常'), antigravity)),
    ).toBe(antigravity.duty + '；现在能干活');
    expect(
      memberDescription(antigravity, healthRowOf(report('antigravity', '有问题'), antigravity)),
    ).toBe('这台电脑上还没装，装完就能一起干活');
  });

  it('没登录时保留职责并说明派不了活', () => {
    const member = REGISTRY_MEMBERS[0]!;
    const row = healthRowOf(report('claude', '正常', '有问题'), member);
    expect(memberDescription(member, row)).toBe(
      '擅长做设计、写界面、出方案和拆解任务；没登录时派不了活',
    );
  });
});
