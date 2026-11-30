import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { MemoryHealthReport } from '../../packages/contracts/src/memory';
import { MEMORY_STORE_SERVICE } from '../../packages/store/src/index';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');
const { checkRuleDocuments } = await import('../../plugins/memory/rules-health.mjs');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Harness {
  readonly root: string;
  readonly rulesPath: string;
  health(): Promise<MemoryHealthReport>;
}

async function harness(files: Readonly<Record<string, string>>): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'memory-rules-health-'));
  dirs.push(root);
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, 'utf8');
  }
  const rulesPath = join(root, '规则.md');
  const values: Record<string, unknown> = { 'memory.rulesPath': rulesPath };
  const states: Record<string, unknown>[] = [];
  let listener: ((payload: Record<string, unknown>) => void) | undefined;
  await applyMemoryPlugin({
    [MEMORY_STORE_SERVICE]: { list: () => [], changes: () => [], write: () => ({ ok: true }) },
    fs: createPluginCapabilities('memory', {
      pluginDir: fileURLToPath(new URL('../../plugins/memory/', import.meta.url)),
      dataDir: root,
    }).fs,
    'settings:service': { all: () => ({ values }) },
    on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
      listener = handler;
      return () => undefined;
    },
    effect: (register: () => () => void) => register(),
    emit: (_type: string, payload: Record<string, unknown>) =>
      states.push(payload['state'] as Record<string, unknown>),
  });
  return {
    root,
    rulesPath,
    async health() {
      listener?.({ op: 'health' });
      await expect.poll(() => states.at(-1)?.['op']).toBe('health');
      return states.at(-1)?.['health'] as MemoryHealthReport;
    },
  };
}

function ruleIssues(report: MemoryHealthReport, code: string) {
  return report.issues.filter((issue) => issue.code === code);
}

describe('规则正文体检', () => {
  it('同一句写三处只收一条，列出每个文件和行号', async () => {
    const h = await harness({
      '规则.md': '# 规则\n先查原因再修改，避免同一个问题反复出现。\n',
      '甲.md': '## 甲\n先查原因再修改，避免同一个问题反复出现!\n',
      '乙.md': '先 查 原 因 再 修 改，\n避 免 同 一 个 问 题 反 复 出 现？\n',
    });
    const issues = ruleIssues(await h.health(), 'memory-rule-duplicate-sentence');
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain('这句在 3 处都写了');
    expect(issues[0]?.locations).toEqual([
      { file: h.rulesPath, line: 2 },
      { file: join(h.root, '甲.md'), line: 2 },
      { file: join(h.root, '乙.md'), line: 1 },
    ]);
  });

  it('短句不报，超过三处写总数且最多只列五处', async () => {
    const files: Record<string, string> = {
      '规则.md': '短句不报。\n这句足够长，用来检查重复位置的数量和上限。\n',
    };
    for (let index = 0; index < 6; index += 1) {
      files['重复' + index + '.md'] = '这句足够长，用来检查重复位置的数量和上限。\n';
    }
    const h = await harness(files);
    const issues = ruleIssues(await h.health(), 'memory-rule-duplicate-sentence');
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain('这句在 7 处都写了');
    expect(issues[0]?.message).toContain('共 7 处');
    expect(issues[0]?.message).not.toContain('短句不报');
    expect(issues[0]?.locations).toHaveLength(3);

    const documents = Object.entries(files).map(([name, content]) => ({
      path: join(h.root, name),
      content,
    }));
    const five = await checkRuleDocuments(documents, () => false, { locationLimit: 5 });
    expect(five[0]?.locations).toHaveLength(5);
    expect(five[0]?.message).toContain('共 7 处');
  });

  it('断掉的反引号和 Markdown 本地路径报出文件行号，已有文件不报', async () => {
    // 反引号里的相对路径，第一段要是规则目录里真有的项才查，所以缺的文件放在已有的「经验」下。
    const missing = join('经验', '缺少.md');
    const h = await harness({
      '规则.md':
        '# 规则\n见 ' +
        String.fromCharCode(96) +
        missing +
        String.fromCharCode(96) +
        '。\n[现有](经验/存在.md)\n[断链](项目/丢失.json)\n',
      '经验/存在.md': '这份文件存在。\n',
    });
    const issues = ruleIssues(await h.health(), 'memory-rule-broken-reference');
    expect(issues).toHaveLength(2);
    expect(issues.map((issue) => issue.location)).toEqual([
      { file: h.rulesPath, line: 2 },
      { file: h.rulesPath, line: 4 },
    ]);
    expect(issues[0]?.message).toContain(missing);
    expect(issues[1]?.message).toContain('项目/丢失.json');
  });

  it('网址不查，体检不改规则文件', async () => {
    const content =
      '# 规则\n[官网](https://example.com/missing.md)\n' +
      String.fromCharCode(96) +
      'https://example.com/no-file.md' +
      String.fromCharCode(96) +
      '\n';
    const h = await harness({ '规则.md': content, '其他.md': '[相对网址](//example.com/no.md)\n' });
    const report = await h.health();
    expect(ruleIssues(report, 'memory-rule-broken-reference')).toEqual([]);
    expect(readFileSync(h.rulesPath, 'utf8')).toBe(content);
  });
});
describe('断链收紧：只查像仓库真路径的引用', () => {
  const contentDocuments = (content: string) => [{ path: join(tmpdir(), '通用记忆.md'), content }];

  it('不该报：项目相对目录、无斜杠文件名、占位符、带冒号的键都不报', async () => {
    const content = [
      '# 规则',
      '跨项目的方案收在 `调研/`，只在一个项目成立的收在 `方案/`。',
      '每个项目各一份 `待办.md`、`不做.md`，脚本是 `check.cjs`，入口是 `AGENTS.md`。',
      '写法是 `项目/<项目>/调研/`。',
      '子会话用 `byok:magpie/group%2Fgroup`。',
    ].join('\n');
    const issues = await checkRuleDocuments(contentDocuments(content), () => false, {
      rootEntries: ['记忆', '项目', '通用记忆.md'],
    });
    expect(issues.filter((issue) => issue.code === 'memory-rule-broken-reference')).toEqual([]);
  });

  it('该报：第一段对得上规则目录里真有的项、Markdown 链接、盘符路径，文件不在时照报', async () => {
    const content =
      '# 规则\n见 `记忆/不存在的文件.md`，另见 [清单](不存在的清单.md) 和 `D:\\不存在\\a.md`。\n';
    const issues = await checkRuleDocuments(contentDocuments(content), () => false, {
      rootEntries: ['记忆'],
    });
    const broken = issues.filter((issue) => issue.code === 'memory-rule-broken-reference');
    expect(broken.map((issue) => issue.message)).toEqual([
      expect.stringContaining('记忆/不存在的文件.md'),
      expect.stringContaining('D:\\不存在\\a.md'),
      expect.stringContaining('不存在的清单.md'),
    ]);
  });

  it('没给规则目录里有哪些项时，反引号里的相对路径一律不查', async () => {
    const content = '# 规则\n见 `记忆/不存在的文件.md`。\n';
    const issues = await checkRuleDocuments(contentDocuments(content), () => false);
    expect(issues.filter((issue) => issue.code === 'memory-rule-broken-reference')).toEqual([]);
  });
});

describe('规则冲突候选', () => {
  const docs = (files: Readonly<Record<string, string>>) =>
    Object.entries(files).map(([name, content]) => ({ path: join(tmpdir(), name), content }));

  const conflicts = async (
    files: Readonly<Record<string, string>>,
    blocks: Readonly<Record<string, string>> = {},
  ) => {
    const documents = docs(files);
    const blockDocuments = Object.entries(blocks).map(([label, content]) => ({
      path: '记忆块：' + label,
      content,
    }));
    const issues = await checkRuleDocuments(documents, () => false, { blockDocuments });
    return issues.filter((issue) => issue.code === 'memory-rule-conflict');
  };

  it('数字打架：同一说法后面数字不同，报出两处文件和行号', async () => {
    const issues = await conflicts({
      '规则.md': '# 规则\n风并发上限 6 个，其他不变。\n',
      '甲.md': '风并发上限 5 个，注意调整。\n',
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.severity).toBe('warning');
    const places = issues[0]?.locations ?? [];
    expect(places).toHaveLength(2);
    expect(places[0]?.line).toBe(2);
    expect(places[1]?.line).toBe(1);
    expect(issues[0]?.message).toContain('数字不一致');
  });

  it('一处不要、一处要：报出两处位置', async () => {
    const issues = await conflicts({
      '规则.md': '# 规则\n不要删除临时文件，保留原样。\n',
      '甲.md': '必须删除临时文件，避免堆积。\n',
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.locations).toHaveLength(2);
    expect(issues[0]?.message).toContain('一处说不要、一处说要');
  });

  it('同一句里自己说的不报', async () => {
    const issues = await conflicts({
      '规则.md': '# 规则\n不要删除临时文件，要删除临时文件，看情况。\n',
    });
    expect(issues).toHaveLength(0);
  });

  it('代码块和网址里的不报', async () => {
    const content = [
      '# 规则',
      '\x60\x60\x60',
      '风并发上限 6 个，代码块里不算。',
      '风并发上限 5 个，也不算。',
      '\x60\x60\x60',
      '网址 https://example.com/风并发上限 6 个 和 https://example.com/风并发上限 5 个 不算。',
      '反引号 \x60风并发上限 6 个\x60 和反引号 \x60风并发上限 5 个\x60 不算。',
      '表格分隔 |---|---| 里的数字 6 个 5 个不算。',
    ].join('\n');
    const issues = await conflicts({ '规则.md': content });
    expect(issues).toHaveLength(0);
  });

  it('同一对只报一次', async () => {
    const issues = await conflicts({
      '规则.md': '# 规则\n风并发上限 6 个，其他不变。\n风并发上限 6 个，再说一次。\n',
      '甲.md': '风并发上限 5 个，注意调整。\n风并发上限 5 个，再次强调。\n',
    });
    expect(issues).toHaveLength(1);
  });

  it('超过 20 条只报 20 条', async () => {
    const files: Record<string, string> = { '规则.md': '# 规则\n' };
    for (let i = 0; i < 25; i += 1) {
      files['规则.md'] +=
        '风并发上限' + i + ' 个说法' + String(i).padStart(2, '0') + '，待确认。\n';
    }
    const issues = await conflicts(files);
    expect(issues.length).toBeLessThanOrEqual(20);
  });

  it('规则和记忆块之间的也能报出', async () => {
    const issues = await conflicts(
      { '规则.md': '# 规则\n风并发上限 6 个，其他不变。\n' },
      { 偏好: '风并发上限 5 个，注意调整。\n' },
    );
    expect(issues).toHaveLength(1);
    const places = issues[0]?.locations ?? [];
    expect(places).toHaveLength(2);
    expect(places.some((p) => p.file.startsWith('记忆块：'))).toBe(true);
  });
});
