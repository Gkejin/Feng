import { describe, expect, it } from 'vitest';
import type { MemberHealthReportView } from '@feng/contracts';
import {
  dispatchSaveFailureMessage,
  dutyOn,
  healthRowOf,
  installName,
  installedState,
  memberDescription,
  REGISTRY_MEMBERS,
  memberStatus,
  missingText,
  showLoginButton,
} from './member-registry';

function report(
  id: string,
  installed: '正常' | '有问题',
  login: '正常' | '有问题' | '查不了' = '正常',
  loginDetail = '',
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
            detail: loginDetail,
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
  it('讲装没装时写命令行全称，认人用的名字不变', () => {
    expect(REGISTRY_MEMBERS.map(installName)).toEqual([
      'Claude Code',
      'Codex 命令行（codex）',
      'Antigravity 命令行（agy）',
      '风',
      'Marvis',
    ]);
  });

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
    expect(memberDescription(member, row)).toBe('这台电脑上没装 Claude Code，装好后才能干活');
  });

  it('Antigravity 和别的主力一样：装了能干活，没装提示去装', () => {
    const antigravity = REGISTRY_MEMBERS.find((member) => member.id === 'antigravity')!;
    expect(
      memberDescription(antigravity, healthRowOf(report('antigravity', '正常'), antigravity)),
    ).toBe(antigravity.duty + '；能干活');
    expect(
      memberDescription(antigravity, healthRowOf(report('antigravity', '有问题'), antigravity)),
    ).toBe('这台电脑上没装 Antigravity 命令行（agy），装好后才能干活');
  });

  it('没登录时保留职责并说明登录后才能干活', () => {
    const member = REGISTRY_MEMBERS[0]!;
    const row = healthRowOf(report('claude', '正常', '有问题'), member);
    expect(memberDescription(member, row)).toBe(
      '擅长做设计、写界面、出方案和拆解任务；没登录，登录后才能干活',
    );
  });

  it('登录查不了时不说「能干活」，说装好了、登录在哪看', () => {
    const antigravity = REGISTRY_MEMBERS.find((member) => member.id === 'antigravity')!;
    const row = healthRowOf(
      report('antigravity', '正常', '查不了', '没法查：登录在 Antigravity 自己的窗口里看'),
      antigravity,
    );
    expect(memberDescription(antigravity, row)).toBe(
      antigravity.duty + '；已装好，登录在 Antigravity 自己的窗口里看',
    );
  });

  it('登录查不了、说明只是程序自述时不照搬原话', () => {
    const claude = REGISTRY_MEMBERS[0]!;
    const row = healthRowOf(
      report('claude', '正常', '查不了', '素材里没收录 Claude Code 的官方登录态查询办法，查不了'),
      claude,
    );
    expect(memberDescription(claude, row)).toBe(claude.duty + '；已装好');
  });

  it('本来就不用登录的帮手照旧说能干活', () => {
    const feng = REGISTRY_MEMBERS.find((member) => member.id === 'feng')!;
    const marvis = REGISTRY_MEMBERS.find((member) => member.id === 'marvis')!;
    expect(
      memberDescription(
        feng,
        healthRowOf(report('feng', '正常', '查不了', '风没有单独的登录态查询办法，查不了'), feng),
      ),
    ).toBe(feng.duty + '；能干活');
    expect(
      memberDescription(
        marvis,
        healthRowOf(report('marvis', '正常', '查不了', '按规格只查装没装，登录不查'), marvis),
      ),
    ).toBe(marvis.duty + '；能干活');
  });

  it('「去登录」只在确实查出没登录时给，Claude Code 和 Codex 一样（走查 27）', () => {
    const [claude, codex] = REGISTRY_MEMBERS;
    expect(showLoginButton(claude!, healthRowOf(report('claude', '正常', '查不了'), claude!))).toBe(
      false,
    );
    expect(showLoginButton(claude!, healthRowOf(report('claude', '正常', '有问题'), claude!))).toBe(
      true,
    );
    expect(showLoginButton(claude!, healthRowOf(report('claude', '正常', '正常'), claude!))).toBe(
      false,
    );
    expect(
      showLoginButton(claude!, healthRowOf(report('claude', '有问题', '查不了'), claude!)),
    ).toBe(false);
    expect(showLoginButton(claude!, null)).toBe(false);
    expect(showLoginButton(codex!, healthRowOf(report('codex', '正常', '查不了'), codex!))).toBe(
      false,
    );
    expect(showLoginButton(codex!, healthRowOf(report('codex', '正常', '有问题'), codex!))).toBe(
      true,
    );
    const antigravity = REGISTRY_MEMBERS[2]!;
    expect(
      showLoginButton(
        antigravity,
        healthRowOf(report('antigravity', '正常', '有问题'), antigravity),
      ),
    ).toBe(false);
  });

  it('在岗没写就算在岗，和后台、派活一致；写了关才显示关', () => {
    expect(dutyOn({ claude: true }, 'helper-1')).toBe(true);
    expect(dutyOn(null, 'helper-1')).toBe(true);
    expect(dutyOn({ 'helper-1': false }, 'helper-1')).toBe(false);
    expect(dutyOn({ 'helper-1': true }, 'helper-1')).toBe(true);
  });

  it('体检做完了却没有这位成员：不再一直说「正在查」', () => {
    const feng = REGISTRY_MEMBERS.find((member) => member.id === 'feng')!;
    const done = report('claude', '正常');
    expect(memberDescription(feng, healthRowOf(done, feng), done)).toBe(
      '这次体检没查到它，看不出能不能干活；重新打开风会再体检一次',
    );
    expect(memberDescription(feng, null, null)).toBe('正在查能不能干活…');
  });

  it('六种状态只用一套说法：没装的那句成员卡和记忆同步共用', () => {
    const codex = REGISTRY_MEMBERS[1]!;
    expect(memberStatus(null)).toBe('checking');
    expect(memberStatus(null, { checkedAt: 1, rows: [] })).toBe('unchecked');
    expect(memberStatus(healthRowOf(report('codex', '有问题'), codex))).toBe('missing');
    expect(memberStatus(healthRowOf(report('codex', '正常', '有问题'), codex))).toBe('loggedOut');
    expect(memberStatus(healthRowOf(report('codex', '正常', '查不了'), codex))).toBe('installed');
    expect(memberStatus(healthRowOf(report('codex', '正常', '正常'), codex))).toBe('ready');
    expect(missingText(codex)).toBe('这台电脑上没装 Codex 命令行（codex）');
  });
});
