import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/scan-secrets.mjs', import.meta.url));
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 把一段源码放进临时目录扫一遍，返回退出码。 */
function scan(source: string): number | null {
  const dir = mkdtempSync(join(tmpdir(), 'feng-scan-secrets-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'sample.ts'), source);
  return spawnSync(process.execPath, [script, '--target', dir], { encoding: 'utf8' }).status;
}

describe('密钥扫描', () => {
  it('值是环境变量名的不算命中：只写了去哪读，不是密钥本身', () => {
    expect(
      scan("export const ENV = { apiKey: 'FENG_MODEL_API_KEY', token: 'GITHUB_TOKEN' };\n"),
    ).toBe(0);
  });

  it('像密钥的值照样报', () => {
    const fake = ['Xk92mPq7', 'LzR4wT5v'].join('');
    expect(scan(`const config = { apiKey: '${fake}' };\n`)).toBe(1);
  });
});
