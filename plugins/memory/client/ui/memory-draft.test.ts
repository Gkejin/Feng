import { describe, expect, it, vi } from 'vitest';
import { memoryDraftListener } from './memory-draft';

function draftEvent(detail: unknown): Event {
  return new CustomEvent('feng-memory-draft', { detail, cancelable: true });
}

describe('memoryDraftListener 接别处递来的记忆草稿', () => {
  it('认得的当场 preventDefault，开页等这一拍跑完', async () => {
    const open = vi.fn();
    const listen = memoryDraftListener(open);
    const event = draftEvent({ label: '甲笔记', text: '共享结论' });
    listen(event);
    expect(event.defaultPrevented).toBe(true);
    // 递草稿的那边接着同一拍里收起整页、请记忆页让位：这时还没开，收不到它。
    expect(open).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(open).toHaveBeenCalledWith('甲笔记', '共享结论');
  });

  it('同一拍里先让位再开：顺序是让位在前、开页在后', async () => {
    const steps: string[] = [];
    const listen = memoryDraftListener(() => steps.push('开记忆页'));
    listen(draftEvent({ label: '番茄怎么育苗', text: '【1】菜园笔记' }));
    steps.push('收起资料库、请记忆页让位');
    await Promise.resolve();
    expect(steps).toEqual(['收起资料库、请记忆页让位', '开记忆页']);
  });

  it('字段类型不对不拦，递的那边照没人接处理', async () => {
    const open = vi.fn();
    const listen = memoryDraftListener(open);
    for (const detail of [null, { label: '缺正文' }, { label: 1, text: '编号不是字' }]) {
      const event = draftEvent(detail);
      listen(event);
      expect(event.defaultPrevented).toBe(false);
    }
    await Promise.resolve();
    expect(open).not.toHaveBeenCalled();
  });
});
