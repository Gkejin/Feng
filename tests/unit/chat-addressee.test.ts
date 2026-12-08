import { describe, expect, it } from 'vitest';

interface Choice {
  readonly id: string;
  readonly label: string;
  readonly onDuty: boolean;
  readonly enabled: boolean;
}
interface Addressee {
  readonly text: string;
  readonly warn: boolean;
}

// 根 tsconfig 不给插件源码映射 react：用算出来的路径运行期载入，类型检查只钉这四例的写法。
const moduleUrl = '../../plugins/chat/client/ui/useMentionList';
const { addresseeOf } = (await import(moduleUrl)) as {
  addresseeOf: (choices: readonly Choice[], memberId: string) => Addressee;
};

const choices: readonly Choice[] = [
  { id: 'feng', label: '风', onDuty: true, enabled: true },
  { id: 'claude', label: 'Claude Code', onDuty: false, enabled: true },
  { id: 'codex', label: 'Codex', onDuty: true, enabled: false },
];

describe('输入框下那句：没点名时发给谁', () => {
  it('默认成员在岗：写明发给谁，不算警示', () => {
    expect(addresseeOf(choices, 'feng')).toEqual({ text: '没点名，发给 风', warn: false });
  });

  it('默认成员不在岗：说清发出去没人接，算警示', () => {
    expect(addresseeOf(choices, 'claude')).toEqual({
      text: '没点名，发给 Claude Code，但它不在岗，发出去没人接',
      warn: true,
    });
  });

  it('默认成员在岗但分工规则没让它接活：说清发出去没人接，算警示', () => {
    expect(addresseeOf(choices, 'codex')).toEqual({
      text: '没点名，发给 Codex，但分工规则里没让它接活，发出去没人接',
      warn: true,
    });
  });

  it('默认成员不在名单里：说清发出去没人接，算警示', () => {
    expect(addresseeOf(choices, 'nobody')).toEqual({
      text: '没点名时要发给的成员不在名单里，发出去没人接',
      warn: true,
    });
  });
});
