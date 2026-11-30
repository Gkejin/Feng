import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// npm 包名只许小写 ASCII 这一套字符；pnpm 新版装包时直接拒收别的（ERR_PNPM_INVALID_DEPENDENCY_NAME），
// 旧版装得上不代表合规。中文名写进 description 和目录名，不进包名（apps/知识库 包名是 @feng/knowledge-base）。
const VALID_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

describe('工作区包名', () => {
  it('每个 package.json 的 name 都是合规的小写 ASCII', () => {
    // 已提交的和还没提交的新文件都列，删了还没提交的（磁盘上已经没有）不算。
    const manifests = execFileSync(
      'git',
      ['-c', 'core.quotepath=off', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: repoRoot, encoding: 'utf8' },
    )
      .split('\0')
      .filter((file) => file.endsWith('package.json') && !file.startsWith('vendor/'))
      .filter((file) => existsSync(join(repoRoot, file)));
    expect(manifests.length).toBeGreaterThan(10);
    const bad = manifests.flatMap((file) => {
      const { name } = JSON.parse(readFileSync(join(repoRoot, file), 'utf8')) as { name?: string };
      return name === undefined || VALID_NAME.test(name) ? [] : [`${file}：${name}`];
    });
    expect(bad).toEqual([]);
  });
});
