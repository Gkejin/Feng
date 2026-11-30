import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as licensesModule from '../../scripts/third-party-licenses.mjs';
import { describe, expect, it } from 'vitest';

interface Entry {
  name: string;
  version: string;
  license: string;
  homepage: string;
}
interface CheckResult {
  ok: boolean;
  differences: string[];
}
interface RunDeps {
  runPnpm: () => string;
  readFile: (path: string) => string;
  writeFile: (path: string, text: string) => void;
  manifestPath: string;
  log: (text: string) => void;
  error: (text: string) => void;
}
interface LicensesApi {
  buildMarkdown: (entries: Entry[]) => string;
  checkManifest: (args: { currentEntries: Entry[]; manifestText: string }) => CheckResult;
  extractSnapshot: (markdown: string) => Entry[] | null;
  normalizeEntries: (raw: unknown) => Entry[];
  run: (argv: string[], deps?: Partial<RunDeps>) => number;
}

const api = licensesModule as unknown as LicensesApi;

// 假 pnpm 输出：pnpm licenses list --prod --json 的原始形状，按许可证分组、一个包可有多个版本。
const fakePnpmOutput = {
  MIT: [
    { name: 'zeta', versions: ['2.0.0'], license: 'MIT', homepage: 'https://z.example' },
    { name: 'alpha', versions: ['1.3.0', '1.2.0'], license: 'MIT', homepage: '' },
  ],
  'Apache-2.0': [
    { name: 'beta', versions: ['3.0.0'], license: 'Apache-2.0', homepage: 'https://b.example' },
  ],
  'GPL-3.0-only': [{ name: 'gpl-pkg', versions: ['1.0.0'], license: 'GPL-3.0-only', homepage: '' }],
  AGPL: [{ name: 'agpl-pkg', versions: ['2.1.0'], license: 'AGPL-3.0', homepage: '' }],
  SSPL: [{ name: 'sspl-pkg', versions: ['1.4.0'], license: 'SSPL-1.0', homepage: '' }],
  UNLICENSED: [
    { name: 'no-license-pkg', versions: ['0.4.0'], license: 'UNLICENSED', homepage: '' },
  ],
};

/** 用假输出跑一次 --check；临时目录跑完当场永久删。 */
function checkWith(fakeOutput: unknown, manifestText: string) {
  const dir = mkdtempSync(join(tmpdir(), 'feng-licenses-'));
  const manifestPath = join(dir, 'THIRD_PARTY_LICENSES.md');
  const logs: string[] = [];
  const errors: string[] = [];
  writeFileSync(manifestPath, manifestText, 'utf8');
  try {
    const code = api.run(['--check'], {
      runPnpm: () => JSON.stringify(fakeOutput),
      readFile: (path) => readFileSync(path, 'utf8'),
      writeFile: (path, text) => writeFileSync(path, text, 'utf8'),
      manifestPath,
      log: (text) => logs.push(text),
      error: (text) => errors.push(text),
    });
    return { code, logs, errors };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

describe('第三方许可证清单', () => {
  it('按许可证分组、组内按包名和版本排序，限制分发的单独放在开头', () => {
    const entries = api.normalizeEntries(fakePnpmOutput);
    const markdown = api.buildMarkdown(entries);

    const warnAt = markdown.indexOf('## 要注意的');
    const apacheAt = markdown.indexOf('## Apache-2.0');
    const mitAt = markdown.indexOf('## MIT');
    expect(warnAt).toBeGreaterThanOrEqual(0);
    expect(warnAt).toBeLessThan(apacheAt);
    expect(apacheAt).toBeLessThan(mitAt);

    const mitSection = markdown.slice(mitAt);
    expect(mitSection.indexOf('alpha')).toBeLessThan(mitSection.indexOf('zeta'));
    expect(mitSection.indexOf('1.2.0')).toBeLessThan(mitSection.indexOf('1.3.0'));

    const warnSection = markdown.slice(warnAt, apacheAt);
    for (const name of ['agpl-pkg', 'gpl-pkg', 'no-license-pkg', 'sspl-pkg']) {
      expect(warnSection).toContain(name);
    }
    expect(markdown).not.toContain('## GPL-3.0-only');
    expect(markdown).not.toContain('## UNLICENSED');

    // 快照能原样取回，--check 靠它做语义比对。
    expect(api.extractSnapshot(markdown)).toEqual(entries);
  });

  it('清单过期时 --check 退出 1 并逐条列出差异', () => {
    const oldEntries = api.normalizeEntries({
      MIT: [
        { name: 'alpha', versions: ['1.2.0'], license: 'MIT', homepage: '' },
        { name: 'removed-pkg', versions: ['9.9.9'], license: 'MIT', homepage: '' },
      ],
    });
    const stale = api.buildMarkdown(oldEntries);
    const { code, errors } = checkWith(fakePnpmOutput, stale);
    const output = errors.join('\n');
    expect(code).toBe(1);
    expect(output).toContain('清单缺少（当前新增）');
    expect(output).toContain('zeta@2.0.0');
    expect(output).toContain('gpl-pkg@1.0.0');
    expect(output).toContain('清单多出（当前已无）');
    expect(output).toContain('removed-pkg@9.9.9');
    expect(output).not.toContain('alpha@1.2.0');
  });

  it('许可证或主页变化也算差异', () => {
    const before = api.normalizeEntries({
      MIT: [{ name: 'alpha', versions: ['1.2.0'], license: 'MIT', homepage: '' }],
    });
    const after = api.normalizeEntries({
      MIT: [{ name: 'alpha', versions: ['1.2.0'], license: 'MIT', homepage: 'https://a.example' }],
    });
    const result = api.checkManifest({
      currentEntries: after,
      manifestText: api.buildMarkdown(before),
    });
    expect(result.ok).toBe(false);
    expect(result.differences.join('\n')).toContain('主页 （空） → https://a.example');
  });

  it('清单与当前依赖一致时 --check 退出 0', () => {
    const fresh = api.buildMarkdown(api.normalizeEntries(fakePnpmOutput));
    const { code, logs, errors } = checkWith(fakePnpmOutput, fresh);
    expect(errors).toEqual([]);
    expect(code).toBe(0);
    expect(logs.join('\n')).toContain('一致');
  });
});
