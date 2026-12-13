import { describe, expect, it, vi } from 'vitest';
import {
  MODEL_SERVICES_COMMAND_EVENT,
  MODEL_SERVICES_SETTING_KEY,
  serializeModelServices,
  type ModelService,
} from '@feng/contracts';

const fengLaunchUrl = new URL(
  '../../plugins/model-services/server/feng-launch.mjs',
  import.meta.url,
).href;
const commandsUrl = new URL('../../plugins/model-services/server/commands.mjs', import.meta.url)
  .href;
const indexUrl = new URL('../../plugins/model-services/server/index.mjs', import.meta.url).href;

interface FengLaunchRoleEntry {
  readonly role: string;
  readonly serviceId: string;
  readonly api: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}
interface FengLaunchPayload {
  readonly op: string;
  readonly roles: readonly (FengLaunchRoleEntry | null)[];
}

const { FENG_LAUNCH_OP, buildFengLaunchPayload } = (await import(fengLaunchUrl)) as {
  FENG_LAUNCH_OP: string;
  buildFengLaunchPayload: (values: Record<string, unknown>) => FengLaunchPayload;
};
const { MODEL_SERVICES_STATE_EVENT, handleModelServicesCommand } = (await import(commandsUrl)) as {
  MODEL_SERVICES_STATE_EVENT: string;
  handleModelServicesCommand: (
    ctx: FakeCtx,
    service: Record<string, unknown>,
    payload: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
};
const { default: applyModelServices } = (await import(indexUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};

type Listener = (payload: Record<string, unknown>) => unknown;
interface FakeCtx {
  on(event: string, listener: Listener): () => void;
  emit(event: string, payload: Record<string, unknown>): void;
  [key: string]: unknown;
}

const KEY = ['sk', 'test', 'y'.repeat(20)].join('-');
const SERVICE: ModelService = {
  id: 'anthropic',
  name: 'Anthropic',
  type: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  models: ['claude-sonnet-5-5'],
  secretRef: 3,
  enabled: true,
};

function valuesOf(extra: Record<string, unknown> = {}) {
  return {
    [MODEL_SERVICES_SETTING_KEY]: serializeModelServices([SERVICE]),
    'feng.model': 'anthropic/claude-sonnet-5-5',
    ...extra,
  };
}

describe('风模型启动配置由插件算', () => {
  it('选了能用的模型：算出两位配置，明文留空', () => {
    const payload = buildFengLaunchPayload(valuesOf());
    expect(payload.op).toBe(FENG_LAUNCH_OP);
    expect(payload.op).toBe('fengLaunch');
    expect(payload.roles).toHaveLength(2);
    expect(payload.roles[0]).toEqual({
      role: 'feng',
      serviceId: SERVICE.id,
      api: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-5-5',
      apiKey: '',
    });
    // 管家没选就清掉那一位，派活时回落到风这个成员的。
    expect(payload.roles[1]).toBeNull();
    expect(JSON.stringify(payload)).not.toContain(KEY);
  });

  it('管家选了自己的模型：管家那一位单独算一份', () => {
    const payload = buildFengLaunchPayload(
      valuesOf({
        [MODEL_SERVICES_SETTING_KEY]: serializeModelServices([
          { ...SERVICE, models: ['claude-sonnet-5-5', 'claude-haiku-5-5'] },
        ]),
        'butler.model': 'anthropic/claude-haiku-5-5',
      }),
    );
    expect(payload.roles[1]).toMatchObject({
      role: 'butler',
      serviceId: SERVICE.id,
      model: 'claude-haiku-5-5',
      apiKey: '',
    });
  });

  it('没选、服务关了或选用认不出来：两位都清掉，走默认', () => {
    expect(buildFengLaunchPayload(valuesOf({ 'feng.model': '' })).roles).toEqual([null, null]);
    expect(
      buildFengLaunchPayload(
        valuesOf({
          [MODEL_SERVICES_SETTING_KEY]: serializeModelServices([{ ...SERVICE, enabled: false }]),
        }),
      ).roles,
    ).toEqual([null, null]);
    expect(
      buildFengLaunchPayload(
        valuesOf({
          [MODEL_SERVICES_SETTING_KEY]: serializeModelServices([
            { ...SERVICE, models: ['别家的模型'] },
          ]),
        }),
      ).roles,
    ).toEqual([null, null]);
  });

  it('命令经插件回状态，状态里没有明文', async () => {
    const states: { event: string; payload: Record<string, unknown> }[] = [];
    const ctx: FakeCtx = {
      on: () => () => undefined,
      emit(event, payload) {
        states.push({ event, payload });
      },
    };
    const service = {
      fengLaunch: vi.fn(() => Promise.resolve(buildFengLaunchPayload(valuesOf()))),
    };
    const state = await handleModelServicesCommand(ctx, service, { op: FENG_LAUNCH_OP });
    expect(service.fengLaunch).toHaveBeenCalledTimes(1);
    expect(state['ok']).toBe(true);
    expect(states.at(-1)?.event).toBe(MODEL_SERVICES_STATE_EVENT);
    const result = state['result'] as FengLaunchPayload;
    expect(result.roles[0]).toMatchObject({ model: 'claude-sonnet-5-5', apiKey: '' });
    expect(JSON.stringify(state)).not.toContain(KEY);
    expect(JSON.stringify(states)).not.toContain(KEY);
  });

  it('插件入口提供启动计算并接上命令', async () => {
    const values = valuesOf();
    const listeners = new Map<string, Listener>();
    const states: { event: string; payload: Record<string, unknown> }[] = [];
    const ctx: FakeCtx = {
      'settings:service': {
        all: () => Promise.resolve({ values }),
        setMany: () => Promise.resolve({ applied: [], rejected: [] }),
      },
      on(event, listener) {
        listeners.set(event, listener);
        return () => {
          listeners.delete(event);
        };
      },
      emit(event, payload) {
        states.push({ event, payload });
      },
    };
    const resources = {
      provide: () => ({ dispose: () => undefined }),
      askHost: () => Promise.resolve({ state: 'unconfigured', maskedTail: null }),
    };
    const dispose = applyModelServices(ctx, resources);
    const listener = listeners.get(MODEL_SERVICES_COMMAND_EVENT);
    expect(listener).toBeTypeOf('function');
    await listener?.({ op: FENG_LAUNCH_OP });
    const state = states.at(-1)?.payload;
    expect(state?.['op']).toBe(FENG_LAUNCH_OP);
    expect((state?.['result'] as FengLaunchPayload | undefined)?.roles[0]).toMatchObject({
      role: 'feng',
      serviceId: SERVICE.id,
      apiKey: '',
    });
    dispose();
    expect(listeners.get(MODEL_SERVICES_COMMAND_EVENT)).toBeUndefined();
  });
});
