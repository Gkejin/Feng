import {
  joinSystemPrompt,
  normalizePromptText,
  type FengPromptPreview,
  type FengPromptSection,
} from '@feng/contracts';

/**
 * 风的固定规矩（规格 07「风的固定规矩」）：风根目录「系统提示词.json」清单里「派活固定规矩」那段算「你加的」，
 * 设置页能改、能和默认比、能恢复默认；其余各段算内置，这里只给看：它写的是风自己的机制（请求上限、run_code 怎么用），
 * 和代码绑在一起，改了只会让提示词和风实际的做法对不上。
 * 风新开对话发的整份 = 各段非空正文按清单顺序，技能索引接在最后，段间空一行（契约包 feng-prompt 的拼法）。
 */
export const MINE_SECTION = '派活固定规矩';

/**
 * 风的系统提示词在记忆页里看和改（记忆页参考包第 5 节）：设置「成员 > 风」只留一行「去记忆管理」，
 * 点了经记忆页的深链 #/memory/feng/<段名> 打开记忆页并选中「派活固定规矩」。
 */
export const FENG_RULES_MEMORY_HASH = `#/memory/feng/${encodeURIComponent(MINE_SECTION)}`;

/**
 * 设置那一行点了做什么：记忆管理插件在设置的 plugins.disabled 里（关着），就在设置里就地弹出同一块；
 * 否则照旧去记忆页。值不是数组、空数组都按插件开着算。不替用户打开插件。
 */
export function fengRulesEntry(disabled: unknown): 'memory' | 'inline' {
  return Array.isArray(disabled) && disabled.includes('memory') ? 'inline' : 'memory';
}

/** 记忆页左栏「预览整份」那一项的值：不是哪一段，是风新开对话时的整份。和记忆插件里同名常量对得上。 */
export const PREVIEW_SECTION = '整份';

export type FengRulesState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly reason: string }
  | {
      readonly kind: 'ready';
      readonly builtIn: string;
      readonly mine: FengPromptSection;
      readonly order: readonly FengPromptSection[];
      /** 接在整份最后的技能索引；拼预览用。 */
      readonly skillIndex: string;
    };

/** 和插件、风拼提示词同一个口径：去 BOM，换行统一成 LF，去首尾空白。 */
export const normalizeRules = normalizePromptText;

/** 插件读回来的各段 → 设置页要的样子；缺段、文件不在都算读不到，原因写成一句人话。 */
export function fengRulesFrom(
  sections: readonly FengPromptSection[],
  preview?: FengPromptPreview,
): FengRulesState {
  const mine = sections.find((section) => section.name === MINE_SECTION);
  // 缺段、缺文件都是风自带的规矩文件不全：说后果和怎么办，不露清单、段名这些内部结构。
  if (mine === undefined) {
    return { kind: 'failed', reason: '风自带的规矩文件不全，重启风试试，还不行就重装一次' };
  }
  const missing = sections.find((section) => section.missing === true);
  if (missing !== undefined) {
    return { kind: 'failed', reason: '风自带的规矩文件少了一份，重启风试试，还不行就重装一次' };
  }
  const builtIn = joinSystemPrompt(
    sections.filter((section) => section !== mine).map((section) => section.text),
    '',
  );
  return { kind: 'ready', builtIn, mine, order: sections, skillIndex: preview?.skillIndex ?? '' };
}

/** 最后发给风的样子：你加的那段换成正在改的稿子，按清单顺序拼，再接上技能索引。 */
export function mergedRules(
  order: readonly FengPromptSection[],
  mineName: string,
  draft: string,
  skillIndex: string,
): string {
  return joinSystemPrompt(
    order.map((section) => (section.name === mineName ? draft : section.text)),
    skillIndex,
  );
}

function linesOf(text: string): string[] {
  const normalized = normalizeRules(text);
  return normalized === '' ? [] : normalized.split('\n');
}

/** 最长公共子序列的长度表：table[i][j] 是 a 从第 i 行、b 从第 j 行往后最多有几行相同。 */
function commonTable(a: readonly string[], b: readonly string[]): number[][] {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i]![j] =
        a[i] === b[j]
          ? (table[i + 1]![j + 1] ?? 0) + 1
          : Math.max(table[i + 1]![j] ?? 0, table[i]![j + 1] ?? 0);
    }
  }
  return table;
}

export interface DiffLine {
  readonly kind: 'same' | 'added' | 'removed';
  readonly text: string;
}

/** 逐行比：照原来的顺序列出没变的、少了的、多了的；改了一行算少一行、多一行。 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  const table = commonTable(a, b);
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

/** 按行比：多了几行、少了几行。 */
export function lineChange(before: string, after: string): { added: number; removed: number } {
  const diff = lineDiff(before, after);
  return {
    added: diff.filter((line) => line.kind === 'added').length,
    removed: diff.filter((line) => line.kind === 'removed').length,
  };
}

/** 底栏左边那句：改过写多几行少几行，没改写什么时候生效。 */
export function changeText(change: { added: number; removed: number }): string {
  if (change.added === 0 && change.removed === 0) {
    return '从下一条消息起生效';
  }
  const parts: string[] = [];
  if (change.added > 0) parts.push(`多 ${String(change.added)} 行`);
  if (change.removed > 0) parts.push(`少 ${String(change.removed)} 行`);
  return `比原来${parts.join('、')}`;
}

/** 「11-24 14:20 改过」里的时刻：本地时间，月日加时分。 */
export function changedStamp(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) {
    return '';
  }
  const two = (value: number) => String(value).padStart(2, '0');
  return `${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

export type SectionView =
  | { readonly kind: 'mine' }
  | { readonly kind: 'builtIn'; readonly text: string; readonly note: string }
  | { readonly kind: 'preview'; readonly text: string }
  | { readonly kind: 'unknown' };

/** 记忆页右边打开哪一段：你加的那段给编辑；别的段只读，带清单里的说明；预览是现在存着的整份。 */
export function sectionView(
  ready: Extract<FengRulesState, { kind: 'ready' }>,
  name: string,
): SectionView {
  if (name === PREVIEW_SECTION) {
    return {
      kind: 'preview',
      text: mergedRules(ready.order, ready.mine.name, ready.mine.text, ready.skillIndex),
    };
  }
  if (name === ready.mine.name) return { kind: 'mine' };
  const found = ready.order.find((section) => section.name === name);
  if (found === undefined) return { kind: 'unknown' };
  return { kind: 'builtIn', text: normalizeRules(found.text), note: found.note ?? '' };
}

/** 记忆管理插件关着时，设置里弹窗上面那一排：三段加预览整份，跟记忆页左栏那一组同样几项。 */
export const FENG_PROMPT_TABS: readonly { readonly section: string; readonly label: string }[] = [
  { section: '风的工作方式', label: '风的工作方式' },
  { section: MINE_SECTION, label: MINE_SECTION },
  { section: '指挥规矩', label: '指挥规矩' },
  { section: PREVIEW_SECTION, label: '预览整份' },
];
