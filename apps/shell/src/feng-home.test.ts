import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { seedFengHome } from './feng-home';

const made: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-home-test-'));
  made.push(dir);
  return dir;
}

afterEach(() => {
  // 测试自己建的临时目录，跑完当场删。
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeDefaults(dir: string): void {
  writeFileSync(join(dir, '设置.json'), '{"模型":{}}');
  writeFileSync(join(dir, '系统提示词.json'), '{"段":[]}');
  writeFileSync(join(dir, 'MCP服务器.json'), '{}');
  mkdirSync(join(dir, '系统提示词', '默认'), { recursive: true });
  writeFileSync(join(dir, '系统提示词', '工作方式.md'), '现行');
  writeFileSync(join(dir, '系统提示词', '默认', '工作方式.md'), '默认');
  // 随包不该带进风的家的东西：会话记录、源码。
  mkdirSync(join(dir, 'sessions'));
  writeFileSync(join(dir, 'sessions', 'a.jsonl'), '{}');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'cli.ts'), '');
}

describe('打包后风执行器的家', () => {
  it('第一次打开把设置和系统提示词补进去，会话记录和源码不带', () => {
    const defaults = tempDir();
    writeDefaults(defaults);
    const home = join(tempDir(), '风');
    const added = seedFengHome(home, defaults).sort();
    expect(added).toEqual(
      [
        'MCP服务器.json',
        '系统提示词.json',
        '设置.json',
        join('系统提示词', '工作方式.md'),
        join('系统提示词', '默认', '工作方式.md'),
      ].sort(),
    );
    expect(readFileSync(join(home, '系统提示词', '默认', '工作方式.md'), 'utf8')).toBe('默认');
  });

  it('已有的不覆盖：用户改过的系统提示词留着，只补缺的', () => {
    const defaults = tempDir();
    writeDefaults(defaults);
    const home = tempDir();
    mkdirSync(join(home, '系统提示词'));
    writeFileSync(join(home, '系统提示词', '工作方式.md'), '用户改过');
    writeFileSync(join(home, '设置.json'), '{"模型":{"服务":"别家"}}');
    const added = seedFengHome(home, defaults);
    expect(readFileSync(join(home, '系统提示词', '工作方式.md'), 'utf8')).toBe('用户改过');
    expect(readFileSync(join(home, '设置.json'), 'utf8')).toBe('{"模型":{"服务":"别家"}}');
    expect(added).not.toContain('设置.json');
    expect(added).toContain('MCP服务器.json');
    // 再打开一次什么都不补。
    expect(seedFengHome(home, defaults)).toEqual([]);
  });

  it('新版改了出厂系统提示词：没改过的正文跟着换，改过的留着，「默认」都换成新版', () => {
    const defaults = tempDir();
    writeDefaults(defaults);
    writeFileSync(join(defaults, '系统提示词', '指挥规矩.md'), '旧规矩');
    writeFileSync(join(defaults, '系统提示词', '默认', '指挥规矩.md'), '旧规矩');
    writeFileSync(join(defaults, '系统提示词', '工作方式.md'), '旧工作方式');
    writeFileSync(join(defaults, '系统提示词', '默认', '工作方式.md'), '旧工作方式');
    const home = tempDir();
    seedFengHome(home, defaults);
    // 用户改了指挥规矩，工作方式没动。
    writeFileSync(join(home, '系统提示词', '指挥规矩.md'), '用户自己的规矩');
    // 新版两份出厂正文都改了。
    for (const [name, text] of [
      ['工作方式.md', '新工作方式'],
      ['指挥规矩.md', '新规矩'],
    ] as const) {
      writeFileSync(join(defaults, '系统提示词', name), text);
      writeFileSync(join(defaults, '系统提示词', '默认', name), text);
    }
    const added = seedFengHome(home, defaults).sort();
    expect(added).toEqual(
      [
        join('系统提示词', '工作方式.md'),
        join('系统提示词', '默认', '工作方式.md'),
        join('系统提示词', '默认', '指挥规矩.md'),
      ].sort(),
    );
    const read = (...parts: string[]) => readFileSync(join(home, ...parts), 'utf8');
    expect(read('系统提示词', '工作方式.md')).toBe('新工作方式');
    expect(read('系统提示词', '指挥规矩.md')).toBe('用户自己的规矩');
    expect(read('系统提示词', '默认', '指挥规矩.md')).toBe('新规矩');
    // 再打开一次什么都不动。
    expect(seedFengHome(home, defaults)).toEqual([]);
  });

  it('自带的「改风」技能每次打开都换成随包那份，新版改了跟着换', () => {
    const defaults = tempDir();
    writeDefaults(defaults);
    mkdirSync(join(defaults, '技能', '改风', '插件模板'), { recursive: true });
    writeFileSync(join(defaults, '技能', '改风', 'SKILL.md'), '第一版');
    writeFileSync(join(defaults, '技能', '改风', '插件模板', 'package.json'), '{}');
    const home = tempDir();
    expect(seedFengHome(home, defaults)).toContain(join('技能', '改风', 'SKILL.md'));
    expect(seedFengHome(home, defaults)).toEqual([]);
    writeFileSync(join(defaults, '技能', '改风', 'SKILL.md'), '第二版');
    expect(seedFengHome(home, defaults)).toEqual([join('技能', '改风', 'SKILL.md')]);
    expect(readFileSync(join(home, '技能', '改风', 'SKILL.md'), 'utf8')).toBe('第二版');
  });
});
