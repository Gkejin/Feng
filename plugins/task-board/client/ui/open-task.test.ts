/**
 * 任务中心对外的「打开整页并定位到一件」口子：open 开整页、发「task:编号」焦点；
 * find 按编号问任务中心还有哪几件，问不到回空的；定位到的已结束的那件放进「已结束」最上面。
 */
import { describe, expect, it, vi } from 'vitest';
import type { PluginHost } from '@host';
import { withLocated } from './center-view';
import {
  provideOpenTask,
  TASK_BOARD_OPEN_TASK,
  taskFocusOf,
  type OpenTaskService,
} from './open-task';
import { parseCenterTaskList, type CenterTaskItem } from './session';

type Listener = (event: unknown) => void;

function fakeHost(pageOpens = true) {
  let service: OpenTaskService | null = null;
  let receive: Listener | null = null;
  const openPage = vi.fn(() => pageOpens);
  const request = vi.fn();
  const command = vi.fn<(payload: Record<string, unknown>) => Promise<void>>();
  command.mockResolvedValue(undefined);
  const host = {
    services: {
      provide: (ref: { id: string }, impl: OpenTaskService) => {
        if (ref.id === TASK_BOARD_OPEN_TASK.id) service = impl;
        return () => undefined;
      },
    },
    layout: { openPage },
    focus: { request },
    events: {
      on: (_type: string, listener: Listener) => {
        receive = listener;
        return () => undefined;
      },
    },
    backend: { command },
    log: { error: vi.fn() },
  } as unknown as PluginHost;
  provideOpenTask(host);
  const get = (): OpenTaskService => {
    if (service === null) throw new Error('口子没提供');
    return service;
  };
  return { get, openPage, request, command, receive: () => receive };
}

describe('打开整页并定位到一件', () => {
  it('开任务中心整页，再发「task:编号」焦点', () => {
    const { get, openPage, request } = fakeHost();
    expect(get().open('sched-e1-1')).toBe(true);
    expect(openPage).toHaveBeenCalledWith('main');
    expect(request).toHaveBeenCalledWith(taskFocusOf('sched-e1-1'));
    expect(taskFocusOf('sched-e1-1')).toBe('task:sched-e1-1');
  });

  it('整页开不了回 false，不发焦点；没给编号也回 false', () => {
    const closed = fakeHost(false);
    expect(closed.get().open('t1')).toBe(false);
    expect(closed.request).not.toHaveBeenCalled();
    const open = fakeHost();
    expect(open.get().open('')).toBe(false);
    expect(open.openPage).not.toHaveBeenCalled();
  });
});

describe('问哪几件还在任务中心', () => {
  it('按编号问，回执里有的才算在', async () => {
    const { get, command, receive } = fakeHost();
    const pending = get().find(['a', '', 'b']);
    const payload = command.mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      op: 'center',
      action: 'lookup',
      input: { taskIds: ['a', 'b'] },
    });
    const requestId = payload?.['requestId'];
    const listener = receive();
    if (listener === null) throw new Error('还没挂上收状态的监听');
    listener({
      type: 'task-board/state',
      state: {
        center: {
          results: { [String(requestId)]: { requestId, ok: true, tasks: [{ id: 'b' }] } },
        },
      },
    });
    await expect(pending).resolves.toEqual(['b']);
  });

  it('任务中心说不行时回空的，按钮都不出', async () => {
    const { get, command, receive } = fakeHost();
    const pending = get().find(['a']);
    const requestId = command.mock.calls[0]?.[0]?.['requestId'];
    const listener = receive();
    if (listener === null) throw new Error('还没挂上收状态的监听');
    listener({
      type: 'task-board/state',
      state: {
        center: { results: { [String(requestId)]: { requestId, ok: false, error: '读不出来' } } },
      },
    });
    await expect(pending).resolves.toEqual([]);
  });

  it('一个编号都没有时不发命令', async () => {
    const { get, command } = fakeHost();
    await expect(get().find([''])).resolves.toEqual([]);
    expect(command).not.toHaveBeenCalled();
  });
});

function task(id: string, status: string): CenterTaskItem {
  const [item] = parseCenterTaskList([{ id, title: id, status }]);
  if (item === undefined) throw new Error('任务没解析出来');
  return item;
}

describe('定位到的那件已结束的放进「已结束」', () => {
  const done = task('x', 'accepted');

  it('广播和已翻到的页里都没有：放在最上面', () => {
    const page = [task('a', 'cancelled')];
    expect(withLocated(page, done).map((item) => item.id)).toEqual(['x', 'a']);
  });

  it('已经翻到了就不重复；没有要定位的照旧', () => {
    const page = [task('a', 'cancelled'), done];
    expect(withLocated(page, done)).toBe(page);
    expect(withLocated(page, null)).toBe(page);
  });

  it('没结束的不放进「已结束」', () => {
    const page = [task('a', 'cancelled')];
    expect(withLocated(page, task('y', 'claimed'))).toBe(page);
  });
});
