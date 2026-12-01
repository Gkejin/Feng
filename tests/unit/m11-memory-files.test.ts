/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/dot-notation */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { MEMORY_STORE_SERVICE } from '../../packages/store/src/index';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { parseMemoryCommandPayload } from '../../packages/contracts/src/index';

const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Harness {
  readonly root: string;
  readonly values: Record<string, unknown>;
  readonly states: Record<string, any>[];
  command(payload: Record<string, unknown>): Promise<Record<string, any>>;
}

async function harness(): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'm11-memory-files-'));
  dirs.push(root);
  const repo = join(root, '记忆仓库');
  mkdirSync(repo, { recursive: true });
  const pluginData = join(root, '插件数据', 'memory');
  mkdirSync(pluginData, { recursive: true });
  const ruleFile = join(repo, '规则.md');
  const projectFile = join(repo, '项目.md');
  writeFileSync(ruleFile, '# 写作口径\n统一使用 kebab-case。\n', 'utf8');
  writeFileSync(projectFile, '第一行\n目标词出现在第二行\n第三行\n', 'utf8');
  writeFileSync(join(root, '越界.md'), '外面的文件', 'utf8');
  const values: Record<string, unknown> = { 'memory.rulesPath': ruleFile };
  const states: Record<string, any>[] = [];
  let listener: ((payload: Record<string, unknown>) => void) | undefined;
  const memory = {
    list: () => [],
    changes: () => [],
    write: () => ({ ok: true }),
  };
  await applyMemoryPlugin({
    [MEMORY_STORE_SERVICE]: memory,
    fs: createPluginCapabilities('memory', {
      pluginDir: fileURLToPath(new URL('../../plugins/memory/', import.meta.url)),
      // 插件私有目录和记忆仓库分开放：放在仓库的上级会让越界检查形同虚设。
      dataDir: pluginData,
    }).fs,
    'settings:service': { all: () => ({ values }) },
    on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
      listener = handler;
      return () => undefined;
    },
    effect: (register: () => () => void) => register(),
    emit: (_type: string, payload: { state: Record<string, unknown> }) => {
      states.push(payload.state);
    },
  });
  return {
    root,
    values,
    states,
    async command(payload) {
      const requestId = `unit-${states.length + 1}`;
      listener!({ ...payload, requestId });
      for (let index = 0; index < 100; index += 1) {
        const state = states.find((item) => item['requestId'] === requestId);
        if (state !== undefined) return state;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error('没收到命令回包');
    },
  };
}

describe('M11 规则与项目资料受控读写', () => {
  it('列规则、读正文、改写后原子写回并能全文搜到行号', async () => {
    const h = await harness();
    expect(parseMemoryCommandPayload({ op: 'listRules' })).toMatchObject({ op: 'listRules' });
    expect(parseMemoryCommandPayload({ op: 'readRule', path: 'x' })).toMatchObject({
      op: 'readRule',
      path: 'x',
    });

    const listed = await h.command({ op: 'listRules' });
    expect(listed['code']).toBeUndefined();
    expect(listed['rules'].map((rule: any) => rule['name'])).toEqual(['规则.md', '项目.md']);
    expect(JSON.stringify(listed)).not.toContain('统一使用');

    const rulePath = join(h.root, '记忆仓库', '规则.md');
    const read = await h.command({ op: 'readRule', path: rulePath });
    expect(read['document']['content']).toContain('统一使用 kebab-case');
    const version = read['document']['version'] as string;

    const written = await h.command({
      op: 'writeRule',
      path: read['document']['path'],
      content: '# 写作口径\n统一使用 snake_case。\n',
      documentVersion: version,
    });
    expect(written['code']).toBeUndefined();
    expect(readFileSync(join(h.root, '记忆仓库', '规则.md'), 'utf8')).toContain('snake_case');
    expect(written['document']['version']).not.toBe(version);

    const project = await h.command({
      op: 'readProjectFile',
      path: join(h.root, '记忆仓库', '项目.md'),
    });
    expect(project['document']['content']).toContain('目标词出现在第二行');
    const search = await h.command({
      op: 'searchProjectFiles',
      path: join(h.root, '记忆仓库'),
      query: '目标词',
    });
    expect(search['searchResults']).toEqual([
      expect.objectContaining({ name: '项目.md', line: 2, lineText: '目标词出现在第二行' }),
    ]);
    const projectWrite = await h.command({
      op: 'writeProjectFile',
      path: project['document']['path'],
      content: '新的第一行\n目标词改到第二行\n',
      documentVersion: project['document']['version'],
    });
    expect(projectWrite['code']).toBeUndefined();
    expect(readFileSync(join(h.root, '记忆仓库', '项目.md'), 'utf8')).toContain('新的第一行');
  });

  it('列「技能」文件夹里的技能：名字是文件夹名，说明取开头的 description，没有 SKILL.md 的不列', async () => {
    const h = await harness();
    expect(parseMemoryCommandPayload({ op: 'listSkills' })).toMatchObject({ op: 'listSkills' });
    const empty = await h.command({ op: 'listSkills' });
    expect(empty['code']).toBeUndefined();
    expect(empty['skills']).toEqual([]);

    const skills = join(h.root, '记忆仓库', '技能');
    mkdirSync(join(skills, '设计手册'), { recursive: true });
    mkdirSync(join(skills, '折行说明'), { recursive: true });
    mkdirSync(join(skills, '只有脚本'), { recursive: true });
    writeFileSync(
      join(skills, '设计手册', 'SKILL.md'),
      '---\nname: design\ndescription: "做设计、审设计时按场景取用"\n---\n\n# 设计手册\n',
      'utf8',
    );
    writeFileSync(
      join(skills, '折行说明', 'SKILL.md'),
      '---\nname: folded\ndescription: >\n  第一行说明\n  第二行说明\n---\n',
      'utf8',
    );
    writeFileSync(join(skills, '只有脚本', 'run.cjs'), '// 没有 SKILL.md', 'utf8');

    const listed = await h.command({ op: 'listSkills' });
    expect(listed['code']).toBeUndefined();
    expect(listed['skills']).toEqual([
      {
        name: '设计手册',
        path: join(skills, '设计手册', 'SKILL.md'),
        description: '做设计、审设计时按场景取用',
      },
      {
        name: '折行说明',
        path: join(skills, '折行说明', 'SKILL.md'),
        description: '第一行说明 第二行说明',
      },
    ]);
    // 列出来的技能能照项目资料一样打开读。
    const opened = await h.command({ op: 'readProjectFile', path: listed['skills'][0]['path'] });
    expect(opened['document']['content']).toContain('# 设计手册');
  });

  it('列「MCP」文件夹里的服务器：写对的、关着的、写错的都列，写错的说清原因；只认 .json', async () => {
    const h = await harness();
    expect(parseMemoryCommandPayload({ op: 'listMcp' })).toMatchObject({ op: 'listMcp' });
    const empty = await h.command({ op: 'listMcp' });
    expect(empty['code']).toBeUndefined();
    expect(empty['mcp']).toEqual([]);

    const mcp = join(h.root, '记忆仓库', 'MCP');
    mkdirSync(mcp, { recursive: true });
    writeFileSync(join(mcp, '说明.md'), '# MCP', 'utf8');
    writeFileSync(
      join(mcp, '网页搜索.json'),
      JSON.stringify({ name: 'web-search', 说明: '联网搜索', url: 'https://example.com/mcp' }),
      'utf8',
    );
    writeFileSync(
      join(mcp, '表格.json'),
      JSON.stringify({ name: 'sheet', command: 'npx', enabled: false }),
      'utf8',
    );
    writeFileSync(join(mcp, '坏.json'), '{ name: ', 'utf8');
    writeFileSync(
      join(mcp, '大.json'),
      `{"name":"big","url":"https://x.dev/${'a'.repeat(70_000)}"}`,
    );

    const listed = await h.command({ op: 'listMcp' });
    expect(listed['code']).toBeUndefined();
    expect(listed['mcp']).toEqual([
      { file: '坏.json', enabled: false, problem: '格式不对，不是合法的 JSON' },
      { file: '大.json', enabled: false, problem: '文件太大：一份服务器配置几百个字就够' },
      {
        file: '网页搜索.json',
        name: 'web-search',
        description: '联网搜索',
        enabled: true,
        server: { name: 'web-search', url: 'https://example.com/mcp' },
      },
      {
        file: '表格.json',
        name: 'sheet',
        enabled: false,
        server: { name: 'sheet', command: 'npx', args: [] },
      },
    ]);
  });

  it('打开后被别人改过就拒绝覆盖并回传冲突版本', async () => {
    const h = await harness();
    const read = await h.command({ op: 'readRule', path: join(h.root, '记忆仓库', '规则.md') });
    writeFileSync(join(h.root, '记忆仓库', '规则.md'), '别人改过的内容\n', 'utf8');
    const conflict = await h.command({
      op: 'writeRule',
      path: read['document']['path'],
      content: '我的草稿',
      documentVersion: read['document']['version'],
    });
    expect(conflict['code']).toBe('memory-file-version-conflict');
    expect(conflict['document']['content']).toBe('别人改过的内容\n');
    expect(readFileSync(join(h.root, '记忆仓库', '规则.md'), 'utf8')).toBe('别人改过的内容\n');
  });

  it('照模板放的记忆文件夹：规则带上「记忆」各层，项目资料列「项目」各层，隐藏的和链接不列', async () => {
    const h = await harness();
    const repo = join(h.root, '记忆仓库');
    h.values['memory.rulesPath'] = repo;
    writeFileSync(join(repo, '通用记忆.md'), '# 通用记忆\n先说结论。\n', 'utf8');
    mkdirSync(join(repo, '记忆', 'AI应用专属规则'), { recursive: true });
    writeFileSync(join(repo, '记忆', '交付核验.md'), '# 交付核验\n', 'utf8');
    writeFileSync(
      join(repo, '记忆', 'AI应用专属规则', 'Claude-Code.md'),
      '# Claude Code 专属规则\n',
      'utf8',
    );
    writeFileSync(join(repo, '记忆', '草稿.txt'), '不是 md', 'utf8');
    mkdirSync(join(repo, '经验'), { recursive: true });
    writeFileSync(join(repo, '经验', '工具踩坑.md'), '# 工具踩坑\n', 'utf8');
    symlinkSync(join(h.root, '越界.md'), join(repo, '记忆', '链出去.md'), 'file');
    mkdirSync(join(repo, '项目', '风', '方案'), { recursive: true });
    writeFileSync(join(repo, '项目', '风', '方案', '总体.md'), '# 总体\n', 'utf8');
    writeFileSync(join(repo, '项目', '风', '截图.png'), 'png', 'utf8');
    mkdirSync(join(repo, '项目', '.git'), { recursive: true });
    writeFileSync(join(repo, '项目', '.git', 'HEAD'), 'ref', 'utf8');

    const rules = await h.command({ op: 'listRules' });
    expect(rules['code']).toBeUndefined();
    // 通用记忆排最前，再是最外层别的，再是「记忆」里各层（同一层先文件、再子文件夹），最后是「经验」。
    expect(rules['rules'].map((rule: any) => rule['name'])).toEqual([
      '通用记忆.md',
      '规则.md',
      '项目.md',
      '记忆/交付核验.md',
      '记忆/AI应用专属规则/Claude-Code.md',
      '经验/工具踩坑.md',
    ]);
    expect(rules['rules'][4]['description']).toBe('Claude Code 专属规则');
    expect(JSON.stringify(rules)).not.toContain('外面的文件');

    const files = await h.command({ op: 'listFiles' });
    expect(files['code']).toBeUndefined();
    expect(files['files'].map((file: any) => file['name'])).toEqual([
      '项目/风/截图.png',
      '项目/风/方案/总体.md',
    ]);
    expect(files['filesTruncated']).toBe(false);
    const opened = await h.command({ op: 'readProjectFile', path: files['files'][1]['path'] });
    expect(opened['document']['content']).toBe('# 总体\n');
  });

  it('越界路径和符号链接都被拒绝', async () => {
    const h = await harness();
    const outside = await h.command({ op: 'readProjectFile', path: join(h.root, '越界.md') });
    expect(outside['code']).toBeTruthy();
    expect(outside['document']).toBeUndefined();

    const link = join(h.root, '记忆仓库', '链接.md');
    symlinkSync(join(h.root, '越界.md'), link, 'file');
    const linked = await h.command({ op: 'readProjectFile', path: link });
    expect(linked['code']).toBe('memory-project-symlink');
    expect(JSON.stringify(linked)).not.toContain('外面的文件');
  });
});
