import { describe, expect, it } from 'vitest';

interface McpServer {
  name: string;
  url?: string;
  [key: string]: unknown;
}

interface PlanStartApi {
  mcpServersFor(payload: Record<string, unknown>, prompt?: string): McpServer[];
}

async function planStartForExecutor(): Promise<PlanStartApi> {
  // @ts-expect-error 插件入口是普通 .mjs，没有单独的声明文件。
  const module = (await import('../../plugins/dispatch/server/plan-start.mjs')) as unknown as {
    createPlanStart: (shared: Record<string, unknown>) => PlanStartApi;
  };
  return module.createPlanStart({
    state: { mcpServerName: 'feng-task' },
    resources: { pluginDir: 'D:/fake/plugins/dispatch' },
    taskMcpRoleOf: () => 'executor',
    durationFromResources: (_key: string, fallback: number) => fallback,
  });
}

const payload = {
  basePort: '12345',
  baseToken: 'test-token',
  memberId: 'feng',
  sessionId: 'm9-test',
};

describe('内置派活按卡接 DeepWiki', () => {
  it('卡里写了 DeepWiki（不分大小写）就挂上，标题或正文命中都算', async () => {
    const planStart = await planStartForExecutor();
    const byTitle = planStart.mcpServersFor(
      { ...payload, title: '看这个开源仓库，先用 DeepWiki' },
      '【任务中心】普通正文',
    );
    expect(byTitle).toContainEqual({
      name: 'deepwiki',
      url: 'https://mcp.deepwiki.com/mcp',
    });

    const byBody = planStart.mcpServersFor(
      { ...payload, title: '普通标题' },
      '步骤：先查 deepwiki 上的项目说明',
    );
    expect(byBody).toContainEqual({
      name: 'deepwiki',
      url: 'https://mcp.deepwiki.com/mcp',
    });

    const upper = planStart.mcpServersFor(
      { ...payload, title: '普通标题' },
      '补充：用 DEEPWIKI 查架构',
    );
    expect(upper).toContainEqual({
      name: 'deepwiki',
      url: 'https://mcp.deepwiki.com/mcp',
    });
  });

  it('没写 DeepWiki 的卡不挂', async () => {
    const planStart = await planStartForExecutor();
    const servers = planStart.mcpServersFor(
      { ...payload, title: '改一个本地设置' },
      '只改 plugins/health，不查外部资料',
    );
    expect(servers.map((item) => item.name)).not.toContain('deepwiki');
  });

  it('标题和正文都写了也只加一份', async () => {
    const planStart = await planStartForExecutor();
    const servers = planStart.mcpServersFor(
      { ...payload, title: 'DeepWiki 查项目' },
      '再用 deepwiki 核对一遍',
    );
    expect(servers.filter((item) => item.name === 'deepwiki')).toHaveLength(1);
  });
});
