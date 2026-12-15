import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  createFengSettingsGuard,
  describeModelChange,
  migratedSettingsText,
  modelSnapshotOf,
} from '../../plugins/magpie-agent/feng-settings.mjs';
import { MAGPIE_FENG_API, magpieAgentPluginFiles } from '../../plugins/magpie-agent/files.mjs';

/**
 * Magpie 写进风设置的格式要和风实际发请求的格式一致：OpenAI 兼容、地址带 /v1。
 * 风只在 OpenAI 兼容的请求里带 web_search_options（apps/风/src/cli.ts 的 withWebSearch），
 * 写成 Anthropic 格式时联网参数从没带上过。
 */

type Connect = (arg: {
  readonly gateway?: { readonly url?: string; readonly v1?: string; readonly key?: string };
  readonly model?: string;
}) => Record<string, string>;

function connectOf(): Connect {
  const code = magpieAgentPluginFiles('/x')['feng.agent.js'] ?? '';
  const body = `(function () {\n${code.replace(/^export /gm, '')}\nreturn connect;\n})()`;
  return runInNewContext(body) as Connect;
}

/** 内存里的受限文件接口，记下写了几次。 */
function memoryFs(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  let writes = 0;
  return {
    files,
    writes: () => writes,
    exists: (path: string) => Promise.resolve(files.has(path)),
    readText: (path: string) => {
      const text = files.get(path);
      return text === undefined ? Promise.reject(new Error(`没有 ${path}`)) : Promise.resolve(text);
    },
    writeTextAtomic: (path: string, text: string) => {
      writes += 1;
      files.set(path, text);
      return Promise.resolve();
    },
  };
}

function settings(model: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ 模型: model, 工具: { read: true }, ...extra }, null, 2)}\n`;
}

const OLD_MAGPIE = {
  服务: 'magpie',
  接口: 'anthropic-messages',
  地址: 'http://127.0.0.1:3425',
  模型名: 'group/group',
  密钥: 'sk-very-secret',
  上下文窗口: 200000,
  单次最多输出: 384000,
};

describe('Magpie 写进风设置的格式', () => {
  it('connect 写 OpenAI 兼容格式，地址保留 /v1', () => {
    const config = connectOf()({
      gateway: { url: 'http://127.0.0.1:3425', v1: 'http://127.0.0.1:3425/v1', key: 'sk-local' },
      model: 'group/group',
    });
    expect(MAGPIE_FENG_API).toBe('openai-completions');
    expect(config['模型.接口']).toBe('openai-completions');
    expect(config['模型.地址']).toBe('http://127.0.0.1:3425/v1');
    expect(config['模型.服务']).toBe('magpie');
    expect(config['模型.模型名']).toBe('group/group');
    expect(config['模型.密钥']).toBe('sk-local');
  });

  it('只给 gateway.url 时补上 /v1，结尾斜杠不叠出 //v1，也不拼成 /v1/v1', () => {
    const connect = connectOf();
    expect(connect({ gateway: { url: 'http://h:1/', key: 'k' }, model: 'm' })['模型.地址']).toBe(
      'http://h:1/v1',
    );
    expect(connect({ gateway: { v1: 'http://h:1/v1/', key: 'k' }, model: 'm' })['模型.地址']).toBe(
      'http://h:1/v1',
    );
    // 两项都给时以 v1 为准。
    expect(
      connect({
        gateway: { url: 'http://a.invalid', v1: 'http://b.invalid/v1', key: 'k' },
        model: 'm',
      })['模型.地址'],
    ).toBe('http://b.invalid/v1');
  });
});

describe('旧版写成的风设置改过来', () => {
  it('服务是 magpie、接口是 Anthropic 格式：改成 OpenAI 格式、地址补 /v1，别的字段原样', () => {
    const next = migratedSettingsText(settings(OLD_MAGPIE, { 模式: 'ptc' }));
    expect(next).not.toBeNull();
    const parsed = JSON.parse(next ?? '') as {
      模型: Record<string, unknown>;
      工具: unknown;
      模式: unknown;
    };
    expect(parsed.模型).toEqual({
      ...OLD_MAGPIE,
      接口: 'openai-completions',
      地址: 'http://127.0.0.1:3425/v1',
    });
    expect(parsed.工具).toEqual({ read: true });
    expect(parsed.模式).toBe('ptc');
  });

  it('已经是 OpenAI 格式、或不是 Magpie 的服务，不动', () => {
    expect(
      migratedSettingsText(
        settings({ ...OLD_MAGPIE, 接口: 'openai-completions', 地址: 'http://127.0.0.1:3425/v1' }),
      ),
    ).toBeNull();
    // 用户自己接的 Anthropic 官方服务不是 Magpie 写的，留着。
    expect(
      migratedSettingsText(
        settings({ ...OLD_MAGPIE, 服务: 'anthropic', 地址: 'https://api.anthropic.com' }),
      ),
    ).toBeNull();
    expect(migratedSettingsText('不是 JSON')).toBeNull();
  });
});

describe('风设置被改时留一行日志', () => {
  it('快照不带密钥原文；改了哪几项逐项写，密钥只说换了', () => {
    const before = modelSnapshotOf(settings(OLD_MAGPIE));
    const after = modelSnapshotOf(
      settings({ ...OLD_MAGPIE, 模型名: 'deepseek/chat', 密钥: 'sk-another' }),
    );
    expect(JSON.stringify(before)).not.toContain('sk-very-secret');
    const change = describeModelChange(before, after);
    expect(change).toEqual(['模型名 group/group → deepseek/chat', '密钥换了']);
    expect(change.join('')).not.toContain('sk-');
    expect(describeModelChange(before, before)).toEqual([]);
  });

  it('装载时把旧格式改掉并记一行；之后 Magpie 再改模型也记一行；没变不记、不写盘', async () => {
    const home = '/家/风';
    const settingsPath = `${home}/设置.json`;
    const snapshotPath = '/数据/magpie-agent/风设置快照.json';
    const fs = memoryFs({ [settingsPath]: settings(OLD_MAGPIE) });
    const dataFs = memoryFs();
    const lines: string[] = [];
    const guard = createFengSettingsGuard({
      fs,
      dataFs,
      snapshotPath,
      fengHome: home,
      log: (_level, message) => lines.push(message),
    });

    await guard.check();
    const migrated = JSON.parse(fs.files.get(settingsPath) ?? '') as {
      模型: Record<string, unknown>;
    };
    expect(migrated.模型['接口']).toBe('openai-completions');
    expect(migrated.模型['地址']).toBe('http://127.0.0.1:3425/v1');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('接口 anthropic-messages → openai-completions');
    expect(lines[0]).toContain('地址 http://127.0.0.1:3425 → http://127.0.0.1:3425/v1');
    expect(lines.join('')).not.toContain('sk-very-secret');
    expect(dataFs.files.has(snapshotPath)).toBe(true);

    // 什么都没变：不记、不写。
    const writes = fs.writes();
    await guard.check();
    expect(lines).toHaveLength(1);
    expect(fs.writes()).toBe(writes);

    // Magpie 在它自己的进程里换了模型：记一行，写明换成了什么。
    fs.files.set(settingsPath, settings({ ...migrated.模型, 模型名: 'deepseek/chat' }));
    await guard.check();
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('模型名 group/group → deepseek/chat');
    expect(lines[1]).toContain('Magpie');
  });

  it('风关着时被改的，下次装载按插件数据目录里的快照比出来', async () => {
    const home = '/家/风';
    const settingsPath = `${home}/设置.json`;
    const snapshotPath = '/数据/magpie-agent/风设置快照.json';
    const current = { ...OLD_MAGPIE, 接口: 'openai-completions', 地址: 'http://127.0.0.1:3425/v1' };
    const dataFs = memoryFs({
      [snapshotPath]: JSON.stringify(
        modelSnapshotOf(settings({ ...current, 模型名: 'old/model' })),
      ),
    });
    const fs = memoryFs({ [settingsPath]: settings(current) });
    const lines: string[] = [];
    await createFengSettingsGuard({
      fs,
      dataFs,
      snapshotPath,
      fengHome: home,
      log: (_level, message) => lines.push(message),
    }).check();
    expect(lines).toEqual([
      '风设置的模型一段被改过：模型名 old/model → group/group（多半是 Magpie 给风选模型时写的）',
    ]);
  });

  it('设置文件不在：不报错、不写', async () => {
    const fs = memoryFs();
    const lines: string[] = [];
    await createFengSettingsGuard({
      fs,
      fengHome: '/没有',
      log: (_level, message) => lines.push(message),
    }).check();
    expect(lines).toEqual([]);
    expect(fs.writes()).toBe(0);
  });
});
