import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

interface Issue {
  kind: string;
  file: string;
  line: number | null;
  message: string;
  rule?: string;
}

interface GateResult {
  ok: boolean;
  scanned: number;
  files: number;
  total: number;
  truncated: boolean;
  incomplete: boolean;
  issues: Issue[];
}

type ScopedFs = ReturnType<ReturnType<typeof createPluginCapabilities>['fs']>;

const gateUrl = new URL('../../plugins/projects/server/gate.mjs', import.meta.url).href;
const gate = (await import(gateUrl)) as {
  runGateScan: (
    fs: ScopedFs,
    root: string,
    options?: {
      mode?: 'full' | 'secrets';
      files?: string[];
      privateWords?: string[];
      skipRoots?: string[];
    },
  ) => Promise<GateResult>;
  scanText: (
    text: string,
    options?: { mode?: string; privateWords?: string[]; checkSecrets?: boolean },
  ) => { kind: string; line: number; rule?: string }[];
  lineHasLocalUserDir: (line: string) => boolean;
  parsePrivateWords: (text: string) => string[];
  parseGitignore: (text: string) => unknown[];
  ignoredByGitignore: (rules: unknown[], relative: string) => boolean;
  isUserDataPath: (relative: string) => boolean;
  gateSummaryOf: (result: unknown, at: number) => unknown;
};

const temps: string[] = [];
function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `feng-projects-${label}-`));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** 运行时拼出来的假数据：源码里不出现完整的令牌、用户目录和聊天原话样子，免得本仓库自己的检查误报。 */
const FAKE_TOKEN = `${['gh', 'p_'].join('')}${'A1b2C3d4'.repeat(5)}`;
const USER_DIR = ['C:', 'Users', 'zhangsan', 'notes.txt'].join('\\');
const MAC_DIR = ['', 'Users', 'lisi', 'work'].join('/');
const CHAT_QUOTE = `\u7528\u6237 2026-01-02 说`;
const PRIVATE_WORD = 'lanqiao-dev';

/** 只读看一个目录，和插件真实运行时同一套作用域。 */
function readFsOf(root: string): ScopedFs {
  const pluginDir = tempDir('plugin');
  const dataDir = tempDir('data');
  return createPluginCapabilities('projects', { pluginDir, dataDir }).fs({ readonlyAllow: [root] });
}

function write(root: string, relative: string, text: string | Buffer): void {
  const target = join(root, ...relative.split('/'));
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, text);
}

describe('projects 门禁纯函数', () => {
  it('本机用户目录：真名报，占位名和变量不报', () => {
    expect(gate.lineHasLocalUserDir(`路径 ${USER_DIR}`)).toBe(true);
    expect(gate.lineHasLocalUserDir(`在 ${MAC_DIR} 下`)).toBe(true);
    expect(gate.lineHasLocalUserDir(['', 'home', 'wangwu', 'x'].join('/'))).toBe(true);
    expect(gate.lineHasLocalUserDir('C:/Users/me/project')).toBe(false);
    expect(gate.lineHasLocalUserDir('C:\\Users\\Public\\x')).toBe(false);
    expect(gate.lineHasLocalUserDir('C:\\Users\\%USERNAME%\\x')).toBe(false);
    expect(gate.lineHasLocalUserDir('/home/<name>/x')).toBe(false);
    expect(gate.lineHasLocalUserDir('/Users/someone/x')).toBe(false);
    expect(gate.lineHasLocalUserDir('const users = 1; // home page')).toBe(false);
    // 路径中间的 /home/ 不算（比如网址或别的目录下的 home）。
    expect(gate.lineHasLocalUserDir('https://example.com/home/page')).toBe(false);
  });

  it('私人词表：去空行、去注释、少于两个字的不要，统一小写', () => {
    expect(gate.parsePrivateWords('# 注释\n\nA\n LanQiao-Dev \r\nok\n')).toEqual([
      'lanqiao-dev',
      'ok',
    ]);
    expect(gate.parsePrivateWords(undefined as unknown as string)).toEqual([]);
  });

  it('scanText 全套模式逐行报类别和行号，不带原文', () => {
    const text = [
      'const a = 1;',
      `const token = '${FAKE_TOKEN}';`,
      `// 见 ${USER_DIR}`,
      `作者 ${PRIVATE_WORD.toUpperCase()}`,
      CHAT_QUOTE,
    ].join('\n');
    const found = gate.scanText(text, { mode: 'full', privateWords: [PRIVATE_WORD] });
    expect(found.map((hit) => [hit.kind, hit.line])).toEqual([
      ['secret', 2],
      ['local-path', 3],
      ['private-word', 4],
      ['chat-quote', 5],
    ]);
    expect(JSON.stringify(found)).not.toContain(FAKE_TOKEN);
    expect(JSON.stringify(found)).not.toContain('zhangsan');
  });

  it('scanText 只查密钥模式不管路径、私人词和聊天原话', () => {
    const text = [`${USER_DIR}`, PRIVATE_WORD, CHAT_QUOTE, `key = "${FAKE_TOKEN}"`].join('\n');
    const found = gate.scanText(text, { mode: 'secrets', privateWords: [PRIVATE_WORD] });
    expect(found.map((hit) => hit.kind)).toEqual(['secret']);
  });

  it('通用赋值规则只认带引号的字面量，环境变量名不算密钥', () => {
    expect(gate.scanText('API_KEY=FENG_MODEL_API_KEY', { mode: 'secrets' })).toEqual([]);
    expect(gate.scanText('token: process.env.X', { mode: 'secrets' })).toEqual([]);
  });

  it('用户数据路径：运行数据、数据目录和数据库文件', () => {
    expect(gate.isUserDataPath('运行数据/日志.txt')).toBe(true);
    expect(gate.isUserDataPath('fixtures/数据/设置/a.json')).toBe(true);
    expect(gate.isUserDataPath('store/app.sqlite')).toBe(true);
    expect(gate.isUserDataPath('store/app.db-wal')).toBe(true);
    expect(gate.isUserDataPath('docs/数据库设计.md')).toBe(false);
    expect(gate.isUserDataPath('src/database.ts')).toBe(false);
  });

  it('根 .gitignore 简化读法：名字规则任意层生效，带斜杠的从根算，有反选整份不用', () => {
    const rules = gate.parseGitignore('# x\nnode_modules/\n*.log\n/out\nsecret/keys.txt\n');
    expect(gate.ignoredByGitignore(rules, 'a/b/debug.log')).toBe(true);
    expect(gate.ignoredByGitignore(rules, 'out/x.js')).toBe(true);
    expect(gate.ignoredByGitignore(rules, 'src/out/x.js')).toBe(false);
    expect(gate.ignoredByGitignore(rules, 'secret/keys.txt')).toBe(true);
    expect(gate.ignoredByGitignore(rules, 'src/a.ts')).toBe(false);
    expect(gate.parseGitignore('*.log\n!keep.log\n')).toEqual([]);
  });

  it('gateSummaryOf 只留时间、过没过和计数', () => {
    expect(
      gate.gateSummaryOf({ ok: false, total: 3, scanned: 9, truncated: false, issues: [{}] }, 42),
    ).toEqual({ at: 42, ok: false, total: 3, scanned: 9, truncated: false, incomplete: false });
  });
});

describe('projects 门禁扫真实目录', () => {
  it('全仓体检：逐条给文件和行号，跳过依赖目录和 .gitignore 忽略的文件', async () => {
    const root = tempDir('open');
    write(root, 'README.md', '# 示例\n');
    write(root, 'src/config.ts', `export const x = 1;\nexport const token = '${FAKE_TOKEN}';\n`);
    write(root, 'docs/说明.md', `第一行\n本机在 ${USER_DIR}\n`);
    write(root, 'notes/chat.md', `${CHAT_QUOTE}\n`);
    write(root, 'notes/author.md', `作者：${PRIVATE_WORD}\n`);
    write(root, '运行数据/state.json', '{}\n');
    write(root, 'cache.sqlite', Buffer.from([0, 1, 2, 3]));
    write(root, 'node_modules/pkg/index.js', `const t = '${FAKE_TOKEN}';\n`);
    write(root, 'dist/out.js', `const t = '${FAKE_TOKEN}';\n`);
    write(root, '.gitignore', 'ignored.txt\n');
    write(root, 'ignored.txt', `const t = '${FAKE_TOKEN}';\n`);

    const result = await gate.runGateScan(readFsOf(root), root, {
      mode: 'full',
      privateWords: [PRIVATE_WORD],
    });
    const brief = result.issues
      .map((issue) => `${issue.kind}@${issue.file}:${issue.line ?? '-'}`)
      .sort();
    expect(brief).toEqual(
      [
        'secret@src/config.ts:2',
        'local-path@docs/说明.md:2',
        'chat-quote@notes/chat.md:1',
        'private-word@notes/author.md:1',
        'user-data@运行数据/state.json:-',
        'user-data@cache.sqlite:-',
      ].sort(),
    );
    expect(result.ok).toBe(false);
    expect(result.total).toBe(6);
    const shown = JSON.stringify(result);
    expect(shown).not.toContain(FAKE_TOKEN);
    expect(shown).not.toContain(PRIVATE_WORD);
    expect(shown).not.toContain('zhangsan');
    expect(shown).not.toContain(root);
  });

  it('同一本机路径在私人项目里不误拦：只查密钥', async () => {
    const root = tempDir('private');
    write(root, 'docs/说明.md', `本机在 ${USER_DIR}\n作者 ${PRIVATE_WORD}\n${CHAT_QUOTE}\n`);
    write(root, '运行数据/state.json', '{}\n');
    const result = await gate.runGateScan(readFsOf(root), root, {
      mode: 'secrets',
      privateWords: [PRIVATE_WORD],
    });
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.scanned).toBe(2);
  });

  it('私人项目照样挡密钥', async () => {
    const root = tempDir('private-secret');
    write(root, '.env.example', `TOKEN="${FAKE_TOKEN}"\n`);
    const result = await gate.runGateScan(readFsOf(root), root, { mode: 'secrets' });
    expect(result.issues.map((issue) => [issue.kind, issue.file, issue.line])).toEqual([
      ['secret', '.env.example', 1],
    ]);
  });

  it('.secrets-allow 里的文件不做密钥检查，其余照查', async () => {
    const root = tempDir('allow');
    write(root, '.secrets-allow', '# 测试夹具\ntests/fixtures/**\n');
    write(root, 'tests/fixtures/sample.ts', `const t = '${FAKE_TOKEN}';\n`);
    write(root, 'src/a.ts', `const t = '${FAKE_TOKEN}';\n`);
    const result = await gate.runGateScan(readFsOf(root), root, { mode: 'full' });
    expect(result.issues.map((issue) => issue.file)).toEqual(['src/a.ts']);
  });

  it('增量检查只看给的文件：相对路径、绝对路径都认，出了根目录和依赖目录的忽略', async () => {
    const root = tempDir('incremental');
    write(root, 'a.md', `${USER_DIR}\n`);
    write(root, 'b.md', `${USER_DIR}\n`);
    write(root, 'node_modules/x.js', `${USER_DIR}\n`);
    const outside = tempDir('outside');
    write(outside, 'c.md', `${USER_DIR}\n`);
    const result = await gate.runGateScan(readFsOf(root), root, {
      mode: 'full',
      files: [
        'a.md',
        join(root, 'a.md'),
        'node_modules/x.js',
        join(outside, 'c.md'),
        'gone.md',
        '',
      ],
    });
    expect(result.issues.map((issue) => `${issue.kind}@${issue.file}:${issue.line}`)).toEqual([
      'local-path@a.md:1',
    ]);
    expect(result.files).toBe(1);
  });

  it('增量检查里用户数据目录的改动照样拦', async () => {
    const root = tempDir('incremental-data');
    write(root, '数据/设置/settings.json', '{}\n');
    const result = await gate.runGateScan(readFsOf(root), root, {
      mode: 'full',
      files: ['数据/设置/settings.json'],
    });
    expect(result.issues.map((issue) => issue.kind)).toEqual(['user-data']);
  });

  it('超过 2 MB 读取上限的文本文件报一条「内容没查到」，图片压缩包这类照旧跳过；增量、只查密钥模式也报（复审 R15）', async () => {
    const root = tempDir('big');
    const big = 'x'.repeat(3 * 1024 * 1024) + `\nconst t = '${FAKE_TOKEN}';\n`;
    write(root, 'big.txt', big);
    write(root, 'big.zip', Buffer.concat([Buffer.alloc(3 * 1024 * 1024, 0), Buffer.from('x')]));
    const full = await gate.runGateScan(readFsOf(root), root, { mode: 'full' });
    expect(full.issues.map((issue) => `${issue.kind}@${issue.file}`)).toEqual([
      'too-large-to-scan@big.txt',
    ]);
    expect(full.ok).toBe(false);

    const secrets = await gate.runGateScan(readFsOf(root), root, { mode: 'secrets' });
    expect(secrets.issues.map((issue) => issue.kind)).toEqual(['too-large-to-scan']);
    const incremental = await gate.runGateScan(readFsOf(root), root, {
      mode: 'secrets',
      files: ['big.txt', 'big.zip'],
    });
    expect(incremental.issues.map((issue) => `${issue.kind}@${issue.file}`)).toEqual([
      'too-large-to-scan@big.txt',
    ]);
  });

  it('目录太深没走完：一条问题都没有也不算通过，标出没查完（复审 R15）', async () => {
    const root = tempDir('deep');
    const deep = Array.from({ length: 45 }, (_, i) => `d${i}`).join('/');
    write(root, `${deep}/leaf.md`, '# 叶子\n');
    write(root, 'README.md', '# 示例\n');
    const result = await gate.runGateScan(readFsOf(root), root, { mode: 'full' });
    expect(result.total).toBe(0);
    expect(result.incomplete).toBe(true);
    expect(result.ok).toBe(false);
  });

  it('二进制文件不按文本扫，skipRoots 里的目录不进去，链接不跟', async () => {
    const root = tempDir('skip');
    write(root, 'img.bin', Buffer.concat([Buffer.from(FAKE_TOKEN), Buffer.from([0, 0, 0])]));
    write(root, 'feng-data/x.md', `${USER_DIR}\n`);
    const elsewhere = tempDir('elsewhere');
    write(elsewhere, 'leak.md', `${USER_DIR}\n`);
    let linked = false;
    try {
      symlinkSync(elsewhere, join(root, 'linked'), 'junction');
      linked = true;
    } catch {
      // 有的系统不让普通用户建链接：这一项就只测前两条。
    }
    const result = await gate.runGateScan(readFsOf(root), root, {
      mode: 'full',
      skipRoots: [join(root, 'feng-data')],
    });
    expect(result.issues).toEqual([]);
    expect(result.files).toBe(1);
    expect(linked || result.files === 1).toBe(true);
  });
});
