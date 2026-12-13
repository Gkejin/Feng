import { describe, expect, it } from 'vitest';

const guardUrl = new URL('../../plugins/guard/server/index.mjs', import.meta.url).href;
const { default: applyGuard } = (await import(guardUrl)) as unknown as {
  default: (ctx: unknown) => Promise<void>;
};

type Handler = (payload: unknown) => void;

function fakeCtx(settings?: unknown) {
  const handlers = new Map<string, Handler[]>();
  const hits: unknown[] = [];
  const approvals: Record<string, unknown>[] = [];
  return {
    hits,
    approvals,
    handlers,
    on(event: string, handler: Handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => undefined;
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === 'guard/hit' && payload['hit']) hits.push(payload['hit']);
      if (event === 'approvals/command' && payload['op'] === 'enqueue') {
        approvals.push(payload['card'] as Record<string, unknown>);
      }
    },
    effect(fn: () => () => void) {
      fn();
    },
    'settings:service': settings,
  };
}

function memberUpdate() {
  return {
    kind: 'tool_call',
    memberId: 'fake-member',
    sessionId: 'fake-session',
    text: JSON.stringify({
      command: 'git push origin main',
      paths: [],
      taskId: 'guard-security-mode',
      workCopy: 'D:\\work\\copy',
      allowedPaths: ['D:\\work\\copy'],
    }),
  };
}

function fireDanger(ctx: { handlers: Map<string, Handler[]> }) {
  const list = ctx.handlers.get('member/update');
  const handler = list?.[0];
  if (!handler) throw new Error('闸门没注册 member/update');
  handler(memberUpdate());
}

async function start(ctx: ReturnType<typeof fakeCtx>) {
  await applyGuard(ctx);
  return ctx;
}

function withSettings(values: Record<string, unknown>) {
  return { get: (key: string) => values[key] };
}

describe('guard 读 security.mode 即时拦截危险动作', () => {
  it('设置关时危险动作放行，不发命中也不进审批', async () => {
    const ctx = await start(fakeCtx(withSettings({ 'security.mode': 'off' })));
    fireDanger(ctx);
    expect(ctx.hits).toEqual([]);
    expect(ctx.approvals).toEqual([]);
  });

  it('设置开时危险动作照旧拦下并进审批', async () => {
    const ctx = await start(fakeCtx(withSettings({ 'security.mode': 'on' })));
    fireDanger(ctx);
    expect(ctx.hits).toHaveLength(1);
    expect(ctx.approvals).toHaveLength(1);
    expect(ctx.approvals[0]).toMatchObject({ source: 'guard', category: 'push' });
  });

  it('同一个插件实例里中途改设置，不用重启就切换拦截', async () => {
    const values: Record<string, unknown> = { 'security.mode': 'on' };
    const ctx = await start(fakeCtx(withSettings(values)));
    fireDanger(ctx);
    expect(ctx.hits).toHaveLength(1);

    values['security.mode'] = 'off';
    fireDanger(ctx);
    expect(ctx.hits).toHaveLength(1);
    expect(ctx.approvals).toHaveLength(1);

    values['security.mode'] = 'on';
    fireDanger(ctx);
    expect(ctx.hits).toHaveLength(2);
    expect(ctx.approvals).toHaveLength(2);
  });

  it('读不到设置时按开着算，宁可多拦', async () => {
    for (const settings of [undefined, null, {}, withSettings({})]) {
      const ctx = await start(fakeCtx(settings));
      fireDanger(ctx);
      expect(ctx.hits).toHaveLength(1);
      expect(ctx.approvals).toHaveLength(1);
    }
  });

  it('guard/command 关掉闸门后即使设置开也放行', async () => {
    const ctx = await start(fakeCtx(withSettings({ 'security.mode': 'on' })));
    const commandList = ctx.handlers.get('guard/command');
    const command = commandList?.[0];
    if (!command) throw new Error('闸门没注册 guard/command');
    command({ op: 'setEnabled', enabled: false });
    fireDanger(ctx);
    expect(ctx.hits).toEqual([]);
    expect(ctx.approvals).toEqual([]);
  });
});
