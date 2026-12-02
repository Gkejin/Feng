import { describe, expect, it } from 'vitest';
import type { ShellCommand } from './base-events';
import { createModelServicesForward } from './model-services-ipc-forward';

const VIEW = {
  services: [{ id: 'anthropic', name: 'Anthropic', secretRef: 1, enabled: true, models: [] }],
  problems: [],
  keys: { anthropic: { state: 'unconfigured', maskedTail: null } },
};

function payloadOf(command: ShellCommand | undefined): Record<string, unknown> {
  return (command as unknown as { payload: Record<string, unknown> }).payload;
}

/** 假 send 记住命令；插件那条状态由用例自己按 requestId 送进来。 */
function fakeSend(fail = false) {
  const sent: ShellCommand[] = [];
  const send = (command: ShellCommand): Promise<unknown> => {
    sent.push(command);
    if (fail) return Promise.reject(new Error('插件「model-services」不在清单里，命令没执行。'));
    return Promise.resolve({ plugins: [], states: {} });
  };
  return { send, sent };
}

/** 等到 send 真被调用（forward 里先建等待再发）。 */
async function sentOnce(fake: { sent: ShellCommand[] }): Promise<void> {
  for (let i = 0; i < 50 && fake.sent.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('界面模型服务通道转给插件', () => {
  it('save 转给插件，插件按 requestId 回的那条 result 原样交回界面', async () => {
    const fake = fakeSend();
    const forward = createModelServicesForward(fake.send);
    const pending = forward.forward({ op: 'save', service: { name: 'Anthropic' } });
    await sentOnce(fake);
    expect(fake.sent[0]).toMatchObject({
      type: 'plugin:event',
      pluginId: 'model-services',
      event: 'model-services/command',
    });
    const requestId = payloadOf(fake.sent[0])['requestId'];
    expect(typeof requestId).toBe('string');
    expect(payloadOf(fake.sent[0])).toMatchObject({ op: 'save' });

    expect(
      forward.acceptEvent({
        type: 'model-services/state',
        pluginId: 'model-services',
        op: 'save',
        ok: true,
        requestId,
        result: VIEW,
      }),
    ).toBe(true);
    await expect(pending).resolves.toEqual(VIEW);
  });

  it('别的 requestId、别的状态名、没回显 requestId 的都不认领', () => {
    const fake = fakeSend();
    const forward = createModelServicesForward(fake.send);
    expect(
      forward.acceptEvent({ type: 'model-services/state', pluginId: 'model-services', op: 'list' }),
    ).toBe(false);
    expect(
      forward.acceptEvent({
        type: 'model-services/state',
        pluginId: 'model-services',
        requestId: 'model-services-别人的',
        ok: true,
        result: VIEW,
      }),
    ).toBe(false);
    expect(
      forward.acceptEvent({
        type: 'knowledge/state',
        pluginId: 'model-services',
        requestId: 'model-services-别人的',
      }),
    ).toBe(false);
  });

  it('插件回 ok:false 时把插件给的错误文案抛给界面', async () => {
    const fake = fakeSend();
    const forward = createModelServicesForward(fake.send);
    const pending = forward.forward({ op: 'save' });
    await sentOnce(fake);
    forward.acceptEvent({
      type: 'model-services/state',
      pluginId: 'model-services',
      op: 'save',
      ok: false,
      requestId: payloadOf(fake.sent[0])['requestId'],
      error: '服务名称要是文字',
    });
    await expect(pending).rejects.toThrow('服务名称要是文字');
  });

  it('插件没开时给人话，不是基座错误码', async () => {
    const forward = createModelServicesForward(fakeSend(true).send);
    await expect(forward.forward({ op: 'list' })).rejects.toThrow('模型服务插件没开');
  });

  it('插件一直不回执时按超时收尾', async () => {
    const forward = createModelServicesForward(fakeSend().send, 10);
    await expect(forward.forward({ op: 'list' })).rejects.toThrow('模型服务插件没开');
  });
});
