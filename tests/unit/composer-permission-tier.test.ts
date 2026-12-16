import { afterEach, describe, expect, it, vi } from 'vitest';
import { startGroupsHarness } from './helpers/groups-harness';

type SettingsRead =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly values: Readonly<Record<string, unknown>> }
  | { readonly phase: 'error'; readonly message: string };
interface TierView {
  readonly tier: string | null;
  readonly source: 'session' | 'default';
  readonly label: string;
  readonly description: string;
}
interface Scope {
  readonly tier: string;
  readonly mode: string;
  readonly workspaces: readonly string[];
}

// 根 tsconfig 不给插件源码映射 react：用算出来的路径运行期载入（同 chat-addressee.test.ts）。
const scopeUrl = '../../plugins/chat/client/ui/composer-scope';
const scopeModule = (await import(scopeUrl)) as {
  tierView: (sessionTier: string, settings: SettingsRead) => TierView;
  defaultTierLabel: (settings: SettingsRead) => string;
  chooseTier: (
    service: { setPermissionTier: (sessionId: string, tier: string) => Promise<void> },
    sessionId: string,
    tier: string,
  ) => Promise<void>;
  scopeOf: (sessionId: string, session: unknown, pending: unknown) => Scope;
  addWorkspace: (
    current: readonly string[],
    picked: string,
  ) => { kind: string; next?: readonly string[] };
  workspaceSummary: (workspaces: readonly string[]) => string;
  PERMISSION_TIER_LABELS: Readonly<Record<string, string>>;
};
const { tierView, defaultTierLabel, chooseTier, scopeOf, addWorkspace, workspaceSummary } =
  scopeModule;

const ready = (tier: unknown): SettingsRead => ({
  phase: 'ready',
  values: { 'security.defaultPermissionTier': tier },
});

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
});

describe('输入框权限档：收起时的名字跟会话档或默认档（走查 19）', () => {
  it('会话定过自己的档：写它的名字，来源是会话，悬停说明照契约', () => {
    const view = tierView('read-only', ready('full'));
    expect(view).toMatchObject({ tier: 'read-only', source: 'session', label: '仅可查看' });
    expect(view.description).toContain('改文件、跑命令一件件给你批');
  });

  it('没定档：跟设置里的默认档；设置写错按契约默认「工作区内修改」', () => {
    expect(tierView('', ready('full'))).toMatchObject({
      tier: 'full',
      source: 'default',
      label: '完全权限',
    });
    expect(tierView('', ready('乱写的'))).toMatchObject({ tier: 'workspace-write' });
    expect(tierView('认不出', ready('read-only')).label).toBe('仅可查看');
  });

  it('设置还没读回来、没读到：不猜默认档，名字留空（按钮只写「权限档」）', () => {
    expect(tierView('', { phase: 'loading' })).toMatchObject({ tier: null, label: '' });
    expect(tierView('', { phase: 'error', message: '断了' }).label).toBe('');
    expect(defaultTierLabel({ phase: 'loading' })).toBe('');
    expect(defaultTierLabel(ready('read-only'))).toBe('仅可查看');
  });

  it('三档名字只用契约那一份', () => {
    expect(Object.values(scopeModule.PERMISSION_TIER_LABELS)).toEqual([
      '仅可查看',
      '工作区内修改',
      '完全权限',
    ]);
  });
});

describe('选档调群工作区服务（真的群插件服务）', () => {
  it('已建好的会话：交 setSessionPermission；「跟默认档」交空串', async () => {
    const harness = await startGroupsHarness([
      { id: 's-a', groupId: 'g-a', title: '原对话', updatedAt: 10 },
    ]);
    stop = harness.stop;
    const ws = harness.workspace();
    await chooseTier(ws, 's-a', 'read-only');
    await chooseTier(ws, 's-a', '');
    const ops = harness.sent.filter((payload) => payload['op'] === 'setSessionPermission');
    expect(ops).toEqual([
      { op: 'setSessionPermission', sessionId: 's-a', permissionTier: 'read-only' },
      { op: 'setSessionPermission', sessionId: 's-a', permissionTier: '' },
    ]);
  });

  it('新对话还没发第一句：记在 pendingScope，不交后端；发第一句时建会话后按序交过去', async () => {
    const harness = await startGroupsHarness([]);
    stop = harness.stop;
    const ws = harness.workspace();
    await chooseTier(ws, '', 'full');
    expect(ws.store.getState().pendingScope.permissionTier).toBe('full');
    expect(harness.sent.some((payload) => payload['op'] === 'setSessionPermission')).toBe(false);
    expect(scopeOf('', undefined, ws.store.getState().pendingScope).tier).toBe('full');

    await expect(ws.send('开始')).resolves.toBe(true);
    const ops = harness.sent.map((payload) => payload['op']);
    expect(ops.indexOf('newSession')).toBeLessThan(ops.indexOf('setSessionPermission'));
    expect(ops.indexOf('setSessionPermission')).toBeLessThan(ops.indexOf('send'));
    const created = harness.sent.find((payload) => payload['op'] === 'newSession');
    expect(harness.sent).toContainEqual({
      op: 'setSessionPermission',
      sessionId: created?.['id'],
      permissionTier: 'full',
    });
    // 交过去就清掉，下一个新对话从头选。
    expect(ws.store.getState().pendingScope.permissionTier).toBe('');
  });

  it('后端拒了：原因原样往上抛，界面就地说', async () => {
    const service = { setPermissionTier: vi.fn(() => Promise.reject(new Error('会话不在了'))) };
    await expect(chooseTier(service, 's-a', 'full')).rejects.toThrow('会话不在了');
  });
});

describe('工作区那一行（走查 20）', () => {
  it('名字：一两个写全，多了写前两个加「等 N 个」', () => {
    expect(workspaceSummary(['D:\\代码\\feng'])).toBe('feng');
    expect(workspaceSummary(['D:\\a', 'E:/b/'])).toBe('a、b');
    expect(workspaceSummary(['/x/a', '/x/b', '/x/c'])).toBe('a、b 等 3 个');
  });

  it('加文件夹：取消、重复（不分大小写和分隔符）、满 8 个各回一种', () => {
    expect(addWorkspace(['D:\\a'], '')).toEqual({ kind: 'cancel' });
    expect(addWorkspace(['D:\\Code\\A'], 'd:/code/a/')).toEqual({ kind: 'duplicate' });
    const eight = Array.from({ length: 8 }, (_, index) => `D:\\f${String(index)}`);
    expect(addWorkspace(eight, 'D:\\new')).toEqual({ kind: 'full' });
    expect(addWorkspace(['D:\\a'], 'D:\\b')).toEqual({ kind: 'added', next: ['D:\\a', 'D:\\b'] });
  });

  it('新对话上选的文件夹也记在 pendingScope', async () => {
    const harness = await startGroupsHarness([]);
    stop = harness.stop;
    const ws = harness.workspace();
    await ws.setWorkspaces('', ['D:\\代码']);
    expect(scopeOf('', undefined, ws.store.getState().pendingScope).workspaces).toEqual([
      'D:\\代码',
    ]);
  });
});
