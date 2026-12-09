/*
 * Gemini 连接器配置：扩展版本号跟着代码走、代码版本文件、扩展编号和换新代码页、
 * 用完删会话的设置、端口记录、自动开浏览器和固定端口两个参数。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SOURCE_EXTENSION_DIR,
  extensionFingerprint,
  extensionIdOf,
  loadKeepChats,
  loadRecordedPort,
  loadRunningBuild,
  nextExtensionVersion,
  parseConfig,
  pluginSettingsPath,
  reloadPageUrl,
  saveRecordedPort,
  saveRunningBuild,
  syncExtension,
} from './config.mjs';

const EXTENSION_ID = 'dkfjckffdmlmjhciddfibbopjpnllnmd';
const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'gemini-config-'));
  tempDirs.push(dir);
  return dir;
}

/** 一份最小的扩展源目录：清单 + 后台脚本 + 一个单测文件 + 配对文件。 */
function makeSource(root, code = 'console.log(1);') {
  const source = join(root, 'source');
  mkdirSync(join(source, 'src'), { recursive: true });
  writeFileSync(
    join(source, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, version: '1.0.0' }),
  );
  writeFileSync(join(source, 'src', 'service-worker.js'), code);
  writeFileSync(join(source, 'src', 'content.test.js'), 'test');
  writeFileSync(join(source, 'src', 'bootstrap.js'), '配对');
  return source;
}

describe('Gemini 扩展：版本号跟着代码走', () => {
  it('同一份代码版本号不变，代码一改末位加一，换了基础版本从 1 数起', () => {
    expect(nextExtensionVersion('1.0.0', undefined, 'aaaaaaaaaaaa')).toBe('1.0.0.1');
    expect(
      nextExtensionVersion(
        '1.0.0',
        { version: '1.0.0.4', fingerprint: 'aaaaaaaaaaaa' },
        'aaaaaaaaaaaa',
      ),
    ).toBe('1.0.0.4');
    expect(
      nextExtensionVersion(
        '1.0.0',
        { version: '1.0.0.4', fingerprint: 'aaaaaaaaaaaa' },
        'bbbbbbbbbbbb',
      ),
    ).toBe('1.0.0.5');
    expect(
      nextExtensionVersion(
        '1.1.0',
        { version: '1.0.0.4', fingerprint: 'aaaaaaaaaaaa' },
        'bbbbbbbbbbbb',
      ),
    ).toBe('1.1.0.1');
  });

  it('代码指纹不算配对文件、代码版本文件和单测文件：改它们不让扩展重载', () => {
    const root = temp();
    const source = makeSource(root);
    const before = extensionFingerprint(source);
    writeFileSync(join(source, 'src', 'bootstrap.js'), '换了口令');
    writeFileSync(join(source, 'src', 'build.js'), "self.FENG_BUILD = '9';");
    writeFileSync(join(source, 'src', 'content.test.js'), '改了单测');
    expect(extensionFingerprint(source)).toBe(before);
    writeFileSync(join(source, 'src', 'service-worker.js'), 'console.log(2);');
    expect(extensionFingerprint(source)).not.toBe(before);
  });

  it('同步到稳定目录：清单改成带计数的版本、写代码版本文件；单测文件不同步；代码一改版本加一', () => {
    const root = temp();
    const source = makeSource(root);
    const target = join(root, 'target');
    const first = syncExtension(source, target);
    expect(first.version).toBe('1.0.0.1');
    const manifest = JSON.parse(readFileSync(join(target, 'manifest.json'), 'utf8'));
    expect(manifest.version).toBe('1.0.0.1');
    expect(manifest.version_name).toBe('1.0.0 (' + extensionFingerprint(source) + ')');
    expect(readFileSync(join(target, 'src', 'build.js'), 'utf8')).toBe(
      "self.FENG_BUILD = '1.0.0.1';\n",
    );
    expect(existsSync(join(target, 'src', 'content.test.js'))).toBe(false);
    expect(existsSync(join(target, 'src', 'bootstrap.js'))).toBe(false);

    // 代码没变：什么都不改。
    expect(syncExtension(source, target)).toEqual({ dir: target, copied: 0, version: '1.0.0.1' });

    writeFileSync(join(source, 'src', 'service-worker.js'), 'console.log(3);');
    expect(syncExtension(source, target).version).toBe('1.0.0.2');
    expect(readFileSync(join(target, 'src', 'build.js'), 'utf8')).toBe(
      "self.FENG_BUILD = '1.0.0.2';\n",
    );
  });
});

describe('Gemini 扩展：编号和换新代码页', () => {
  it('按清单里的公钥算出固定编号，换新代码页的地址跟着它', () => {
    expect(extensionIdOf(SOURCE_EXTENSION_DIR)).toBe(EXTENSION_ID);
    expect(reloadPageUrl(SOURCE_EXTENSION_DIR)).toBe(
      'chrome-extension://' + EXTENSION_ID + '/src/reload.html',
    );
  });

  it('清单没有公钥或读不到：编号和换新代码页都给空串，不瞎拼', () => {
    const root = temp();
    writeFileSync(join(root, 'manifest.json'), JSON.stringify({ version: '1.0.0' }));
    expect(extensionIdOf(root)).toBe('');
    expect(reloadPageUrl(root)).toBe('');
    expect(extensionIdOf(join(root, '没有'))).toBe('');
  });

  it('记下扩展里已经在跑的代码版本，读得回来；没记过回空串', () => {
    const root = temp();
    expect(loadRunningBuild(root)).toBe('');
    saveRunningBuild(root, '1.0.0.7');
    expect(loadRunningBuild(root)).toBe('1.0.0.7');
  });
});

describe('Gemini 连接器：用完删会话的设置', () => {
  it('默认删（keepChats 为假）；设置文件写留着就留；环境变量给了以它为准', () => {
    const root = temp();
    expect(loadKeepChats(root, {})).toBe(false);
    const file = pluginSettingsPath(root);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify({ keepChats: true }));
    expect(loadKeepChats(root, {})).toBe(true);
    expect(loadKeepChats(root, { GEMINI_KEEP_CHATS: '0' })).toBe(false);
    writeFileSync(file, JSON.stringify({ keepChats: false }));
    expect(loadKeepChats(root, { GEMINI_KEEP_CHATS: 'on' })).toBe(true);
    // 文件坏了按默认删。
    writeFileSync(file, '不是 JSON');
    expect(loadKeepChats(root, {})).toBe(false);
  });
});

describe('Gemini 连接器：端口记录', () => {
  it('记下的端口读得回来；不在 1024 到 65535 的、不是数字的当没记', () => {
    const root = temp();
    expect(loadRecordedPort(root)).toBeUndefined();
    saveRecordedPort(root, 18766);
    expect(loadRecordedPort(root)).toBe(18766);
    for (const bad of ['80', '70000', '端口', '']) {
      writeFileSync(join(root, '.连接器', '端口'), bad);
      expect(loadRecordedPort(root)).toBeUndefined();
    }
  });
});

describe('Gemini 连接器：自动开浏览器和固定端口两个参数', () => {
  it('默认自动开浏览器；--no-auto-browser 或 GEMINI_AUTO_BROWSER=0/false/off/no 关掉', () => {
    expect(parseConfig([], {}).autoBrowser).toBe(true);
    expect(parseConfig(['--no-auto-browser'], {}).autoBrowser).toBe(false);
    for (const value of ['0', 'false', 'OFF', 'no']) {
      expect(parseConfig([], { GEMINI_AUTO_BROWSER: value }).autoBrowser).toBe(false);
    }
    expect(parseConfig([], { GEMINI_AUTO_BROWSER: '1' }).autoBrowser).toBe(true);
  });

  it('显式给了端口（命令行或 PORT）才算固定端口，被占时不往后换', () => {
    expect(parseConfig([], {}).portFixed).toBe(false);
    expect(parseConfig(['--port', '19000'], {}).portFixed).toBe(true);
    expect(parseConfig([], { PORT: '19001' }).portFixed).toBe(true);
  });
});
