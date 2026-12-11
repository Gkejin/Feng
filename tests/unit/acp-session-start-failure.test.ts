import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import applyAcpServer from '../../plugins/acp-driver/server/index.mjs';
import { createAcpDriver } from '../../plugins/acp-driver/driver.mjs';

type Reply = (id: number, result: Record<string, unknown>) => void;
type Notify = (method: string, params: Record<string, unknown>) => void;
type ReplyHook = (id: number, reply: Reply, notify?: Notify) => void;

interface SpawnedJob {
  readonly stdin: PassThrough;
  readonly stdout: PassThrough;
  readonly stderr: PassThrough;
  readonly killParent: ReturnType<typeof vi.fn>;
  readonly dispose: ReturnType<typeof vi.fn>;
}

interface HarnessOptions {
  readonly hang?: readonly string[];
  readonly hangSessionNew?: { value: boolean };
}

function harness(options: HarnessOptions = {}) {
  const jobs: SpawnedJob[] = [];
  const emitted: { readonly event: string; readonly payload: Record<string, unknown> }[] = [];
  type Listener = (payload: Record<string, unknown>) => void;
  const listeners = new Map<string, Set<Listener>>();
  const replies = new Map<string, ReplyHook[]>();
  const ctx = {
    on(event: string, listener: (payload: unknown) => void) {
      const set = listeners.get(event) ?? new Set<Listener>();
      const wrapped = (payload: Record<string, unknown>) => listener(payload);
      set.add(wrapped);
      listeners.set(event, set);
      return { dispose: () => set.delete(wrapped) };
    },
    emit(event: string, payload: Record<string, unknown>) {
      emitted.push({ event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
  };
  const resources = {
    job: {
      spawn: () => {
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        stdin.setEncoding('utf8');
        const job: SpawnedJob = {
          stdin,
          stdout,
          stderr,
          killParent: vi.fn(),
          dispose: vi.fn(() => Promise.resolve()),
        };
        jobs.push(job);
        let buffer = '';
        stdin.on('data', (chunk: string) => {
          buffer += chunk;
          const pieces = buffer.split('\n');
          buffer = pieces.pop() ?? '';
          for (const line of pieces) {
            if (line.trim() === '') continue;
            const msg = JSON.parse(line) as { id?: number; method?: string };
            if (typeof msg.id !== 'number' || typeof msg.method !== 'string') continue;
            if ((options.hang ?? []).includes(msg.method)) continue;
            if (options.hangSessionNew?.value === true && msg.method === 'session/new') continue;
            const reply: Reply = (id, result) => {
              stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
            };
            const hooks = replies.get(msg.method) ?? [];
            const notify: Notify = (method, params) => {
              stdout.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
            };
            for (const hook of hooks) hook(msg.id, reply, notify);
            if (msg.method === 'initialize') reply(msg.id, { protocolVersion: 2 });
            else if (msg.method === 'session/new')
              reply(msg.id, { sessionId: 'acp-' + jobs.length, configOptions: [] });
          }
        });
        return Promise.resolve(job);
      },
    },
  };
  const driver = createAcpDriver(ctx, resources as never, { cwd: process.cwd() });
  driver.apply();
  return {
    driver,
    jobs,
    emitted,
    replies,
    /** 成员主动推来的 JSON-RPC 通知走 stdout，和真成员的 session/update 同一条路。 */
    fromMember(message: Record<string, unknown>) {
      jobs[0]?.stdout.write(JSON.stringify(message) + '\n');
    },
    of: (event: string) => emitted.filter((item) => item.event === event),
  };
}

const START = { op: 'start', memberId: 'a', sessionId: 'm9-t2199', createNewSession: true };
const TURN = { op: 'prompt', memberId: 'a', sessionId: 'm9-t2199', text: '任务卡' };
const TIMEOUT_MS = 2000;
const TIMEOUT_KEY = 'ACP_SESSION_NEW_TIMEOUT_MS';
const LOG_KEY = 'ACP_SESSION_NEW_LOG_TIMING';
const savedTimeout = process.env[TIMEOUT_KEY];
const savedLog = process.env[LOG_KEY];
afterEach(() => {
  if (savedTimeout === undefined) delete process.env[TIMEOUT_KEY];
  else process.env[TIMEOUT_KEY] = savedTimeout;
  if (savedLog === undefined) delete process.env[LOG_KEY];
  else process.env[LOG_KEY] = savedLog;
});

describe('会话起不来与空回应不得交回完成', () => {
  it('session/new 超时后再派同一件会重新起会话，不误报完成', async () => {
    process.env[TIMEOUT_KEY] = String(TIMEOUT_MS);
    // 第一次会话号起不来；第二次起得来。
    const hangSessionNew = { value: true };
    const h = harness({ hangSessionNew });
    const newHooks: ReplyHook[] = [
      (id, reply) => reply(id, { sessionId: 'acp-2', configOptions: [] }),
    ];
    h.replies.set('session/new', newHooks);
    const promptHooks: ReplyHook[] = [(id, reply) => reply(id, { stopReason: 'end_turn' })];
    h.replies.set('session/prompt', promptHooks);
    await expect(h.driver.handle(START)).rejects.toThrow('ACP 调用超时：session/new');
    expect(h.jobs).toHaveLength(1);
    hangSessionNew.value = false;
    // 再派同一件：必须重新起会话（第二个进程），并且这一轮真收到回应才算完成。
    await h.driver.handle(START);
    expect(h.jobs).toHaveLength(2);
    await h.driver.handle(TURN);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(
      h.of('member/attention').filter((e) => e.payload['reason'] === 'completed'),
    ).toHaveLength(1);
    expect(h.of('member/attention').some((e) => e.payload['title'] === '成员已完成')).toBe(true);
    await h.driver.dispose();
  }, 15000);

  it('一轮里成员一个字没回、也没有 stopReason 时不报完成', async () => {
    // 成员对 session/prompt 回了个空对象：一个字没回，也没有 stopReason。
    const h = harness();
    const emptyHooks: ReplyHook[] = [(id, reply) => reply(id, {})];
    h.replies.set('session/prompt', emptyHooks);
    await h.driver.handle(START);
    await h.driver.handle(TURN);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(
      h.of('member/attention').filter((e) => e.payload['reason'] === 'completed'),
    ).toHaveLength(0);
    expect(h.of('member/attention').some((e) => e.payload['title'] === '成员没回话')).toBe(true);
    await h.driver.dispose();
  });

  it('session/new 用独立时限：读环境变量，别的请求照旧', async () => {
    process.env[TIMEOUT_KEY] = String(TIMEOUT_MS);
    process.env['ACP_SESSION_NEW_LOG_TIMING'] = '1';
    const h = harness({ hang: ['session/new'] });
    const started = Date.now();
    await expect(h.driver.handle(START)).rejects.toThrow('ACP 调用超时：session/new');
    const spent = Date.now() - started;
    expect(spent).toBeGreaterThanOrEqual(TIMEOUT_MS - 100);
    expect(spent).toBeLessThan(9000);
    expect(
      h.of('plugin/log').some((e) => String(e.payload['message']).includes('起会话用时')),
    ).toBe(true);
    await h.driver.dispose();
  }, 15000);

  it('经插件命令入口标记起会话失败后，重派同一会话号必须新起进程', async () => {
    const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
    const emitted: { event: string; payload: Record<string, unknown> }[] = [];
    const ctx = {
      on(event: string, listener: (payload: unknown) => void) {
        const set = listeners.get(event) ?? new Set<(payload: Record<string, unknown>) => void>();
        const wrapped = (payload: Record<string, unknown>) => listener(payload);
        set.add(wrapped);
        listeners.set(event, set);
        return { dispose: () => set.delete(wrapped) };
      },
      emit(event: string, payload: Record<string, unknown>) {
        emitted.push({ event, payload });
        for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
      },
    };
    const jobs: SpawnedJob[] = [];
    const resources = {
      job: {
        spawn: () => {
          const stdin = new PassThrough();
          const stdout = new PassThrough();
          const stderr = new PassThrough();
          stdin.setEncoding('utf8');
          const job: SpawnedJob = {
            stdin,
            stdout,
            stderr,
            killParent: vi.fn(),
            dispose: vi.fn(() => Promise.resolve()),
          };
          jobs.push(job);
          let buffer = '';
          stdin.on('data', (chunk: string) => {
            buffer += chunk;
            const pieces = buffer.split('\n');
            buffer = pieces.pop() ?? '';
            for (const line of pieces) {
              if (line.trim() === '') continue;
              const msg = JSON.parse(line) as { id?: number; method?: string };
              if (typeof msg.id !== 'number' || typeof msg.method !== 'string') continue;
              const result =
                msg.method === 'session/new'
                  ? { sessionId: 'acp-' + jobs.length, configOptions: [] }
                  : msg.method === 'initialize'
                    ? { protocolVersion: 2 }
                    : {};
              stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
            }
          });
          return Promise.resolve(job);
        },
      },
    };
    const dispose = await applyAcpServer(ctx, resources as never);
    const command = (op: string, extra: Record<string, unknown> = {}) => ({
      type: 'acp/command',
      pluginId: 'dispatch',
      targetPluginId: 'acp-driver',
      memberId: 'a',
      sessionId: 'm9-server',
      op,
      ...extra,
    });
    const send = async (payload: Record<string, unknown>) => {
      for (const listener of [...(listeners.get('acp/command') ?? [])]) listener(payload);
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    await send(command('start'));
    expect(jobs).toHaveLength(1);
    // 派活起会话失败发来的标记：经真实插件入口进 driver，不是直接调 driver.handle。
    await send(command('mark-failed-start', { reason: 'cannot_start' }));
    expect(jobs[0]!.killParent).toHaveBeenCalled();
    await send(command('start'));
    // 旧条目还占着 sessions 也得重新起进程，并且旧进程已结束。
    expect(jobs).toHaveLength(2);
    await dispose();
  });

  it('只调工具、没写一句话又没有 stopReason 的一轮仍算完成', async () => {
    const h = harness();
    // 成员先推工具调用更新，再回一个没有 stopReason 的空结果：真的走过 RPC 通知那一层。
    h.replies.set('session/prompt', [
      (id, reply, notify) => {
        notify?.('session/update', {
          update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: '读文件', kind: 'read' },
        });
        reply(id, {});
      },
    ]);
    await h.driver.handle(START);
    await h.driver.handle(TURN);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.of('member/attention').some((e) => e.payload['title'] === '成员没回话')).toBe(false);
    expect(h.of('member/attention').some((e) => e.payload['title'] === '成员已完成')).toBe(true);
    await h.driver.dispose();
  });
});
