/* global setTimeout */
import { describe, expect, it } from 'vitest';
import { planDispatch, preflightDispatch } from '../dispatch-rules/plan.mjs';
import { createCenterService } from '../task-board/center-service.mjs';
import { wireCenterDispatcher, freeMemoryBytes } from './center-wiring.mjs';

const SCHEDULER = { role: 'scheduler', memberId: 'main-brain' };
/** 充足内存：选成员单测不随本机可用内存起伏。 */
const PLENTY_MEMORY_BYTES = 8 * 1024 ** 3;
/** 低内存：够不着系统预留，内存闸门该把会话全拦下。 */
const LOW_MEMORY_BYTES = 0.5 * 1024 ** 3;

/** 规则里 Marvis 排第一、Claude 第二、风最后：不划候选时先派的不是风。 */
function rules({ order = ['marvis', 'claude', 'feng'] } = {}) {
  return {
    members: [
      { memberId: 'marvis', label: 'Marvis', maxConcurrent: 2, tags: [] },
      { memberId: 'claude', label: 'Claude Code', maxConcurrent: 2, tags: [] },
      { memberId: 'feng', label: '风', maxConcurrent: 2, tags: [] },
    ],
    defaultMemberOrder: order,
  };
}

/** 一套够领活起会话的派活：本机名单给 available，规则照真派活规则算。 */
function harness({
  available = ['marvis', 'claude', 'feng'],
  config = rules(),
  freemem = PLENTY_MEMORY_BYTES,
} = {}) {
  const started = [];
  const center = createCenterService({ now: () => 1_000 });
  const registry = {
    list: () => available.map((id) => ({ id, label: id })),
    get: (id) => (available.includes(id) ? { id } : null),
  };
  const dispatcher = wireCenterDispatcher({
    ctx: {
      'task-board:center': center,
      'member-registry:registry': registry,
      on: () => () => undefined,
    },
    resources: {
      exec: { run: () => Promise.resolve({ code: 0, stdout: '', stderr: '' }) },
      timer: { setTimeout: (fn) => setTimeout(fn, 1) },
    },
    dispatchRulesService: () => ({
      get: () => config,
      plan: (request, running) => planDispatch(config, request, running),
      preflight: (request, running) => preflightDispatch(config, request, running),
    }),
    runningCountsByMember: () => ({}),
    freemem,
    limitOf: () => 2,
    duty: () => ({}),
    resting: () => false,
    paused: () => false,
    labelOf: (id) => id,
    emitAcp: () => undefined,
    emitWorktree: () => undefined,
    promptCheckpoint: () => undefined,
    startAndPrompt: (config2) => started.push(config2.memberId),
    log: () => undefined,
  });
  return { center, dispatcher, started };
}

/** 发一件没指定成员的活，再把任务中心领活那一拍跑完，看会话起给了谁。 */
async function whoTakes(input) {
  const env = harness(input.env);
  env.center.publish(SCHEDULER, {
    dispatchNow: true,
    title: input.title,
    goal: input.goal,
    steps: ['做完'],
    verify: '看一眼',
    readOnly: true,
    ...input.fields,
  });
  await env.dispatcher.tick();
  return { started: env.started, center: env.center };
}

describe('自动挑成员时按活的类型划候选', () => {
  it('代码活没指定成员时只派给风，不派 Marvis', async () => {
    const { started } = await whoTakes({
      title: '改甲',
      goal: '甲能用',
      fields: { taskType: '代码' },
    });
    expect(started).toEqual(['feng']);
  });

  it('脚本活、测试活同样只派给风', async () => {
    for (const taskType of ['脚本', '测试']) {
      const { started } = await whoTakes({
        title: `做${taskType}`,
        goal: `${taskType}能跑`,
        fields: { taskType },
      });
      expect(started).toEqual(['feng']);
    }
  });

  it('要写文件、不写类型的活也照代码派，只剩风', async () => {
    const { started } = await whoTakes({
      title: '写配置',
      goal: '配置对上',
      fields: { readOnly: false, writeScope: ['config'] },
    });
    expect(started).toEqual(['feng']);
  });

  it('点了名就照点名派，代码活也派给点名的 Marvis', async () => {
    const { started } = await whoTakes({
      title: '改乙',
      goal: '乙能用',
      fields: { taskType: '代码', pinnedMember: 'marvis' },
    });
    expect(started).toEqual(['marvis']);
  });

  it('不写代码的活照旧按规则先后派，还派给 Marvis', async () => {
    const { started } = await whoTakes({
      title: '看系统环境',
      goal: '环境对上',
      fields: { taskType: '系统环境' },
    });
    expect(started).toEqual(['marvis']);
  });

  it('Claude 成员不在本机可用名单就不进候选，改派名单里的下一家', async () => {
    const { started } = await whoTakes({
      title: '看图',
      goal: '看出来是什么',
      fields: { taskType: '看图' },
      env: {
        available: ['marvis', 'feng'],
        config: rules({ order: ['claude', 'marvis', 'feng'] }),
      },
    });
    expect(started).toEqual(['marvis']);
  });

  it('本机可用内存不足时内存闸门拦下，不起会话', async () => {
    const { started } = await whoTakes({
      title: '改丙',
      goal: '丙能用',
      fields: { taskType: '代码' },
      env: { freemem: LOW_MEMORY_BYTES },
    });
    expect(started).toEqual([]);
  });
});

describe('默认可读内存', () => {
  it('设了 FENG_E2E_FREE_MEMORY_BYTES 就按它算，不读本机真实内存', () => {
    expect(
      freeMemoryBytes({ FENG_E2E_FREE_MEMORY_BYTES: String(PLENTY_MEMORY_BYTES) }, () => 1),
    ).toBe(PLENTY_MEMORY_BYTES);
  });

  it('没设、空串、不是正数都退回本机读数', () => {
    for (const value of [undefined, '', '0', '-1', 'abc']) {
      const env = value === undefined ? {} : { FENG_E2E_FREE_MEMORY_BYTES: value };
      expect(freeMemoryBytes(env, () => LOW_MEMORY_BYTES)).toBe(LOW_MEMORY_BYTES);
    }
  });
});
