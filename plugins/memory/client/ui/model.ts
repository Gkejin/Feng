import type { parseMemoryStateEvent } from '@feng/contracts';

/** 记忆插件回包里各块数据的类型：记忆页的「检查」「同步」按这几样读。 */
type MemoryState = NonNullable<ReturnType<typeof parseMemoryStateEvent>>['state'];
export type MemoryHealthReport = NonNullable<MemoryState['health']>;
export type MemorySyncResult = NonNullable<MemoryState['sync']>;
export type MemorySessionReview = NonNullable<MemoryState['review']>;
export type MemoryMagpieCandidate = NonNullable<MemoryState['magpie']>[number];
export type MemoryClientStatus = NonNullable<MemoryState['clients']>[number];
export type MemoryRemoteSyncResult = NonNullable<MemoryState['remoteSync']>;

/**
 * 「下次新对话会带上」总览：照服务端 compose 回的拆好清单（composeParts）写，不在界面另拼一遍。
 * 规格见记忆仓库 项目/风/调研/界面参考/记忆页/记忆页.md 第 4 节①。
 */
export type MemoryComposeParts = NonNullable<MemoryState['composeParts']>;

/** 预览第一条时任务正文那段的占位，不发出去。 */
export const CARRY_TASK_PLACEHOLDER = '（这里接你发的那句话或派活的任务正文）';

/** 展开后最后一行。 */
export const CARRY_TASK_LINE = '接着是你发的那句话或派活的任务正文';

/** 展开后的灰字：哪些不进第一条消息。 */
export const CARRY_ASIDE =
  '技能和外部工具在起会话时另交给成员用，项目资料成员要用时自己去读，都不进第一条消息。';

/** 展开后的灰字：风自己的系统提示词另在一处。 */
export const FENG_PROMPT_ASIDE = '风自己另有一份系统提示词，在左栏「风的系统提示词」';

function baseNameOf(path: string): string {
  return (
    path
      .split(/[\\/]/u)
      .filter((part) => part !== '')
      .pop() ?? path
  );
}

/** 收起时那一行。 */
export function carrySummary(parts: MemoryComposeParts): string {
  const notes = parts.groupNotes.length + parts.memberNotes.length;
  if (parts.rules.loaded) {
    return notes === 0
      ? '下次新对话会带上：通用记忆'
      : `下次新对话会带上：通用记忆、便签 ${notes} 条`;
  }
  return notes === 0
    ? '下次新对话只带你发的那句话或派活的任务正文'
    : `通用记忆没开，只带便签 ${notes} 条`;
}

function notesLine(head: string, notes: readonly { readonly label: string }[], none: string) {
  if (notes.length === 0) return none;
  return `${head} ${notes.length} 条：${notes.map((note) => note.label).join('、')}`;
}

/** 展开后分行列的清单，最后一行是任务正文。 */
export function carryRows(parts: MemoryComposeParts): string[] {
  const { rules } = parts;
  const rulesLine = !rules.loaded
    ? '通用记忆：「新对话带上通用记忆」关着，不带'
    : rules.path === ''
      ? `通用记忆：${rules.problem === '' ? '没读到文件' : rules.problem}`
      : `通用记忆：${baseNameOf(rules.path)}，${rules.lines} 行` +
        (rules.problem === '' ? '' : `（${rules.problem}）`);
  return [
    rulesLine,
    notesLine(
      '这个小组的便签（含各小组共用的）',
      parts.groupNotes,
      '这个小组没有便签（含各小组共用的）',
    ),
    notesLine('这个成员的便签', parts.memberNotes, '这个成员没有便签'),
    CARRY_TASK_LINE,
  ];
}

export interface CarryGroup {
  readonly id: string;
  readonly members: readonly { readonly id: string }[];
}

/** 展开时默认选的小组和成员：主窗口当前打开的小组和它的第一个成员，取不到就选第一个。 */
export function defaultCarryPick(
  groups: readonly CarryGroup[],
  activeGroupId: string,
): { groupId: string; memberId: string } {
  const group = groups.find((item) => item.id === activeGroupId) ?? groups[0];
  return { groupId: group?.id ?? '', memberId: group?.members[0]?.id ?? '' };
}

/** 保存的是哪一类文件：便签、通用记忆（进第一条消息）、别的（经验、项目这类不进第一条）。 */
export type SavedKind = 'note' | 'rules' | 'other';

export interface CarryNotice {
  readonly text: string;
  /** 带「打开」按钮：点了直接打开「新对话带上通用记忆」。 */
  readonly offerEnable: boolean;
}

/** 保存后的提示。 */
export function savedNotice(kind: SavedKind, loadRules: boolean): CarryNotice {
  if (kind === 'note') return { text: '已保存，下次新对话起带上', offerEnable: false };
  if (kind === 'rules') {
    return loadRules
      ? { text: '已保存，下次新对话起带上', offerEnable: false }
      : {
          text: '已保存。「新对话带上通用记忆」关着，下次新对话不会带上它',
          offerEnable: true,
        };
  }
  return { text: '已保存', offerEnable: false };
}

/** 切「新对话带上通用记忆」之后的提示。 */
export function toggledNotice(next: boolean): CarryNotice {
  return {
    text: next
      ? '下次新对话起带上通用记忆，已经开着的对话不变'
      : '下次新对话起不带通用记忆，已经开着的对话不变',
    offerEnable: false,
  };
}

/** 提示条几秒后自己收；带「打开」按钮的多留一会儿。 */
export function noticeLifetimeMs(notice: CarryNotice): number {
  return notice.offerEnable ? 10_000 : 5000;
}
