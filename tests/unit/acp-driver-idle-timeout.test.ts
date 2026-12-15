import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';

interface Emitted {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

interface Sent {
  readonly method: string;
  readonly id?: number;
}

/** 假成员：initialize / session/new 立刻回；session/prompt 挂着不回，模拟成员假死。 */
function harness(idleTimeoutMs: number) {
  vi.useFakeTimers();
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const emitted: Emitted[] = [];
  const sent: Sent[] = [];
  let stdout: PassThrough | null = null;

  const ctx = {
    on(event: string, listener: (payload: Record<string, unknown>) => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return { dispose: () => set.delete(listener) };
    },
    emit(event: string, payload: Record<string, unknown>) {
      emitted.push({ type: event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
  };
  const resources = {
    job: {
      spawn(): Promise<unknown> {
        const stdin = new PassThrough();
        const out = new PassThrough();
        stdout = out;
        stdin.setEncoding('utf8');
        let buffer = '';
        stdin.on('data', (chunk: string) => {
          buffer += chunk;
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (line.trim() === '') continue;
            const message = JSON.parse(line) as {
              id?: number;
              method?: string;
            };
            sent.push({
              method: String(message.method),
              ...(typeof message.id === 'number' ? { id: message.id } : {}),
            });
            if (typeof message.id !== 'number' || message.method === 'session/prompt') continue;
            let result: Record<string, unknown> = {};
            if (message.method === 'initialize') result = { protocolVersion: 2 };
            else if (message.method === 'session/new')
              result = { sessionId: 'acp-idle', configOptions: [] };
            out.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
          }
        });
        return Promise.resolve({
          pid: 1,
          jobId: 'job-idle',
          stdin,
          stdout: out,
          stderr: new PassThrough(),
          killParent: () => undefined,
          dispose: () => Promise.resolve(),
        });
      },
    },
  };
  const driver = createAcpDriver(
    ctx,
    resources as unknown as Parameters<typeof createAcpDriver>[1],
    { cwd: process.cwd(), idleTimeoutMs },
  );
  driver.apply();
  return {
    driver,
    sent,
    of: (type: string) => emitted.filter((event) => event.type === type),
    emit: (event: string, payload: Record<string, unknown>) => ctx.emit(event, payload),
    /** 成员请求批准：登记一张权限卡后什么都不输出。 */
    requestPermission: (toolCallId: string) => hRequestPermission(stdout!, toolCallId),
    writeFromMember: (frame: Record<string, unknown>) => {
      stdout?.write(JSON.stringify(frame) + '\n');
    },
    promptRequestId: () => sent.find((item) => item.method === 'session/prompt')?.id,
  };
}

function command(op: string): Record<string, unknown> {
  return {
    type: 'acp/command',
    pluginId: 'dispatch',
    targetPluginId: 'acp-driver',
    op,
    memberId: 'm',
    sessionId: 's-idle',
    ...(op === 'start' ? { cwd: process.cwd() } : {}),
    ...(op === 'prompt' ? { text: '你好' } : {}),
  };
}

let permissionSeq = 0;

/** 审批事件里的卡片字段：测试只读 approvalId，其余不关心。 */
function asCard(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/** 只把字符串当编号：对象走 String 会变成 [object Object]，测试会误判。 */
function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 假成员发一条 session/request_permission，请求编号用来核驱动有没有把批准结果写回。 */
function hRequestPermission(out: PassThrough, toolCallId: string) {
  const requestId = 900 + permissionSeq++;
  // 驱动把成员上送的 toolCallId 原样塞进审批卡编号（后面还跟着这次拉起的标记和序号），
  // 测试按这个开头认出卡确实挂上了。
  const cardPrefix = 'acp-s-idle-' + toolCallId + '-';
  out.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: requestId,
      method: 'session/request_permission',
      params: {
        toolCall: { toolCallId, kind: 'edit', title: '修改文件' },
        options: [{ optionId: 'allow-once', kind: 'allow_once', name: '批准一次' }],
      },
    }) + '\n',
  );
  return { requestId, cardPrefix };
}

/** 推进假时钟并冲掉异步链，让 driver 的 await / then 走完。 */
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await vi.advanceTimersByTimeAsync(0);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ACP 成员静默预警', () => {
  it('等 prompt 期间成员一直没输出：发 idle_alert 预警，不发 session/cancel、不结轮', async () => {
    const h = harness(1000);
    h.emit('acp/command', command('start'));
    await advance(0);
    h.emit('acp/command', command('prompt'));
    await advance(0);
    expect(h.sent.some((item) => item.method === 'session/prompt')).toBe(true);

    await advance(1000);

    // 发了 idle_alert 预警，载荷齐全
    const alerts = h
      .of('member/attention')
      .filter((event) => event.payload['reason'] === 'idle_alert');
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts[0]?.payload['kind']).toBe('idle_alert');
    expect(Number(alerts[0]?.payload['silentMs'])).toBe(1000);
    expect(String(alerts[0]?.payload['body'])).toContain('手动停止');

    // 没有发 session/cancel、没有按失败结轮
    expect(h.sent.some((item) => item.method === 'session/cancel')).toBe(false);
    expect(
      h
        .of('member/attention')
        .filter(
          (event) =>
            event.payload['reason'] === 'aborted' &&
            String(event.payload['title']).includes('30 分钟没有输出'),
        ),
    ).toHaveLength(0);

    // 再等一个周期：可重提一次，仍不发 cancel
    await advance(1000);
    expect(
      h.of('member/attention').filter((event) => event.payload['reason'] === 'idle_alert'),
    ).toHaveLength(2);
    expect(h.sent.some((item) => item.method === 'session/cancel')).toBe(false);

    // 用户显式取消：发 session/cancel，本轮按取消干净结束
    h.emit('acp/command', command('cancel'));
    await advance(0);
    expect(h.sent.some((item) => item.method === 'session/cancel')).toBe(true);

    // 成员收到取消后回应 prompt（stopReason: cancelled），本轮干净结束
    const promptId = h.promptRequestId();
    h.writeFromMember({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'cancelled' } });
    await advance(0);

    // 结束是用户发起的取消，不是「30 分钟没有输出」的失败
    expect(
      h
        .of('member/attention')
        .filter(
          (event) =>
            event.payload['reason'] === 'aborted' &&
            String(event.payload['title']).includes('30 分钟没有输出'),
        ),
    ).toHaveLength(0);
    await h.driver.dispose();
  });

  it('等 prompt 期间成员不断输出：每次都重新计时，不发预警、不发取消', async () => {
    const h = harness(1000);
    h.emit('acp/command', command('start'));
    await advance(0);
    h.emit('acp/command', command('prompt'));
    await advance(0);
    const promptId = h.promptRequestId();
    expect(promptId).toBeDefined();

    // 间隔 700ms 都小于 1000ms，累计已远超 1000ms：只有「每次输出都重置」才不会预警
    for (let i = 0; i < 3; i += 1) {
      await advance(700);
      h.writeFromMember({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '块' + i },
          },
        },
      });
      await advance(0);
    }
    await advance(700);

    expect(
      h.of('member/attention').filter((event) => event.payload['reason'] === 'idle_alert'),
    ).toHaveLength(0);
    expect(h.sent.some((item) => item.method === 'session/cancel')).toBe(false);

    // 成员最后正常回这一轮，确认走上正常完成路径。
    h.writeFromMember({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });
    await advance(0);
    expect(h.of('member/attention').some((event) => event.payload['reason'] === 'completed')).toBe(
      true,
    );
    await h.driver.dispose();
  });

  it('等人批准时停表：过了两倍时长不发预警、没发取消；批完再静默走过时长才预警', async () => {
    const h = harness(1000);
    h.emit('acp/command', command('start'));
    await advance(0);
    h.emit('acp/command', command('prompt'));
    await advance(0);
    expect(h.promptRequestId()).toBeDefined();

    const { requestId, cardPrefix } = h.requestPermission('wait-approval');
    await advance(0);
    const cards = h
      .of('approvals/command')
      .filter((event) => event.payload['op'] === 'enqueue')
      .map((event) => asText(asCard(event.payload['card'])['approvalId']));
    const cardId = cards.find((id) => id.startsWith(cardPrefix)) ?? '';
    expect(cardId).not.toBe('');
    // 人还没点批准时，驱动不能提前答成员：这是「确实挂在审批队列里」的可见结果。
    expect(h.sent.some((item) => item.id === requestId)).toBe(false);

    // 等批准期间没有任何输出，走过两倍时长：卡没结清，计时停着，不发预警
    await advance(2000);
    expect(
      h.of('member/attention').filter((event) => event.payload['reason'] === 'idle_alert'),
    ).toHaveLength(0);
    expect(h.sent.some((item) => item.method === 'session/cancel')).toBe(false);

    // 人批了：卡从待批队列结清，驱动把批准结果答复给成员，成员接着回话，这一轮从头重新计时。
    const repliesBefore = h.sent.filter((item) => item.id === requestId).length;
    h.emit('approvals/decision', {
      type: 'approvals/decision',
      pluginId: 'approvals',
      approvalId: cardId,
      memberId: 'm',
      sessionId: 's-idle',
      allowed: true,
    });
    await advance(0);
    const repliesAfter = h.sent.filter((item) => item.id === requestId).length;
    expect(repliesAfter).toBe(repliesBefore + 1);
    expect(
      h
        .of('approvals/command')
        .filter((event) => event.payload['op'] === 'withdraw')
        .map((event) => asText(event.payload['approvalId'])),
    ).not.toContain(cardId);

    // 批完又静默 1000ms：计时从批准那一刻重新数满，发一次 idle_alert 预警。
    await advance(1000);
    const alerts = h
      .of('member/attention')
      .filter((event) => event.payload['reason'] === 'idle_alert');
    expect(alerts.length).toBeGreaterThan(0);
    expect(h.sent.some((item) => item.method === 'session/cancel')).toBe(false);
    await h.driver.dispose();
  });
});
