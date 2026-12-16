import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PERMISSION_TIER,
  DEFAULT_PERMISSION_TIER_SETTING_KEY,
  normalizePermissionTier,
  PERMISSION_TIER_LABELS,
  PERMISSION_TIERS,
  resolveSessionTier,
  SETTING_DEFINITIONS,
} from '@feng/contracts';
import { asks, harness, until } from './helpers/acp-scope-harness';

/**
 * G2 权限档：会话自己的档、跟默认档，以及驱动按档判成员的权限请求（假件见 helpers/acp-scope-harness）。
 */

describe('权限档契约', () => {
  it('三档按从严到松排，各有中文名；默认是工作区内修改', () => {
    expect(PERMISSION_TIERS).toEqual(['read-only', 'workspace-write', 'full']);
    expect(Object.keys(PERMISSION_TIER_LABELS)).toEqual([...PERMISSION_TIERS]);
    expect(DEFAULT_PERMISSION_TIER).toBe('workspace-write');
  });

  it('会话没定档就跟设置里的默认档，定过用自己的', () => {
    expect(resolveSessionTier(undefined, 'full')).toEqual({ tier: 'full', source: 'default' });
    expect(resolveSessionTier('read-only', 'full')).toEqual({
      tier: 'read-only',
      source: 'session',
    });
    // 旧数据、乱填的值：都退到默认档。
    expect(resolveSessionTier('管家', 'oops')).toEqual({
      tier: 'workspace-write',
      source: 'default',
    });
    expect(normalizePermissionTier('x', 'read-only')).toBe('read-only');
  });

  it('设置里登记了默认档，可选值就是三档', () => {
    const definition = SETTING_DEFINITIONS.find(
      (item) => item.key === DEFAULT_PERMISSION_TIER_SETTING_KEY,
    );
    expect(definition?.group).toBe('安全');
    expect(definition?.defaultValue).toBe(DEFAULT_PERMISSION_TIER);
    expect(definition?.allowed).toEqual([...PERMISSION_TIERS]);
  });
});

describe('驱动按会话权限档判成员的请求', () => {
  it('绑了工作区：工作区里的改动直接放行，工作区外和删文件出卡，成员切到每次都问', async () => {
    const h = harness();
    h.script(
      asks([
        { kind: 'edit', path: '/proj/src/a.ts' },
        { kind: 'edit', path: '/other/b.ts' },
        { kind: 'delete', path: '/proj/old.txt' },
      ]),
    );
    h.prompt({ permissionTier: 'workspace-write', workspaces: ['/proj'], cwd: '/proj' });
    await until(() => h.cards().length === 2, '两张卡');
    expect(h.modeSwitches()).toEqual(['ask']);
    await until(() => h.answers().length === 1, '工作区内那步放行');
    expect(h.answers()[0]).toEqual({ outcome: { outcome: 'selected', optionId: 'ok-once' } });
    const [outside, removal] = h.cards();
    expect(outside?.['scopeReason']).toBe('outside-workspace');
    expect(outside?.['permissionTier']).toBe('workspace-write');
    expect(String(outside?.['scopeNote'])).toContain('工作区外');
    expect(removal?.['scopeReason']).toBe('delete');
  });

  it('仅可查看：读直接放行，改文件出卡', async () => {
    const h = harness();
    h.script(
      asks([
        { kind: 'read', path: '/work/copy/a.ts' },
        { kind: 'edit', path: '/work/copy/a.ts' },
      ]),
    );
    h.prompt({ permissionTier: 'read-only' });
    await until(() => h.cards().length === 1 && h.answers().length === 1, '一放一问');
    expect(h.cards()[0]?.['scopeReason']).toBe('read-only');
    expect(h.modeSwitches()).toEqual(['ask']);
  });

  it('完全权限没绑工作区：改文件直接放行，碰 .env 照样出卡，不动成员的模式', async () => {
    const h = harness();
    h.script(
      asks([
        { kind: 'edit', path: '/work/copy/a.ts' },
        { kind: 'edit', path: '/work/copy/.env' },
      ]),
    );
    h.prompt({ permissionTier: 'full' });
    await until(() => h.cards().length === 1 && h.answers().length === 1, '一放一问');
    expect(h.cards()[0]?.['scopeReason']).toBe('always-ask');
    expect(h.modeSwitches()).toEqual([]);
  });

  it('默认档没绑工作区：和升级前一样每件都出卡，卡上不多写理由', async () => {
    const h = harness();
    h.script(asks([{ kind: 'edit', path: '/work/copy/a.ts' }]));
    h.prompt({ permissionTier: 'workspace-write', workspaces: [] });
    await until(() => h.cards().length === 1, '出卡');
    expect(h.cards()[0]?.['scopeReason']).toBeUndefined();
    expect(h.answers()).toEqual([]);
    expect(h.modeSwitches()).toEqual([]);
  });

  it('没带档位的老调用方（派活等）：不判，照旧出卡', async () => {
    const h = harness();
    h.script(asks([{ kind: 'read', path: '/work/copy/a.ts' }]));
    h.prompt({});
    await until(() => h.cards().length === 1, '出卡');
    expect(h.cards()[0]?.['scopeReason']).toBeUndefined();
    expect(h.modeSwitches()).toEqual([]);
  });

  it('解绑工作区回到默认档：切回成员原来的模式', async () => {
    const h = harness();
    h.prompt({ permissionTier: 'workspace-write', workspaces: ['/proj'], cwd: '/proj' });
    await until(() => h.modeSwitches().length === 1, '切到每次都问');
    h.prompt({ permissionTier: 'workspace-write', workspaces: [] });
    await until(() => h.modeSwitches().length === 2, '切回去');
    expect(h.modeSwitches()).toEqual(['ask', 'acceptEdits']);
  });
});
