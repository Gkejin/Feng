import { describe, expect, it } from 'vitest';
import {
  joinSystemPrompt,
  normalizePromptText,
  parseSkillFrontMatter,
  skillIndexText,
} from './feng-prompt';

describe('风的系统提示词拼法', () => {
  it('同样的文字拼出同样的字节：去 BOM、CRLF 换成 LF、去首尾空白', () => {
    expect(normalizePromptText('\uFEFF\r\n第一行\r\n第二行\r\n\r\n')).toBe('第一行\n第二行');
  });

  it('技能开头：一行写完的描述、写成「|」接多行的都认；缺名字或描述不算技能', () => {
    expect(
      parseSkillFrontMatter('---\nname: dev-manual\ndescription: 写代码时用。\n---\n正文'),
    ).toEqual({ name: 'dev-manual', description: '写代码时用。' });
    expect(
      parseSkillFrontMatter('\r\n---\r\nname: x\r\ndescription: |\r\n  第一行\r\n  第二行\r\n---'),
    ).toEqual({ name: 'x', description: '第一行 第二行' });
    expect(parseSkillFrontMatter('---\nname: x\n---')).toBeUndefined();
    expect(parseSkillFrontMatter('---\ndescription: 只有描述\n---')).toBeUndefined();
    expect(parseSkillFrontMatter('name: x\ndescription: 没有分隔线')).toBeUndefined();
    expect(parseSkillFrontMatter('---\nname: x\ndescription: 没收尾')).toBeUndefined();
  });

  it('技能索引：只列名字、描述和正文在哪；一个都没有就是空串', () => {
    expect(skillIndexText([])).toBe('');
    expect(
      skillIndexText([
        { name: 'dev-manual', description: '写代码时用。', path: 'D:\\技能\\SKILL.md' },
      ]),
    ).toBe(
      '可用技能：判断用得上时，用 read 工具读它的正文和正文指到的文件；平时只读这里的名字和描述。\n' +
        '- dev-manual：写代码时用。（正文：D:\\技能\\SKILL.md）',
    );
  });

  it('整份：各段按清单顺序，技能索引放最后，空的跳过，段间空一行', () => {
    expect(joinSystemPrompt(['甲\r\n', '  ', '乙'], '技能')).toBe('甲\n\n乙\n\n技能');
    expect(joinSystemPrompt([], '')).toBe('');
  });
});
