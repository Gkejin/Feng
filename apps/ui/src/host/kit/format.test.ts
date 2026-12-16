import { describe, expect, it } from 'vitest';
import {
  baseName,
  clock,
  dayLabel,
  elapsed,
  memberColor,
  messageOf,
  resetText,
  sealText,
  senderNameParts,
  shortName,
  shortPath,
  whenText,
} from './format';

describe('成员色和印章', () => {
  it('按注册表先后取色，同一个成员在哪都同色；不在表里的按编号散列，结果稳定', () => {
    expect(memberColor('codex', ['claude', 'codex'])).toBe('var(--c-member-2)');
    expect(memberColor('someone')).toBe(memberColor('someone'));
    expect(memberColor('someone')).toMatch(/^var\(--c-member-[1-8]\)$/);
  });

  it('印章字：中文取头一个字，英文多词取首字母，单词取前两个字母', () => {
    expect(sealText('Claude Code')).toBe('CC');
    expect(sealText('Codex')).toBe('Co');
    expect(sealText('假成员（M5）')).toBe('假');
  });
});

describe('时间和用时', () => {
  const now = new Date(2026, 10, 23, 14, 30).getTime();

  it('今天写时刻，昨天写「昨天」，今年写月-日，往年带年份', () => {
    expect(clock(new Date(2026, 10, 23, 9, 5).getTime())).toBe('09:05');
    expect(dayLabel(new Date(2026, 10, 23, 9, 5).getTime(), now)).toBe('09:05');
    expect(dayLabel(new Date(2026, 10, 22, 23, 0).getTime(), now)).toBe('昨天');
    expect(dayLabel(new Date(2026, 10, 17, 8, 0).getTime(), now)).toBe('11-17');
    expect(dayLabel(new Date(2025, 0, 2, 8, 0).getTime(), now)).toBe('2025-01-02');
  });

  it('用时按秒、分秒、时分三档', () => {
    expect(elapsed(12_400)).toBe('12 秒');
    expect(elapsed(134_000)).toBe('2 分 14 秒');
    expect(elapsed(3_900_000)).toBe('1 小时 5 分');
  });
});

describe('路径', () => {
  it('长路径留最后三段，名字取最后一段', () => {
    expect(shortPath('C:\\work\\copy\\docs\\guide\\routing.md')).toBe('…/docs/guide/routing.md');
    expect(shortPath('docs/layout.md')).toBe('docs/layout.md');
    expect(baseName('C:\\work\\copy\\build')).toBe('build');
  });
});

describe('时间线左栏的短名字', () => {
  it('去掉末尾括号里的注释，没有括号原样给', () => {
    expect(shortName('假成员（M5）')).toBe('假成员');
    expect(shortName('Codex (beta)')).toBe('Codex');
    expect(shortName('Claude Code')).toBe('Claude Code');
    expect(shortName('（M5）')).toBe('（M5）');
  });

  it('切段：英文按空格和小写接大写处成词，中文一个字一段', () => {
    const words = (name: string) =>
      senderNameParts(name)
        .filter((p) => p.word)
        .map((p) => p.text);
    expect(words('AlexandriaMontgomery')).toEqual(['Alexandria', 'Montgomery']);
    expect(words('Claude Code')).toEqual(['Claude', 'Code']);
    expect(words('GPT4Turbo')).toEqual(['GPT4', 'Turbo']);
    expect(senderNameParts('风').map((p) => p.text)).toEqual(['风']);
    expect(senderNameParts('小明Bot').map((p) => [p.text, p.word])).toEqual([
      ['小', false],
      ['明', false],
      ['Bot', true],
    ]);
    expect(
      senderNameParts('AlexandriaMontgomery')
        .map((p) => p.text)
        .join(''),
    ).toBe('AlexandriaMontgomery');
  });
});

describe('messageOf', () => {
  it('去掉主进程通道名前缀，中文原话照留', () => {
    expect(messageOf(new Error("Error invoking remote method 'x': Error: 没存上"))).toBe('没存上');
  });
  it('常见英文系统报错换成人话', () => {
    expect(messageOf(new Error("ENOENT: no such file or directory, open 'a'"))).toBe(
      '找不到这个文件或文件夹',
    );
    expect(messageOf(new Error('EPERM: operation not permitted'))).toBe('没有权限打开它');
    expect(
      messageOf(
        new Error("Error invoking remote method 'x': Error: No handler registered for 'x'"),
      ),
    ).toBe('风的后台还没准备好，稍后再试');
  });
  it('认不出的英文原样留着，方便照原文报问题', () => {
    expect(messageOf('something odd')).toBe('something odd');
  });
});

describe('额度重置时刻', () => {
  const NOW = new Date(2026, 11, 7, 10, 0).getTime();
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;

  it('一小时内、一天内、更远、已到点、不知道各一种', () => {
    expect(resetText(NOW + 47 * MINUTE, NOW)).toBe('47 分后重置');
    expect(resetText(NOW + 2 * HOUR + 13 * MINUTE, NOW)).toBe('2 小时 13 分后重置');
    expect(resetText(NOW + 2 * HOUR, NOW)).toBe('2 小时后重置');
    expect(resetText(new Date(2026, 11, 11, 17, 31).getTime(), NOW)).toBe('12 月 11 日 17:31 重置');
    expect(resetText(NOW - MINUTE, NOW)).toBe('应已重置，等确认');
    expect(resetText(undefined, NOW)).toBe('重置时刻未知');
    expect(resetText(0, NOW)).toBe('重置时刻未知');
  });
});

describe('whenText：全软件「什么时候」同一种写法', () => {
  const now = new Date(2026, 11, 13, 12, 0).getTime();
  it('今天、昨天、今年、往年各一种，汉字和数字之间留空格', () => {
    expect(whenText(new Date(2026, 11, 13, 9, 5).getTime(), now)).toBe('今天 09:05');
    expect(whenText(new Date(2026, 11, 12, 23, 59).getTime(), now)).toBe('昨天 23:59');
    expect(whenText(new Date(2026, 2, 1, 8, 0).getTime(), now)).toBe('3 月 1 日 08:00');
    expect(whenText(new Date(2025, 0, 2, 8, 0).getTime(), now)).toBe('2025 年 1 月 2 日');
  });
  it('跨月的昨天也认得出来；读不出时刻回空串', () => {
    const first = new Date(2026, 11, 1, 10, 0).getTime();
    expect(whenText(new Date(2026, 10, 30, 22, 0).getTime(), first)).toBe('昨天 22:00');
    expect(whenText(0, now)).toBe('');
    expect(whenText(Number.NaN, now)).toBe('');
  });
});
