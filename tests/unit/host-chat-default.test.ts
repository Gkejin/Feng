import type {} from './dispatch-rules-chat-default.test.tsx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function fakeApp() {
  let plugin: ((event: Record<string, unknown>) => void) | null = null;
  const dispatchRulesCommand = vi.fn(() => Promise.resolve({}));
  const onPluginEvent = vi.fn((listener: (event: Record<string, unknown>) => void) => {
    plugin = listener;
    return () => {
      plugin = null;
    };
  });
  vi.stubGlobal('window', { fengApp: { dispatchRulesCommand, onPluginEvent } });
  return {
    dispatchRulesCommand,
    onPluginEvent,
    emit(event: Record<string, unknown>): void {
      plugin?.(event);
    },
  };
}

function stateEvent(chatDefaultTarget: string): Record<string, unknown> {
  return {
    type: 'dispatch-rules/state',
    pluginId: 'dispatch-rules',
    state: { op: 'get', rules: { chatDefaultTarget } },
  };
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('宿主：没点名时发给谁', () => {
  it('挂上监听先收到风，只问一次后台', async () => {
    const app = fakeApp();
    const { onChatDefaultTarget } = await import('../../apps/ui/src/host/index');
    const got: string[] = [];
    const off = onChatDefaultTarget((id) => got.push(id));
    expect(got).toEqual(['feng']);
    expect(app.dispatchRulesCommand).toHaveBeenCalledTimes(1);
    expect(app.dispatchRulesCommand).toHaveBeenCalledWith({ op: 'get' });
    expect(app.onPluginEvent).toHaveBeenCalledTimes(1);
    off();
  });

  it('规则里换了人就通知每个监听，没换不通知', async () => {
    const app = fakeApp();
    const { onChatDefaultTarget } = await import('../../apps/ui/src/host/index');
    const first: string[] = [];
    const second: string[] = [];
    const offFirst = onChatDefaultTarget((id) => first.push(id));
    const offSecond = onChatDefaultTarget((id) => second.push(id));
    app.emit(stateEvent('feng'));
    expect(first).toEqual(['feng']);
    expect(second).toEqual(['feng']);
    app.emit(stateEvent('claude'));
    expect(first).toEqual(['feng', 'claude']);
    expect(second).toEqual(['feng', 'claude']);
    expect(app.onPluginEvent).toHaveBeenCalledTimes(1);
    offFirst();
    offSecond();
  });
});
