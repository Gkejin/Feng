/**
 * 模型服务清单的密钥状态：某一条查不出来，只把这条标成 unknown 并记进 problems，
 * 其余照常返回，整页 list 不抛错。
 */
import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_CHAT_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  serializeModelServices,
} from '@feng/contracts';

const serverUrl = new URL('../../plugins/model-services/server/index.mjs', import.meta.url).href;
const { default: applyPlugin } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

interface Service {
  list(): Promise<Record<string, unknown>>;
}

const LISTED = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    type: 'anthropic' as const,
    baseUrl: 'https://api.anthropic.com/v1',
    models: ['claude-sonnet-5-5'],
    secretRef: 1,
    enabled: true,
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    type: 'openai-compatible' as const,
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3'],
    secretRef: 2,
    enabled: true,
  },
  {
    id: 'local',
    name: '本机模型',
    type: 'openai-compatible' as const,
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen3:8b'],
    secretRef: 3,
    enabled: false,
  },
];

function makeSettings() {
  return {
    all: () => ({
      values: { [MODEL_SERVICES_SETTING_KEY]: serializeModelServices(LISTED) },
      origins: {},
      changedDefaults: [],
      problems: [],
    }),
    setMany: () => ({ applied: [], rejected: [] }),
  };
}

/** 本体代办：点名的那几条服务查状态时抛错，其余照常回状态。 */
function makeAskHost(failingIds: readonly string[]) {
  return (capability: string, args: Record<string, unknown>): Promise<unknown> => {
    if (capability !== 'modelServicesSecret') {
      throw new Error(`插件要了没声明的宿主能力：${capability}`);
    }
    if (args['op'] !== 'status') {
      throw new Error(`代办不认识的操作：${String(args['op'])}`);
    }
    const serviceId = args['serviceId'];
    if (typeof serviceId === 'string' && failingIds.includes(serviceId)) {
      throw new Error('本体这会儿没回密钥状态');
    }
    return Promise.resolve(
      serviceId === 'anthropic'
        ? { state: 'available', maskedTail: '••••1234' }
        : { state: 'unconfigured', maskedTail: null },
    );
  };
}

async function listView(failingIds: readonly string[] = []): Promise<Record<string, unknown>> {
  let provided: Service | undefined;
  await applyPlugin(
    {},
    {
      settingsService: makeSettings(),
      provide(_name: string, value: Service) {
        provided = value;
        return { dispose: () => undefined };
      },
      askHost: makeAskHost(failingIds),
    },
  );
  if (provided === undefined) throw new Error('插件没有提供模型服务');
  return provided.list();
}

describe('模型服务清单查密钥状态', () => {
  it('有一条查不出来只标 unknown，三条照常返回', async () => {
    const view = await listView(['siliconflow']);
    const services = view['services'] as { id: string }[];
    expect(services.map((item) => item.id)).toEqual(['anthropic', 'siliconflow', 'local']);

    const keys = view['keys'] as Record<string, { state: string; maskedTail: string }>;
    expect(keys['siliconflow']).toEqual({ state: 'unknown', maskedTail: '' });
    expect(keys['anthropic']?.state).toBe('available');
    expect(keys['anthropic']?.maskedTail).toBe('••••1234');
    expect(keys['local']?.state).toBe('unconfigured');

    const problems = view['problems'] as string[];
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('硅基流动');
    expect(problems[0]).toContain('本体这会儿没回密钥状态');
  });

  it('都查得出来时 problems 里没有密钥状态的条目', async () => {
    const view = await listView();
    expect(view['services']).toHaveLength(3);
    expect(view['problems']).toEqual([]);
  });

  it('免密服务直接标 optional，不查密钥状态，并带出知识库对话模型', async () => {
    const local = {
      id: 'local',
      name: '本机模型',
      type: 'openai-compatible' as const,
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: ['qwen3:8b'],
      secretRef: 0,
      enabled: true,
    };
    let statusCalls = 0;
    let provided: Service | undefined;
    await applyPlugin(
      {},
      {
        settingsService: {
          all: () => ({
            values: {
              [MODEL_SERVICES_SETTING_KEY]: serializeModelServices([local]),
              [KNOWLEDGE_CHAT_SETTING_KEY]: 'feng',
            },
            origins: {},
            changedDefaults: [],
            problems: [],
          }),
          setMany: () => ({ applied: [], rejected: [] }),
        },
        provide(_name: string, value: Service) {
          provided = value;
          return { dispose: () => undefined };
        },
        askHost: () => {
          statusCalls += 1;
          throw new Error('免密服务不该查密钥状态');
        },
      },
    );
    if (provided === undefined) throw new Error('插件没有提供模型服务');

    const view = await provided.list();
    expect(statusCalls).toBe(0);
    expect(view['keys']).toEqual({ local: { state: 'optional', maskedTail: '' } });
    expect(view['problems']).toEqual([]);
    expect(view['knowledgeChatModel']).toBe('feng');
  });
});
