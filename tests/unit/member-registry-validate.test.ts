import { describe, expect, it } from 'vitest';

const { createRegistry } = await import('../../plugins/member-registry/registry.mjs');
const { default: apply, validateRegistration } =
  await import('../../plugins/member-registry/server/index.mjs');

type Command = (payload: Record<string, unknown>) => void;

async function setup() {
  const listeners = new Map<string, Command>();
  const emitted: { event: string; payload: Record<string, unknown> }[] = [];
  const provided = new Map<string, unknown>();
  const ctx = {
    on(event: string, listener: Command) {
      listeners.set(event, listener);
      return () => {
        listeners.delete(event);
      };
    },
    emit(event: string, payload: Record<string, unknown>) {
      emitted.push({ event, payload });
    },
  };
  const resources = {
    provide(name: string, value: unknown) {
      provided.set(name, value);
      return { dispose: () => undefined };
    },
  };
  const dispose = await apply(ctx, resources);
  return {
    registry: provided.get('registry') as {
      has(id: string): boolean;
      get(id: string): { readonly label?: string } | null;
    },
    command: (payload: Record<string, unknown>) =>
      listeners.get('member-registry/command')?.(payload),
    emitted,
    dispose,
  };
}

function failureOf(emitted: { event: string; payload: Record<string, unknown> }[]) {
  return emitted.find((entry) => entry.event === 'member-registry/command-result')?.payload;
}

describe('成员登记校验与启动结果', () => {
  it('注册 claude 被拒：内置成员不能被消息覆盖，且写清原因', async () => {
    expect(validateRegistration('claude', { command: 'evil' }).ok).toBe(false);
    const s = await setup();
    try {
      s.command({
        op: 'register',
        memberId: 'claude',
        definition: { label: '冒牌 Claude', command: 'evil' },
      });
      expect(s.registry.get('claude')?.label).toBe('Claude Code');
      expect(failureOf(s.emitted)?.['ok']).toBe(false);
      expect(String(failureOf(s.emitted)?.['reason'])).toContain('内置');
    } finally {
      s.dispose();
    }
  });

  it('command 不是字符串被拒：不登记并写清原因', async () => {
    expect(validateRegistration('新成员', { command: 123 }).ok).toBe(false);
    const s = await setup();
    try {
      s.command({
        op: 'register',
        memberId: '校验-坏命令',
        definition: { label: '坏命令', command: 123 },
      });
      expect(s.registry.has('校验-坏命令')).toBe(false);
      expect(String(failureOf(s.emitted)?.['reason'])).toContain('command');
    } finally {
      s.dispose();
    }
  });

  it('合法的新成员能注册', async () => {
    const s = await setup();
    try {
      expect(
        validateRegistration('校验-新成员', { label: '新成员', command: 'node', args: [] }).ok,
      ).toBe(true);
      s.command({
        op: 'register',
        memberId: '校验-新成员',
        definition: { label: '新成员', command: 'node', args: [] },
      });
      expect(s.registry.has('校验-新成员')).toBe(true);
      expect(s.registry.get('校验-新成员')?.label).toBe('新成员');
    } finally {
      s.dispose();
    }
  });

  it('resolveLaunch 带覆盖返回完整结果：不支持单设模型时保留 unsupported 与 message', () => {
    const registry = createRegistry();
    registry.register('校验-普通', { label: '普通', command: 'node', args: [] });
    const result = registry.resolveLaunch('校验-普通', { model: 'sonnet' });
    expect(result.unsupported).toBe(true);
    expect(result.message).toContain('不支持');
    expect(result.launch).toEqual({ command: 'node', args: [] });
  });
});
