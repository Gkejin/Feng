/**
 * 侧边会话不推任务卡片：会话 kind 为 side（从原会话另开的那条讨论）时任务中心不给卡；
 * 原会话照旧给卡，界面推卡、派活拼提示都照原来那样拿到卡。
 */
import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const serverUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { default: applyServer } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

const NOW = 1_700_000_000_000;

/** 服务层单测只用得到这两个成员：card 多带一个会话参数，这里按它补上类型。 */
interface CardService {
  card(taskId: string, session?: unknown): string;
  publish(actor: unknown, input: unknown): { ok: boolean; error: string };
}

/** 只有内存的服务里发布一件写得完整的只读活，回这件能取卡的服务。 */
function centerWithTask(): CardService {
  const center = createCenterService({ now: () => NOW }) as unknown as CardService;
  const published = center.publish(
    { role: 'scheduler' },
    {
      id: 't1',
      title: '改甲',
      goal: '把甲改成乙',
      steps: ['改甲'],
      verify: '跑相关单测',
      taskType: '派活',
      readOnly: true,
    },
  );
  expect(published.ok).toBe(true);
  return center;
}

describe('任务卡片推送只看会话种类：侧边会话不推，原会话照旧', () => {
  it('侧边会话给空串：界面里不出现任务卡片', () => {
    const center = centerWithTask();
    expect(center.card('t1', { kind: 'side' })).toBe('');
    // 直接给会话种类也认。
    expect(center.card('t1', 'side')).toBe('');
    // 编号写错也还是空串：不会因为查不到就退回去推卡。
    expect(center.card('t9', { kind: 'side' })).toBe('');
  });

  it('原会话照旧推卡：不给会话、没标种类、别的种类都给卡', () => {
    const center = centerWithTask();
    const card = center.card('t1');
    expect(card).toContain('任务 t1');
    expect(card).toContain('改甲');
    expect(center.card('t1', { kind: '' })).toBe(card);
    expect(center.card('t1', { id: 's1' })).toBe(card);
    expect(center.card('t1', { kind: 'normal' })).toBe(card);
    // 原会话里查不到的件照旧是空串，和有卡时一样能分辨出来。
    expect(center.card('t9')).toBe('');
  });
});

/** 只认 task-board/state 这一条：命令回执里的 card 就是界面要推的那张卡。 */
interface EmittedState {
  state: { center: { lastResult: Record<string, unknown> } };
}

/** 起真实的 task-board/server：存档空、定时器不跑，命令事件就地派给监听者。 */
function serverEntry() {
  const states: EmittedState[] = [];
  let handler: (payload: unknown) => void = () => undefined;
  const ctx = {
    on(event: string, listener: (payload: unknown) => void) {
      if (event === 'task-board/command') handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === 'task-board/state') states.push(payload as unknown as EmittedState);
    },
    effect(fn: () => (() => void) | void) {
      fn();
    },
    fs: () => undefined,
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': {
      load: () => ({ meta: null, tasks: [], skipped: [] }),
      recentEvents: () => [],
      save: () => undefined,
    },
  };
  const resources = {
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
    },
  };
  void applyServer(ctx, resources);
  return {
    send: (payload: unknown) => handler(payload),
    lastResult: () => states.at(-1)!.state.center.lastResult,
  };
}

/** 从服务端入口发布一件，返回这次命令的回执。 */
function publishViaServer(id: string, session?: unknown): Record<string, unknown> {
  const h = serverEntry();
  h.send({
    op: 'center',
    action: 'publish',
    requestId: `r-${id}`,
    actor: { role: 'scheduler' },
    input: {
      id,
      title: '改甲',
      goal: '把甲改成乙',
      steps: ['改甲'],
      verify: '跑相关单测',
      taskType: '派活',
      readOnly: true,
    },
    ...(session === undefined ? {} : { session }),
  });
  return h.lastResult();
}

describe('服务端入口：触发会话是侧边会话时不推卡', () => {
  it('从侧边会话发布，回执里没有卡；原会话照旧有卡', () => {
    const side = publishViaServer('t1', { kind: 'side' });
    expect(side['ok']).toBe(true);
    expect(side['task']).toMatchObject({ id: 't1' });
    expect(side['card']).toBe('');

    const normal = publishViaServer('t2', { kind: 'normal' });
    expect(normal['ok']).toBe(true);
    expect(normal['card']).toContain('任务 t2');

    // 命令没带会话时和原来一样给卡。
    const noSession = publishViaServer('t3');
    expect(noSession['card']).toContain('任务 t3');
  });
});
