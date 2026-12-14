import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

interface McpServer {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

interface PlanStartApi {
  mcpServersFor(payload: Record<string, unknown>, prompt?: string): McpServer[];
}

const planStartModule = (await import(
  new URL('../../plugins/dispatch/server/plan-start.mjs', import.meta.url).href
)) as {
  createPlanStart: (shared: Record<string, unknown>) => PlanStartApi;
};
const myResources = (await import(
  new URL('../../plugins/my-resources/server/index.mjs', import.meta.url).href
)) as { default: (ctx: unknown, resources: Record<string, unknown>) => () => void };

const MY_RESOURCES_SERVICE = 'my-resources:service';
const PLUGIN_DIR = fileURLToPath(new URL('../../plugins/my-resources', import.meta.url));
const temps: string[] = [];

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** 真起「我的资源」插件，把它登记的服务交给派活那边的 reflect.get。 */
function bootMyResources(): { services: Map<string, unknown>; stop: () => void } {
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-dispatch-my-resources-'));
  temps.push(dataDir);
  const capabilities = createPluginCapabilities('my-resources', { pluginDir: PLUGIN_DIR, dataDir });
  const services = new Map<string, unknown>();
  const ctx = {
    on: () => () => undefined,
    emit: () => undefined,
    effect: () => undefined,
    fs: (scope?: { allow?: string[]; readonlyAllow?: string[] }) => capabilities.fs(scope),
  };
  const dispose = myResources.default(ctx, {
    dataDir,
    pluginDir: PLUGIN_DIR,
    timer: {
      setTimeout: () => ({ dispose: () => undefined }),
      setInterval: () => ({ dispose: () => undefined }),
    },
    provide: (name: string, service: unknown) => {
      services.set(`my-resources:${name}`, service);
      return { dispose: () => services.delete(`my-resources:${name}`) };
    },
  });
  return { services, stop: dispose };
}

function planStart(role: string, services: Map<string, unknown>): PlanStartApi {
  return planStartModule.createPlanStart({
    state: { mcpServerName: 'feng-task' },
    resources: { pluginDir: 'D:/fake/plugins/dispatch' },
    ctx: { reflect: { get: (name: string) => services.get(name) } },
    MY_RESOURCES_SERVICE,
    taskMcpRoleOf: () => role,
    durationFromResources: (_key: string, fallback: number) => fallback,
  });
}

const payload = { basePort: '12345', baseToken: 'test-token', memberId: 'feng', sessionId: 's1' };

describe('派活起会话时挂「查资源」', () => {
  it('直接对话的成员和主会话挂上，启动配置照插件给的来', () => {
    const plugin = bootMyResources();
    for (const role of ['member', 'scheduler']) {
      const servers = planStart(role, plugin.services).mcpServersFor(payload);
      const found = servers.filter((item) => item.name === 'my-resources');
      expect(found).toHaveLength(1);
      expect(found[0]?.args?.[0]).toBe(join(PLUGIN_DIR, 'mcp', 'server.mjs'));
      expect(found[0]?.env?.['FENG_MY_RESOURCES_FILE']).toMatch(/我的资源\.json$/u);
    }
    plugin.stop();
  });

  it('任务中心派出去的辅助蜂群不挂', () => {
    const plugin = bootMyResources();
    const servers = planStart('executor', plugin.services).mcpServersFor(payload);
    expect(servers.map((item) => item.name)).not.toContain('my-resources');
    plugin.stop();
  });

  it('插件关掉或没装时不挂，也不挡别的', () => {
    const plugin = bootMyResources();
    const held = plugin.services.get(MY_RESOURCES_SERVICE);
    plugin.stop();
    const afterStop = planStart('member', new Map([[MY_RESOURCES_SERVICE, held]])).mcpServersFor(
      payload,
    );
    expect(afterStop.map((item) => item.name)).toEqual(['feng-task']);
    const none = planStart('member', new Map()).mcpServersFor(payload);
    expect(none.map((item) => item.name)).toEqual(['feng-task']);
  });
});
