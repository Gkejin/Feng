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

  it('管道不认 user 角色：自报 user 拉 report 全文也当 unknown-role 拒，界面那条路不经管道', () => {
    for (const action of ['report', 'release', 'lookup', 'publish']) {
      const check = explainTaskMcpCommand(centerCommand(action, 'user'));
      expect(check.ok).toBe(false);
      if (!check.ok) {
        expect(check.reason).toBe('unknown-role');
        expect(check.hint).toContain('可用角色：executor、member、scheduler、dispatcher');
        expect(check.hint).not.toContain('、user、');
      }
    }
  });

  it('不认识的角色照样拒，提示里的可用角色不含已撤掉的 user', () => {
    const check = explainTaskMcpCommand(centerCommand('report', 'planner'));
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.reason).toBe('unknown-role');
      expect(check.hint).toBe(
        '不认识的角色 "planner"；可用角色：executor、member、scheduler、dispatcher',
      );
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

  it('备副本走派活管道：scheduler 带任务编号放行，漏编号或换角色都拒', () => {
    const command = {
      type: 'plugin:event',
      pluginId: 'dispatch',
      event: 'dispatch/command',
      payload: {
        op: 'prepareWorkspace',
        actor: { role: 'scheduler', memberId: 'feng' },
        input: { taskId: 't12' } as Record<string, string>,
      },
    };
    expect(explainTaskMcpCommand(command)).toEqual({ ok: true });
    expect(isTaskMcpCommand(command)).toBe(true);
    const noTask = structuredClone(command);
    noTask.payload.input = {};
    const badRole = structuredClone(command);
    badRole.payload.actor = { role: 'dispatcher', memberId: 'feng' };
    for (const [value, reason] of [
      [noTask, 'bad-action'],
      [badRole, 'bad-actor'],
    ] as const) {
      const check = explainTaskMcpCommand(value);
      expect(check.ok).toBe(false);
      if (!check.ok) expect(check.reason).toBe(reason);
    }
  });

  it('管家工具走管道：butler/command 按六个指令放行，别的指令当场拒', () => {
    const command = {
      type: 'plugin:event',
      pluginId: 'butler',
      event: 'butler/command',
      payload: { op: 'tool', tool: 'BUTLER-002', params: {}, requestId: 'r1' },
    };
    expect(explainTaskMcpCommand(command)).toEqual({ ok: true });
    expect(isTaskMcpCommand(command)).toBe(true);
    // 取状态的轮询也放行：等工具结果时每 200 毫秒问一次。
    const state = structuredClone(command);
    state.payload = { op: 'state' } as unknown as typeof command.payload;
    expect(explainTaskMcpCommand(state)).toEqual({ ok: true });
    // 不认识的指令仍要拒：别把别的插件事件混进这条管道。
    const wrong = structuredClone(command);
    wrong.payload = { op: 'reboot' } as unknown as typeof command.payload;
    const check = explainTaskMcpCommand(wrong);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toBe('bad-op');
  });
});
