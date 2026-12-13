import { describe, expect, it, vi } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
} from '../../packages/agent-core/node_modules/@earendil-works/pi-ai/dist/index.js';
import { createButlerRuntime } from '../../plugins/butler/server/index.mjs';

const TEST_PLAINTEXT = 'unit-test-plain-1234';

type FakeMessage = Omit<AssistantMessage, 'stopReason'> & {
  stopReason: 'stop';
};

interface RuntimeWithSecret {
  state: {
    secretState: string;
    lastError: string;
    lastResult: string;
  };
  handleCommand: (payload: unknown) => Promise<void>;
  dispose: () => void;
  hasActiveSecret: () => boolean;
}

function assistantMessage(): FakeMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'done' }],
    api: 'openai-completions',
    provider: 'fake-local',
    model: 'fake-model',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  };
}

type FakeStreamFn = (...args: unknown[]) => AssistantMessageEventStream;

function streamOf(onCall?: (apiKey: string | undefined, active: boolean) => void): FakeStreamFn {
  return (...args: unknown[]) => {
    const options = args[2] as { apiKey?: string } | undefined;
    onCall?.(options?.apiKey, false);
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: 'start', partial: { ...assistantMessage(), content: [] } });
      stream.push({ type: 'done', reason: 'stop', message: assistantMessage() });
    });
    return stream;
  };
}

function createHarness(
  streamFn: FakeStreamFn,
  take: (nonce: string) => unknown = () => ({ ok: false, reason: 'nonce-invalid' }),
) {
  const emitted: unknown[] = [];
  const ctx = { emit: vi.fn((_event: string, payload: unknown) => emitted.push(payload)) };
  const service = { take: vi.fn(take) };
  const runtime = createButlerRuntime(ctx, {
    providerConfigs: [
      {
        name: 'fake-openai',
        type: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:0/v1',
        model: 'fake-model',
        secretRef: 1,
      },
    ],
    butlerStreamFn: streamFn,
    butlerSecretService: service,
  }) as unknown as RuntimeWithSecret;
  return { ctx, runtime, service, emitted };
}

async function settle() {
  for (let index = 0; index < 20; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function assertNoPlaintext(emitted: unknown[], runtime: RuntimeWithSecret, output = ''): void {
  const dump = `${JSON.stringify(emitted)}\n${JSON.stringify(runtime.state)}\n${output}`;
  expect(dump).not.toContain(TEST_PLAINTEXT);
}

describe('GJ6b 管家插件一次性明文', () => {
  it('正常路径：领到明文调用模型，循环结束后清空', async () => {
    let seenKey: string | undefined;
    let seenActive = false;
    let runtimeRef: RuntimeWithSecret | null = null;
    const streamFn = streamOf((apiKey) => {
      seenKey = apiKey;
      seenActive = runtimeRef?.hasActiveSecret() ?? false;
    });
    const { runtime, service, emitted } = createHarness(streamFn, (nonce) => {
      expect(nonce).toBe('nonce-1');
      return { ok: true, plaintext: TEST_PLAINTEXT, providerType: 'openai-compatible' };
    });
    runtimeRef = runtime;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await runtime.handleCommand({
      op: 'ask',
      question: '你好',
      provider: 'fake-openai',
      secretNonce: 'nonce-1',
    });
    await settle();

    expect(service.take).toHaveBeenCalledOnce();
    expect(seenKey).toBe(TEST_PLAINTEXT);
    expect(seenActive).toBe(true);
    expect(runtime.hasActiveSecret()).toBe(false);
    expect(runtime.state.secretState).toBe('available');
    assertNoPlaintext(
      emitted,
      runtime,
      [...logSpy.mock.calls, ...errorSpy.mock.calls].map((call) => call.join(' ')).join('\n'),
    );
    logSpy.mockRestore();
    errorSpy.mockRestore();
    runtime.dispose();
  });

  it.each([
    ['unconfigured', '未配置'],
    ['undecryptable', '解不开'],
    ['shell-unavailable', '外壳没响应'],
  ])('拿不到明文（%s）时写中文原因，不调模型', async (state, reason) => {
    const calls = vi.fn(() => {
      throw new Error('不应调用模型');
    });
    const { runtime, service, emitted } = createHarness(calls);
    await runtime.handleCommand({
      op: 'ask',
      question: '你好',
      secretError: { state, message: '外壳给的中文原因' },
    });
    await settle();

    expect(calls).not.toHaveBeenCalled();
    expect(service.take).not.toHaveBeenCalled();
    expect(runtime.state.secretState).toBe(state);
    expect(runtime.state.lastError).toContain(reason);
    expect(runtime.state.lastResult).toContain('没有调用模型');
    assertNoPlaintext(emitted, runtime);
    runtime.dispose();
  });

  it.each([
    ['nonce-invalid', '已被使用'],
    ['nonce-expired', '过期'],
  ])('随机数%s后再用被拒，不调模型', async (reason, message) => {
    const calls = vi.fn(() => {
      throw new Error('不应调用模型');
    });
    const { runtime, emitted } = createHarness(calls, () => ({
      ok: false,
      reason,
    }));
    await runtime.handleCommand({ op: 'ask', question: '你好', secretNonce: 'used-once' });
    await settle();

    expect(calls).not.toHaveBeenCalled();
    expect(runtime.state.secretState).toBe(reason);
    expect(runtime.state.lastError).toContain(message);
    assertNoPlaintext(emitted, runtime);
    runtime.dispose();
  });
});
