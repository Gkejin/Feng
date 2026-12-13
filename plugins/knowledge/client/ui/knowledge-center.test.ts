import { afterEach, describe, expect, it } from 'vitest';
import { clipText, isFindMore, sameFolder } from './KnowledgeAsk';
import {
  askBelongsTo,
  clearLastAsk,
  forgetTab,
  initialTab,
  rememberAsk,
  rememberTab,
  type LastAsk,
} from './session';

// 资料库界面的几处行为：重开回到哪个页签、换了文件夹旧问答算不算数、再多找认不认得出、正文截断。

const ask = (extra: Partial<LastAsk> = {}): LastAsk => ({
  question: '番茄怎么育苗',
  passages: [],
  semantic: null,
  limit: 5,
  ...extra,
});

afterEach(() => {
  clearLastAsk();
});

describe('重开资料库回到哪个页签', () => {
  it('跳走时记的页签重开回去一次；平常有上一次问答开「问答」，没有开「全部资料」', () => {
    expect(initialTab()).toBe('notes');
    rememberAsk(ask());
    expect(initialTab()).toBe('ask');
    rememberTab('images');
    expect(initialTab()).toBe('images');
    // 只用一次：重开读过就清，再开照平常的规矩。
    forgetTab();
    expect(initialTab()).toBe('ask');
    clearLastAsk();
    expect(initialTab()).toBe('notes');
  });
});

describe('换了资料文件夹，上一次问答还算不算', () => {
  it('存了文件夹的照文件夹比', () => {
    expect(askBelongsTo(ask({ directory: 'D:/甲' }), 'D:/甲', 'D:/乙')).toBe(true);
    expect(askBelongsTo(ask({ directory: 'D:/甲' }), 'D:/乙', 'D:/甲')).toBe(false);
    // 刚打开从空读到设置值，问答是别的文件夹的：也不算。
    expect(askBelongsTo(ask({ directory: 'D:/甲' }), 'D:/乙', '')).toBe(false);
  });

  it('旧版没存文件夹的：只在刚打开或没换时算', () => {
    expect(askBelongsTo(ask(), 'D:/甲', '')).toBe(true);
    expect(askBelongsTo(ask(), 'D:/甲', 'D:/甲')).toBe(true);
    expect(askBelongsTo(ask(), 'D:/乙', 'D:/甲')).toBe(false);
  });
});

describe('再多找认得出来', () => {
  it('同一个文件夹里同一个问句才算再多找，换了问句或文件夹是重新问', () => {
    const last = ask({ directory: 'D:/甲' });
    expect(isFindMore(last, '番茄怎么育苗', 'D:/甲')).toBe(true);
    expect(isFindMore(last, '黄瓜怎么搭架', 'D:/甲')).toBe(false);
    expect(isFindMore(last, '番茄怎么育苗', 'D:/乙')).toBe(false);
    expect(isFindMore(null, '番茄怎么育苗', 'D:/甲')).toBe(false);
    expect(isFindMore(ask(), '番茄怎么育苗', 'D:/甲')).toBe(true);
  });
});

describe('正文截断', () => {
  it('没超的原样，超了截到上限补「…」', () => {
    expect(clipText('西红柿喜欢阳光', 10)).toEqual({ shown: '西红柿喜欢阳光', cut: false });
    expect(clipText('西红柿喜欢阳光', 5)).toEqual({ shown: '西红柿喜欢…', cut: true });
    // 截断处的空白不留在省略号前面。
    expect(clipText('番茄 育苗要点', 3)).toEqual({ shown: '番茄…', cut: true });
  });
});

describe('换了文件夹，旧文件夹晚回的回包丢掉', () => {
  it('在甲点刷新资料，等的时候换成乙：甲的回包到时文件夹已是乙，不收；还是甲才收', () => {
    let current = 'D:/甲';
    const requested = current;
    current = 'D:/乙';
    expect(sameFolder(requested, current)).toBe(false);
    expect(sameFolder('D:/乙', current)).toBe(true);
    expect(sameFolder('', '')).toBe(true);
  });
});
