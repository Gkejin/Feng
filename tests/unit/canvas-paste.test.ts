import { describe, expect, it, vi } from 'vitest';
import {
  base64Of,
  dragKindOf,
  isEditable,
  placedNote,
  skippedOf,
} from '../../plugins/canvas/client/ui/paste';

/** 假元素：只实现 isEditable 用到的 isContentEditable 和 closest，省得拉 jsdom。 */
class FakeElement {
  readonly parent: FakeElement | null;
  readonly editable: boolean;
  private readonly tag: string;

  constructor(
    tag: string,
    options: { parent?: FakeElement | undefined; editable?: boolean | undefined } = {},
  ) {
    this.tag = tag;
    this.parent = options.parent ?? null;
    this.editable = options.editable ?? false;
  }

  get isContentEditable(): boolean {
    return this.editable;
  }

  closest(selector: string): FakeElement | null {
    const wanted = selector.split(',').map((part) => part.trim());
    const matches = (node: FakeElement): boolean =>
      wanted.some(
        (part) =>
          part === node.tag || (part === '[contenteditable="true"]' && node.isContentEditable),
      );
    if (matches(this)) return this;
    let node = this.parent;
    while (node !== null) {
      if (matches(node)) return node;
      node = node.parent;
    }
    return null;
  }
}

/** 把全局 HTMLElement 换成假元素，isEditable 的 instanceof 才认得这些对象。 */
function withFakeDom(run: () => void): void {
  vi.stubGlobal('HTMLElement', FakeElement);
  try {
    run();
  } finally {
    vi.unstubAllGlobals();
  }
}

describe('放图结果的提示文字', () => {
  it('全成只报放入几张', () => {
    expect(placedNote(3, [])).toEqual({ text: '已放入 3 张图片', tone: 'ok' });
  });

  it('部分没放进来时按原因归拢：2 个超过 50 MB、1 个不是图片', () => {
    expect(
      placedNote(5, [
        { name: 'a.png', reason: '超过 50 MB' },
        { name: 'b.png', reason: '超过 50 MB' },
        { name: 'c.txt', reason: '不是图片' },
      ]),
    ).toEqual({
      text: '已放入 5 张图片；没放进来的：2 个超过 50 MB，1 个不是图片',
      tone: 'warn',
    });
  });

  it('一个也没放进来时只报没放进来的，带上原因', () => {
    expect(
      placedNote(0, [
        { name: 'a.png', reason: '超过 50 MB' },
        { name: 'b.png', reason: '超过 50 MB' },
      ]),
    ).toEqual({ text: '没放进来的：2 个超过 50 MB', tone: 'warn' });
  });

  it('同一原因合并成一个数字，不同原因按 2 个、1 个并列', () => {
    expect(
      placedNote(1, [
        { name: 'a.png', reason: '格式不支持' },
        { name: 'b.png', reason: '格式不支持' },
        { name: 'c.png', reason: '格式不支持' },
        { name: 'd.txt', reason: '不是图片' },
      ]),
    ).toEqual({
      text: '已放入 1 张图片；没放进来的：3 个格式不支持，1 个不是图片',
      tone: 'warn',
    });
  });

  it('一张都没挑时不出提示', () => {
    expect(placedNote(0, [])).toBeNull();
  });
});

describe('外壳回来的 skipped 列表', () => {
  it('正常数据照原样认', () => {
    expect(
      skippedOf([
        { name: 'a.png', reason: '超过 50 MB' },
        { name: 'b.txt', reason: '不是图片' },
      ]),
    ).toEqual([
      { name: 'a.png', reason: '超过 50 MB' },
      { name: 'b.txt', reason: '不是图片' },
    ]);
  });

  it('旧外壳不带这个字段时当空', () => {
    expect(skippedOf(undefined)).toEqual([]);
    expect(skippedOf(null)).toEqual([]);
  });

  it('不是数组的坏数据当空', () => {
    expect(skippedOf('不是列表')).toEqual([]);
    expect(skippedOf(3)).toEqual([]);
    expect(skippedOf({ name: 'a.png', reason: '超过 50 MB' })).toEqual([]);
  });

  it('列表里的坏项跳过或补默认，不让整批丢', () => {
    expect(
      skippedOf([
        null,
        'a.png',
        42,
        { name: 'b.png', reason: '超过 50 MB' },
        { name: 'c.png' },
        { reason: '不是图片' },
        {},
      ]),
    ).toEqual([
      { name: 'b.png', reason: '超过 50 MB' },
      { name: 'c.png', reason: '没放进来' },
      { name: '', reason: '不是图片' },
      { name: '', reason: '没放进来' },
    ]);
  });

  it('名字和原因不是字符串时换成可读的默认值', () => {
    expect(skippedOf([{ name: 7, reason: true }])).toEqual([{ name: '', reason: '没放进来' }]);
  });
});

describe('拖进来的是什么东西', () => {
  /** 拖动途中只能看类型，这里照浏览器给的形状造一个。 */
  function transfer(
    items: readonly { kind: string; type: string }[],
    types: readonly string[],
  ): DataTransfer {
    return { items, types } as unknown as DataTransfer;
  }

  it('拖的是图片文件', () => {
    expect(dragKindOf(transfer([{ kind: 'file', type: 'image/png' }], ['Files']))).toBe('image');
  });

  it('拖的是别的文件', () => {
    expect(dragKindOf(transfer([{ kind: 'file', type: 'application/pdf' }], ['Files']))).toBe(
      'file',
    );
  });

  it('从网页拖图只带网址', () => {
    expect(
      dragKindOf(transfer([{ kind: 'string', type: 'text/uri-list' }], ['text/uri-list'])),
    ).toBe('web');
  });

  it('什么都没带时说不清', () => {
    expect(dragKindOf(transfer([], []))).toBeNull();
  });
});

/** 假元素当成事件目标用，isEditable 只查 isContentEditable 和 closest。 */
function asTarget(element: FakeElement): EventTarget {
  return element as unknown as EventTarget;
}

describe('粘贴归谁：输入框、文字块、contenteditable 都不抢', () => {
  it('input 和 textarea 里为真', () => {
    withFakeDom(() => {
      expect(isEditable(asTarget(new FakeElement('input')))).toBe(true);
      expect(isEditable(asTarget(new FakeElement('textarea')))).toBe(true);
    });
  });

  it('contenteditable="true" 的元素和它里面的子元素都算', () => {
    withFakeDom(() => {
      const box = new FakeElement('div', { editable: true });
      expect(isEditable(asTarget(box))).toBe(true);
      expect(isEditable(asTarget(new FakeElement('span', { parent: box })))).toBe(true);
    });
  });

  it('普通元素、空目标、非元素对象都为假，画布照常收图', () => {
    withFakeDom(() => {
      const plain = new FakeElement('div');
      expect(isEditable(asTarget(plain))).toBe(false);
      expect(isEditable(asTarget(new FakeElement('span', { parent: plain })))).toBe(false);
      expect(isEditable(null)).toBe(false);
      expect(isEditable({ isContentEditable: true } as unknown as EventTarget)).toBe(false);
    });
  });
});

describe('图片转 base64', () => {
  it('100 KB 随机字节转出来的和 Buffer 一样', async () => {
    const bytes = new Uint8Array(100 * 1024);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
    const file = new File([bytes], '图.png', { type: 'image/png' });
    expect(await base64Of(file)).toBe(Buffer.from(bytes).toString('base64'));
  });

  it('空文件转出来是空串', async () => {
    const file = new File([new Uint8Array(0)], '空.png', { type: 'image/png' });
    expect(await base64Of(file)).toBe('');
  });
});
