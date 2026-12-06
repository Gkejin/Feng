// 覆盖：member-feng、member-claude 两个成员的成员入口定位（FENG_PLUGINS_ROOT / 源码相对路径），
// 以及风命令行入口（有构建版 cli.mjs 用构建版、没有退回源码 cli.ts）
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface LaunchModule {
  readonly ACP_AGENT_ENTRY: string;
  readonly buildFengLaunch?: (options?: Record<string, unknown>) => { args: string[] };
  readonly buildMemberLaunch?: (options?: Record<string, unknown>) => { args: string[] };
}

const memberFengUrl = new URL('../../plugins/member-feng/launch.mjs', import.meta.url).href;
const fengAcpAgentUrl = new URL('../../plugins/member-feng/agent/acp-agent.mjs', import.meta.url)
  .href;
const memberClaudeUrl = new URL('../../plugins/member-claude/launch.mjs', import.meta.url).href;
/** 仓库里的插件根，等价于基座启动时写进 FENG_PLUGINS_ROOT 的插件根。 */
const pluginsRoot = fileURLToPath(new URL('../../plugins/', import.meta.url));

const savedRoot = process.env['FENG_PLUGINS_ROOT'];
/** 风命令行入口在模块加载时按当时的 FENG_PLUGINS_ROOT 算出来。 */
interface AcpAgentModule {
  readonly FENG_CLI: string;
}

async function loadAcpAgent(): Promise<AcpAgentModule> {
  vi.resetModules();
  const loaded: unknown = await import(fengAcpAgentUrl);
  return loaded as AcpAgentModule;
}

/** 源码里的风命令行入口：开发态、以及插件根旁没有构建产物时该退回的那份。 */
const sourceFengCli = fileURLToPath(new URL('../../apps/风/src/cli.ts', import.meta.url));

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

describe('风命令行入口定位（构建版优先，退回源码）', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** 按打包版布局造一个临时插件根：build/bundle/plugins 旁边才有 build/bundle/apps/风/cli.mjs。 */
  function tempPluginsRoot(withBuiltCli: boolean): string {
    const temp = mkdtempSync(join(tmpdir(), 'feng-cli-'));
    tempDirs.push(temp);
    const pluginsRoot = join(temp, 'plugins');
    mkdirSync(pluginsRoot, { recursive: true });
    if (withBuiltCli) {
      const builtDir = join(temp, 'apps', '风');
      mkdirSync(builtDir, { recursive: true });
      writeFileSync(join(builtDir, 'cli.mjs'), '');
    }
    return pluginsRoot;
  }

  it('插件根旁边有构建版 cli.mjs：用构建版', async () => {
    const pluginsRoot = tempPluginsRoot(true);
    process.env['FENG_PLUGINS_ROOT'] = pluginsRoot;

    const agent = await loadAcpAgent();
    expect(agent.FENG_CLI).toBe(join(pluginsRoot, '..', 'apps', '风', 'cli.mjs'));
    expect(existsSync(agent.FENG_CLI)).toBe(true);
  });

  it('插件根旁边没有构建版：退回源码 cli.ts', async () => {
    process.env['FENG_PLUGINS_ROOT'] = tempPluginsRoot(false);

    const agent = await loadAcpAgent();
    expect(agent.FENG_CLI).toBe(sourceFengCli);
    expect(existsSync(agent.FENG_CLI)).toBe(true);
  });

  it('没设插件根：退回源码 cli.ts', async () => {
    delete process.env['FENG_PLUGINS_ROOT'];

    const agent = await loadAcpAgent();
    expect(agent.FENG_CLI).toBe(sourceFengCli);
    expect(existsSync(agent.FENG_CLI)).toBe(true);
  });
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
