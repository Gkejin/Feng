import { describe, expect, it } from 'vitest';
import { TEMPLATES, type PluginHost, type TemplatesService } from '@host';
import { startUiFrame } from './session';

type Listener = (event: Record<string, unknown>) => void;

/** 假宿主：命令记下来；事件由测试照后端的样子推回去。 */
function fakeHost() {
  const listeners = new Map<string, Listener[]>();
  const sent: Record<string, unknown>[] = [];
  const services = new Map<string, unknown>();
  const host = {
    pluginId: 'ui-frame',
    events: {
      on: (type: string, listener: Listener) => {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
        return () => undefined;
      },
    },
    backend: {
      command: (payload: Record<string, unknown>) => {
        sent.push(payload);
        return Promise.resolve(undefined);
      },
    },
    connection: { on: () => () => undefined },
    services: {
      provide: (ref: { id: string }, impl: unknown) => {
        services.set(ref.id, impl);
        return () => services.delete(ref.id);
      },
      get: (ref: { id: string }) => services.get(ref.id),
    },
  } as unknown as PluginHost;
  const push = (type: string, event: Record<string, unknown>) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  return { host, sent, push, service: () => services.get(TEMPLATES.id) as TemplatesService };
}

describe('界面框架：模板库和总体状态的界面那份', () => {
  it('装上就要一次模板列表和总体状态；列表到了才算读好', () => {
    const { host, sent, push, service } = fakeHost();
    startUiFrame(host);
    expect(sent.map((item) => item['op'])).toEqual(['listTemplates', 'overallStatus']);
    expect(service().store.getState().ready).toBe(false);
    push('ui-frame/templates', {
      op: 'listTemplates',
      templates: [{ id: 't1', name: '周报', body: '这周做了', useCount: 2, updatedAt: 5 }],
    });
    expect(service().store.getState()).toMatchObject({
      ready: true,
      all: [{ id: 't1', name: '周报', useCount: 2 }],
    });
  });

  it('加一条：等到带同一个请求编号的结果才算完；没成就抛出后端给的原因', async () => {
    const { host, sent, push, service } = fakeHost();
    startUiFrame(host);
    const created = service().create('周报', '这周做了');
    const request = sent.at(-1)!;
    expect(request).toMatchObject({ op: 'createTemplate', name: '周报', body: '这周做了' });
    push('ui-frame/templates', {
      op: 'createTemplate',
      requestId: request['requestId'],
      ok: true,
      all: [{ id: 't1', name: '周报', body: '这周做了' }],
    });
    await expect(created).resolves.toBeUndefined();
    expect(
      service()
        .store.getState()
        .all.map((item) => item.name),
    ).toEqual(['周报']);

    const renamed = service().rename('t1', '');
    const second = sent.at(-1)!;
    push('ui-frame/templates', {
      op: 'renameTemplate',
      requestId: second['requestId'],
      ok: false,
      error: '模板名字不能为空',
    });
    await expect(renamed).rejects.toThrow('模板名字不能为空');
  });

  it('搜「/」后面的字：晚到的旧结果不盖掉新的', () => {
    const { host, push, service } = fakeHost();
    startUiFrame(host);
    service().search('周');
    service().search('周报');
    push('ui-frame/templates', { op: 'searchTemplates', keyword: '周', templates: [] });
    expect(service().store.getState().found.keyword).toBe('');
    push('ui-frame/templates', {
      op: 'searchTemplates',
      keyword: '周报',
      templates: [{ id: 't1', name: '周报', body: '这周做了' }],
    });
    expect(service().store.getState().found).toMatchObject({
      keyword: '周报',
      templates: [{ id: 't1' }],
    });
  });
});
