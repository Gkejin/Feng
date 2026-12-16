import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import stylelint from 'stylelint';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const scriptPath = join(repoRoot, 'scripts', 'check-tokens.mjs');
const configPath = join(repoRoot, 'config', '.stylelintrc.json');

const GOOD_TOKENS = `:root {
  --text-base: 0.875rem;
  --space-4: 1rem;
  --radius-md: 8px;
  --focus-ring-width: 2px;
  --focus-ring-offset: 2px;
  --focus-ring: var(--focus-ring-width) solid var(--c-focus-ring);
}

:root,
:root[data-theme='light'] {
  --c-fg: #111111;
  --c-focus-ring: #2b57c7;
}

:root[data-theme='dark'] {
  --c-fg: #eeeeee;
  --c-focus-ring: #9db6ff;
}
`;

const GOOD_CSS = `body {
  color: var(--c-fg);
  font-size: var(--text-base);
  padding: var(--space-4);
  border-radius: var(--radius-md);
}

:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}
`;

const temporaryRoots: string[] = [];
const THEME_FILES = ['eye-care', 'paper', 'ink'].map(
  (name) => `apps/ui/src/styles/themes/${name}.css`,
);

/** 造一个只含 apps/ui/src/styles 的临时仓库，脚本按同一相对路径找令牌文件。 */
function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'lint-tokens-'));
  temporaryRoots.push(root);
  // 脚本要四份令牌文件都在：样例只写 tokens.css 时，三套主题各补一份空文件。
  const themed = Object.fromEntries(THEME_FILES.map((relative) => [relative, '']));
  for (const [relative, text] of Object.entries({ ...themed, ...files })) {
    const target = join(root, relative);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, text, 'utf8');
  }
  return root;
}

function runChecker(root: string): { code: number; output: string } {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, root], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, output: stdout };
  } catch (error: unknown) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return { code: failure.status ?? 1, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}` };
  }
}

async function lintCss(code: string): Promise<readonly string[]> {
  const result = await stylelint.lint({ code, configFile: configPath });
  return result.results.flatMap((entry) => entry.warnings.map((warning) => warning.rule));
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('check-tokens 跨段检查', () => {
  it('合规样例退出码 0', () => {
    const root = fixture({
      'apps/ui/src/styles/tokens.css': GOOD_TOKENS,
      'apps/ui/src/styles/base.css': GOOD_CSS,
    });
    const result = runChecker(root);
    expect(result.output).toBe('');
    expect(result.code).toBe(0);
  });

  it('深色漏一个令牌就点名报出来', () => {
    const root = fixture({
      'apps/ui/src/styles/tokens.css': GOOD_TOKENS.replace('  --c-focus-ring: #9db6ff;\n', ''),
    });
    const result = runChecker(root);
    expect(result.code).toBe(1);
    expect(result.output).toContain('深色漏改：--c-focus-ring');
  });

  it('引用了没有定义的令牌要报出来', () => {
    const root = fixture({
      'apps/ui/src/styles/tokens.css': GOOD_TOKENS,
      'apps/ui/src/styles/base.css': 'body { color: var(--c-nope); }\n',
    });
    const result = runChecker(root);
    expect(result.code).toBe(1);
    expect(result.output).toContain('--c-nope');
    expect(result.output).toContain('没有定义');
  });

  it('业务 css 里的裸色值与裸 px 字号要报出来', () => {
    const root = fixture({
      'apps/ui/src/styles/tokens.css': GOOD_TOKENS,
      'apps/ui/src/styles/base.css':
        'body { color: #ff0000; background: rgb(1, 2, 3); font-size: 13px; }\n',
    });
    const result = runChecker(root);
    expect(result.code).toBe(1);
    expect(result.output).toContain('#ff0000');
    expect(result.output).toContain('rgb(');
    expect(result.output).toContain('字号');
  });

  it('tsx 内联样式里的裸色值与裸 px 字号同样要报', () => {
    const root = fixture({
      'apps/ui/src/styles/tokens.css': GOOD_TOKENS,
      'apps/ui/src/Panel.tsx':
        "export const a = <div style={{ color: '#ff0000', fontSize: '13px' }} />;\n",
    });
    const result = runChecker(root);
    expect(result.code).toBe(1);
    expect(result.output).toContain('Panel.tsx');
    expect(result.output).toContain('#ff0000');
  });

  it('tsx 类名里的任意字号、Tailwind 行高、风字阶外的自带字号要报，令牌写法放行', () => {
    const root = fixture({
      'apps/ui/src/styles/tokens.css': GOOD_TOKENS,
      'plugins/novel/client/ui/Editor.tsx': [
        'export const a = <p className="text-[17px] leading-8 text-xs" />;',
        'export const b = <p className="text-[length:var(--text-base)] leading-[var(--leading-base)] text-sm" />;',
        '',
      ].join('\n'),
    });
    const result = runChecker(root);
    expect(result.code).toBe(1);
    expect(result.output).toContain('text-[17px]');
    expect(result.output).toContain('leading-8');
    expect(result.output).toContain('text-xs');
    expect(result.output.match(/绕过了字号令牌/gu)).toHaveLength(3);
  });

  it('主题包里同名字号、间距令牌排位颠倒或相等要报', () => {
    const theme = (label: string, sm: string, space3: string): string =>
      [':light', ':dark']
        .map(
          (mode) =>
            `:root[data-theme-package='ink'][data-theme='${mode.slice(1)}'] {\n` +
            `  --text-caption: 0.75rem;\n  --text-sm: ${sm};\n  --text-label: ${label};\n` +
            `  --space-2: 0.5rem;\n  --space-3: ${space3};\n}\n`,
        )
        .join('\n');
    const bad = runChecker(
      fixture({
        'apps/ui/src/styles/tokens.css': GOOD_TOKENS,
        'apps/ui/src/styles/themes/ink.css': theme('0.75rem', '0.8125rem', '0.5rem'),
      }),
    );
    expect(bad.code).toBe(1);
    expect(bad.output).toContain('--text-label（12px）不大于 --text-sm（13px）');
    expect(bad.output).toContain('--space-3（8px）不大于 --space-2（8px）');
    const good = runChecker(
      fixture({
        'apps/ui/src/styles/tokens.css': GOOD_TOKENS,
        'apps/ui/src/styles/themes/ink.css': theme('0.875rem', '0.8125rem', '0.75rem'),
      }),
    );
    expect(good.output).not.toContain('排位不对');
  });

  it('插件 css 用 vw/vh 要报出来，尺寸只能靠容器', () => {
    const root = fixture({
      'apps/ui/src/styles/tokens.css': GOOD_TOKENS,
      'plugins/sample-panel/style.css': '.panel { width: 50vw; height: 60vh; }\n',
    });
    const result = runChecker(root);
    expect(result.code).toBe(1);
    expect(result.output).toContain('vw');
    expect(result.output).toContain('vh');
  });

  it('outline: none 没有等效焦点替代要报出来', () => {
    const root = fixture({
      'apps/ui/src/styles/tokens.css': GOOD_TOKENS,
      'apps/ui/src/styles/base.css': 'button:focus-visible { outline: none; }\n',
    });
    const result = runChecker(root);
    expect(result.code).toBe(1);
    expect(result.output).toContain('outline');
    expect(result.output).toContain('焦点');
  });

  it('同一块里给了令牌焦点环就不算裸 outline: none', () => {
    const root = fixture({
      'apps/ui/src/styles/tokens.css': GOOD_TOKENS,
      'apps/ui/src/styles/base.css':
        'button:focus-visible { outline: none; outline: var(--focus-ring); }\n',
    });
    expect(runChecker(root).code).toBe(0);
  });
});

describe('stylelint 令牌规则', () => {
  it('合规样例一条都不报', async () => {
    expect(await lintCss(GOOD_CSS)).toEqual([]);
  });

  it('裸十六进制颜色被 color-no-hex 拦下', async () => {
    expect(await lintCss('a { color: #ff0000; }')).toContain('color-no-hex');
  });

  it.each([
    ['padding: 4px', 'padding'],
    ['margin: 0 0 16px', 'margin'],
    ['gap: 8px', 'gap'],
    ['font-size: 13px', 'font-size'],
    ['line-height: 20px', 'line-height'],
    ['border-radius: 8px', 'border-radius'],
    ['outline: none', 'outline'],
    ['outline-color: #ff0000', 'outline-color'],
  ])('%s 被 declaration-property-value-allowed-list 拦下', async (declaration) => {
    expect(await lintCss(`a { ${declaration}; }`)).toContain(
      'declaration-property-value-allowed-list',
    );
  });

  it('令牌文件里的色值放行，业务文件里的不放行', async () => {
    const tokens = await stylelint.lint({
      files: [join(repoRoot, 'apps/ui/src/styles/tokens.css')],
      configFile: configPath,
    });
    expect(tokens.results.flatMap((entry) => entry.warnings)).toEqual([]);
    expect(await lintCss('a { color: #ff0000; }')).toContain('color-no-hex');
  });

  it('业务样式用 --c-info 要报：蓝色只给键盘焦点框', () => {
    const root = fixture({
      'apps/ui/src/styles/tokens.css': GOOD_TOKENS,
      'apps/ui/src/styles/base.css': 'a { color: var(--c-info); }\n',
    });
    const result = runChecker(root);
    expect(result.code).toBe(1);
    expect(result.output).toContain('--c-info');
  });

  it('小字只许减不许加：没登记的文件新用小字要报，登记数对得上就过', () => {
    const css = 'p { font-size: var(--text-caption); }\n';
    const tokens = GOOD_TOKENS.replace(
      '--text-base: 0.875rem;',
      '--text-caption: 0.75rem;\n  --text-base: 0.875rem;',
    );
    const fresh = fixture({
      'apps/ui/src/styles/tokens.css': tokens,
      'apps/ui/src/styles/base.css': css,
    });
    const added = runChecker(fresh);
    expect(added.code).toBe(1);
    expect(added.output).toContain('小于正文的字号');

    const registered = fixture({
      'apps/ui/src/styles/tokens.css': tokens,
      'apps/ui/src/styles/base.css': css,
      'scripts/small-text-registry.json': JSON.stringify({
        'apps/ui/src/styles/base.css': { count: 1, why: '样例' },
      }),
    });
    expect(runChecker(registered).code).toBe(0);
  });
});
