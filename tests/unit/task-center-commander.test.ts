import { describe, expect, it } from 'vitest';
import {
  COMMANDER_IDLE_MS,
  commanderBeat,
  commanderRelease,
  commanderTake,
  createCenter,
} from '../../plugins/task-board/center.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

const boss = { role: 'scheduler', memberId: 'main-brain' } as const;
const T0 = 1_760_000_000_000;

interface CommanderState {
  who: string;
  since: number;
  lastBeatAt: number;
}
interface MetaShape {
  seq?: number;
  commander?: CommanderState | null;
}

/** 内存存档：只照 task-center:store 的 meta 形状存，读时交新副本，用来验「重启后记录还在」。 */
function memoryStore() {
  let meta: MetaShape | null = null;
  const tasks: unknown[] = [];
  return {
    load: () => ({
      meta: meta === null ? null : { ...meta },
      tasks: [...tasks],
      skipped: [] as string[],
    }),
    recentEvents: () => [] as unknown[],
    save: (_changed: unknown[], nextMeta: MetaShape) => {
      meta = { ...nextMeta };
      return undefined;
    },
    storedMeta: () => (meta === null ? null : { ...meta }),
  };
}

type Mcp = ReturnType<typeof createMcpServer>;

/**
 * 把 MCP 的 sendCommand 接到真的任务中心服务上，查看类动作照真服务端写：
 * task_list 走的是只记主脑露面、不落盘刷在岗动静的那条分支。
 */
function centerBridge(service: ReturnType<typeof createCenterService>) {
  return (command: Record<string, unknown>) => {
    const payload = (command['payload'] ?? {}) as Record<string, unknown>;
    const requestId = typeof payload['requestId'] === 'string' ? payload['requestId'] : '';
    const action = typeof payload['action'] === 'string' ? payload['action'] : '';
    const actor = (payload['actor'] ?? {}) as never;
    const input = payload['input'];
    let result: Record<string, unknown>;
    if (action === 'state') {
      service.touchScheduler(actor);
      result = { ok: true, error: '', events: [], changed: [] };
    } else {
      result = service.act(action, actor, input) as unknown as Record<string, unknown>;
    }
    return Promise.resolve({
      states: {
        'task-board/state': {
          state: {
            center: {
              tasks: [],
              paused: false,
              commander: service.view().commander,
              lastResult: { requestId, ...result },
            },
          },
        },
      },
    });
  };
}

/** 起一条 MCP 连接：owner 是这台 MCP 的本机身份。 */
async function connectMcp(
  sendCommand: (command: Record<string, unknown>) => Promise<unknown>,
  owner: string,
): Promise<Mcp> {
  const server = createMcpServer({ sendCommand, owner });
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

/** 调一次工具，取回它回的那份值。 */
async function callTool(server: Mcp, name: string, args: Record<string, unknown> = {}) {
  const reply = (await server.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result: { content: { text: string }[] } };
  return JSON.parse(reply.result.content[0]!.text) as Record<string, unknown>;
}

describe('任务中心：指挥岗在岗登记与接班', () => {
  it('空岗 take 成功，记下谁、从何时起、最后一次动静', () => {
    const center = createCenter();
    expect(center.commander).toBeNull();
    const result = commanderTake(center, boss, { who: '甲' }, T0);
    expect(result.ok).toBe(true);
    expect(result.error).toBe('');
    expect(center.commander).toEqual({ who: '甲', since: T0, lastBeatAt: T0 });
    expect(result.commander).toEqual({ who: '甲', since: T0, lastBeatAt: T0 });
  });

  it('在岗未超时别人 take 被拒，force 才接得住', () => {
    const center = createCenter();
    commanderTake(center, boss, { who: '甲' }, T0);
    const denied = commanderTake(center, boss, { who: '乙' }, T0 + 1_000);
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('甲');
    expect(center.commander?.who).toBe('甲');
    const forced = commanderTake(center, boss, { who: '乙', force: true }, T0 + 1_000);
    expect(forced.ok).toBe(true);
    expect(center.commander?.who).toBe('乙');
    expect(center.commander?.since).toBe(T0 + 1_000);
  });

  it('超过 5 分钟没动静别人 take 成功，在岗者 beat 会重新计时', () => {
    const center = createCenter();
    commanderTake(center, boss, { who: '甲' }, T0);
    // 别人在岗时刷不动动静。
    expect(commanderBeat(center, boss, { who: '乙' }, T0 + 1_000).beat).toBe(false);
    expect(center.commander?.lastBeatAt).toBe(T0);
    // 在岗者本人刷新后，别人在 5 分钟内仍接不了。
    expect(commanderBeat(center, boss, { who: '甲' }, T0 + 1_000).beat).toBe(true);
    expect(center.commander?.lastBeatAt).toBe(T0 + 1_000);
    expect(commanderTake(center, boss, { who: '乙' }, T0 + 1_000 + COMMANDER_IDLE_MS - 1).ok).toBe(
      false,
    );
    // 满 5 分钟没动静就能接。
    expect(commanderTake(center, boss, { who: '乙' }, T0 + 1_000 + COMMANDER_IDLE_MS).ok).toBe(
      true,
    );
    expect(center.commander?.who).toBe('乙');
  });

  it('release 交出岗后空岗，别人立刻能 take；who 不对放不了', () => {
    const center = createCenter();
    commanderTake(center, boss, { who: '甲' }, T0);
    expect(commanderRelease(center, boss, { who: '乙' }, T0 + 100).ok).toBe(false);
    expect(center.commander?.who).toBe('甲');
    const released = commanderRelease(center, boss, { who: '甲' }, T0 + 200);
    expect(released.ok).toBe(true);
    expect(released.note).toContain('甲');
    expect(center.commander).toBeNull();
    expect(commanderTake(center, boss, { who: '乙' }, T0 + 300).ok).toBe(true);
  });

  it('在岗记录随 meta 落盘：刷新动静后重启记录还在，超时按新动静算', () => {
    const store = memoryStore();
    let clock = T0;
    const first = createCenterService({ store, now: () => clock });
    expect(first.act('commanderTake', boss, { who: '甲' }).ok).toBe(true);
    expect(store.storedMeta()?.commander).toEqual({ who: '甲', since: T0, lastBeatAt: T0 });

    clock = T0 + 1_000;
    // 刷新动静只改在岗记录这份 meta，没有任务改动也要落盘。
    expect(first.act('commanderBeat', boss, { who: '甲' }).ok).toBe(true);
    expect(store.storedMeta()?.commander?.lastBeatAt).toBe(T0 + 1_000);

    // 新建服务（相当于重启）从同一存档读回记录，视图里带 idle 且按新动静判超时。
    const second = createCenterService({ store, now: () => T0 + 1_000 });
    const view = second.view() as { commander: (CommanderState & { idle: boolean }) | null };
    expect(view.commander).toMatchObject({
      who: '甲',
      since: T0,
      lastBeatAt: T0 + 1_000,
      idle: false,
    });
    const late = createCenterService({ store, now: () => T0 + 1_000 + COMMANDER_IDLE_MS }) as {
      view(): { commander: (CommanderState & { idle: boolean }) | null };
    };
    expect(late.view().commander?.idle).toBe(true);
  });

  it('MCP 提供接岗/交岗两工具，调度回执带在岗信息、顺带刷新动静', async () => {
    const sent: Record<string, unknown>[] = [];
    const sendCommand = (command: Record<string, unknown>) => {
      sent.push(command);
      const payload = (command['payload'] ?? {}) as Record<string, unknown>;
      return Promise.resolve({
        plugins: [],
        states: {
          'task-board/state': {
            state: {
              center: {
                tasks: [],
                commander: { who: '甲', since: T0, lastBeatAt: T0 },
                lastResult: { requestId: payload['requestId'], ok: true, error: '' },
              },
            },
          },
        },
      });
    };
    const server = createMcpServer({ sendCommand, owner: '测试指挥' });
    await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const list = (await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as {
      result: { tools: { name: string }[] };
    };
    expect(list.result.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['commander_take', 'commander_release']),
    );

    const call = (name: string, args: Record<string, unknown> = {}) =>
      server.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name, arguments: args },
      }) as Promise<{ result: { content: { text: string }[] } }>;
    const valueOf = (reply: { result: { content: { text: string }[] } }) =>
      JSON.parse(reply.result.content[0]!.text) as Record<string, unknown>;

    // task_list 返回带在岗信息。
    const listed = valueOf(await call('task_list'));
    expect(listed['commander']).toMatchObject({ who: '甲' });
    expect(String(listed['commanderNote'])).toContain('甲');

    // 调度工具入口顺带 beat：身份随 input 带进任务中心。
    await call('task_publish', { title: '一件' });
    const publishPayload = sent.at(-1)!['payload'] as Record<string, unknown>;
    expect(publishPayload).toMatchObject({ action: 'publish' });
    expect(publishPayload['input']).toMatchObject({
      __commanderBeatWho: '测试指挥',
      title: '一件',
    });

    // 接岗本身不发 beat，发的是 commanderTake 动作。
    sent.length = 0;
    await call('commander_take', { who: '乙' });
    const takePayload = sent[0]!['payload'] as Record<string, unknown>;
    expect(takePayload).toMatchObject({ action: 'commanderTake' });
    expect(takePayload['input']).not.toHaveProperty('__commanderBeatWho');
  });

  it('经 MCP 不填 who 接岗按本机身份记：4 分钟后调 task_list 刷上动静，再过 2 分钟别的身份顶不掉', async () => {
    let clock = T0;
    const service = createCenterService({ store: memoryStore(), now: () => clock });
    const main = await connectMcp(centerBridge(service), 'Claude 主会话');

    // 不填 who：在岗记录按本机身份记，不是模型随手写的名字。
    const taken = await callTool(main, 'commander_take');
    expect(taken['ok']).toBe(true);
    expect(service.view().commander).toMatchObject({
      who: 'Claude 主会话',
      since: T0,
      lastBeatAt: T0,
    });

    // 4 分钟后照常列板：只读的调度工具也把动静刷上。
    clock = T0 + 4 * 60_000;
    const listed = await callTool(main, 'task_list');
    expect(listed['commanderNote']).toContain('Claude 主会话');
    expect(service.view().commander?.lastBeatAt).toBe(T0 + 4 * 60_000);

    // 再过 2 分钟：离接岗 6 分钟，离最后一次动静才 2 分钟，别的身份接不住。
    clock = T0 + 6 * 60_000;
    const other = await connectMcp(centerBridge(service), 'feng（风主助手）');
    const denied = await callTool(other, 'commander_take');
    expect(denied['ok']).toBe(false);
    expect(String(denied['error'])).toContain('Claude 主会话');
    expect(service.view().commander?.who).toBe('Claude 主会话');
  });

  it('接岗填了别的名字照样按本机身份记并在回执说明；交岗不填 who 也按本机身份放', async () => {
    let clock = T0;
    const service = createCenterService({ store: memoryStore(), now: () => clock });
    const main = await connectMcp(centerBridge(service), 'Claude Code');

    const taken = await callTool(main, 'commander_take', { who: 'Claude 主会话' });
    expect(taken['ok']).toBe(true);
    expect(String(taken['note'])).toContain('按本机身份 Claude Code 登记');
    expect(service.view().commander?.who).toBe('Claude Code');

    // 之后干活刷的是本机身份，刷得上。
    clock = T0 + 60_000;
    await callTool(main, 'task_list');
    expect(service.view().commander?.lastBeatAt).toBe(T0 + 60_000);

    // 交岗不填 who：按本机身份放掉。
    const released = await callTool(main, 'commander_release');
    expect(released['ok']).toBe(true);
    expect(service.view().commander).toBeNull();
  });
});
