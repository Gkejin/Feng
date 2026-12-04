import { describe, expect, it } from 'vitest';
import {
  SERVER_NAME,
  jsonConfig,
  launchOf,
  tomlConfig,
  tomlString,
  type ConnectorLaunch,
} from '../../plugins/gemini-bridge/client/ui/client-config';

/** 一份典型的启动配置：风自己的程序当 Node 跑连接器，数据文件夹在 Windows 路径上。 */
function launch(overrides: Partial<ConnectorLaunch> = {}): ConnectorLaunch {
  return {
    command: 'C:\\Users\\me\\AppData\\Local\\Programs\\风\\风.exe',
    args: ['C:\\Users\\me\\AppData\\Roaming\\风\\plugins\\gemini-bridge\\connector\\index.mjs'],
    env: { ELECTRON_RUN_AS_NODE: '1', FENG_DATA_DIR: 'C:\\Users\\me\\AppData\\Roaming\\风\\data' },
    ...overrides,
  };
}

describe('从状态帧读启动配置 launchOf', () => {
  it('没带或不是对象一律回 null', () => {
    expect(launchOf(null)).toBeNull();
    expect(launchOf(undefined)).toBeNull();
    expect(launchOf([])).toBeNull();
    expect(launchOf(['C:\\风.exe'])).toBeNull();
    expect(launchOf('C:\\风.exe')).toBeNull();
    expect(launchOf(42)).toBeNull();
  });

  it('command 为空串或不是字符串回 null', () => {
    expect(launchOf({ command: '', args: [] })).toBeNull();
    expect(launchOf({ args: [] })).toBeNull();
    expect(launchOf({ command: 1, args: [] })).toBeNull();
    expect(launchOf({ command: null, args: [] })).toBeNull();
  });

  it('args 不是数组或含非字符串回 null', () => {
    expect(launchOf({ command: '风.exe' })).toBeNull();
    expect(launchOf({ command: '风.exe', args: 'index.mjs' })).toBeNull();
    expect(launchOf({ command: '风.exe', args: {} })).toBeNull();
    expect(launchOf({ command: '风.exe', args: ['index.mjs', 1] })).toBeNull();
    expect(launchOf({ command: '风.exe', args: ['index.mjs', null] })).toBeNull();
  });

  it('args 为空数组照收', () => {
    expect(launchOf({ command: '风.exe', args: [] })).toEqual({
      command: '风.exe',
      args: [],
      env: {},
    });
  });

  it('env 只留字符串值，数字等丢掉', () => {
    expect(
      launchOf({
        command: '风.exe',
        args: ['index.mjs'],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          FENG_PORT: 9527,
          FENG_DEBUG: true,
          FENG_DATA_DIR: 'D:\\风',
        },
      }),
    ).toEqual({
      command: '风.exe',
      args: ['index.mjs'],
      env: { ELECTRON_RUN_AS_NODE: '1', FENG_DATA_DIR: 'D:\\风' },
    });
  });

  it('env 不是对象时当没给，回空对象', () => {
    expect(launchOf({ command: '风.exe', args: [], env: 'FENG=1' })?.env).toEqual({});
    expect(launchOf({ command: '风.exe', args: [], env: ['FENG=1'] })?.env).toEqual({});
    expect(launchOf({ command: '风.exe', args: [], env: null })?.env).toEqual({});
  });

  it('没给 env 时 env 是空对象', () => {
    expect(launchOf({ command: '风.exe', args: ['index.mjs'] })?.env).toEqual({});
  });
});

describe('JSON 配置 jsonConfig', () => {
  it('Windows 路径的反斜杠转义后能原样解析回来', () => {
    const source = launch();
    const parsed = JSON.parse(jsonConfig(source)) as {
      mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
    };
    const server = parsed.mcpServers[SERVER_NAME];
    expect(SERVER_NAME).toBe('gemini');
    expect(server?.command).toBe(source.command);
    expect(server?.args).toEqual(source.args);
  });

  it('env 为空时没有 env 键', () => {
    const parsed = JSON.parse(jsonConfig(launch({ env: {} }))) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    const server = parsed.mcpServers[SERVER_NAME];
    expect(server).toEqual({
      command: launch().command,
      args: launch().args,
    });
    expect(Object.keys(server ?? {})).not.toContain('env');
  });

  it('有 env 时带上原样的 env', () => {
    const source = launch();
    const parsed = JSON.parse(jsonConfig(source)) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.mcpServers[SERVER_NAME]?.['env']).toEqual(source.env);
  });
});

describe('TOML 字符串 tomlString', () => {
  it('普通 Windows 路径用单引号原样，反斜杠不转义', () => {
    const path = 'C:\\Users\\me\\风.exe';
    expect(tomlString(path)).toBe("'" + path + "'");
    expect(tomlString(path)).not.toContain('\\\\');
  });

  it('含单引号时退回双引号转义写法，等于 JSON.stringify', () => {
    const value = "C:\\Users\\me\\it's here";
    expect(tomlString(value)).toBe(JSON.stringify(value));
  });

  it('含换行时等于 JSON.stringify', () => {
    expect(tomlString('a\nb')).toBe(JSON.stringify('a\nb'));
    expect(tomlString('a\r\nb')).toBe(JSON.stringify('a\r\nb'));
  });

  it('空串也用单引号', () => {
    expect(tomlString('')).toBe("''");
  });
});

describe('TOML 配置 tomlConfig', () => {
  it('第一行是 [mcp_servers.gemini]', () => {
    expect(tomlConfig(launch()).split('\n')[0]).toBe('[mcp_servers.gemini]');
  });

  it('command 行用单引号原样带 Windows 路径', () => {
    const source = launch();
    const lines = tomlConfig(source).split('\n');
    expect(lines[1]).toBe('command = ' + "'" + source.command + "'");
  });

  it('args 行是单引号数组', () => {
    const source = launch();
    const lines = tomlConfig(source).split('\n');
    expect(lines[2]).toBe("args = ['" + source.args[0] + "']");
  });

  it("env 行形如 env = { ELECTRON_RUN_AS_NODE = '1', FENG_DATA_DIR = '...' }", () => {
    const source = launch();
    const lines = tomlConfig(source).split('\n');
    expect(lines[3]).toBe(
      "env = { ELECTRON_RUN_AS_NODE = '1', FENG_DATA_DIR = '" + source.env['FENG_DATA_DIR'] + "' }",
    );
  });

  it('env 为空时没有 env 行', () => {
    const text = tomlConfig(launch({ env: {} }));
    expect(text.split('\n')).toHaveLength(3);
    expect(text).not.toContain('env =');
  });

  it('键含点或空格时加双引号，裸键不加', () => {
    const text = tomlConfig(
      launch({ env: { 'FENG.DATA': '1', 'FENG DATA': '2', FENG_DATA: '3' } }),
    );
    const envLine = text.split('\n').find((line) => line.startsWith('env = '));
    expect(envLine).toBe("env = { \"FENG.DATA\" = '1', \"FENG DATA\" = '2', FENG_DATA = '3' }");
  });
});
