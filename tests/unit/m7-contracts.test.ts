import { describe, expect, it } from 'vitest';
import {
  APPROVAL_COMMAND_EVENT,
  APPROVAL_DECISION_EVENT,
  APPROVAL_KEYS,
  APPROVAL_NOTICE_EVENT,
  APPROVAL_STATE_EVENT,
  AUDIT_ENTRY_EVENT,
  GUARD_COMMAND_EVENT,
  GUARD_HIT_EVENT,
  isApprovalAction,
  isApprovalCard,
  isGuardHit,
  parseApprovalEvent,
  parseAuditEntryEvent,
  parseGuardHitEvent,
  parsePluginCommand,
  parsePluginEvent,
} from '../../packages/contracts/src/index';

const card = {
  id: 'approval-1',
  taskId: 'task-1',
  approvalId: 'ap-1',
  source: 'guard',
  category: 'delete',
  status: 'pending',
  command: 'del C:\\outside\\draft.txt',
  paths: ['C:\\outside\\draft.txt'],
  workCopy: 'C:\\work\\copy',
  reversible: false,
  why: '越出工作副本',
  ifNot: '可能删错文件',
  alternative: '改到工作副本内',
  sessionSkipAvailable: false,
  commandHash: 'a'.repeat(64),
  createdAt: 1,
  updatedAt: 1,
};

const guardHit = {
  id: 'guard-1',
  taskId: 'task-1',
  category: 'delete',
  command: 'del C:\\outside\\draft.txt',
  paths: ['C:\\outside\\draft.txt'],
  rule: '删除工作副本外文件',
  at: 1,
};

describe('M7 审批与闸门契约', () => {
  it('键位常量先行定义， approve/reject/edit/batch 都有键', () => {
    expect(APPROVAL_KEYS.approve).toEqual(['Alt+A']);
    expect(APPROVAL_KEYS.reject).toEqual(['Alt+R']);
    expect(APPROVAL_KEYS.safe).toEqual(['Enter']);
    expect(APPROVAL_KEYS.edit).toEqual(['E']);
    expect(APPROVAL_KEYS.batch).toEqual(['Shift+A']);
    expect(isApprovalAction('approve')).toBe(true);
    expect(isApprovalAction('unknown')).toBe(false);
  });

  it('审批卡五样齐全才通过守卫', () => {
    expect(isApprovalCard(card)).toBe(true);
    const missing: Record<string, unknown> = { ...card };
    delete missing['command'];
    expect(isApprovalCard(missing)).toBe(false);
    expect(isApprovalCard(null)).toBe(false);
  });

  it('guard/hit 守卫接受五类合法对象并拒绝缺字段', () => {
    for (const category of ['delete', 'push', 'config', 'denylist', 'outbound']) {
      expect(isGuardHit({ ...guardHit, category })).toBe(true);
    }
    expect(isGuardHit({ ...guardHit, category: 'other' })).toBe(false);
    expect(
      parseGuardHitEvent({ type: GUARD_HIT_EVENT, pluginId: 'guard', hit: guardHit })?.hit.id,
    ).toBe('guard-1');
    expect(parseGuardHitEvent({ type: GUARD_HIT_EVENT, pluginId: 'guard' })).toBeNull();
  });

  it('审批状态、决策、通知事件都能经守卫解析', () => {
    expect(
      parseApprovalEvent({
        type: APPROVAL_STATE_EVENT,
        pluginId: 'approvals',
        state: { queue: [] },
      }),
    ).toMatchObject({ type: APPROVAL_STATE_EVENT });
    expect(
      parseApprovalEvent({
        type: APPROVAL_DECISION_EVENT,
        pluginId: 'approvals',
        approvalId: 'ap-1',
        allowed: true,
        reason: '批准执行',
      }),
    ).toMatchObject({ type: APPROVAL_DECISION_EVENT, allowed: true });
    expect(
      parseApprovalEvent({
        type: APPROVAL_NOTICE_EVENT,
        pluginId: 'approvals',
        taskId: 'task-1',
        category: 'plan',
        delayed: true,
        message: '稍后提醒',
      }),
    ).toMatchObject({ type: APPROVAL_NOTICE_EVENT, delayed: true });
    expect(
      parseApprovalEvent({ type: APPROVAL_STATE_EVENT, pluginId: 'approvals', state: null }),
    ).toBeNull();
  });

  it('审计事件守卫只放行覆盖范围内的 kind', () => {
    const payload = {
      type: AUDIT_ENTRY_EVENT,
      pluginId: 'approvals',
      taskId: 'task-1',
      approvalId: 'ap-1',
      kind: 'guard_hit',
      actor: 'guard',
      payload: { id: 'guard-1' },
      at: 1,
    };
    expect(parseAuditEntryEvent(payload)?.kind).toBe('guard_hit');
    expect(parseAuditEntryEvent({ ...payload, approvalId: '' })?.approvalId).toBe('');
    expect(parseAuditEntryEvent({ ...payload, kind: 'drop_table' })).toBeNull();
  });

  it('parsePluginEvent 和 parsePluginCommand 接住新事件名', () => {
    expect(
      parsePluginEvent({ type: APPROVAL_STATE_EVENT, pluginId: 'approvals', state: {} })?.type,
    ).toBe(APPROVAL_STATE_EVENT);
    expect(
      parsePluginEvent({ type: GUARD_HIT_EVENT, pluginId: 'guard', hit: guardHit })?.type,
    ).toBe(GUARD_HIT_EVENT);
    for (const event of [APPROVAL_COMMAND_EVENT, GUARD_COMMAND_EVENT]) {
      const command = parsePluginCommand({
        type: 'plugin:event',
        pluginId: event === APPROVAL_COMMAND_EVENT ? 'approvals' : 'guard',
        requestId: 'r-1',
        event,
        payload: { op: 'state' },
      });
      expect(command?.type).toBe('plugin:event');
    }
  });
});
