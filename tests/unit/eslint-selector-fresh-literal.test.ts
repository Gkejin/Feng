import { fileURLToPath } from 'node:url';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

// t1979：取状态的选择器里返回「?? []」「?? {}」会每次给新值，React 更新死循环（#185，t1978）；
// 仓库的 eslint 配置要拦住这几种写法，改成顶层固定常量就不拦。
// 先按仓库配置算出某个文件最终生效的 no-restricted-syntax，再只拿这一条规则跑样例（不跑带类型的规则，快）。
const root = fileURLToPath(new URL('../..', import.meta.url));
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: fileURLToPath(new URL('../../config/eslint.config.js', import.meta.url)),
});
const linter = new Linter({ configType: 'flat' });

type RuleEntry = Linter.RuleEntry;

async function restrictedSyntax(file: string): Promise<RuleEntry> {
  const config = (await eslint.calculateConfigForFile(`${root}/${file}`)) as {
    rules?: Record<string, RuleEntry>;
  };
  const rule = config.rules?.['no-restricted-syntax'];
  if (rule === undefined) throw new Error(`${file} 没有生效的 no-restricted-syntax`);
  return rule;
}

async function freshEmptyHits(code: string, file: string): Promise<number> {
  const messages = linter.verify(
    code,
    {
      files: ['**/*.ts'],
      languageOptions: { parser: tseslint.parser },
      rules: { 'no-restricted-syntax': await restrictedSyntax(file) },
    },
    'sample.ts',
  );
  return messages.filter((item) => item.message.includes('#185')).length;
}

const SHELL = 'apps/ui/src/components/__lint_sample__.ts';
const PLUGIN = 'plugins/groups/client/ui/__lint_sample__.ts';
const HEADER =
  'declare function useWorkspace<T>(pick: (data: { running: Record<string, string[]> }) => T): T;\n';

describe('eslint 拦取状态选择器里的新空值', () => {
  it.each([
    ['外壳', SHELL],
    ['插件 client', PLUGIN],
  ])('%s：?? [] 报错', async (_where, file) => {
    const code = `${HEADER}export const pick = (id: string) => useWorkspace((data) => data.running[id] ?? []);\n`;
    expect(await freshEmptyHits(code, file)).toBe(1);
  });

  it('块里 return x || {}、三元里的空数组也报', async () => {
    const code =
      HEADER +
      'export const a = (id: string) => useWorkspace((data) => { return data.running[id] || {}; });\n' +
      "export const b = (id: string) => useWorkspace((data) => (id === '' ? [] : data.running[id]));\n";
    expect(await freshEmptyHits(code, SHELL)).toBe(2);
  });

  it('改成模块顶层固定常量：不报', async () => {
    const code =
      HEADER +
      'const NONE: readonly string[] = [];\n' +
      'export const pick = (id: string) => useWorkspace((data) => data.running[id] ?? NONE);\n';
    expect(await freshEmptyHits(code, SHELL)).toBe(0);
  });

  it('React 自带的 useMemo 不在此列', async () => {
    const code =
      'declare function useMemo<T>(make: () => T, deps: unknown[]): T;\n' +
      'export const pick = (list?: string[]) => useMemo(() => list ?? [], [list]);\n';
    expect(await freshEmptyHits(code, SHELL)).toBe(0);
  });

  it('插件 client 原有的沙箱拦截还在，没被覆盖', async () => {
    const code = 'export const bridge = (window as unknown as { fengApp: unknown }).fengApp;\n';
    const messages = linter.verify(
      code,
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tseslint.parser },
        rules: { 'no-restricted-syntax': await restrictedSyntax(PLUGIN) },
      },
      'sample.ts',
    );
    expect(messages.some((item) => item.message.includes('fengApp'))).toBe(true);
  });
});
