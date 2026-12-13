// 系统提示词清单：照清单拼、同样文字拼出同样字节、缺文件和坏清单直接报错。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  digestOf,
  extraSkillDirs,
  loadSystemPrompt,
  normalizeSectionText,
  readSkillIndex,
  readSystemPromptManifest,
  SYSTEM_PROMPT_MANIFEST,
} from './system-prompt.ts';

const homes: string[] = [];

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'feng-prompt-'));
  homes.push(home);
  return home;
}

function writeManifest(home: string, manifest: unknown): void {
  writeFileSync(join(home, SYSTEM_PROMPT_MANIFEST), JSON.stringify(manifest), 'utf8');
}

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe('系统提示词清单', () => {
  it('没有清单：不发系统提示词', () => {
    const loaded = loadSystemPrompt(makeHome());
    expect(loaded).toEqual({ text: '', sections: [], digest: '' });
  });

  it('按清单顺序拼：相对路径按风的根目录算，绝对路径原样用', () => {
    const home = makeHome();
    const shared = makeHome();
    mkdirSync(join(home, '系统提示词'));
    writeFileSync(join(home, '系统提示词', '工作方式.md'), '甲：动手就调工具。\n', 'utf8');
    writeFileSync(join(shared, '规矩.txt'), '乙：删东西进回收站。', 'utf8');
    writeManifest(home, {
      段落: [
        { 名称: '工作方式', 文件: '系统提示词/工作方式.md' },
        { 名称: '派活规矩', 文件: join(shared, '规矩.txt'), 说明: '两边共用' },
      ],
    });

    const loaded = loadSystemPrompt(home);
    expect(loaded.text).toBe('甲：动手就调工具。\n\n乙：删东西进回收站。');
    expect(loaded.sections.map((section) => [section.名称, section.字数])).toEqual([
      ['工作方式', 9],
      ['派活规矩', 10],
    ]);
    expect(loaded.digest).toBe(digestOf(loaded.text));
    expect(loaded.digest).toMatch(/^[0-9a-f]{12}$/);
    expect(readSystemPromptManifest(home)?.[1]?.说明).toBe('两边共用');
  });

  it('换行写成 CRLF、带 BOM、首尾多空行，拼出来的字节不变', () => {
    expect(normalizeSectionText('\uFEFF\r\n第一行\r\n第二行\r\n\r\n')).toBe('第一行\n第二行');
    const unix = makeHome();
    const windows = makeHome();
    writeFileSync(join(unix, '段.md'), '第一行\n第二行\n', 'utf8');
    writeFileSync(join(windows, '段.md'), '\uFEFF第一行\r\n第二行\r\n', 'utf8');
    writeManifest(unix, { 段落: [{ 名称: '段', 文件: '段.md' }] });
    writeManifest(windows, { 段落: [{ 名称: '段', 文件: '段.md' }] });
    expect(loadSystemPrompt(windows).digest).toBe(loadSystemPrompt(unix).digest);
  });

  it('空段跳过，不留多余空行', () => {
    const home = makeHome();
    writeFileSync(join(home, '空.md'), '\r\n  \n', 'utf8');
    writeFileSync(join(home, '实.md'), '有内容', 'utf8');
    writeManifest(home, {
      段落: [
        { 名称: '空', 文件: '空.md' },
        { 名称: '实', 文件: '实.md' },
      ],
    });
    const loaded = loadSystemPrompt(home);
    expect(loaded.text).toBe('有内容');
    expect(loaded.sections.map((section) => section.字数)).toEqual([0, 3]);
  });

  it('技能只把名字和描述放进提示词，正文留给模型自己读', () => {
    const home = makeHome();
    writeManifest(home, { 段落: [{ 名称: '规矩', 文件: '空.md' }] });
    writeFileSync(join(home, '空.md'), '先干活。', 'utf8');
    mkdirSync(join(home, '技能', 'dev-manual'), { recursive: true });
    writeFileSync(
      join(home, '技能', 'dev-manual', 'SKILL.md'),
      [
        '---',
        'name: dev-manual',
        'description: 写代码、改代码、审代码、调试和测试时按阶段取用。',
        '---',
        '',
        '# 正文不要进系统提示词',
      ].join('\n'),
      'utf8',
    );
    const loaded = loadSystemPrompt(home);
    expect(loaded.text).toContain('可用技能：');
    expect(loaded.text).toContain('- dev-manual：写代码、改代码、审代码、调试和测试时按阶段取用。');
    expect(loaded.text).toContain(join(home, '技能', 'dev-manual', 'SKILL.md'));
    expect(loaded.text).not.toContain('正文不要进系统提示词');
  });

  it('派活交来的「我的\\技能」接在风自带的后面；名字重了留自带的，不是绝对路径的不认', () => {
    const home = makeHome();
    const mine = makeHome();
    const writeSkill = (dir: string, folder: string, name: string, description: string): void => {
      mkdirSync(join(dir, folder), { recursive: true });
      writeFileSync(
        join(dir, folder, 'SKILL.md'),
        ['---', `name: ${name}`, `description: ${description}`, '---', ''].join('\n'),
        'utf8',
      );
    };
    writeSkill(join(home, '技能'), '改风', '改风', '风自带的那份');
    writeSkill(mine, 'design-manual', 'design-manual', '做设计时取用');
    writeSkill(mine, '改风', '改风', '用户自己写的同名技能');
    const skills = readSkillIndex(home, extraSkillDirs({ FENG_EXTRA_SKILL_DIRS: mine }));
    expect(skills.map((skill) => `${skill.name}：${skill.description}`)).toEqual([
      '改风：风自带的那份',
      'design-manual：做设计时取用',
    ]);
    expect(extraSkillDirs({ FENG_EXTRA_SKILL_DIRS: `相对路径${delimiter}${mine}` })).toEqual([
      mine,
    ]);
    expect(extraSkillDirs({})).toEqual([]);
  });
  it('缺段落文件：报错写明是哪一段，不带着半份规矩开工', () => {
    const home = makeHome();
    writeManifest(home, { 段落: [{ 名称: '派活规矩', 文件: '没有这个文件.txt' }] });
    expect(() => loadSystemPrompt(home)).toThrow('系统提示词缺一段：「派活规矩」');
  });

  it('清单坏了直接报错', () => {
    const notJson = makeHome();
    writeFileSync(join(notJson, SYSTEM_PROMPT_MANIFEST), '{ 段落: ', 'utf8');
    expect(() => loadSystemPrompt(notJson)).toThrow('系统提示词清单不是合法 JSON');

    const noList = makeHome();
    writeManifest(noList, { 段: [] });
    expect(() => loadSystemPrompt(noList)).toThrow('缺「段落」数组');

    const noFile = makeHome();
    writeManifest(noFile, { 段落: [{ 名称: '甲' }] });
    expect(() => loadSystemPrompt(noFile)).toThrow('第 1 段要有「名称」和「文件」');
  });

  it('指挥规矩只给调度角色：scheduler 拼，executor 和没带角色都不拼', () => {
    const home = makeHome();
    writeFileSync(join(home, '通用.md'), '所有会话：动手就调工具。', 'utf8');
    writeFileSync(join(home, '指挥.md'), '调度：一张卡一件事。', 'utf8');
    writeManifest(home, {
      段落: [
        { 名称: '通用', 文件: '通用.md' },
        { 名称: '指挥规矩', 文件: '指挥.md', 说明: '只给调度角色', 仅角色: 'scheduler' },
      ],
    });

    const scheduler = loadSystemPrompt(home, { FENG_TASK_ROLE: 'scheduler' });
    expect(scheduler.text).toContain('调度：一张卡一件事。');
    expect(scheduler.sections.map((section) => section.名称)).toEqual(['通用', '指挥规矩']);
    expect(readSystemPromptManifest(home)?.[1]?.仅角色).toBe('scheduler');

    const executor = loadSystemPrompt(home, { FENG_TASK_ROLE: 'executor' });
    expect(executor.text).not.toContain('调度：一张卡一件事。');
    expect(executor.sections.map((section) => section.名称)).toEqual(['通用']);

    const noRole = loadSystemPrompt(home, {});
    expect(noRole.text).not.toContain('调度：一张卡一件事。');
    expect(noRole.sections.map((section) => section.名称)).toEqual(['通用']);
    expect(executor.digest).toBe(noRole.digest);
  });
});
