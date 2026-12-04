import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stableExtensionDir, syncExtension } from './gemini-extension';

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
