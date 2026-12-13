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

/**
 * 按 --files 只扫指定的几个文件（提交钩子的用法），返回退出码和输出。
 * @param sources 目录里放哪些文件（文件名 → 内容）
 * @param selected 传进 --files 的文件名
 */
function scanFiles(
  sources: Record<string, string>,
  selected: string[],
): { status: number | null; output: string } {
  const dir = mkdtempSync(join(tmpdir(), 'feng-scan-secrets-files-'));
  dirs.push(dir);
  for (const [name, source] of Object.entries(sources)) {
    writeFileSync(join(dir, name), source);
  }
  const result = spawnSync(
    process.execPath,
    [script, '--files', ...selected.map((name) => join(dir, name))],
    { encoding: 'utf8' },
  );
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('密钥扫描', () => {
  it('赋值右边是函数调用不算命中：从函数取值，不是明文密钥', () => {
    expect(scan('token = readPipeTokenFromAddressFile(dir);\n')).toBe(0);
  });

  it('赋值右边是成员访问或标识符不算命中', () => {
    expect(scan('token = access.tokenValueFromAddressFile;\n')).toBe(0);
    expect(scan('const token = readPipeTokenFromAddressFile;\n')).toBe(0);
  });

  it('值是环境变量名的不算命中：只写了去哪读，不是密钥本身', () => {
    expect(
      scan("export const ENV = { apiKey: 'FENG_MODEL_API_KEY', token: 'GITHUB_TOKEN' };\n"),
    ).toBe(0);
  });

  it('像密钥的值照样报', () => {
    const fake = ['Xk92mPq7', 'LzR4wT5v'].join('');
    expect(scan(`const config = { apiKey: '${fake}' };\n`)).toBe(1);
  });

  it('赋值右边是字符串字面量照旧报', () => {
    const fake = ['token = "Xk92mPq7', 'LzR4wT5v";\n'].join('');
    expect(scan(fake)).toBe(1);
  });

  it('--files 只报传进来的文件：没传进来的带密钥文件不报', () => {
    const fake = ['Xk92mPq7', 'LzR4wT5v'].join('');
    const sources = {
      'clean.ts': 'export const answer = 42;\n',
      'dirty.ts': `const config = { apiKey: '${fake}' };\n`,
    };
    expect(scanFiles(sources, ['dirty.ts']).status).toBe(1);
    const clean = scanFiles(sources, ['clean.ts']);
    expect(clean.status).toBe(0);
    expect(clean.output).not.toContain('dirty.ts');
  });

  it('--files 传干净文件退出 0', () => {
    const result = scanFiles({ 'clean.ts': 'export const answer = 42;\n' }, ['clean.ts']);
    expect(result.status).toBe(0);
    expect(result.output).toContain('扫描 1 个文件');
  });
});
