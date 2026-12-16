import { describe, expect, it } from 'vitest';
import { DEFAULT_PERMISSION_TIER_SETTING_KEY, judgeScope, SCOPE_ASK_TEXT } from '@feng/contracts';
import { planLockedOf, promptTextFor } from '../../plugins/groups/session-mode.mjs';
import { scopePayloadFor } from '../../plugins/groups/session-scope.mjs';
import type { SessionRecord } from '../../plugins/groups/state.d.mts';
import { asks, harness, until } from './helpers/acp-scope-harness';

/**
 * 计划模式批准前硬拦（PR #19 留下的那件）：计划卡没批之前，成员改文件、跑命令直接拒，不只靠提示词叫它别改。
 * 群服务发话时带 planLocked，驱动按「仅可查看」判：读照常，写和执行不出卡、直接回「不允许」。
 * 批准后下一句不带锁，回到会话原来的档；普通模式和没有 mode 字段的老会话不受影响。
 */

const SETTINGS = { [DEFAULT_PERMISSION_TIER_SETTING_KEY]: 'workspace-write' };

function session(extra: Record<string, unknown>): SessionRecord {
  return { id: 's1', groupId: 'g1', title: '改个页面', ...extra } as unknown as SessionRecord;
}

function toolUpdates(emitted: { type: string; payload: Record<string, unknown> }[]) {
  return emitted
    .filter((event) => event.type === 'member/update' && event.payload['kind'] === 'tool_call')
    .map((event) => JSON.parse(String(event.payload['text'])) as Record<string, unknown>);
}

describe('契约：计划还没批按仅可查看判，写和执行直接拒', () => {
  it('改文件、跑命令、删文件都回 deny，理由写人话', () => {
    for (const kind of ['edit', 'execute', 'delete', 'move', 'other', 'switch_mode']) {
      const verdict = judgeScope({
        tier: 'full',
        workspaces: [],
        kind,
        paths: ['/p/a.ts'],
        planLocked: true,
      });
      expect(verdict).toEqual({ decision: 'deny', reason: 'plan-unapproved' });
    }
    expect(SCOPE_ASK_TEXT['plan-unapproved']).toContain('计划还没批');
  });

  it('读照常：工作区里的读放行，工作区外的读照「仅可查看」出卡', () => {
    const base = { tier: 'full' as const, workspaces: ['/p'], planLocked: true };
    expect(judgeScope({ ...base, kind: 'read', paths: ['/p/a.ts'] }).decision).toBe('allow');
    expect(judgeScope({ ...base, kind: 'search', paths: [] }).decision).toBe('allow');
    expect(judgeScope({ ...base, kind: 'read', paths: ['/q/b.ts'] }).reason).toBe(
      'outside-workspace',
    );
  });

  it('没锁（普通模式、批准以后）照原来的档判', () => {
    expect(
      judgeScope({ tier: 'full', workspaces: [], kind: 'edit', paths: ['/p/a.ts'] }).decision,
    ).toBe('allow');
    expect(
      judgeScope({
        tier: 'full',
        workspaces: [],
        kind: 'edit',
        paths: ['/p/a.ts'],
        planLocked: false,
      }).decision,
    ).toBe('allow');
  });
});

describe('群服务：什么时候带锁', () => {
  it('计划模式发话时上锁，档位仍带会话原来的', () => {
    const plan = session({ mode: 'plan', permissionTier: 'full' });
    promptTextFor(plan, '把首页改一下', SETTINGS);
    expect(planLockedOf(plan)).toBe(true);
    expect(scopePayloadFor(plan, SETTINGS)).toEqual({
      permissionTier: 'full',
      workspaces: [],
      planLocked: true,
    });
  });

  it('计划卡交出去还没定：仍然锁着', () => {
    const plan = session({
      mode: 'plan',
      planCard: { id: 'plan-1', memberId: 'claude', approvalSessionId: 's1~claude', at: 1 },
    });
    expect(scopePayloadFor(plan, SETTINGS).planLocked).toBe(true);
  });

  it('批准后（计划卡删掉、不在拆计划）：不带锁，回到原来的档', () => {
    const plan = session({ mode: 'plan', permissionTier: 'full', planPending: false });
    expect(planLockedOf(plan)).toBe(false);
    expect(scopePayloadFor(plan, SETTINGS)).toEqual({ permissionTier: 'full', workspaces: [] });
  });

  it('普通、目标模式不锁，残留的计划卡也不算', () => {
    for (const mode of ['normal', 'goal']) {
      const other = session({
        mode,
        planPending: true,
        planCard: { id: 'plan-1', memberId: 'claude', approvalSessionId: 's1~claude', at: 1 },
      });
      expect(scopePayloadFor(other, SETTINGS).planLocked).toBeUndefined();
    }
  });

  it('老会话没有 mode 字段：不锁，按默认档', () => {
    const old = session({});
    promptTextFor(old, '照常聊', SETTINGS);
    expect(scopePayloadFor(old, SETTINGS)).toEqual({
      permissionTier: 'workspace-write',
      workspaces: [],
    });
  });
});

describe('驱动：计划没批时成员要改文件', () => {
  it('写文件、跑命令直接拒、不出卡，读文件放行；执行条那一步写明为什么没做', async () => {
    const h = harness();
    h.script(
      asks([
        { kind: 'read', path: '/work/copy/a.ts' },
        { kind: 'edit', path: '/work/copy/a.ts' },
        { kind: 'execute', path: '/work/copy' },
      ]),
    );
    h.prompt({ permissionTier: 'full', planLocked: true });
    await until(() => h.answers().length === 3, '三步都有答复');
    expect(h.cards()).toEqual([]);
    expect(h.answers()).toEqual([
      { outcome: { outcome: 'selected', optionId: 'ok-once' } },
      { outcome: { outcome: 'selected', optionId: 'no-once' } },
      { outcome: { outcome: 'selected', optionId: 'no-once' } },
    ]);
    // 要成员把每一步都报上来，才拦得住：切到每次都问。
    expect(h.modeSwitches()).toEqual(['ask']);
    const failed = toolUpdates(h.emitted).filter((update) => update['status'] === 'failed');
    expect(failed.map((update) => update['toolCallId'])).toEqual(['call-1', 'call-2']);
    expect(JSON.stringify(failed[0]?.['content'])).toContain('计划还没批');
  });

  it('批准后的下一句不带锁：写文件按原来的档（完全权限）直接放行，成员切回原来的模式', async () => {
    const h = harness();
    h.prompt({ permissionTier: 'full', planLocked: true });
    await until(() => h.modeSwitches().length === 1, '上锁切到每次都问');
    h.script(asks([{ kind: 'edit', path: '/work/copy/a.ts' }]));
    h.prompt({ permissionTier: 'full' });
    await until(() => h.answers().length === 1, '放行');
    expect(h.answers()[0]).toEqual({ outcome: { outcome: 'selected', optionId: 'ok-once' } });
    expect(h.cards()).toEqual([]);
    expect(h.modeSwitches()).toEqual(['ask', 'acceptEdits']);
  });

  it('批准后原来的档是工作区内修改、没绑工作区：照旧出卡给你批，不是直接拒', async () => {
    const h = harness();
    h.script(asks([{ kind: 'edit', path: '/work/copy/a.ts' }]));
    h.prompt({ permissionTier: 'workspace-write', workspaces: [] });
    await until(() => h.cards().length === 1, '出卡');
    expect(h.answers()).toEqual([]);
  });

  it('普通模式（不带锁）：完全权限下改文件照常放行', async () => {
    const h = harness();
    h.script(asks([{ kind: 'edit', path: '/work/copy/a.ts' }]));
    h.prompt({ permissionTier: 'full' });
    await until(() => h.answers().length === 1, '放行');
    expect(h.answers()[0]).toEqual({ outcome: { outcome: 'selected', optionId: 'ok-once' } });
    expect(h.modeSwitches()).toEqual([]);
  });
});
