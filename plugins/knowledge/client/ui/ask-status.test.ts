import { describe, expect, it } from 'vitest';
import {
  askStatusLine,
  chatModelOn,
  CHAT_MODEL_SETTING,
  EMBEDDING_MODEL_TARGET,
  MODEL_SERVICES_TARGET,
  searchModeOf,
  semanticNote,
} from './ask-status';

// 资料库问答搜索框下那一行：进页写现在按什么方式找（索引、主力模型、按意思找），搜完换成这次实际走了哪几路；
// 只有确知没接资料库主力模型时带去设置的按钮，按意思找是可选的，没开不催。
describe('进页时：按意思找的状态加上设置里接没接主力模型', () => {
  it('接了主力模型、没开按意思找：先查索引，命中少时补词、重排，不带按钮', () => {
    expect(askStatusLine({ state: 'off' }, false, true)).toEqual({
      text: '现在先查字面和标题索引，命中少时请资料库主力模型补词、重排。',
      toSettings: false,
    });
  });

  it('没接主力模型：只查索引，写明没接，带「去设置 > 模型服务」', () => {
    expect(askStatusLine({ state: 'off' }, false, false)).toEqual({
      text: '现在只查字面和标题索引。没接资料库主力模型。',
      toSettings: true,
    });
  });

  it('开了按意思找：三路都写上；没接主力模型时照样带按钮', () => {
    expect(askStatusLine({ state: 'ready', total: 120 }, false, true)?.text).toBe(
      '现在先查字面和标题索引，命中少时请资料库主力模型补词、重排，再叠加按意思找。',
    );
    expect(askStatusLine({ state: 'ready', total: 120 }, false, false)).toEqual({
      text: '现在先查字面和标题索引，再叠加按意思找。没接资料库主力模型。',
      toSettings: true,
    });
  });

  it('正在整理：补上整理进度那句', () => {
    const line = askStatusLine({ state: 'indexing', done: 30, total: 120 }, false, true);
    expect(line?.text).toBe(
      '现在先查字面和标题索引，命中少时请资料库主力模型补词、重排。' +
        semanticNote({ state: 'indexing', done: 30, total: 120 }),
    );
    expect(line?.toSettings).toBe(false);
  });

  it('设置读不到：不提主力模型，也不带按钮', () => {
    expect(askStatusLine({ state: 'off' }, false)).toEqual({
      text: '现在查字面和标题索引。',
      toSettings: false,
    });
  });

  it('还没问到状态就不出这一行', () => {
    expect(askStatusLine(null, false, true)).toBeNull();
    expect(askStatusLine(null, true, false)).toBeNull();
  });
});

describe('搜完以后：照回包写这次实际走了哪几路', () => {
  it('只走了索引：写「只查了」，接了主力模型也不带按钮', () => {
    expect(askStatusLine({ state: 'off', mode: 'literal' }, true, true)).toEqual({
      text: '这次只查了字面和标题索引。',
      toSettings: false,
    });
  });

  it('索引加主力模型补词、重排', () => {
    expect(askStatusLine({ state: 'off', mode: 'chat' }, true, true)?.text).toBe(
      '这次查了字面和标题索引，又请资料库主力模型补词、重排。',
    );
  });

  it('叠加了按意思找：带上整理好的段数；三路都走时用「又」「还」接着写', () => {
    expect(askStatusLine({ state: 'ready', total: 120, mode: 'vector' }, true, true)?.text).toBe(
      '这次查了字面和标题索引，又叠加了按意思找（120 段笔记都整理好了）。',
    );
    expect(
      askStatusLine({ state: 'ready', total: 120, mode: 'chat+vector' }, true, true)?.text,
    ).toBe(
      '这次查了字面和标题索引，又请资料库主力模型补词、重排，还叠加了按意思找（120 段笔记都整理好了）。',
    );
  });

  it('按意思找还在整理：用了整理好的部分就算叠加了，不写「只查了」，补上进度', () => {
    const indexing = askStatusLine(
      { state: 'indexing', done: 30, total: 120, mode: 'chat+vector' },
      true,
      true,
    );
    expect(indexing?.text).toContain('又请资料库主力模型补词、重排，还叠加了按意思找。');
    expect(indexing?.text).toContain('30/120');

    // 只走了按意思找那一路、还在整理：前半句不能是「只查了」，和后半句「先用整理好的部分」打架。
    const vectorOnly = askStatusLine(
      { state: 'indexing', done: 0, total: 35, mode: 'vector' },
      true,
      true,
    );
    expect(vectorOnly?.text).not.toContain('只查了');
    expect(vectorOnly?.text).toContain('这次查了字面和标题索引，又叠加了按意思找。');
    expect(vectorOnly?.text).toContain('先用整理好的部分');

    const failed = askStatusLine(
      { state: 'failed', reason: '密钥不对', mode: 'vector' },
      true,
      true,
    );
    expect(failed?.text).toBe('这次只查了字面和标题索引。没能按意思找：密钥不对。');
    // 没能按意思找时给直达「资料库按意思找用的模型」的按钮；用上了、还在整理都不给。
    expect(failed?.toEmbedding).toBe(true);
    expect(indexing?.toEmbedding).toBeUndefined();
    expect(askStatusLine({ state: 'failed', reason: '密钥不对' }, false, true)?.toEmbedding).toBe(
      true,
    );
    expect(EMBEDDING_MODEL_TARGET).toEqual({
      label: '去设置 > 资料库按意思找用的模型',
      targetId: 'knowledge.embeddingModel',
    });
  });

  it('没接主力模型：搜完也带按钮', () => {
    expect(askStatusLine({ state: 'off', mode: 'literal' }, true, false)).toEqual({
      text: '这次只查了字面和标题索引。没接资料库主力模型。',
      toSettings: true,
    });
  });

  it('旧版回包没带 mode：按按意思找的状态推，没开当只走了索引，开了当叠加了按意思找', () => {
    expect(askStatusLine({ state: 'off' }, true, true)?.text).toBe('这次只查了字面和标题索引。');
    expect(askStatusLine({ state: 'ready', total: 8 }, true, true)?.text).toBe(
      '这次查了字面和标题索引，又叠加了按意思找（8 段笔记都整理好了）。',
    );
  });
});

describe('回包里的 mode 和设置里的主力模型', () => {
  it('mode 只认四种，旧版没带或写了别的当没有', () => {
    for (const mode of ['literal', 'chat', 'vector', 'chat+vector'] as const) {
      expect(searchModeOf({ passages: [], mode })).toBe(mode);
    }
    expect(searchModeOf({ passages: [] })).toBeUndefined();
    expect(searchModeOf({ mode: '只按字面找' })).toBeUndefined();
    expect(searchModeOf(null)).toBeUndefined();
    expect(searchModeOf('literal')).toBeUndefined();
  });

  it('主力模型跟服务端同一口径：空串和不是文字算没接，默认的 feng 和选了服务的模型算接了', () => {
    expect(chatModelOn(null)).toBeNull();
    expect(chatModelOn({ [CHAT_MODEL_SETTING]: 'feng' })).toBe(true);
    expect(chatModelOn({ [CHAT_MODEL_SETTING]: 'local/qwen3' })).toBe(true);
    expect(chatModelOn({ [CHAT_MODEL_SETTING]: '' })).toBe(false);
    expect(chatModelOn({ [CHAT_MODEL_SETTING]: '   ' })).toBe(false);
    expect(chatModelOn({ [CHAT_MODEL_SETTING]: 1 })).toBe(false);
    expect(chatModelOn({})).toBe(false);
  });
});

describe('去设置的落点', () => {
  it('按钮字写模型服务那一节，落在「资料库主力模型」那一行', () => {
    expect(MODEL_SERVICES_TARGET).toEqual({
      label: '去设置 > 模型服务',
      targetId: 'knowledge.chatModel',
    });
  });
});
