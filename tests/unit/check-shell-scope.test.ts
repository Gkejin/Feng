import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HOST_FILES, PENDING, shellScopeProblems } from '../../scripts/check-shell-scope.mjs';

const shellSrc = fileURLToPath(new URL('../../apps/shell/src', import.meta.url));

describe('本体范围检查', () => {
  it('本体里新加一个没登记的功能文件就报错，测试和声明文件不算', () => {
    expect(shellScopeProblems(['tray.ts', 'tray.test.ts', 'x.d.ts'])).toEqual([]);
    const problems = shellScopeProblems(['translate-window.ts']);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('做成插件');
  });

  it('现在的本体都登记过；同一个文件不会既算底座又算待搬', () => {
    expect(shellScopeProblems(readdirSync(shellSrc))).toEqual([]);
    for (const name of PENDING.keys()) expect(HOST_FILES.has(name)).toBe(false);
  });

  it('登记了的文件都还在：搬走了要把那一行删掉', () => {
    const present = new Set(readdirSync(shellSrc).map((name) => name.replace(/\.ts$/u, '')));
    for (const name of [...HOST_FILES.keys(), ...PENDING.keys()])
      expect(present.has(name)).toBe(true);
  });
});
