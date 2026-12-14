import { describe, expect, it } from 'vitest';
import { wireCenterDispatcher } from '../../plugins/dispatch/center-wiring.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const NOW = 1_000_000;
const MINUTE = 60_000;
/** 看门狗按 30 分钟没真动静判失联；过了这个点再补交。 */
const LOST_AFTER = 31 * MINUTE;

function setup() {
  let clock = NOW;
  const center = createCenterService({ now: () => clock });
  const sessionIds: string[] = [];
  const dispatcher = wireCenterDispatcher({
    ctx: { 'task-board:center': center },
    resources: {},
    startAndPrompt: (config: Record<string, unknown>) => {
      sessionIds.push(String(config['sessionId']));
    },
    emitAcp: () => undefined,
    emitWorktree: () => undefined,
    promptCheckpoint: () => undefined,
    dispatchRulesService: () => ({
      get: () => ({ members: [{ memberId: 'feng' }] }),
      plan: () => ({ memberId: 'feng', fallbacks: [] }),
    }),
    runningCountsByMember: () => ({}),
    limitOf: () => 3,
    duty: () => ({}),
    resting: () => false,
    labelOf: (memberId: string) => memberId,
    paused: () => false,
    freemem: () => 8 * 1024 ** 3,
    log: () => undefined,
  });
  return {
    center,
    dispatcher,
    sessionIds,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

type Env = ReturnType<typeof setup>;

async function startOne(env: Env) {
  const published = env.center.publish(scheduler, {
    dispatchNow: true,
    title: '交回核真',
    goal: '交回正文要落成待验收',
    repoPath: '',
    writeScope: [],
    readOnly: true,
    steps: ['写完交回'],
    verify: '看任务状态',
  });
  expect(published.error).toBe('');
  await env.dispatcher.tick();
  expect(env.sessionIds).toHaveLength(1);
  return { taskId: published.task!.id, sessionId: env.sessionIds[0]! };
}

async function finish(env: Env, sessionId: string, text: string) {
  env.dispatcher.onUpdate({ sessionId, kind: 'message', round: 1, text });
  await env.dispatcher.onAttention({ sessionId, reason: 'completed', title: '', body: '' });
}

const reply = '状态：做完\n提交号：4160cf3\n验收：npx vitest run 两个单测全过';

describe('派活：交回正文落成 submission', () => {
  it('交回一到就转待验收，后面再过判活时限也不改失联', async () => {
    const env = setup();
    const { taskId, sessionId } = await startOne(env);
    await finish(env, sessionId, reply);

    const task = env.center.view().tasks.find((item) => item.id === taskId);
    expect(task?.status).toBe('submitted');
    expect(task?.submission?.summary).toContain('状态：做完');

    env.advance(LOST_AFTER);
    env.center.sweep();
    expect(env.center.view().tasks.find((item) => item.id === taskId)?.status).toBe('submitted');
  });

  it('先判失联，同会话补交照常收，不再停在失联', async () => {
    const env = setup();
    const { taskId, sessionId } = await startOne(env);

    // 光是时间过去、看门狗扫过，不再判失联：只报上级，会话和任务留着原地。
    env.advance(LOST_AFTER);
    env.center.sweep();
    expect(env.center.view().tasks.find((item) => item.id === taskId)?.status).toBe('claimed');

    // 真实进程退出才算失联。
    env.center.act(
      'processExited',
      { role: 'dispatcher', memberId: 'feng' },
      { taskId, reason: '进程退出' },
    );
    expect(env.center.view().tasks.find((item) => item.id === taskId)?.status).toBe('lost');

    await finish(env, sessionId, reply);

    const task = env.center.view().tasks.find((item) => item.id === taskId);
    expect(task?.status).toBe('submitted');
    expect(task?.submission?.summary).toContain('状态：做完');
    expect(env.center.view().events.some((event) => event.text.includes('失联后补交'))).toBe(true);

    env.advance(LOST_AFTER);
    env.center.sweep();
    expect(env.center.view().tasks.find((item) => item.id === taskId)?.status).toBe('submitted');
  });
});
