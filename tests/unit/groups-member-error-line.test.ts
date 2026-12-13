/**
 * 成员这一轮出错（member/attention：aborted + 「成员出错了」或「成员已退出」）：
 * 收件箱和时间线用同一句中文说清原因和下一步，收件箱归「进展」不再当「新回复」；用户点停止（「成员已停下」）不留这行。
 * 话术是纯函数，这里逐类对一遍。
 */
import { describe, expect, it } from 'vitest';

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};
// 照 groups-rewind.test.ts 的惯例用 URL 动态导入插件里的 mjs。
const memberErrorTextUrl = new URL('../../plugins/groups/member-error-text.mjs', import.meta.url)
  .href;
const memberErrorTextModule = (await import(memberErrorTextUrl)) as unknown as {
  memberErrorText: (input: Record<string, unknown>) => {
    text: string;
    model: boolean;
    quota: boolean;
  };
};

type Payload = Record<string, unknown>;
type Item = Record<string, unknown>;

/** 假上下文：记下发出去的事件，服务取不到就抛（和 groups-running-clear.test.ts 一样）。 */
function harness() {
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const emitted: { type: string; payload: Payload }[] = [];
  const ctx = {
    'groups:store': undefined,
    reflect: {
      get(name: string) {
        throw new Error(`no service ${name}`);
      },
    },
    on(event: string, listener: (payload: Payload) => void): () => boolean {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: string, payload: Payload) {
      emitted.push({ type: event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  const state = () =>
    (emitted.filter((event) => event.type === 'groups/state').at(-1)?.payload['state'] ??
      {}) as Record<string, unknown>;
  const items = (sessionId: string) =>
    emitted
      .filter(
        (event) => event.type === 'groups/timeline' && event.payload['sessionId'] === sessionId,
      )
      .flatMap((event) => (event.payload['items'] as Item[] | undefined) ?? []);
  return { ctx, state, items };
}

/** 一个群、一个会话，先发一句让 feng 在回话。 */
async function started() {
  const h = harness();
  await groupsServer.default(h.ctx, {});
  h.ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '群', members: ['feng'] });
  h.ctx.emit('groups/command', { op: 'createSession', id: 'c', groupId: 'g', appTitle: '会话' });
  h.ctx.emit('groups/command', {
    op: 'send',
    sessionId: 'c',
    memberIds: ['feng'],
    text: '第一句',
  });
  return h;
}

function attention(
  ctx: { emit: (event: string, payload: Payload) => void },
  title: string,
  body: string,
  reason = 'aborted',
) {
  ctx.emit('member/attention', {
    conversationId: 'c',
    memberId: 'feng',
    sessionId: 'c~feng',
    round: 1,
    reason,
    title,
    body,
    taskComplete: false,
  });
}

function errorLines(items: Item[]) {
  return items.filter((item) => item['role'] === 'member_error');
}

describe('出错话术：原始报错换成日常话', () => {
  it('连不上、密钥不对指向设置里的模型服务', () => {
    const rows: { body: string; reason: string }[] = [
      { body: 'Error: connect ECONNREFUSED 127.0.0.1:1234', reason: '模型没连上' },
      { body: 'TypeError: fetch failed\n    at async request', reason: '模型没连上' },
      { body: '请求超时（timeout 30000ms）', reason: '模型没连上' },
      { body: 'getaddrinfo ENOTFOUND api.example.com', reason: '模型没连上' },
      { body: 'HTTP 401 Unauthorized', reason: '模型密钥不对或过期' },
      { body: '403 Forbidden', reason: '模型密钥不对或过期' },
    ];
    for (const row of rows) {
      const result = memberErrorTextModule.memberErrorText({
        memberLabel: '风',
        title: '成员出错了',
        body: row.body,
      });
      expect(result.model).toBe(true);
      expect(result.quota).toBe(false);
      expect(result.text.startsWith('风没回话：')).toBe(true);
      expect(result.text).toContain(row.reason);
      expect(result.text).toContain('看看设置里的模型服务，连上后再发一次');
    }
  });

  it('额度用完或被限流：等重置再发、去底栏「用量」看，不叫人去模型服务', () => {
    const bodies = [
      'HTTP 429 Too Many Requests',
      'rate limit exceeded',
      '余额不足',
      '额度用完了，请充值',
      'quota exceeded',
    ];
    for (const body of bodies) {
      const result = memberErrorTextModule.memberErrorText({
        memberLabel: '风',
        title: '成员出错了',
        body,
      });
      expect(result.model).toBe(false);
      expect(result.quota).toBe(true);
      expect(result.text).toBe(
        '风没回话：额度用完或被限流了，等重置后再发一次；几点重置在底栏「用量」里看，急的话把这句发给别的成员。',
      );
      expect(result.text).not.toContain('模型服务');
    }
  });

  it('成员程序退出：说清再发一次会重新拉起，不当成模型的问题', () => {
    const result = memberErrorTextModule.memberErrorText({
      memberLabel: '风',
      title: '成员已退出',
      body: '成员进程已退出，会话 c~feng 已失效，请重新发一次。Error: connect ECONNREFUSED',
    });
    expect(result).toEqual({
      text: '风没回话：成员程序退出了，再发一次会重新拉起。',
      model: false,
      quota: false,
    });
  });

  it('认不出的照原话第一行写，不替用户猜', () => {
    const result = memberErrorTextModule.memberErrorText({
      memberLabel: '风',
      title: '成员出错了',
      body: '不知道出了什么事\n    at async runTurn (driver.mjs:1:1)',
    });
    expect(result).toEqual({
      text: '风没回话：出错了：不知道出了什么事',
      model: false,
      quota: false,
    });
  });
});

describe('出错时时间线多一行，用户点停止不加', () => {
  it('连不上：时间线留一行带 settingTarget，收件箱用同一句中文归到进展', async () => {
    const { ctx, state, items } = await started();

    attention(ctx, '成员出错了', 'TypeError: fetch failed');

    const lines = errorLines(items('c'));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.['text']).toContain('模型没连上');
    expect(lines[0]?.['text']).toContain('看看设置里的模型服务，连上后再发一次');
    expect(lines[0]?.['detail']).toEqual({
      memberId: 'feng',
      settingTarget: 'models.services',
    });
    // 收件箱不再写英文原始报错，和时间线是同一句中文，归到「进展」不再落「新回复」。
    expect(state()['inbox']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          memberId: 'feng',
          reason: 'aborted',
          kind: 'stopped',
          message: lines[0]?.['text'],
        }),
      ]),
    );
  });

  it('成员程序退出：时间线留一行，不带 settingTarget', async () => {
    const { ctx, items } = await started();

    attention(ctx, '成员已退出', '成员进程已退出，会话 c~feng 已失效，请重新发一次。');

    const lines = errorLines(items('c'));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.['text']).toContain('成员程序退出了，再发一次会重新拉起');
    expect(lines[0]?.['detail']).toEqual({ memberId: 'feng' });
  });

  it('额度用完：时间线留一行不带 settingTarget，带 quota 标记', async () => {
    const { ctx, items } = await started();

    attention(ctx, '成员出错了', 'HTTP 429 Too Many Requests');

    const lines = errorLines(items('c'));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.['text']).toContain('额度用完或被限流了，等重置后再发一次');
    expect(String(lines[0]?.['text'])).not.toContain('模型服务');
    expect(lines[0]?.['detail']).toEqual({ memberId: 'feng', quota: true });
  });

  it('认不出的错也留一行：照原话第一行', async () => {
    const { ctx, items } = await started();

    attention(ctx, '成员出错了', '不知道出了什么事\n第二行不往界面搬');

    const lines = errorLines(items('c'));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.['text']).toContain('出错了：不知道出了什么事');
    expect(String(lines[0]?.['text'])).not.toContain('第二行');
  });

  it('用户点停止（成员已停下）不留这行', async () => {
    const { ctx, items } = await started();

    attention(ctx, '成员已停下', '这一轮已请求停止。');

    expect(errorLines(items('c'))).toHaveLength(0);
  });
});
