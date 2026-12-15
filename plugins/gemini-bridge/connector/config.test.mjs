/*
 * Gemini 连接器配置：扩展版本号跟着代码走、代码版本文件、扩展编号和换新代码页、
 * 用完删会话的设置、端口记录、自动开浏览器和固定端口两个参数。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RELOAD_DEFERRED_TYPE,
  SOURCE_EXTENSION_DIR,
  buildStamp,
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
  writeBuildFile,
  sameCodeBuild,
} from './config.mjs';

const EXTENSION_ID = 'dkfjckffdmlmjhciddfibbopjpnllnmd';
const tempDirs = [];

/** 让 renameSync 出错一次，看端口记录改名失败时旧记录还在不在。 */
const fsFault = vi.hoisted(() => ({ renameFails: false }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    renameSync: (from, to) => {
      if (fsFault.renameFails) throw new Error('改名失败');
      return actual.renameSync(from, to);
    },
  };
});

afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'gemini-config-'));
  tempDirs.push(dir);
  return dir;
}

/** 一份最小的扩展源目录：清单 + 后台脚本 + 代码页 + 单测文件 + 配对文件 + 说明文件。 */
function makeSource(root, code = 'console.log(1);') {
  const source = join(root, 'source');
  mkdirSync(join(source, 'src'), { recursive: true });
  writeFileSync(
    join(source, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, version: '1.0.0' }),
  );
  writeFileSync(join(source, 'src', 'service-worker.js'), code);
  writeFileSync(join(source, 'src', 'reload.html'), '<html></html>');
  writeFileSync(join(source, 'src', 'content.test.js'), 'test');
  writeFileSync(join(source, 'src', 'bootstrap.js'), '配对');
  writeFileSync(join(source, 'README.md'), '# 说明');
  writeFileSync(join(source, '.gitignore'), '*.zip');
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

  it('指纹只算清单和 src 下的 .js、.html：改 README、.gitignore 不让扩展重载，也不复制进稳定目录', () => {
    const root = temp();
    const source = makeSource(root);
    const target = join(root, 'target');
    const first = syncExtension(source, target);
    expect(existsSync(join(target, 'src', 'service-worker.js'))).toBe(true);
    expect(existsSync(join(target, 'src', 'reload.html'))).toBe(true);

    const before = extensionFingerprint(source);
    writeFileSync(join(source, 'README.md'), '# 换了说明');
    writeFileSync(join(source, '.gitignore'), '*.zip\n*.crx');
    expect(extensionFingerprint(source)).toBe(before);

    const again = syncExtension(source, target);
    expect(again.version).toBe(first.version);
    expect(again.copied).toBe(0);
    expect(existsSync(join(target, 'README.md'))).toBe(false);
    expect(existsSync(join(target, '.gitignore'))).toBe(false);

    writeFileSync(join(source, 'src', 'content.js'), 'console.log(4);');
    expect(extensionFingerprint(source)).not.toBe(before);
    expect(syncExtension(source, target).version).not.toBe(first.version);
  });

  it('同步到稳定目录：清单改成带计数的版本、写代码版本文件；单测文件不同步；代码一改版本加一', () => {
    const root = temp();
    const source = makeSource(root);
    const target = join(root, 'target');
    const first = syncExtension(source, target);
    const fp1 = extensionFingerprint(source);
    expect(first.version).toBe('1.0.0.1');
    expect(first.build).toBe('1.0.0.1+' + fp1);
    const manifest = JSON.parse(readFileSync(join(target, 'manifest.json'), 'utf8'));
    expect(manifest.version).toBe('1.0.0.1');
    expect(manifest.version_name).toBe('1.0.0 (' + fp1 + ')');
    // 代码版本文件带上指纹：握手按版本加指纹比。
    expect(readFileSync(join(target, 'src', 'build.js'), 'utf8')).toBe(
      "self.FENG_BUILD = '1.0.0.1+" + fp1 + "';\n",
    );
    expect(existsSync(join(target, 'src', 'content.test.js'))).toBe(false);
    expect(existsSync(join(target, 'src', 'bootstrap.js'))).toBe(false);

    // 代码没变：什么都不改。
    expect(syncExtension(source, target)).toEqual({
      dir: target,
      copied: 0,
      version: '1.0.0.1',
      build: '1.0.0.1+' + fp1,
    });

    writeFileSync(join(source, 'src', 'service-worker.js'), 'console.log(3);');
    const fp2 = extensionFingerprint(source);
    expect(syncExtension(source, target).version).toBe('1.0.0.2');
    expect(readFileSync(join(target, 'src', 'build.js'), 'utf8')).toBe(
      "self.FENG_BUILD = '1.0.0.2+" + fp2 + "';\n",
    );
  });

  it('稳定目录的清单丢了、版本号从头重数撞上旧号：代码版本带着指纹，和旧代码照样对不上', () => {
    const root = temp();
    const source = makeSource(root, 'console.log("旧");');
    const target = join(root, 'target');
    const old = syncExtension(source, target);
    expect(old.version).toBe('1.0.0.1');

    // 代码改了，清单却被删了：计数从 1 重数，版本号和旧代码一样。
    writeFileSync(join(source, 'src', 'service-worker.js'), 'console.log("新");');
    rmSync(join(target, 'manifest.json'));
    const next = syncExtension(source, target);
    expect(next.version).toBe(old.version);
    expect(next.build).not.toBe(old.build);
    expect(next.build).toBe(buildStamp('1.0.0.1', extensionFingerprint(source)));
    expect(readFileSync(join(target, 'src', 'build.js'), 'utf8')).toContain(next.build);
  });

  it('代码版本记号：版本加号连指纹，没指纹就只有版本；写进版本文件只留数字、点、小写十六进制和加号', () => {
    expect(buildStamp('1.0.0.3', 'abc123def456')).toBe('1.0.0.3+abc123def456');
    expect(buildStamp('1.0.0.3', '')).toBe('1.0.0.3');
    const root = temp();
    writeBuildFile(root, "1.0.0.3+abc123def456';evil()//");
    expect(readFileSync(join(root, 'src', 'build.js'), 'utf8')).toBe(
      "self.FENG_BUILD = '1.0.0.3+abc123def456e';\n",
    );
    // 扩展回「手上有题、往后放」的帧类型：两头同一个值。
    expect(RELOAD_DEFERRED_TYPE).toBe('reload-deferred');
  });
});

describe('Gemini 扩展：两个代码版本是不是同一份代码', () => {
  it('都带指纹只比指纹：清单版本号不同也算同一份；指纹不同就不是', () => {
    expect(sameCodeBuild('1.0.0.4+b998d42a6b47', '1.0.0.1+b998d42a6b47')).toBe(true);
    expect(sameCodeBuild('1.0.0.1+b998d42a6b47', '1.0.0.1+000000000000')).toBe(false);
  });

  it('缺指纹、空串的老写法整串比', () => {
    expect(sameCodeBuild('1.0.0.1', '1.0.0.1')).toBe(true);
    expect(sameCodeBuild('1.0.0.1', '1.0.0.1+b998d42a6b47')).toBe(false);
    expect(sameCodeBuild('', '1.0.0.1+b998d42a6b47')).toBe(false);
    expect(sameCodeBuild('1.0.0.1+', '1.0.0.2+')).toBe(false);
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
  it('先写临时文件再改名：改名失败旧记录原样，成功也不留临时文件', () => {
    const root = temp();
    const dir = join(root, '.连接器');
    saveRecordedPort(root, 18765);
    expect(loadRecordedPort(root)).toBe(18765);

    fsFault.renameFails = true;
    try {
      expect(() => saveRecordedPort(root, 18766)).toThrow();
    } finally {
      fsFault.renameFails = false;
    }
    expect(loadRecordedPort(root)).toBe(18765);
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);

    saveRecordedPort(root, 18766);
    expect(loadRecordedPort(root)).toBe(18766);
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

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
