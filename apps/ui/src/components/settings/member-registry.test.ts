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
    ).toBe('派活配置文件不见了，开关回到了原来的样子。');
  });

  it('没权限给权限后果', () => {
    expect(dispatchSaveFailureMessage('EACCES: permission denied')).toBe(
      '没有权限写派活配置文件，开关回到了原来的样子。',
    );
    expect(dispatchSaveFailureMessage('EPERM: operation not permitted')).toBe(
      '没有权限写派活配置文件，开关回到了原来的样子。',
    );
  });

  it('被占用给占用后果', () => {
    expect(dispatchSaveFailureMessage('EBUSY: resource busy')).toBe(
      '派活配置文件正被别的程序占着，开关回到了原来的样子。',
    );
    expect(dispatchSaveFailureMessage('配置正被别处写，请重试')).toBe(
      '派活配置文件正被别的程序占着，开关回到了原来的样子。',
    );
  });

  it('其他错误给通用后果', () => {
    expect(dispatchSaveFailureMessage("Error invoking remote method 'dispatch:patch'")).toBe(
      '派活配置没写进去，开关回到了原来的样子。',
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
    expect(memberDescription(member, row)).toBe('这台电脑上还没装，装完就能一起派活');
  });

  it('Antigravity 这一期不接群聊派活，体检没出或没装都不变话', () => {
    const antigravity = REGISTRY_MEMBERS.find((member) => member.id === 'antigravity')!;
    const normalRow = healthRowOf(report('antigravity', '正常'), antigravity);
    const missingRow = healthRowOf(report('antigravity', '有问题'), antigravity);
    const text = '这一期还没接进来，暂时派不了活';
    expect(memberDescription(antigravity, normalRow)).toBe(text);
    expect(memberDescription(antigravity, missingRow)).toBe(text);
    expect(memberDescription(antigravity, null)).toBe(text);
  });

  it('没登录时保留职责并说明派不了活', () => {
    const member = REGISTRY_MEMBERS[0]!;
    const row = healthRowOf(report('claude', '正常', '有问题'), member);
    expect(memberDescription(member, row)).toBe(
      '管审美、创意、前端代码、方案规划和任务调度；没登录时派不了活',
    );
  });
});
