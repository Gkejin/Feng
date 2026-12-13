import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  MAGPIE_PLUGIN_DIR_NAME,
  ensureMagpieAgentPlugin,
  magpieAgentPluginFiles,
} from '../../plugins/magpie-agent/files.mjs';

/** 只在内存里记文件的受限文件接口，数写了几次。 */
function memoryFs() {
  const files = new Map<string, string>();
  let writes = 0;
  return {
    files,
    writes: () => writes,
    mkdir: () => Promise.resolve(),
    exists: (path: string) => Promise.resolve(files.has(path)),
    readText: (path: string) => Promise.resolve(files.get(path) ?? ''),
    writeTextAtomic: (path: string, text: string) => {
      writes += 1;
      files.set(path, text);
      return Promise.resolve();
    },
  };
}

interface ConnectArg {
  readonly gateway?: { readonly url?: string; readonly v1?: string; readonly key?: string };
  readonly model?: string;
}

interface GeneratedAgentModule {
  readonly connect: (arg: ConnectArg) => Record<string, string>;
  readonly agent: {
    readonly ua?: string[];
    readonly icon?: string;
    readonly library?: { readonly mcp?: string; readonly mcpFormat?: string };
  };
}

/**
 * 生成的 feng.agent.js 是纯 ESM，不 import 任何东西：去掉 export 后在独立上下文里求值，
 * 直接拿到 agent 和 connect，免得写临时文件。
 */
function loadAgentModule(code: string): GeneratedAgentModule {
  const body = `(function () {\n${code.replace(/^export /gm, '')}\nreturn { agent, connect };\n})()`;
  return runInNewContext(body) as GeneratedAgentModule;
}

describe('Magpie 换模型插件', () => {
  it('package.json 指向 agent 文件，路径写成正斜杠并带上风的设置文件', () => {
    const files = magpieAgentPluginFiles('D:\\数据\\设置\\风');
    const pkg = JSON.parse(files['package.json'] ?? '') as { magpie: { agent: string } };
    expect(pkg.magpie.agent).toBe('./feng.agent.js');
    const agent = files['feng.agent.js'] ?? '';
    expect(agent).toContain('config: "D:/数据/设置/风/设置.json"');
    expect(agent).toContain('dir: "D:/数据/设置/风"');
    expect(agent).toContain('model: "模型.模型名"');
    // 地址优先取 gateway.v1，没有才退回 gateway.url。
    expect(agent).toContain('gateway.v1');
    expect(agent).toContain('gateway.url');
    expect(agent).not.toContain('\\');
    // 服务和接口也一起写：用户改过这两项时，Magpie 接管后风照样按 Magpie 网关发请求。
    expect(agent).toContain('"模型.服务": "magpie"');
    expect(agent).toContain('"模型.接口": "anthropic-messages"');
  });

  it('id 不撞 Magpie 自带的智能体', () => {
    const agent = magpieAgentPluginFiles('/x')['feng.agent.js'] ?? '';
    expect(agent).toMatch(/id: "feng"/);
  });

  it('写进风的家，内容没变不重写', async () => {
    const fs = memoryFs();
    const dir = await ensureMagpieAgentPlugin(fs, 'D:/家/风/');
    expect(dir).toBe(`D:/家/风/${MAGPIE_PLUGIN_DIR_NAME}`);
    expect(fs.writes()).toBe(2);
    await ensureMagpieAgentPlugin(fs, 'D:/家/风');
    expect(fs.writes()).toBe(2);
    expect(fs.files.get(`${dir}/package.json`)).toContain('feng-magpie-agent');
  });

  it('用 gateway.v1 当模型地址，去掉风自己会补的 /v1，避免拼成 /v1/v1', () => {
    const { connect } = loadAgentModule(magpieAgentPluginFiles('/x')['feng.agent.js'] ?? '');
    const config = connect({
      gateway: { url: 'http://127.0.0.1:3425', v1: 'http://127.0.0.1:3425/v1', key: 'sk-local' },
      model: 'group/group',
    });
    // 风按 Anthropic 接口发请求时会自己拼 /v1/messages，地址里不能再留 /v1。
    expect(config['模型.地址']).toBe('http://127.0.0.1:3425');
    expect(config['模型.地址']).not.toContain('/v1');
    expect(config['模型.模型名']).toBe('group/group');
    expect(config['模型.密钥']).toBe('sk-local');
    expect(config['模型.服务']).toBe('magpie');
    expect(config['模型.接口']).toBe('anthropic-messages');
    // 两项不一致时优先取 v1，证明读的是 gateway.v1 而不是 gateway.url。
    const preferred = connect({
      gateway: { url: 'http://a.invalid', v1: 'http://b.invalid/v1', key: 'k' },
      model: 'm',
    });
    expect(preferred['模型.地址']).toBe('http://b.invalid');
  });

  it('缺 model、网关地址或 gateway.key 时抛错，不往设置里写 undefined', () => {
    const { connect } = loadAgentModule(magpieAgentPluginFiles('/x')['feng.agent.js'] ?? '');
    expect(() => connect({ gateway: { v1: 'http://127.0.0.1:3425/v1', key: 'k' } })).toThrow(
      'model',
    );
    expect(() => connect({ model: 'm', gateway: { key: 'k' } })).toThrow('地址');
    expect(() => connect({ model: 'm', gateway: { url: 'http://127.0.0.1:3425' } })).toThrow(
      'gateway.key',
    );
    // 三项齐全时每一项都是实值，不会写进 undefined。
    const config = connect({
      gateway: { url: 'http://127.0.0.1:3425', key: 'k' },
      model: 'm',
    });
    for (const value of Object.values(config)) expect(value).not.toBeUndefined();
  });

  it('生成的 agent 带图标和 ua', () => {
    const code = magpieAgentPluginFiles('/x')['feng.agent.js'] ?? '';
    expect(code).toContain('icon: "data:image/png;base64,');
    expect(code).toContain('ua: ["feng", "magpie-feng"]');
    const { agent } = loadAgentModule(code);
    expect(agent.ua).toEqual(['feng', 'magpie-feng']);
    expect(agent.icon?.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('library 声明 MCP 文件在风的家，mcpFormat 为 claude', () => {
    const code = magpieAgentPluginFiles('D:\\数据\\设置\\风')['feng.agent.js'] ?? '';
    const { agent } = loadAgentModule(code);
    expect(agent.library).toEqual({
      mcp: 'D:/数据/设置/风/Magpie的MCP.json',
      mcpFormat: 'claude',
    });
    // 家搬了路径跟着变，且只声明 mcp / mcpFormat 两项。
    expect(magpieAgentPluginFiles('/new/home')['feng.agent.js']).toContain(
      'mcp: "/new/home/Magpie的MCP.json"',
    );
  });
});
