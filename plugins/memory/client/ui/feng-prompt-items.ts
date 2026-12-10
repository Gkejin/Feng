/**
 * 记忆页左栏「风的系统提示词」一组（记忆页参考包第 5 节）：排在「通用记忆」紧后面，列三段，组底下「预览整份」。
 * 正文还在风根目录「系统提示词」里，读写和编辑界面由宿主给（@host 的 FengPromptPane），这里只管列哪几项、哪段能改。
 */
import {
  MEMORY_EXPERIENCE_DIR_NAME,
  MEMORY_PROJECTS_DIR_NAME,
  MEMORY_RULES_DIR_NAME,
} from '@feng/contracts';

export const FENG_PROMPT_GROUP = '风的系统提示词';

/** 「预览整份」那一项的值；宿主那边同名常量 PREVIEW_SECTION 也是这个。 */
export const FENG_PROMPT_PREVIEW = '整份';

/** 能改的那段：风执行器的派活固定规矩；另两段写的是风自己的机制，跟代码绑在一起，只给看。 */
const EDITABLE_SECTION = '派活固定规矩';

export interface FengPromptItem {
  readonly name: string;
  readonly note: string;
}

export const FENG_PROMPT_ITEMS: readonly FengPromptItem[] = [
  { name: '风的工作方式', note: '内置，只能看' },
  { name: EDITABLE_SECTION, note: '可以改' },
  { name: '指挥规矩', note: '内置，风当指挥时才带上' },
];

export function isEditableFengSection(name: string): boolean {
  return name === EDITABLE_SECTION;
}

/** 右边标题：一段写段名，预览写整份。 */
export function fengPromptTitle(name: string): string {
  return name === FENG_PROMPT_PREVIEW ? '风新开对话时的整份系统提示词' : name;
}

/** 右边标题下那行的说明：照左栏那句写；预览写它带了什么。 */
export function fengSectionNote(name: string): string {
  if (name === FENG_PROMPT_PREVIEW) return '各段加技能索引，只能看';
  return FENG_PROMPT_ITEMS.find((item) => item.name === name)?.note ?? '只能看';
}

/** 左栏各组从上到下的顺序。 */
export const MEMORY_SIDE_GROUPS = [
  '便签',
  '通用记忆',
  FENG_PROMPT_GROUP,
  MEMORY_RULES_DIR_NAME,
  MEMORY_EXPERIENCE_DIR_NAME,
  '技能',
  '外部工具（MCP）',
  MEMORY_PROJECTS_DIR_NAME,
] as const;

export type MemorySideGroup = (typeof MEMORY_SIDE_GROUPS)[number];

/** 这五格的内容都从记忆文件夹里读：没接文件夹时它们只剩空标题。 */
export const MEMORY_FOLDER_GROUPS: readonly MemorySideGroup[] = [
  MEMORY_RULES_DIR_NAME,
  MEMORY_EXPERIENCE_DIR_NAME,
  '技能',
  '外部工具（MCP）',
  MEMORY_PROJECTS_DIR_NAME,
];

/** 没接文件夹时，五格换成的那一格。 */
export const MEMORY_FOLDER_MISSING = '没接记忆文件夹';

/**
 * 左栏按什么顺序出哪几格：没接记忆文件夹、这五格也都没东西时，不再一个个出空标题，
 * 在第一格的位置合成一句说明；接上了照旧逐格出。
 */
export function sideGroupsShown(
  folderMissing: boolean,
): readonly (MemorySideGroup | typeof MEMORY_FOLDER_MISSING)[] {
  if (!folderMissing) return MEMORY_SIDE_GROUPS;
  const first = MEMORY_SIDE_GROUPS.findIndex((name) => MEMORY_FOLDER_GROUPS.includes(name));
  return [
    ...MEMORY_SIDE_GROUPS.slice(0, first).filter((name) => !MEMORY_FOLDER_GROUPS.includes(name)),
    MEMORY_FOLDER_MISSING,
    ...MEMORY_SIDE_GROUPS.slice(first).filter((name) => !MEMORY_FOLDER_GROUPS.includes(name)),
  ];
}
