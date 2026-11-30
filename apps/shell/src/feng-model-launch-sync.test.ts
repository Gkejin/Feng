import { describe, expect, it } from 'vitest';
import { FENG_MODEL_LAUNCH_PATH, serializeModelServices, type ModelService } from '@feng/contracts';
import { syncFengModelLaunch } from './feng-model-launch-sync';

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

function harness(values: Record<string, unknown>, revealOk = true, status = 200) {
  const calls: { url: string; method: string; body: string | undefined }[] = [];
  const deps = {
    getSettings: () => Promise.resolve({ values }),
    secretReveal: () =>
      Promise.resolve(
        revealOk
          ? ({ ok: true, plaintext: KEY, providerType: 'anthropic' } as const)
          : ({ ok: false, state: 'unconfigured' } as const),
      ),
    fetch: ((url: string, init: RequestInit) => {
      calls.push({
        url,
        method: String(init.method),
        body: typeof init.body === 'string' ? init.body : undefined,
      });
      return Promise.resolve(new Response('{}', { status }));
    }) as unknown as typeof fetch,
    port: 4321,
    token: 't'.repeat(64),
  };
  return { deps, calls };
}

describe('把风成员选的模型推给基座', () => {
  it('选了能用的模型：PUT 一份带密钥的启动配置', async () => {
    const { deps, calls } = harness({
      'models.services': serializeModelServices([SERVICE]),
      'feng.model': 'anthropic/claude-sonnet-5-5',
    });
    expect(await syncFengModelLaunch(deps)).toBe('set');
    // 风这个成员、当管家两位各推一份；管家没选就清掉它那一位，派活时回落到风这个成员的。
    expect(calls).toHaveLength(2);
    const feng = calls.find((call) => call.url.endsWith('?role=feng'));
    expect(feng?.url).toBe(`http://127.0.0.1:4321${FENG_MODEL_LAUNCH_PATH}?role=feng`);
    expect(feng?.method).toBe('PUT');
    expect(JSON.parse(feng?.body ?? '{}')).toEqual({
      api: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-5-5',
      apiKey: KEY,
    });
    expect(calls.find((call) => call.url.endsWith('?role=butler'))?.method).toBe('DELETE');
  });

  it('管家选了自己的模型：管家那一位单独推一份', async () => {
    const { deps, calls } = harness({
      'models.services': serializeModelServices([
        { ...SERVICE, models: ['claude-sonnet-5-5', 'claude-haiku-5-5'] },
      ]),
      'feng.model': 'anthropic/claude-sonnet-5-5',
      'butler.model': 'anthropic/claude-haiku-5-5',
    });
    expect(await syncFengModelLaunch(deps)).toBe('set');
    const butler = calls.find((call) => call.url.endsWith('?role=butler'));
    expect(butler?.method).toBe('PUT');
    expect(JSON.parse(butler?.body ?? '{}')).toMatchObject({ model: 'claude-haiku-5-5' });
  });

  it('没选、服务关了或密钥解不开：DELETE 清掉，风走默认', async () => {
    const none = harness({
      'models.services': serializeModelServices([SERVICE]),
      'feng.model': '',
    });
    expect(await syncFengModelLaunch(none.deps)).toBe('cleared');
    expect(none.calls[0]?.method).toBe('DELETE');

    const off = harness({
      'models.services': serializeModelServices([{ ...SERVICE, enabled: false }]),
      'feng.model': 'anthropic/claude-sonnet-5-5',
    });
    expect(await syncFengModelLaunch(off.deps)).toBe('cleared');

    const noKey = harness(
      {
        'models.services': serializeModelServices([SERVICE]),
        'feng.model': 'anthropic/claude-sonnet-5-5',
      },
      false,
    );
    expect(await syncFengModelLaunch(noKey.deps)).toBe('cleared');
    expect(noKey.calls[0]?.body).toBeUndefined();
  });

  it('基座没收下只回 failed，不抛错', async () => {
    const { deps } = harness(
      {
        'models.services': serializeModelServices([SERVICE]),
        'feng.model': 'anthropic/claude-sonnet-5-5',
      },
      true,
      500,
    );
    expect(await syncFengModelLaunch(deps)).toBe('failed');
  });
});
