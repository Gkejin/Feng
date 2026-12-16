/**
 * 资料库主力模型的老值（走查 76、G4 留下）：老版本界面「和风一样」存的就是 feng，
 * 升级后照样认成「跟着风用的那个」；手改成 Feng、带空白的也认，空串仍是只查索引，服务里的模型原样。
 * 读的三处（契约读法、模型服务清单、设置页）用同一个 knowledgeChatChoiceOf，一条都不丢。
 */
import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_CHAT_REUSE_FENG,
  KNOWLEDGE_CHAT_SETTING_KEY,
  knowledgeChatChoiceOf,
  MODEL_SERVICES_SETTING_KEY,
  serializeModelServices,
} from '@feng/contracts';
import { listViewFrom } from '../../apps/ui/src/components/settings/ModelServices';

const serverUrl = new URL('../../plugins/model-services/server/index.mjs', import.meta.url).href;
const { default: applyPlugin } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

interface Service {
  list(): Promise<Record<string, unknown>>;
}

const LOCAL = {
  id: 'local',
  name: '本机模型',
  type: 'openai-compatible' as const,
  baseUrl: 'http://127.0.0.1:11434/v1',
  models: ['qwen3:8b'],
  secretRef: 0,
  enabled: true,
};

async function listWith(stored: unknown): Promise<Record<string, unknown>> {
  let provided: Service | undefined;
  const values: Record<string, unknown> = {
    [MODEL_SERVICES_SETTING_KEY]: serializeModelServices([LOCAL]),
  };
  if (stored !== undefined) values[KNOWLEDGE_CHAT_SETTING_KEY] = stored;
  await applyPlugin(
    {},
    {
      settingsService: {
        all: () => ({ values, origins: {}, changedDefaults: [], problems: [] }),
        setMany: () => ({ applied: [], rejected: [] }),
      },
      provide(_name: string, value: Service) {
        provided = value;
        return { dispose: () => undefined };
      },
      askHost: () => {
        throw new Error('免密服务不该查密钥状态');
      },
    },
  );
  if (provided === undefined) throw new Error('插件没有提供模型服务');
  return provided.list();
}

describe('资料库主力模型的老值', () => {
  it('契约读法：老的 feng 原样；大小写、空白不同也认成 feng；没存过按出厂值', () => {
    expect(KNOWLEDGE_CHAT_REUSE_FENG).toBe('feng');
    expect(knowledgeChatChoiceOf('feng')).toBe('feng');
    expect(knowledgeChatChoiceOf(' Feng ')).toBe('feng');
    expect(knowledgeChatChoiceOf('FENG')).toBe('feng');
    expect(knowledgeChatChoiceOf(undefined)).toBe('feng');
    expect(knowledgeChatChoiceOf(null)).toBe('feng');
    expect(knowledgeChatChoiceOf(3)).toBe('feng');
  });

  it('契约读法：空串仍是只查索引，服务里的模型原样交回', () => {
    expect(knowledgeChatChoiceOf('')).toBe('');
    expect(knowledgeChatChoiceOf('   ')).toBe('');
    expect(knowledgeChatChoiceOf('local/qwen3:8b')).toBe('local/qwen3:8b');
    expect(knowledgeChatChoiceOf(' local/qwen3:8b ')).toBe('local/qwen3:8b');
  });

  it('模型服务清单：存着老写法的，交给界面的是 feng', async () => {
    expect((await listWith('feng'))['knowledgeChatModel']).toBe('feng');
    expect((await listWith(' Feng'))['knowledgeChatModel']).toBe('feng');
    expect((await listWith(''))['knowledgeChatModel']).toBe('');
    expect((await listWith('local/qwen3:8b'))['knowledgeChatModel']).toBe('local/qwen3:8b');
  });

  it('设置页：清单里的值再收一遍，下拉选中「跟着风用的那个」那一项', () => {
    expect(listViewFrom({ knowledgeChatModel: 'Feng' }).knowledgeChatModel).toBe(
      KNOWLEDGE_CHAT_REUSE_FENG,
    );
    expect(listViewFrom({ knowledgeChatModel: '' }).knowledgeChatModel).toBe('');
    expect(listViewFrom({}).knowledgeChatModel).toBe(KNOWLEDGE_CHAT_REUSE_FENG);
  });
});
