import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

interface ChangelogCheckResult {
  ok: boolean;
  message: string;
}

interface BuildReleaseModule {
  checkChangelogHasVersion: (changelogText: string, version: string) => ChangelogCheckResult;
  checkChangelogEntry: (changelogPath: string, version: string) => ChangelogCheckResult;
}

// 脚本是 .mjs、没配 .d.mts，动态 import 后自己断言类型，避免 TS7016。
const scriptUrl = new URL('../../scripts/build-release.mjs', import.meta.url).href;
const { checkChangelogHasVersion, checkChangelogEntry } = (await import(
  scriptUrl
)) as BuildReleaseModule;

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

describe('更新日志版本条目检查', () => {
  it('标题行写了当前版本号就算有，带备注也认', () => {
    const text = '# 更新日志\n\n## 0.1.7（本轮待发）\n\n### 做了什么\n';
    const result = checkChangelogHasVersion(text, '0.1.7');
    expect(result.ok).toBe(true);
    expect(result.message).toContain('0.1.7');
  });

  it('版本号只在正文出现不算，提示补法写清四小节', () => {
    const result = checkChangelogHasVersion(
      '# 更新日志\n\n本轮对应 0.1.7 的改动。\n\n## 0.1.6\n',
      '0.1.7',
    );
    expect(result.ok).toBe(false);
    expect(result.message).toContain('## 0.1.7');
    expect(result.message).toContain('做了什么');
    expect(result.message).toContain('怎么解决的');
  });

  it('按整段版本号匹配，0.1.7 不认 0.1.70 的标题', () => {
    expect(checkChangelogHasVersion('# 更新日志\n\n## 0.1.70\n', '0.1.7').ok).toBe(false);
  });

  it('文件不存在时报没写，并说清先建 CHANGELOG.md', () => {
    const missing = join(tmpdir(), `feng-changelog-missing-${process.pid}-${Date.now()}.md`);
    const result = checkChangelogEntry(missing, '0.1.7');
    expect(result.ok).toBe(false);
    expect(result.message).toContain('CHANGELOG.md');
  });

  it('仓库现有 CHANGELOG.md 已包含 package.json 的当前版本', () => {
    const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      version: string;
    };
    const version = manifest.version;
    const result = checkChangelogEntry(join(repoRoot, 'CHANGELOG.md'), version);
    expect(result.ok).toBe(true);
  });
});
