import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bridgePortFromEnv,
  extensionSourceDir,
  prepareExtensionDir,
  stableExtensionDir,
  syncExtension,
} from './gemini-extension';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-gemini-ext-'));
  tempDirs.push(dir);
  return dir;
}

/** 造一份「程序」里的扩展：manifest、两段脚本和配对文件。 */
function makeSource(dir: string): string {
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), '{"manifest_version":3}');
  writeFileSync(join(dir, 'src', 'service-worker.js'), '旧代码');
  writeFileSync(
    join(dir, 'src', 'bootstrap.js'),
    "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:18765/gemini-bridge', token: 't' };",
  );
  return dir;
}

/** 造一个连接器口令文件：位置和数据层里连接器 saveDir 的口径一致。 */
function makeToken(pluginDataDir: string, token: string): string {
  const file = join(pluginDataDir, 'gemini-bridge', '.连接器', '口令');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, token, 'utf8');
  return file;
}

describe('Gemini 扩展的稳定目录', () => {
  it('稳定目录在风的数据文件夹里（设置/插件数据/gemini-bridge/扩展），不在用户目录和程序目录里', () => {
    expect(stableExtensionDir('/data/风/设置/插件数据').replace(/\\/g, '/')).toBe(
      '/data/风/设置/插件数据/gemini-bridge/扩展',
    );
  });

  it('换版后按新版刷新代码，配对文件原样留着', () => {
    const root = temp();
    const source = makeSource(join(root, '程序', 'extension'));
    const target = stableExtensionDir(join(root, '数据', '设置', '插件数据'));

    // 第一次：稳定目录还没有，全量刷一遍，配对文件不写（只由连接器写）。
    expect(syncExtension(source, target)).toBe(2);
    expect(readFileSync(join(target, 'src', 'service-worker.js'), 'utf8')).toBe('旧代码');
    expect(existsSync(join(target, 'src', 'bootstrap.js'))).toBe(false);

    // 连接器写了配对文件之后，再来一次换版：代码变了的刷新，配对文件一个字不动。
    writeFileSync(join(target, 'src', 'bootstrap.js'), '配对结果');
    writeFileSync(join(source, 'src', 'service-worker.js'), '新代码');
    expect(syncExtension(source, target)).toBe(1);
    expect(readFileSync(join(target, 'src', 'service-worker.js'), 'utf8')).toBe('新代码');
    expect(readFileSync(join(target, 'src', 'bootstrap.js'), 'utf8')).toBe('配对结果');

    // 一样的内容不再重复写。
    expect(syncExtension(source, target)).toBe(0);
  });

  it('源目录就是目标目录（开发时）时什么都不做', () => {
    const root = temp();
    const source = makeSource(join(root, 'extension'));
    expect(syncExtension(source, source)).toBe(0);
    expect(readFileSync(join(source, 'src', 'bootstrap.js'), 'utf8')).toContain('FENG_BRIDGE');
  });
});

describe('Gemini 扩展的启动准备', () => {
  it('源目录按打包与否取 .unpacked 旁包或仓库那份', () => {
    expect(extensionSourceDir(false, '/仓库').replace(/\\/g, '/')).toBe(
      '/仓库/plugins/gemini-bridge/extension',
    );
    expect(extensionSourceDir(true, '/程序/资源/app').replace(/\\/g, '/')).toBe(
      '/程序/资源/app.unpacked/plugins/gemini-bridge/extension',
    );
  });

  it('端口和插件后端同一口径：FENG_GEMINI_PORT 合法就用，否则 18765', () => {
    expect(bridgePortFromEnv({})).toBe(18765);
    expect(bridgePortFromEnv({ FENG_GEMINI_PORT: '20000' })).toBe(20000);
    expect(bridgePortFromEnv({ FENG_GEMINI_PORT: '0' })).toBe(18765);
    expect(bridgePortFromEnv({ FENG_GEMINI_PORT: 'x' })).toBe(18765);
  });

  it('启动后文件夹齐全：代码和配对文件都在，配对文件按连接器同格式补', () => {
    const root = temp();
    const source = makeSource(join(root, '程序', 'extension'));
    const pluginData = join(root, '数据', '设置', '插件数据');
    makeToken(pluginData, '令牌abc');

    const dir = prepareExtensionDir(source, pluginData, {});

    expect(dir).toBe(stableExtensionDir(pluginData));
    expect(readFileSync(join(dir, 'manifest.json'), 'utf8')).toBe('{"manifest_version":3}');
    expect(readFileSync(join(dir, 'src', 'service-worker.js'), 'utf8')).toBe('旧代码');
    expect(readFileSync(join(dir, 'src', 'bootstrap.js'), 'utf8')).toBe(
      "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:18765/gemini-bridge', token: '令牌abc' };",
    );
  });

  it('换版后刷新：代码按新包更新，配对文件原样留着', () => {
    const root = temp();
    const source = makeSource(join(root, '程序', 'extension'));
    const pluginData = join(root, '数据', '设置', '插件数据');
    makeToken(pluginData, '令牌abc');
    const dir = prepareExtensionDir(source, pluginData, {});

    writeFileSync(join(source, 'src', 'service-worker.js'), '新代码');
    writeFileSync(join(dir, 'src', 'bootstrap.js'), '配对结果');
    prepareExtensionDir(source, pluginData, {});

    expect(readFileSync(join(dir, 'src', 'service-worker.js'), 'utf8')).toBe('新代码');
    expect(readFileSync(join(dir, 'src', 'bootstrap.js'), 'utf8')).toBe('配对结果');
  });

  it('缺 bootstrap 时按口令补一份，连接器照旧可以覆盖', () => {
    const root = temp();
    const source = makeSource(join(root, '程序', 'extension'));
    const pluginData = join(root, '数据', '设置', '插件数据');
    const dir = stableExtensionDir(pluginData);
    // 先只同步代码，不写配对文件（只由连接器写）。
    syncExtension(source, dir);
    expect(existsSync(join(dir, 'src', 'bootstrap.js'))).toBe(false);

    makeToken(pluginData, '令牌xyz');
    prepareExtensionDir(source, pluginData, {});
    expect(readFileSync(join(dir, 'src', 'bootstrap.js'), 'utf8')).toBe(
      "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:18765/gemini-bridge', token: '令牌xyz' };",
    );

    // 连接器起来后照旧覆盖它，下次准备不再动连接器的结果。
    writeFileSync(join(dir, 'src', 'bootstrap.js'), '连接器写的');
    prepareExtensionDir(source, pluginData, {});
    expect(readFileSync(join(dir, 'src', 'bootstrap.js'), 'utf8')).toBe('连接器写的');
  });

  it('源目录不在时只记日志、不报错，启动照旧', () => {
    const root = temp();
    const pluginData = join(root, '数据', '设置', '插件数据');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(() => prepareExtensionDir(join(root, '没有的程序'), pluginData, {})).not.toThrow();
      expect(warn).toHaveBeenCalled();
      expect(existsSync(stableExtensionDir(pluginData))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });
});
