import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WATCH_DECISIONS as MCP_WATCH_DECISIONS } from '../../plugins/dispatch/mcp/core.mjs';
import { taskCenterUserInput } from '../../apps/shell/src/plugin-command-whitelist';
import { createCenter, watchDecision } from '../../plugins/task-board/center.mjs';
import type { CenterTask } from '../../plugins/task-board/center.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

describe('看门狗定夺：只重问这一次', () => {
  it('任务中心接受 retry_request，记下指令交给成员执行', () => {
    const center = createCenter();
    const id = 't-retry';
    center.tasks.set(id, {
      id,
      title: '重问一次',
      status: 'claimed',
      claim: {
        memberId: 'feng',
        sessionId: 'feng-s1',
        leaseUntil: Number.MAX_SAFE_INTEGER,
        version: 1,
        claimedAt: 1_700_000_000_000,
      },
    } as unknown as CenterTask);
    const result = watchDecision(
      center,
      scheduler,
      { taskId: id, decision: 'retry_request', guidance: '首包后断流，重问一次' },
      1_700_000_000_002,
    );
    expect(result.ok).toBe(true);
    expect(result.events.map((item) => item.kind)).toEqual(['watch_decision']);
    expect(center.tasks.get(id)?.claim?.watchCommand).toMatchObject({
      seq: 1,
      action: 'retry_request',
      guidance: '首包后断流，重问一次',
    });
    expect(result.events[0]?.text).toContain('只重问这一次');
  });

  it('MCP 工具的定夺枚举含 retry_request，工具说明写明什么时候用它', () => {
    expect(MCP_WATCH_DECISIONS).toContain('retry_request');
    // 工具说明里必须有 enum 和使用场景，避免 MCP 工具只接了值却没告诉模型。
    const coreText = readFileSync(
      new URL('../../plugins/dispatch/mcp/core.mjs', import.meta.url),
      'utf8',
    );
    const block = coreText.slice(
      coreText.indexOf("name: 'task_watch_decision'"),
      coreText.indexOf("name: 'task_card'"),
    );
    expect(block).toContain("'retry_request'");
    expect(block).toContain('首包后断流');
    expect(block).toContain('首包等太久');
  });

  it('外壳白名单放行 retry_request，别的定夺照旧', () => {
    const picked = taskCenterUserInput('watchDecision', {
      taskId: 't-retry',
      decision: 'retry_request',
      requeue: true,
    });
    expect(picked).toEqual({ taskId: 't-retry', decision: 'retry_request', requeue: true });
    expect(
      taskCenterUserInput('watchDecision', { taskId: 't-retry', decision: 'unknown' }),
    ).toEqual({ taskId: 't-retry' });
  });
});
