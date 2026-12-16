import type { parseMemoryStateEvent } from '@feng/contracts';

/** 记忆插件回包里各块数据的类型：记忆页的「检查」「同步」按这几样读。 */
type MemoryState = NonNullable<ReturnType<typeof parseMemoryStateEvent>>['state'];
export type MemoryHealthReport = NonNullable<MemoryState['health']>;
export type MemorySyncResult = NonNullable<MemoryState['sync']>;
export type MemorySessionReview = NonNullable<MemoryState['review']>;
export type MemoryMagpieCandidate = NonNullable<MemoryState['magpie']>[number];
export type MemoryClientStatus = NonNullable<MemoryState['clients']>[number];
export type MemoryRemoteSyncResult = NonNullable<MemoryState['remoteSync']>;
export type MemoryAutoRecordStatus = NonNullable<MemoryState['autoRecord']>;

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

/**
 * 记忆页文件「修改记录」、清空确认和冲突提示的说法与按行对比。
 * 规格见记忆仓库 项目/风/调研/界面参考/记忆页/记忆页.md 第 4 节②。
 * 按行对比的算法和 apps/ui 设置页那份 lineDiff 同一个做法；插件引不到外壳的代码，这里留一份。
 */
export interface DiffLine {
  readonly kind: 'same' | 'added' | 'removed';
  readonly text: string;
}

/** 折起来的一段没变的行：只写有几行。 */
export interface DiffGap {
  readonly kind: 'gap';
  readonly count: number;
}

function linesOf(text: string): string[] {
  return text === '' ? [] : text.replace(/\r\n/gu, '\n').split('\n');
}

/** 逐行比：照原来的顺序列出没变的、少了的、多了的；改了一行算少一行、多一行。 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  const table: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const row = table[i]!;
      row[j] =
        a[i] === b[j]
          ? (table[i + 1]![j + 1] ?? 0) + 1
          : Math.max(table[i + 1]![j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! });
      i += 1;
      j += 1;
    } else if ((table[i + 1]![j] ?? 0) >= (table[i]![j + 1] ?? 0)) {
      out.push({ kind: 'removed', text: a[i]! });
      i += 1;
    } else {
      out.push({ kind: 'added', text: b[j]! });
      j += 1;
    }
  }
  for (; i < a.length; i += 1) out.push({ kind: 'removed', text: a[i]! });
  for (; j < b.length; j += 1) out.push({ kind: 'added', text: b[j]! });
  return out;
}

/** 没变的行只留改动前后各 context 行，中间折成一段「没变的 N 行」，跟撤回中心一样。 */
export function collapseDiff(lines: readonly DiffLine[], context = 3): (DiffLine | DiffGap)[] {
  const keep = lines.map((line) => line.kind !== 'same');
  lines.forEach((line, index) => {
    if (line.kind === 'same') return;
    for (
      let k = Math.max(0, index - context);
      k <= Math.min(lines.length - 1, index + context);
      k += 1
    ) {
      keep[k] = true;
    }
  });
  const out: (DiffLine | DiffGap)[] = [];
  let gap = 0;
  lines.forEach((line, index) => {
    if (keep[index] === true) {
      if (gap > 0) out.push({ kind: 'gap', count: gap });
      gap = 0;
      out.push(line);
    } else {
      gap += 1;
    }
  });
  if (gap > 0) out.push({ kind: 'gap', count: gap });
  return out;
}

/** 原来有内容、要存成空的，先确认。 */
export function needsClearConfirm(before: string, after: string): boolean {
  return before.trim() !== '' && after.trim() === '';
}

export function clearConfirmText(name: string): string {
  return `这会清空《${name}》。原来的内容会留在修改记录里，可以找回。`;
}

/** 保存时发现被别处改过（文件和便签一样）。 */
export const SAVE_CONFLICT_TEXT = '这份在你改的时候被别处改过了（可能是成员或另一个窗口）';

/** 「回到这一版…」的确认。 */
export const RESTORE_VERSION_CONFIRM = '现在的内容会先存一版，回去以后还能再换回来';

/** 修改记录里一版的摘要：几行几字。 */
export function fileVersionSummary(version: { readonly lines: number; readonly chars: number }) {
  return `${version.lines} 行，${version.chars} 字`;
}

/**
 * 左栏一组文件夹列表（通用记忆、记忆、经验、技能、外部工具）此刻该画什么：
 * 便签那份清单还没回来时不知道记忆文件夹接没接上，按加载中画；接上了但这组还没读回来，也是加载中。
 * 2026-12-14 真机走查：打开先写「还没接上记忆文件夹」「「记忆」文件夹里还没有文件」，十几秒后才列出来（走查第 47 条）。
 */
export type FolderListView = 'loading' | 'no-folder' | 'empty' | 'list';

export function folderListView(input: {
  /** 便签清单（带记忆文件夹在哪）回来了没有。 */
  readonly listed: boolean;
  readonly rulesPath: string;
  /** 这组文件读回来了没有。 */
  readonly rulesListed: boolean;
  readonly count: number;
}): FolderListView {
  if (!input.listed) return 'loading';
  if (input.rulesPath === '') return 'no-folder';
  if (!input.rulesListed) return 'loading';
  return input.count > 0 ? 'list' : 'empty';
}
