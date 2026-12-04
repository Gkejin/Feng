import { describe, expect, it, vi } from 'vitest';
import { base64Of, isEditable, placedNote } from '../../plugins/canvas/client/ui/paste';

/** 没进画布的图都是这一句，三种情况的尾巴一样。 */
const TAIL = '张没放进来（可能格式不支持、超过 50 MB 或超出 20 张）';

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
    expect(placedNote(3, 0)).toEqual({ text: '已放入 3 张图片', tone: 'ok' });
  });

  it('部分失败报放进几张、另外几张没进来', () => {
    expect(placedNote(2, 1)).toEqual({
      text: `已放入 2 张图片，另有 1 ${TAIL}`,
      tone: 'warn',
    });
  });

  it('全失败只报没进来的张数', () => {
    expect(placedNote(0, 2)).toEqual({ text: `有 2 ${TAIL}`, tone: 'warn' });
  });

  it('一张都没挑时不出提示', () => {
    expect(placedNote(0, 0)).toBeNull();
  });
});

describe('粘贴归谁：输入框、文字块、contenteditable 都不抢', () => {
  it('input 和 textarea 里为真', () => {
    withFakeDom(() => {
      expect(isEditable(new FakeElement('input'))).toBe(true);
      expect(isEditable(new FakeElement('textarea'))).toBe(true);
    });
  });

  it('contenteditable="true" 的元素和它里面的子元素都算', () => {
    withFakeDom(() => {
      const box = new FakeElement('div', { editable: true });
      expect(isEditable(box)).toBe(true);
      expect(isEditable(new FakeElement('span', { parent: box }))).toBe(true);
    });
  });

  it('普通元素、空目标、非元素对象都为假，画布照常收图', () => {
    withFakeDom(() => {
      const plain = new FakeElement('div');
      expect(isEditable(plain)).toBe(false);
      expect(isEditable(new FakeElement('span', { parent: plain }))).toBe(false);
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
