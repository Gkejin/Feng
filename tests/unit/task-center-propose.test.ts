import { describe, expect, it } from 'vitest';

interface Task {
  id: string;
  proposal?: { by: string; at: number };
}
interface Center {
  tasks: Map<string, Task>;
}
interface Actor {
  role: string;
  memberId?: string;
}
interface Result {
  ok: boolean;
  error: string;
  task?: Task;
  events: unknown[];
}
const { approveProposal, blockedReason, claim, createCenter, propose, snapshotOf } =
  (await import('../../plugins/task-board/center.mjs')) as unknown as {
    approveProposal: (center: Center, actor: Actor, input: object, now: number) => Result;
    blockedReason: (center: Center, task: Task, memberId?: string) => string;
    claim: (center: Center, actor: Actor, input: object, now: number) => Result;
    createCenter: (snapshot?: unknown) => Center;
    propose: (center: Center, actor: Actor, input: object, now: number) => Result;
    snapshotOf: (center: Center) => unknown;
  };

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const member = { role: 'member', memberId: 'm1' } as const;
const dispatcher = { role: 'dispatcher' } as const;
const NOW = 1_000_000;

function idea() {
  return {
    title: 'add retry',
    goal: 'requests retry on failure',
    repoPath: 'D:/repo',
    writeScope: ['src/net'],
    steps: ['edit src/net/fetch.ts'],
    verify: 'npx vitest run src/net',
  };
}

describe('task center: member proposals', () => {
  it('a member can propose, and it records who and when', () => {
    const center = createCenter();
    const result = propose(center, member, idea(), NOW);
    expect(result.error).toBe('');
    expect(result.task?.proposal).toEqual({ by: 'm1', at: NOW });
  });

  it('a proposal cannot be claimed and says why', () => {
    const center = createCenter();
    const id = propose(center, member, idea(), NOW).task!.id;
    expect(blockedReason(center, center.tasks.get(id)!)).toBe('成员提出的，等主助手同意后才能接手');
    const got = claim(center, dispatcher, { memberId: 'm2', sessionId: 's1' }, NOW);
    expect(got.ok).toBe(false);
  });

  it('after the scheduler approves, it can be claimed', () => {
    const center = createCenter(snapshotOf(createCenter()));
    const id = propose(center, member, idea(), NOW).task!.id;
    // proposal survives save and load
    const reloaded = createCenter(snapshotOf(center));
    expect(reloaded.tasks.get(id)?.proposal).toEqual({ by: 'm1', at: NOW });
    const approved = approveProposal(reloaded, scheduler, { taskId: id }, NOW + 1);
    expect(approved.error).toBe('');
    expect(approved.task?.proposal).toBeUndefined();
    expect(approved.events.length).toBe(1);
    const got = claim(reloaded, dispatcher, { memberId: 'm2', sessionId: 's1' }, NOW + 2);
    expect(got.error).toBe('');
    expect(got.task?.id).toBe(id);
  });

  it('a member cannot approve a proposal', () => {
    const center = createCenter();
    const id = propose(center, member, idea(), NOW).task!.id;
    const result = approveProposal(center, member, { taskId: id }, NOW + 1);
    expect(result.ok).toBe(false);
    expect(center.tasks.get(id)?.proposal).toBeDefined();
  });
});
