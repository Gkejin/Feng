import { describe, expect, it } from 'vitest';
import {
  FENG_PROMPT_GROUP,
  FENG_PROMPT_ITEMS,
  FENG_PROMPT_PREVIEW,
  fengPromptTitle,
  fengSectionNote,
  isEditableFengSection,
  MEMORY_FOLDER_GROUPS,
  MEMORY_FOLDER_MISSING,
  MEMORY_SIDE_GROUPS,
  sideGroupsShown,
} from './feng-prompt-items';

describe('记忆页左栏「风的系统提示词」', () => {
  it('排在「通用记忆」紧后面', () => {
    const at = MEMORY_SIDE_GROUPS.indexOf(FENG_PROMPT_GROUP);
    expect(at).toBeGreaterThan(0);
    expect(MEMORY_SIDE_GROUPS[at - 1]).toBe('通用记忆');
    expect(MEMORY_SIDE_GROUPS.slice(0, 2)).toEqual(['便签', '通用记忆']);
  });

  it('列三段，只有「派活固定规矩」能改，另两段内置只读', () => {
    expect(FENG_PROMPT_ITEMS.map((item) => item.name)).toEqual([
      '风的工作方式',
      '派活固定规矩',
      '指挥规矩',
    ]);
    expect(FENG_PROMPT_ITEMS.map((item) => item.note)).toEqual([
      '内置，只能看',
      '可以改',
      '内置，风当指挥时才带上',
    ]);
    expect(isEditableFengSection('派活固定规矩')).toBe(true);
    expect(isEditableFengSection('风的工作方式')).toBe(false);
    expect(isEditableFengSection('指挥规矩')).toBe(false);
    expect(isEditableFengSection(FENG_PROMPT_PREVIEW)).toBe(false);
  });

  it('右边标题：一段写段名，预览写「风新开对话时的整份」', () => {
    expect(fengPromptTitle('派活固定规矩')).toBe('派活固定规矩');
    expect(fengPromptTitle(FENG_PROMPT_PREVIEW)).toBe('风新开对话时的整份系统提示词');
    expect(fengSectionNote('指挥规矩')).toBe('内置，风当指挥时才带上');
    expect(fengSectionNote(FENG_PROMPT_PREVIEW)).toBe('各段加技能索引，只能看');
    expect(fengSectionNote('认不得的')).toBe('只能看');
  });

  it('没接记忆文件夹时，五个从文件夹读的分区合成一格说明，排在原来第一格的位置', () => {
    expect(sideGroupsShown(false)).toEqual(MEMORY_SIDE_GROUPS);
    const shown = sideGroupsShown(true);
    expect(shown).toEqual(['便签', '通用记忆', FENG_PROMPT_GROUP, MEMORY_FOLDER_MISSING]);
    for (const name of MEMORY_FOLDER_GROUPS) expect(shown).not.toContain(name);
  });
});
