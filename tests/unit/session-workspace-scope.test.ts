import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isInsideWorkspaces,
  judgeScope,
  MAX_SESSION_WORKSPACES,
  normalizeWorkspaces,
} from '@feng/contracts';
import { createGroupsStore, openStore, type Store } from '../../packages/store/src/index';

/**
 * G2 会话工作区：判定规则、群服务把档位和工作区交给驱动、换工作区重开成员、落盘重开不丢。
 */
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];
const opened: Store[] = [];
afterEach(() => {
  for (const store of opened.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'session-scope-'));
  dirs.push(dir);
  return join(dir, 'settings.db');
}

type Payload = Record<string, unknown>;
type Listener = (payload: Payload) => unknown;

async function startGroups(options: { path?: string; values?: Payload } = {}) {
  const listeners = new Map<string, Set<Listener>>();
  const sent: { event: string; payload: Payload }[] = [];
  const services: Record<string, unknown> = {
    'settings:service': { all: () => ({ values: options.values ?? {} }) },
  };
  if (options.path !== undefined) {
    const store = openStore(options.path, migrationsDir);
    opened.push(store);
    services['groups:store'] = createGroupsStore(store);
  }
  const ctx = {
    ...services,
    reflect: {
      get(name: string) {
        if (name in services) return services[name];
        throw new Error(`no service ${name}`);
      },
    },
    on(event: string, listener: Listener) {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(event, set);
      return () => void set.delete(listener);
    },
    emit(event: string, payload: Payload) {
      sent.push({ event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) void listener(payload);
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  const plugin = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
    default: (context: unknown, resources: Record<string, unknown>) => Promise<unknown>;
  };
  await plugin.default(ctx, {});
  ctx.emit('member-registry/state', { members: [{ id: 'claude', label: 'Claude Code' }] });
  return {
    command(payload: Payload): void {
      ctx.emit('groups/command', payload);
    },
    emit(event: string, payload: Payload): void {
      ctx.emit(event, payload);
    },
    acp(op: string): Payload[] {
      return sent
        .filter((entry) => entry.event === 'acp/command' && entry.payload['op'] === op)
        .map((entry) => entry.payload);
    },
    session(id: string): Payload | undefined {
      const state = sent.filter((entry) => entry.event === 'groups/state').at(-1)?.payload[
        'state'
      ] as { sessions: Payload[] } | undefined;
      return state?.sessions.find((item) => item['id'] === id);
    },
  };
}

type Harness = Awaited<ReturnType<typeof startGroups>>;

function seed(h: Harness): void {
  h.command({ op: 'createGroup', id: 'g', name: '群', members: ['claude'] });
  h.command({ op: 'createSession', id: 'c', groupId: 'g', appTitle: '会话' });
}

function reply(h: Harness, round: number): void {
  const prompt = h.acp('prompt').at(-1) ?? {};
  h.emit('member/update', {
    memberId: 'claude',
    sessionId: prompt['sessionId'],
    conversationId: 'c',
    round,
    text: '好的',
  });
  h.emit('member/attention', {
    memberId: 'claude',
    sessionId: prompt['sessionId'],
    conversationId: 'c',
    round,
    reason: 'completed',
    title: '成员已完成',
    body: '',
    taskComplete: true,
  });
}

describe('工作区判定', () => {
  it('Windows 路径不分大小写、分隔符混用也认；.. 跳出去的不算在里面', () => {
    expect(isInsideWorkspaces('c:/Proj/src/a.ts', ['C:\\proj'])).toBe(true);
    expect(isInsideWorkspaces('C:\\proj\\..\\other\\a.ts', ['C:\\proj'])).toBe(false);
    expect(isInsideWorkspaces('C:\\project2\\a.ts', ['C:\\proj'])).toBe(false);
    expect(isInsideWorkspaces('src/a.ts', ['C:\\proj'], 'C:\\proj')).toBe(true);
  });

  it('工作区清单只收绝对路径，去重，最多 8 个', () => {
    const many = Array.from({ length: 12 }, (_, index) => `C:\\w${index}`);
    expect(normalizeWorkspaces(['C:\\a', 'c:/A/', 'relative', '', 3])).toEqual(['C:\\a']);
    expect(normalizeWorkspaces(many)).toHaveLength(MAX_SESSION_WORKSPACES);
  });

  it('不管哪一档，碰 .git/.ssh/.env 和删文件都要问', () => {
    for (const tier of ['read-only', 'workspace-write', 'full'] as const) {
      expect(
        judgeScope({ tier, workspaces: ['C:\\p'], kind: 'edit', paths: ['C:\\p\\.git\\config'] }),
      ).toEqual({ decision: 'ask', reason: 'always-ask' });
      expect(
        judgeScope({ tier, workspaces: ['C:\\p'], kind: 'delete', paths: ['C:\\p\\a.txt'] }).reason,
      ).toBe('delete');
    }
  });

  it('工作区内修改：工作区里读写放行，跑命令和工作区外要问；没绑工作区每件都问', () => {
    const ws = { tier: 'workspace-write' as const, workspaces: ['C:\\p'] };
    expect(judgeScope({ ...ws, kind: 'edit', paths: ['C:\\p\\a.ts'] }).decision).toBe('allow');
    expect(judgeScope({ ...ws, kind: 'read', paths: ['D:\\x.txt'] })).toEqual({
      decision: 'ask',
      reason: 'outside-workspace',
      outside: ['D:\\x.txt'],
    });
    expect(judgeScope({ ...ws, kind: 'execute', paths: [] }).reason).toBe('command');
    expect(judgeScope({ ...ws, kind: 'edit', paths: [] }).decision).toBe('ask');
    expect(
      judgeScope({ tier: 'workspace-write', workspaces: [], kind: 'read', paths: ['C:\\a'] })
        .reason,
    ).toBe('no-workspace');
  });

  it('完全权限：绑了工作区，工作区外仍要问', () => {
    expect(
      judgeScope({ tier: 'full', workspaces: ['C:\\p'], kind: 'execute', paths: [] }).decision,
    ).toBe('allow');
    expect(
      judgeScope({ tier: 'full', workspaces: ['C:\\p'], kind: 'edit', paths: ['D:\\a'] }).reason,
    ).toBe('outside-workspace');
  });
});

describe('群服务把档位和工作区交给驱动', () => {
  it('没定档跟设置里的默认档；定了档和工作区，下一句就带上，工作目录是第一个工作区', async () => {
    const h = await startGroups({ values: { 'security.defaultPermissionTier': 'read-only' } });
    seed(h);
    h.command({ op: 'send', sessionId: 'c', text: '第一句' });
    expect(h.acp('prompt').at(-1)).toMatchObject({ permissionTier: 'read-only', workspaces: [] });
    expect(h.acp('prompt').at(-1)).not.toHaveProperty('cwd');

    h.command({ op: 'setSessionPermission', sessionId: 'c', permissionTier: 'full' });
    h.command({ op: 'setSessionWorkspaces', sessionId: 'c', workspaces: ['/proj', '/docs'] });
    expect(h.session('c')).toMatchObject({
      permissionTier: 'full',
      workspaces: ['/proj', '/docs'],
    });
    reply(h, 1);
    h.command({ op: 'send', sessionId: 'c', text: '第二句' });
    expect(h.acp('prompt').at(-1)).toMatchObject({
      permissionTier: 'full',
      workspaces: ['/proj', '/docs'],
      cwd: '/proj',
    });

    h.command({ op: 'setSessionPermission', sessionId: 'c', permissionTier: '' });
    expect(h.session('c')).not.toHaveProperty('permissionTier');
    // 乱填的档不收。
    h.command({ op: 'setSessionPermission', sessionId: 'c', permissionTier: '随便' });
    expect(h.session('c')).not.toHaveProperty('permissionTier');
  });

  it('说过话之后换工作区：下一句先关掉旧会话，在新文件夹里重开并带上前情', async () => {
    const h = await startGroups();
    seed(h);
    h.command({ op: 'send', sessionId: 'c', text: '先聊一句' });
    reply(h, 1);
    expect(h.acp('close')).toHaveLength(0);
    h.command({ op: 'setSessionWorkspaces', sessionId: 'c', workspaces: ['/proj'] });
    h.command({ op: 'send', sessionId: 'c', text: '接着干' });
    expect(h.acp('close')).toHaveLength(1);
    const prompt = h.acp('prompt').at(-1) ?? {};
    expect(prompt['cwd']).toBe('/proj');
    expect(String(prompt['text'])).toContain('先聊一句');
    // 再换成同一个清单（写法不同）不算改，不再重开。
    h.command({ op: 'setSessionWorkspaces', sessionId: 'c', workspaces: ['/proj/'] });
    reply(h, 2);
    h.command({ op: 'send', sessionId: 'c', text: '第三句' });
    expect(h.acp('close')).toHaveLength(1);
  });

  it('档位和工作区落盘：关库再开都在；老会话没存过就是跟默认、没绑', async () => {
    const path = tempDb();
    const first = await startGroups({ path });
    seed(first);
    first.command({ op: 'createSession', id: 'old', groupId: 'g', appTitle: '老会话' });
    first.command({ op: 'setSessionPermission', sessionId: 'c', permissionTier: 'read-only' });
    first.command({ op: 'setSessionWorkspaces', sessionId: 'c', workspaces: ['/proj'] });
    for (const store of opened.splice(0)) store.close();

    const second = await startGroups({ path });
    second.command({ op: 'state' });
    expect(second.session('c')).toMatchObject({
      permissionTier: 'read-only',
      workspaces: ['/proj'],
    });
    expect(second.session('old')).not.toHaveProperty('permissionTier');
    expect(second.session('old')).not.toHaveProperty('workspaces');
  });
});
