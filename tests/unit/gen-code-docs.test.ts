import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { rootReadmeProblems, strayReadmes } from '../../scripts/check-feature-docs.mjs';
import {
  commentSummary,
  describeSource,
  OUT_DIR,
  readmeSectionText,
  renderDocs,
  staleDocs,
  writeDocs,
} from '../../scripts/gen-code-docs.mjs';

const dirs: string[] = [];

afterEach(() => {
  // 测试自己建的临时仓库，跑完当场删。
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, path: string, text: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** 一个最小的仓库：一个插件，一个源码文件，一份测试（不该进文档）。 */
function tempRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'gen-code-docs-'));
  dirs.push(root);
  write(
    root,
    'plugins/demo/package.json',
    JSON.stringify({
      name: '@feng/demo',
      description: '演示插件',
      fengApp: { id: 'demo', title: '演示', provides: ['svc'], requires: ['other:store'] },
    }),
  );
  write(
    root,
    'plugins/demo/state.mjs',
    '/**\n * 演示状态：只做加法，\n * 不碰文件。\n */\n\n/** 两数相加。 */\nexport function add(a, b) {\n  return a + b;\n}\n',
  );
  write(root, 'plugins/demo/state.test.mjs', 'export const skipped = 1;\n');
  return root;
}

describe('代码结构文档：从代码生成', () => {
  it('文件开头的说明和每个导出的说明都取第一段，中文断行并回不加空格', () => {
    const js = describeSource(
      'a.mjs',
      "import x from 'y';\n\n// 文件说明第一行，\n// 接着第二行。\n\n/** 常量说明。 */\nexport const LIMIT = 3;\n/** 箭头函数。\n * @param n 数\n */\nexport const twice = (n) => n * 2;\nexport { other } from './other.mjs';\n",
    );
    expect(js.summary).toBe('文件说明第一行，接着第二行。');
    expect(js.exports).toEqual([
      { name: 'LIMIT', kind: 'const', line: 7, doc: '常量说明。' },
      { name: 'twice(n)', kind: 'function', line: 11, doc: '箭头函数。' },
      { name: 'other', kind: 'reexport', line: 12, doc: '从 ./other.mjs' },
    ]);
    const ts = describeSource(
      'b.ts',
      '/** 接口说明 */\nexport interface Box {\n  size: number;\n}\nexport type Id = string;\n/** 贴着声明的是声明的说明，不算文件说明。 */\nexport class Store {}\n',
    );
    expect(ts.summary).toBe('');
    expect(ts.exports.map((item) => `${item.kind}:${item.name}:${item.line}`)).toEqual([
      'interface:Box:2',
      'type:Id:5',
      'class:Store:7',
    ]);
    expect(commentSummary('/** 第一段\n * 接着。\n *\n * 第二段不要。 */')).toBe('第一段接着。');
  });

  it('每个导出的行号是源码里该导出的起始行，多变量声明按各自声明行', () => {
    const text = [
      '// 文件头，不算。',
      '',
      'export const A = 1;',
      'export const B = 2, C = 3;',
      'export function fn() {}',
      'export default class D {}',
      "export { E } from './e.mjs';",
      '',
    ].join('\n');
    const js = describeSource('c.mjs', text);
    expect(js.exports.map((item) => `${item.name}@${item.line}`)).toEqual([
      'A@3',
      'B@4',
      'C@4',
      'fn()@5',
      'D@6',
      'E@7',
    ]);
    expect(js.exports.every((item) => Number.isInteger(item.line) && item.line > 0)).toBe(true);
  });

  it('总览列出插件的提供和依赖，单元页列文件和导出；测试文件不进文档', () => {
    const pages = renderDocs(tempRepo());
    expect([...pages.keys()]).toEqual(['索引.md', '插件/demo.md']);
    expect(pages.get('索引.md')).toContain(
      '| [demo](插件/demo.md) | 演示插件 | `svc` | `other:store` |',
    );
    const unit = pages.get('插件/demo.md') ?? '';
    expect(unit).toContain('演示状态：只做加法，不碰文件。');
    expect(unit).toContain('| 导出 | 种类 | 行号 | 说明 |');
    expect(unit).toContain('| `add(a, b)` | 函数 | 7 | 两数相加。 |');
    expect(unit).not.toContain('state.test.mjs');
  });

  it('单元页照 docs/功能 渲染功能、要点和计划，总览只链到根 README，不另抄一份', () => {
    const root = tempRepo();
    write(
      root,
      'README.md',
      '# 风\n\n## 已实现\n\n- 群聊和插件热加载。\n\n## 计划开发\n\n- 远程同步。\n',
    );
    write(
      root,
      'docs/功能/demo.json',
      JSON.stringify({
        单元: 'plugins/demo',
        功能: [{ 功能: '做加法', 入口: '演示页', 端到端: ['demo.spec.ts'], 手测: [] }],
        要点: ['只做加法。'],
        计划: [],
      }),
    );
    const pages = renderDocs(root);
    const overview = pages.get('索引.md') ?? '';
    expect(overview).not.toContain('群聊和插件热加载');
    expect(overview).toContain('](../../README.md)');
    const unit = pages.get('插件/demo.md') ?? '';
    expect(unit).toContain('| 做加法 | 演示页 | `demo.spec.ts` | 无 |');
    expect(unit).toContain('## 要点\n\n- 只做加法。');
    expect(unit).toContain('## 计划开发\n\n暂无。');
  });

  it('小节解析忽略代码围栏里的伪标题，围栏正文仍归原小节', () => {
    const text = [
      '# 风',
      '',
      '## 已实现',
      '',
      '示例：',
      '',
      '```md',
      '## 计划开发',
      '- 示例里的假条目',
      '```',
      '',
      '## 计划开发',
      '',
      '- 真的计划。',
    ].join('\n');
    const implemented = readmeSectionText(text, '已实现');
    expect(implemented).toContain('```md\n## 计划开发\n- 示例里的假条目\n```');
    expect(implemented).not.toContain('- 真的计划。');
    expect(readmeSectionText(text, '计划开发')).toBe('- 真的计划。');
  });

  it('小节解析去掉 HTML 注释：注释-only 不算内容，跨行注释也不算', () => {
    const text = [
      '## 已实现',
      '',
      '<!-- 待补 -->',
      '',
      '## 计划开发',
      '',
      '<!--',
      '还没想好',
      '-->',
      '',
      '## 安装',
      '',
      '<!-- 说明 -->',
      '真内容。',
    ].join('\n');
    expect(readmeSectionText(text, '已实现')).toBe('');
    expect(readmeSectionText(text, '计划开发')).toBe('');
    expect(readmeSectionText(text, '安装')).toBe('真内容。');
  });

  it('README 检查不把围栏里的伪标题或注释当成有内容', () => {
    const root = tempRepo();
    write(
      root,
      'README.md',
      [
        '# 风',
        '',
        '## 已实现',
        '',
        '```md',
        '## 计划开发',
        '```',
        '',
        '## 计划开发',
        '',
        '<!-- 还没想好 -->',
      ].join('\n'),
    );
    expect(rootReadmeProblems(root)).toEqual(['README.md：缺「计划开发」小节或内容为空']);
    write(
      root,
      'README.md',
      ['## 已实现', '', '- 真做了。', '', '## 计划开发', '', '- 真计划。'].join('\n'),
    );
    expect(rootReadmeProblems(root)).toEqual([]);
  });

  it('根以外的 README 一律报出来，第三方 vendor 文档不掺进来', () => {
    const root = tempRepo();
    write(root, 'README.md', '# 风\n\n## 已实现\n\n- 群聊。\n\n## 计划开发\n\n- 远程同步。\n');
    write(root, 'plugins/demo/README.md', '# demo\n');
    write(root, 'vendor/upstream/README.md', '# Upstream\n');
    // 开发态跑过应用，「运行数据\我的」会带一份给用户看的 README，也不归这条规矩。
    write(root, '运行数据/我的/README.md', '# 我的\n');
    expect(strayReadmes(root).map((line) => line.split('：')[0])).toEqual([
      'plugins/demo/README.md',
    ]);
  });

  it('插件页列出 emit 和 on 的事件名、位置与紧挨着的注释第一句，常量换成字面值', () => {
    const root = tempRepo();
    write(
      root,
      'packages/contracts/src/events.ts',
      "export const DEMO_SESSION_DELETED_EVENT = 'demo/session-deleted';\nexport const DEMO_PING_EVENT = 'demo/ping';\n",
    );
    write(
      root,
      'plugins/demo/server/index.mjs',
      [
        "import { DEMO_PING_EVENT, DEMO_SESSION_DELETED_EVENT } from '../../../packages/contracts/src/events.ts';",
        '',
        '// 会话彻底删了就清自己那份缓存，别留残影。第二条不该进地图。',
        'ctx.on(DEMO_SESSION_DELETED_EVENT, () => cache.clear());',
        '',
        '// 清完缓存通知别人。第二句也不该进地图。',
        'ctx.emit(DEMO_PING_EVENT, { ok: true });',
        '',
      ].join('\n'),
    );
    const page = renderDocs(root).get('插件/demo.md') ?? '';
    expect(page).toContain('## 事件');
    expect(page).toContain(
      '- `demo/session-deleted`（`server/index.mjs:4`）：会话彻底删了就清自己那份缓存，别留残影。',
    );
    expect(page).toContain('- `demo/ping`（`server/index.mjs:7`）：清完缓存通知别人。');
    expect(page).not.toContain('第二条不该进地图');
    expect(page).not.toContain('DEMO_SESSION_DELETED_EVENT');
  });

  it('改了代码没重新生成、删了单元留着旧页、少了页，检查都报出来', () => {
    const root = tempRepo();
    expect(staleDocs(root)).toEqual(['缺 索引.md', '缺 插件/demo.md']);
    writeDocs(root);
    expect(staleDocs(root)).toEqual([]);
    write(root, 'plugins/demo/state.mjs', '/** 换了说明。 */\nexport const one = 1;\n');
    write(root, `${OUT_DIR}/插件/旧插件.md`, '# 旧\n');
    expect(staleDocs(root)).toEqual(['过期 插件/demo.md', '多出 插件/旧插件.md']);
    writeDocs(root);
    expect(staleDocs(root)).toEqual([]);
  });
});
