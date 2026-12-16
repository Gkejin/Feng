import { describe, expect, it, vi } from 'vitest';

import { WORKSPACE, type GroupView, type PluginHost, type SessionView } from '@host';
import { composerValue } from './composer-draft';
import { createChatComposerService } from './composer-service';
import {
  pendingAttachments,
  quoteBus,
  resetQuoteBus,
  takeAttachments,
  takeQuotes,
} from './quote-bus';

function fakeHost(send: () => Promise<boolean>) {
  const groups = [
    { id: 'g-other', name: '普通群', members: [], roles: [], createdAt: 1 } as GroupView,
    {
      id: 'g-butler',
      name: '管家',
      members: [{ id: 'feng', label: '风', onDuty: true }] as GroupView['members'],
      roles: [],
      createdAt: 2,
    } as GroupView,
  ];
  const sessions = [
    {
      id: 's-old',
      groupId: 'g-butler',
      title: '旧对话',
      archived: false,
      updatedAt: 10,
    } as SessionView,
    {
      id: 's-new',
      groupId: 'g-butler',
      title: '新对话',
      archived: false,
      updatedAt: 30,
    } as SessionView,
    {
      id: 's-archived',
      groupId: 'g-butler',
      title: '归档',
      archived: true,
      updatedAt: 99,
    } as SessionView,
    {
      id: 's-plain',
      groupId: 'g-other',
      title: '普通',
      archived: false,
      updatedAt: 100,
    } as SessionView,
  ];
  const workspace = {
    store: {
      getState: () => ({
        ready: true,
        groups,
        sessions,
        activeGroupId: 'g-other',
        availableMembers: [],
        timelines: {},
        running: {},
        allPaused: false,
      }),
      setState: vi.fn(),
      subscribe: () => () => undefined,
    },
    send,
  };
  const request = vi.fn(() => true);
  const host = {
    services: {
      get: (ref: unknown) => (ref === WORKSPACE ? workspace : undefined),
      provide: vi.fn(() => () => undefined),
    },
    navigation: { request },
  } as unknown as PluginHost;
  return { host, request, send };
}

describe('聊天草稿服务', () => {
  it('切到最近一次管家对话并写草稿，不调用发送', () => {
    const send = vi.fn(() => Promise.resolve(true));
    const { host, request } = fakeHost(send);
    const service = createChatComposerService(host);
    const draft = '帮我看看体检里这几项：\n- 数据目录没有写入权限，历史和文件存不下';

    expect(service.askButler(draft)).toBe(true);
    expect(request).toHaveBeenCalledWith('session', { sessionId: 's-new' });
    const stored = service.store.getState().bySession['s-new'];
    expect(composerValue(null, stored)).toBe(draft);
    expect(send).not.toHaveBeenCalled();
  });

  it('框里显示哪段字：你正在改的 > 别处塞进来的 > 这个对话上次没发的', () => {
    const saved = { text: '上次没发的' };
    expect(composerValue(null, undefined, saved)).toBe('上次没发的');
    expect(composerValue(null, { text: '问管家' }, saved)).toBe('问管家');
    expect(composerValue('正在打', { text: '问管家' }, saved)).toBe('正在打');
    expect(composerValue('', undefined, saved)).toBe('');
  });

  it('切对话失败时不留草稿，也能单独写入和清除', () => {
    const { host, send } = fakeHost(vi.fn(() => Promise.resolve(true)));
    const service = createChatComposerService(host);
    service.setDraft('s-manual', '先写在这');
    expect(service.store.getState().bySession['s-manual']?.text).toBe('先写在这');
    service.clearDraft('s-manual');
    expect(service.store.getState().bySession['s-manual']).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it('右栏送来的引用和附件进这个对话的输入框队列，不发消息', () => {
    resetQuoteBus();
    const send = vi.fn(() => Promise.resolve(true));
    const service = createChatComposerService(fakeHost(send).host);
    const quote = {
      kind: 'reply' as const,
      from: 'src/a.ts 第 3–4 行',
      text: 'const a = 1;\nconst b = 2;',
    };
    expect(service.addQuote?.('s-1', quote)).toBe(true);
    expect(service.addQuote?.('', quote)).toBe(false);
    expect(service.addQuote?.('s-1', { ...quote, text: '  ' })).toBe(false);
    expect(takeQuotes('s-1')).toEqual([quote]);
    const file = { name: 'a.ts', path: '/w/src/a.ts' };
    expect(service.addAttachments?.('s-1', [file])).toBe(true);
    expect(service.addAttachments?.('s-1', [])).toBe(false);
    expect(pendingAttachments(quoteBus.getState(), 's-1')).toEqual([file]);
    expect(takeAttachments('s-1')).toEqual([file]);
    expect(takeAttachments('s-1')).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    resetQuoteBus();
  });
});
