import { describe, expect, it } from 'vitest';
import { clock } from '@host';
import { choicesFor, fileNote, fileStateOf, type FileState } from './S19';
import type { RestoreItem, RestoreOption, S19Data } from './session';

function option(partial: Partial<RestoreOption> = {}): RestoreOption {
  return {
    ok: true,
    reason: '',
    label: '退回文件',
    createdAt: 1_700_000_000_000,
    retry: false,
    checkedAt: 10,
    ...partial,
  };
}

function restored(partial: Partial<RestoreItem> & { messageId: string }): RestoreItem {
  return {
    mode: 'code',
    at: 1_700_000_000_000,
    file: { ok: true, reason: '', label: '退回文件' },
    rewoundCount: 1,
    ...partial,
  };
}

function data(partial: Partial<S19Data> = {}): S19Data {
  return { restores: [], restoring: null, restoreOptions: {}, ...partial };
}

describe('文件那项的状况', () => {
  it('这句没成员在回话：没有恢复点，文件退不了', () => {
    expect(fileStateOf(undefined, 100, '', '')).toEqual({
      kind: 'no',
      text: '这句之前没有恢复点，文件退不了',
    });
  });

  it('问的时候出错：照原话写原因，让关掉菜单再打开', () => {
    expect(fileStateOf(undefined, 100, 'claude', '管道断了')).toEqual({
      kind: 'no',
      text: '没能查到恢复点：管道断了，关掉菜单再打开试试',
    });
  });

  it('还没问到这一次的结果算正在查', () => {
    expect(fileStateOf(undefined, 100, 'claude', '')).toEqual({ kind: 'checking' });
    // 问到的是上一次打开菜单时的结果，也不算
    expect(fileStateOf(option({ checkedAt: 99 }), 100, 'claude', '')).toEqual({
      kind: 'checking',
    });
  });

  it('能退：带上恢复点的时间', () => {
    const createdAt = 1_700_000_000_000;
    expect(fileStateOf(option({ createdAt, checkedAt: 100 }), 100, 'claude', '')).toEqual({
      kind: 'ok',
      at: createdAt,
    });
  });

  it('没等到回应：说等太久，还是关掉菜单再打开', () => {
    const retry = option({ ok: false, retry: true, reason: '', checkedAt: 100 });
    expect(fileStateOf(retry, 100, 'claude', '')).toEqual({
      kind: 'no',
      text: '没能查到恢复点：等太久没回应，关掉菜单再打开试试',
    });
    expect(fileStateOf({ ...retry, reason: '成员没回话' }, 100, 'claude', '')).toEqual({
      kind: 'no',
      text: '没能查到恢复点：成员没回话，关掉菜单再打开试试',
    });
  });

  it('别的原因：后面接「文件退不了」', () => {
    const why = option({ ok: false, reason: '这个目录不在 Git 仓库里', checkedAt: 100 });
    expect(fileStateOf(why, 100, 'claude', '')).toEqual({
      kind: 'no',
      text: '这个目录不在 Git 仓库里，文件退不了',
    });
    // 后端没给原因也不编
    expect(fileStateOf({ ...why, reason: '' }, 100, 'claude', '')).toEqual({
      kind: 'no',
      text: '这句之前没有恢复点，文件退不了',
    });
  });
});

describe('菜单三项的后果', () => {
  const readiness = (
    choices: ReturnType<typeof choicesFor>,
  ): readonly (readonly [string, boolean])[] =>
    choices.map((choice) => [choice.mode, choice.ready] as const);

  it('文件还在查、退不了时文件两项不能点，只还原对话一直可点', () => {
    const cases: readonly FileState[] = [
      { kind: 'checking' },
      { kind: 'no', text: '这个目录不在 Git 仓库里，文件退不了' },
    ];
    for (const file of cases) {
      const choices = choicesFor(file, 3);
      expect(readiness(choices)).toEqual([
        ['code', false],
        ['conversation', true],
        ['both', false],
      ]);
      const talk = choices[1];
      expect(talk?.action).toBe('收起 3 条');
      expect(talk?.why).toContain('从这句起的 3 条收起');
    }
  });

  it('能退时三项都可点，文件两项写明退回的样子', () => {
    const at = 1_700_000_000_000;
    const choices = choicesFor({ kind: 'ok', at }, 2);
    expect(readiness(choices)).toEqual([
      ['code', true],
      ['conversation', true],
      ['both', true],
    ]);
    expect(choices[0]?.why).toContain(clock(at));
    expect(choices[1]?.action).toBe('收起 2 条');
    expect(choices[2]?.why).toContain(clock(at));
  });

  it('文件退不了时「都还原」照实说只能还原对话', () => {
    const choices = choicesFor({ kind: 'no', text: '这个目录不在 Git 仓库里，文件退不了' }, 4);
    expect(choices[2]?.why).toBe('文件退不了，只能还原对话');
    expect(choices[0]?.why).toBe('这个目录不在 Git 仓库里，文件退不了');
  });
});

describe('退文件那一行', () => {
  const at = 1_700_000_000_000;

  it('等你批准时说在等，批准前文件不动', () => {
    const state = data({ restoring: { messageId: 'u1', mode: 'code', since: 1 } });
    expect(fileNote(state, 'u1', ['code'])).toBe('等你批准退回文件，批准前文件不动');
  });

  it('退成了照结果说时间', () => {
    const state = data({ restores: [restored({ messageId: 'u1', at })] });
    expect(fileNote(state, 'u1', ['code'])).toBe(`文件退回到了 ${clock(at)} 的样子`);
  });

  it('没退成说派活回的原因，没有原因就说文件没动', () => {
    const failed = data({
      restores: [
        restored({ messageId: 'u1', file: { ok: false, reason: '文件被占用', label: '' } }),
      ],
    });
    expect(fileNote(failed, 'u1', ['code'])).toBe('文件被占用');
    const silent = data({
      restores: [restored({ messageId: 'u1', file: { ok: false, reason: '', label: '' } })],
    });
    expect(fileNote(silent, 'u1', ['code'])).toBe('没能退回文件：原因不明，文件没动');
  });

  it('别的句子、只收起对话、退文件的方式不在 modes 里都不说', () => {
    const state = data({
      restoring: { messageId: 'u2', mode: 'both', since: 1 },
      restores: [
        restored({ messageId: 'u2', mode: 'both', at }),
        restored({ messageId: 'u3', mode: 'code', file: null }),
      ],
    });
    // 说的是别的句子
    expect(fileNote(state, 'u1', ['code', 'both'])).toBe('');
    // 退文件的方式不在这一处该说的里面
    expect(fileNote(state, 'u2', ['code'])).toBe('');
    expect(fileNote(state, 'u2', ['conversation'])).toBe('');
    // 只收起对话的那次没有退文件
    expect(fileNote(state, 'u3', ['code'])).toBe('');
    // 该说的一处照旧说
    expect(fileNote(state, 'u2', ['both'])).toBe('等你批准退回文件，批准前文件不动');
  });
});
