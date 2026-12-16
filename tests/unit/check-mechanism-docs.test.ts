import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  collectEntries,
  parseEntry,
  stagedWarnings,
  staleWarnings,
} from '../../scripts/check-mechanism-docs.mjs';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SAMPLE = `---
标题: 示例机制
分类: 基座
关键词: [示例]
代码位置:
  - src/foo.ts
  - apps/bar.ts
测试:
  - tests/unit/foo.test.ts
最后核对: 2026-12-01 abc1234
---

# 示例机制
`;

describe('机制手册元数据解析', () => {
  it('读出代码位置和最后核对提交号', () => {
    const entry = parseEntry(SAMPLE, 'docs/机制/基座/示例.md');
    expect(entry.file).toBe('docs/机制/基座/示例.md');
    expect(entry.title).toBe('示例机制');
    expect(entry.codePaths).toEqual(['src/foo.ts', 'apps/bar.ts']);
    expect(entry.commit).toBe('abc1234');
  });

  it('没有 frontmatter 的文档不当条目', () => {
    const entry = parseEntry('# 随便一份文档\n', 'docs/机制/x.md');
    expect(entry.codePaths).toEqual([]);
    expect(entry.commit).toBeNull();
  });

  it('从目录里收条目，跳过模板和目录索引', () => {
    const root = mkdtempSync(join(tmpdir(), 'feng-mech-parse-'));
    tempDirs.push(root);
    const dir = join(root, 'docs', '机制', '基座');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '示例.md'), SAMPLE);
    writeFileSync(join(root, 'docs', '机制', '模板.md'), SAMPLE);
    writeFileSync(join(dir, '索引.md'), SAMPLE);
    const entries = collectEntries(root);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.file).toBe('docs/机制/基座/示例.md');
  });
});

describe('防过期提醒', () => {
  const entry = parseEntry(SAMPLE, 'docs/机制/基座/示例.md');

  it('提交号之后代码位置有改动就报可能过期', () => {
    const warnings = staleWarnings([entry], () => 'abc1234 改了 foo\ndef5678 改了 bar\n');
    expect(warnings).toHaveLength(1);
    expect(warnings[0] ?? '').toContain('可能过期');
    expect(warnings[0] ?? '').toContain('docs/机制/基座/示例.md');
    expect(warnings[0] ?? '').toContain('abc1234');
  });

  it('没改动就不报', () => {
    expect(staleWarnings([entry], () => '')).toEqual([]);
  });

  it('提交号在历史里找不到就报没法判断，不悄悄跳过', () => {
    const warnings = staleWarnings([entry], () => null);
    expect(warnings).toHaveLength(1);
    expect(warnings[0] ?? '').toContain('找不到');
    expect(warnings[0] ?? '').toContain('abc1234');
  });

  it('缺最后核对或代码位置的条目跳过', () => {
    expect(staleWarnings([parseEntry('---\n标题: x\n---\n')], () => 'anything')).toEqual([]);
  });
});

describe('暂存区漏改提醒', () => {
  const entry = parseEntry(SAMPLE, 'docs/机制/基座/示例.md');

  it('改了代码位置却没改条目就报出来', () => {
    const warnings = stagedWarnings([entry], ['src/foo.ts']);
    expect(warnings).toHaveLength(1);
    expect(warnings[0] ?? '').toContain('docs/机制/基座/示例.md');
    expect(warnings[0] ?? '').toContain('src/foo.ts');
  });

  it('条目一起改了就不报', () => {
    expect(stagedWarnings([entry], ['src/foo.ts', 'docs/机制/基座/示例.md'])).toEqual([]);
  });

  it('改的是别的文件不报', () => {
    expect(stagedWarnings([entry], ['README.md'])).toEqual([]);
  });
});

describe('脚本端到端（隔离的临时仓库）', () => {
  it('--staged 报出漏改条目，默认模式报出可能过期，且都只提醒不拦', () => {
    const repo = mkdtempSync(join(tmpdir(), 'feng-mech-docs-'));
    tempDirs.push(repo);
    const git = (args: string[]) => {
      const result = spawnSync(
        'git',
        ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.quotepath=false', ...args],
        { cwd: repo, encoding: 'utf8' },
      );
      expect(result.status).toBe(0);
      return result.stdout.trim();
    };
    git(['init', '-q']);
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'foo.ts'), 'export const a = 1;\n');
    git(['add', '.']);
    git(['commit', '-q', '-m', 'init']);
    const commit = git(['rev-parse', '--short', 'HEAD']);
    mkdirSync(join(repo, 'docs', '机制', '测试'), { recursive: true });
    writeFileSync(
      join(repo, 'docs', '机制', '测试', '条目.md'),
      `---
标题: 示例
分类: 基座
关键词: [x]
代码位置:
  - src/foo.ts
测试:
  - x.test.ts
最后核对: 2026-12-01 ${commit}
---

# 示例
`,
    );
    git(['add', '.']);
    git(['commit', '-q', '-m', 'add doc']);

    writeFileSync(join(repo, 'src', 'foo.ts'), 'export const a = 2;\n');
    git(['add', 'src/foo.ts']);

    const script = fileURLToPath(
      new URL('../../scripts/check-mechanism-docs.mjs', import.meta.url),
    );
    const run = (args: string[]) =>
      spawnSync(process.execPath, [script, ...args], {
        cwd: repo,
        encoding: 'utf8',
        env: { ...process.env, ['FENG_MECHANISM_ROOT']: repo },
      });

    const staged = run(['--staged']);
    expect(staged.status).toBe(0);
    expect(staged.stdout + staged.stderr).toContain('docs/机制/测试/条目.md');
    expect(staged.stdout + staged.stderr).toContain('src/foo.ts');

    git(['commit', '-q', '-m', 'change code']);
    const stale = run([]);
    expect(stale.status).toBe(0);
    expect(stale.stdout + stale.stderr).toContain('可能过期');
    expect(stale.stdout + stale.stderr).toContain('docs/机制/测试/条目.md');

    // 提交号在历史里找不到（历史被重写过）：报出来，不悄悄当成没过期。
    writeFileSync(
      join(repo, 'docs', '机制', '测试', '旧条目.md'),
      `---
标题: 旧条目
代码位置:
  - src/foo.ts
最后核对: 2026-12-01 deadbee
---

# 旧条目
`,
    );
    const missing = run([]);
    expect(missing.status).toBe(0);
    expect(missing.stdout + missing.stderr).toContain('docs/机制/测试/旧条目.md');
    expect(missing.stdout + missing.stderr).toContain('找不到');
  });
});
