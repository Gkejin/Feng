import { describe, expect, it } from 'vitest';
import { HARD_DELETE_CATEGORIES } from '../../state.mjs';
import { CONFIRM_CATEGORIES, slipConfirm, slipNotes } from './slip-confirm';

// 签条：删除、推送、改配置不可撤时批准前先就地复述后果再点一次；「不批会怎样」「也可以这样」各占一行。
const card = (category: string, reversible: boolean, paths: readonly string[] = []) => ({
  category,
  reversible,
  paths,
});

describe('批准前要不要二次确认', () => {
  it('要确认的类别跟审批后端的三类硬操作同一份', () => {
    expect([...CONFIRM_CATEGORIES].sort()).toEqual([...HARD_DELETE_CATEGORIES].sort());
  });

  it('三类硬操作不可撤时都要确认，后果句和按钮各说各的', () => {
    const confirms = ['delete', 'push', 'config'].map((category) =>
      slipConfirm(card(category, false)),
    );

    expect(confirms.map((confirm) => confirm?.text)).toEqual([
      '删了就找不回来，确定要删吗？',
      '推上去别人就能看到，撤不回来，确定要推吗？',
      '改了配置撤不回来，要自己改回去，确定要改吗？',
    ]);
    expect(confirms.map((confirm) => [confirm?.action, confirm?.stay])).toEqual([
      ['删除', '先不删'],
      ['推送', '先不推'],
      ['改配置', '先不改'],
    ]);
    expect(new Set(confirms.map((confirm) => confirm?.label)).size).toBe(3);
  });

  it('列了路径就把路径接在后果后面，路径照传进来的写法缩短', () => {
    const short = (path: string): string => `…/${path.split('/').slice(-2).join('/')}`;
    expect(slipConfirm(card('delete', false, ['D:/work/copy/build']), short)?.text).toBe(
      '删了就找不回来：…/copy/build',
    );
    expect(
      slipConfirm(card('config', false, ['a/b/settings.json', 'c/d/e.toml']), short)?.text,
    ).toBe('改了配置撤不回来，要自己改回去：…/b/settings.json、…/d/e.toml');
  });

  it('可撤的硬操作和别的类别不用确认，直接批', () => {
    expect(slipConfirm(card('delete', true))).toBeNull();
    expect(slipConfirm(card('push', true))).toBeNull();
    expect(slipConfirm(card('acp-edit', false))).toBeNull();
    expect(slipConfirm(card('question', false))).toBeNull();
  });
});

describe('不批会怎样、也可以这样', () => {
  it('两栏都填了各占一行，替代做法不再被吞', () => {
    expect(
      slipNotes({ ifNot: '不改路径可能删错文件', alternative: '改成移到副本内回收站' }),
    ).toEqual(['不批会怎样：不改路径可能删错文件', '也可以这样：改成移到副本内回收站']);
  });

  it('只填了一栏就只出那一栏', () => {
    expect(slipNotes({ ifNot: '不批就不做这一步', alternative: '' })).toEqual([
      '不批会怎样：不批就不做这一步',
    ]);
    expect(slipNotes({ ifNot: '  ', alternative: '先在副本里试' })).toEqual([
      '也可以这样：先在副本里试',
    ]);
  });

  it('两栏都空一行都不出；替代做法整句已写在不批会怎样里时不重复', () => {
    expect(slipNotes({ ifNot: '', alternative: '' })).toEqual([]);
    expect(
      slipNotes({
        ifNot: '不允许的话，成员会换个做法或停下来问你。',
        alternative: '成员会换个做法或停下来问你。',
      }),
    ).toEqual(['不批会怎样：不允许的话，成员会换个做法或停下来问你。']);
  });
});
