// 覆盖：member-feng、member-claude 两个成员的成员入口定位（FENG_PLUGINS_ROOT / 源码相对路径）
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface LaunchModule {
  readonly ACP_AGENT_ENTRY: string;
  readonly buildFengLaunch?: (options?: Record<string, unknown>) => { args: string[] };
  readonly buildMemberLaunch?: (options?: Record<string, unknown>) => { args: string[] };
}

const memberFengUrl = new URL('../../plugins/member-feng/launch.mjs', import.meta.url).href;
const memberClaudeUrl = new URL('../../plugins/member-claude/launch.mjs', import.meta.url).href;
/** 仓库里的插件根，等价于基座启动时写进 FENG_PLUGINS_ROOT 的插件根。 */
const pluginsRoot = fileURLToPath(new URL('../../plugins/', import.meta.url));

const savedRoot = process.env['FENG_PLUGINS_ROOT'];

/** 每次重新求值模块：入口是在本模块加载时按当时的环境变量算出来的。 */
async function loadLaunch(url: string): Promise<LaunchModule> {
  vi.resetModules();
  const loaded: unknown = await import(url);
  return loaded as LaunchModule;
}

afterEach(() => {
  if (savedRoot === undefined) {
    delete process.env['FENG_PLUGINS_ROOT'];
  } else {
    process.env['FENG_PLUGINS_ROOT'] = savedRoot;
  }
});

describe('成员 ACP 端入口定位（FENG_PLUGINS_ROOT）', () => {
  it('设了 FENG_PLUGINS_ROOT：风与 Claude 的入口都指向插件根下的 agent/acp-agent.mjs', async () => {
    process.env['FENG_PLUGINS_ROOT'] = pluginsRoot;

    const feng = await loadLaunch(memberFengUrl);
    expect(feng.ACP_AGENT_ENTRY).toBe(join(pluginsRoot, 'member-feng', 'agent', 'acp-agent.mjs'));
    expect(existsSync(feng.ACP_AGENT_ENTRY)).toBe(true);

    const claude = await loadLaunch(memberClaudeUrl);
    expect(claude.ACP_AGENT_ENTRY).toBe(
      join(pluginsRoot, 'member-claude', 'agent', 'acp-agent.mjs'),
    );
    expect(existsSync(claude.ACP_AGENT_ENTRY)).toBe(true);
  });

  it('设了 FENG_PLUGINS_ROOT：成员启动参数用的是插件根下的这份入口', async () => {
    process.env['FENG_PLUGINS_ROOT'] = pluginsRoot;

    const feng = await loadLaunch(memberFengUrl);
    expect(feng.buildFengLaunch?.({}).args).toEqual([feng.ACP_AGENT_ENTRY]);

    const claude = await loadLaunch(memberClaudeUrl);
    expect(claude.buildMemberLaunch?.({}).args).toEqual([claude.ACP_AGENT_ENTRY]);
  });

  it('没设 FENG_PLUGINS_ROOT：退回按源码相对路径找的同一份文件', async () => {
    delete process.env['FENG_PLUGINS_ROOT'];

    const feng = await loadLaunch(memberFengUrl);
    expect(feng.ACP_AGENT_ENTRY).toBe(
      fileURLToPath(new URL('../../plugins/member-feng/agent/acp-agent.mjs', import.meta.url)),
    );
    expect(existsSync(feng.ACP_AGENT_ENTRY)).toBe(true);

    const claude = await loadLaunch(memberClaudeUrl);
    expect(claude.ACP_AGENT_ENTRY).toBe(
      fileURLToPath(new URL('../../plugins/member-claude/agent/acp-agent.mjs', import.meta.url)),
    );
    expect(existsSync(claude.ACP_AGENT_ENTRY)).toBe(true);
  });

  it('设的插件根下没有这份插件：同样退回源码相对路径', async () => {
    process.env['FENG_PLUGINS_ROOT'] = join(pluginsRoot, '没有这个插件根');

    const feng = await loadLaunch(memberFengUrl);
    expect(feng.ACP_AGENT_ENTRY).toBe(
      fileURLToPath(new URL('../../plugins/member-feng/agent/acp-agent.mjs', import.meta.url)),
    );

    const claude = await loadLaunch(memberClaudeUrl);
    expect(claude.ACP_AGENT_ENTRY).toBe(
      fileURLToPath(new URL('../../plugins/member-claude/agent/acp-agent.mjs', import.meta.url)),
    );
  });

  it('FENG_PLUGINS_ROOT 是空串或空白：按没设处理', async () => {
    process.env['FENG_PLUGINS_ROOT'] = '   ';

    const claude = await loadLaunch(memberClaudeUrl);
    expect(claude.ACP_AGENT_ENTRY).toBe(
      fileURLToPath(new URL('../../plugins/member-claude/agent/acp-agent.mjs', import.meta.url)),
    );
  });
});
