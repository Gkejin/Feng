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
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLog, redactSecrets, writeLogLine } from './log';

const SECRET = 'sk-TESTABCDEF123456';

function substrings(value: string, size = 4): string[] {
  const result: string[] = [];
  for (let index = 0; index + size <= value.length; index += 1) {
    result.push(value.slice(index, index + size));
  }
  return result;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(path);
    }
    return entry.name.endsWith('.ts') || entry.name.endsWith('.mjs') ? [path] : [];
  });
}

// 单测文件里为了造测试数据会写 'console.log(1);' 这类字符串，不算直接写日志。
const NOT_SOURCE = /[\\/]dist[\\/]|[\\/]tests[\\/]|\.test\.ts$|\.test\.mjs$|\.spec\.ts$/;

function consoleOffenders(dirs: string[]): string[] {
  const files = dirs.flatMap((dir) => sourceFiles(dir)).filter((path) => !NOT_SOURCE.test(path));
  const offenders: string[] = [];
  for (const file of files) {
    // 日志模块自己要用 console 兜底，单独放过。
    if (file.endsWith(`${'\\'}log.ts`) || file.endsWith(`${'/'}log.ts`)) {
      continue;
    }
    if (/console\.(log|info|warn|error)\(/.test(readFileSync(file, 'utf8'))) {
      offenders.push(file);
    }
  }
  return offenders;
}

describe('统一日志出口与脱敏', () => {
  it('假密钥的任一连续 4 字符都不许落盘', () => {
    const lines: string[] = [];
    const log = createLog((line) => lines.push(line));
    log.error('probe', `用 ${SECRET} 造一行日志`);
    const output = lines.join('\n');
    for (const fragment of substrings(SECRET)) {
      expect(output).not.toContain(fragment);
    }
    // 整段换成 redact 的标记，不留前后缀原文。
    expect(output).toMatch(/«redacted \d+ chars»/);
  });

  it('插件经 plugin:log 打出的 Google API 密钥写进日志前被抹掉', () => {
    const lines: string[] = [];
    const log = createLog((line) => lines.push(line));
    const key = `AIzaSy${'abcdefghijklmnopqrstuvwxyz0123456'}`;
    log.info('plugin:log', `key=${key}`);
    const output = lines.join('\n');
    for (const fragment of substrings(key)) {
      expect(output).not.toContain(fragment);
    }
    expect(output).toMatch(/«redacted \d+ chars»|\*{3,}/);
  });

  it.each([
    ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'],
    ['AKIAIOSFODNN7EXAMPLE', 'AKIAIOSFODNN7EXAMPLE'],
    ['sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV', 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV'],
    ['password=hunter2secret', 'hunter2secret'],
    ['token=Zx9Qw7Er5Ty3Ui1Op8', 'Zx9Qw7Er5Ty3Ui1Op8'],
    ['Authorization: Bearer eyJhbGciOi.secret.token', 'eyJhbGciOi.secret.token'],
  ])('常见凭据格式都打码：%s', (input, value) => {
    const output = redactSecrets(`开头 ${input} 结尾`);
    for (const fragment of substrings(value)) {
      expect(output).not.toContain(fragment);
    }
    expect(output).toMatch(/«redacted \d+ chars»|\*{3,}/);
  });

  it('私钥块整块替换，不保留任何块内文本', () => {
    const key = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEAunusedsecretmaterial',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n');
    const output = redactSecrets(`证书：${key} 完`);
    expect(output).not.toContain('MIIEow');
    expect(output).not.toContain('PRIVATE KEY');
    expect(output).toContain('[PRIVATE_KEY_REDACTED]');
  });

  it('基座与插件源码不再直接使用 console 写日志', () => {
    const root = fileURLToPath(new URL('.', import.meta.url));
    expect(
      consoleOffenders([
        join(root, '..', '..', 'base', 'src'),
        join(root, '..', '..', '..', 'plugins'),
      ]),
    ).toEqual([]);
  });
});

describe('console 扫描只认源码', () => {
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'feng-console-scan-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('单测文件里的 console 字符串不算，源码里的照旧拦', () => {
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'plugin', 'tests'), { recursive: true });
    writeFileSync(join(root, 'src', 'main.ts'), 'console.log("真源码");\n');
    writeFileSync(join(root, 'src', 'main.test.ts'), 'console.log("单测造数据");\n');
    writeFileSync(join(root, 'src', 'main.test.mjs'), 'console.log("单测造数据");\n');
    writeFileSync(join(root, 'src', 'view.spec.ts'), 'console.log("单测造数据");\n');
    writeFileSync(join(root, 'plugin', 'tests', 'helper.ts'), 'console.log("单测造数据");\n');

    expect(consoleOffenders([root]).map((path) => relative(root, path))).toEqual([
      join('src', 'main.ts'),
    ]);
  });
});

describe('日志输入的兜底分支', () => {
  it('短值整段打码，不留下 4 位原文', () => {
    expect(redactSecrets('password=abc')).not.toContain('abc');
  });

  it('Error、普通对象和函数都转成可写文本', () => {
    const lines: string[] = [];
    const log = createLog((line) => lines.push(line));
    log.warn('probe', new Error('普通错误'));
    log.info('probe', { a: 1 });
    log.info('probe', () => undefined);
    const output = lines.join('\n');
    expect(output).toContain('Error: 普通错误');
    expect(output).toContain('{"a":1}');
    expect(output).toContain('() => undefined');
  });

  it('序列化失败时退回 String', () => {
    const lines: string[] = [];
    const log = createLog((line) => lines.push(line));
    const bad = {
      toJSON(): undefined {
        throw new Error('不可序列化');
      },
    };
    log.error('probe', bad);
    expect(lines.join('\n')).toContain('[object Object]');
  });

  it('默认出口写 stderr', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      createLog().info('probe', '默认出口');
      expect(write).toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });
});

describe('基座日志文件的日期清理与超长截断', () => {
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'feng-log-clean-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('只删超过 14 天的日期日志和它的轮转件，别的文件不动', () => {
    const now = (): Date => new Date(2026, 11, 4, 10, 0, 0); // 2026-12-04
    const old = join(root, '基座-2026-11-14.log'); // 20 天前
    const oldRotated = join(root, '基座-2026-11-12.log.2'); // 22 天前的轮转件
    const recent = join(root, '基座-2026-12-01.log'); // 3 天前
    const recentRotated = join(root, '基座-2026-12-01.log.1');
    const other = join(root, '随手记.txt');
    const otherPrefix = join(root, '插件-2026-11-14.log');
    for (const path of [old, oldRotated, recent, recentRotated, other, otherPrefix]) {
      writeFileSync(path, '原有内容');
    }

    writeLogLine({ dir: root, prefix: '基座', now }, '今天的一行');

    expect(existsSync(old)).toBe(false);
    expect(existsSync(oldRotated)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    expect(existsSync(recentRotated)).toBe(true);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(otherPrefix)).toBe(true);
    expect(existsSync(join(root, '基座-2026-12-04.log'))).toBe(true);
    expect(readFileSync(join(root, '基座-2026-12-04.log'), 'utf8')).toBe('今天的一行\n');
  });

  it('单行超过上限时截断再写，末尾注明原长', () => {
    const now = (): Date => new Date(2026, 11, 4, 10, 0, 0);

    writeLogLine({ dir: root, prefix: '基座', maxBytes: 100, now }, 'x'.repeat(300));

    const text = readFileSync(join(root, '基座-2026-12-04.log'), 'utf8');
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(100);
    expect(text).toContain('（超长，已截断，原长 300 字节）');
    expect(text.startsWith('x')).toBe(true);
  });
});
