import { describe, expect, it } from 'vitest';
import { explainTaskMcpCommand, isTaskMcpCommand } from './mcp-bridge';

function centerCommand(action: string, role: string) {
  return {
    type: 'plugin:event',
    pluginId: 'task-board',
    event: 'task-board/command',
    payload: { op: 'center', action, actor: { role, memberId: 'm', sessionId: 's' } },
  };
}

describe('任务中心管道白名单：自领改码件备副本这条路', () => {
  it('scheduler 的 prepareWorkspace 放行：命令行自领改码件能拿到工作副本', () => {
    const command = centerCommand('prepareWorkspace', 'scheduler');
    expect(explainTaskMcpCommand(command)).toEqual({ ok: true });
    expect(isTaskMcpCommand(command)).toBe(true);
  });

  it('放行只限备副本这一件：scheduler 仍不能心跳、交回这些跑活的动作', () => {
    for (const action of ['heartbeat', 'submit', 'requeue']) {
      const check = explainTaskMcpCommand(centerCommand(action, 'scheduler'));
      expect(check.ok).toBe(false);
      if (!check.ok) expect(check.reason).toBe('role-action-not-allowed');
    }
  });

  it('user 角色能要 report 这一种只读导出（任务中心「工作统计与导出」三个按钮）', () => {
    expect(explainTaskMcpCommand(centerCommand('report', 'user'))).toEqual({ ok: true });
    expect(isTaskMcpCommand(centerCommand('report', 'user'))).toBe(true);
  });

  it('user 角色只放 report：取消、发任务、改任务这些写动作仍被拒，并说出可用动作', () => {
    for (const action of ['cancel', 'publish', 'reassign', 'reopen', 'edit', 'submit']) {
      const check = explainTaskMcpCommand(centerCommand(action, 'user'));
      expect(check.ok).toBe(false);
      if (!check.ok) {
        expect(check.reason).toBe('role-action-not-allowed');
        expect(check.hint).toBe('user 不能做 ' + action + '，可用：report');
      }
    }
  });

  it('不认识的角色的照样拒，并列出 user 在内的可用角色', () => {
    const check = explainTaskMcpCommand(centerCommand('report', 'planner'));
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.reason).toBe('unknown-role');
      expect(check.hint).toContain('可用角色：user、executor、member、scheduler、dispatcher');
    }
  });

  it('核对 MCP 执行角色：task_propose 发的 propose(member) 在白名单，task_heartbeat 发的 heartbeat(executor) 仍按现有白名单拦', () => {
    // task_propose 用 memberActor 发 propose；task_heartbeat 用 executor 角色发 heartbeat。
    expect(isTaskMcpCommand(centerCommand('propose', 'member'))).toBe(true);
    const heartbeat = explainTaskMcpCommand(centerCommand('heartbeat', 'executor'));
    // 现有单测写明执行者只认 current/stuck/renew，heartbeat 仍拦；这里只核对、不放行。
    expect(heartbeat.ok).toBe(false);
    if (!heartbeat.ok) expect(heartbeat.reason).toBe('role-action-not-allowed');
  });
});
