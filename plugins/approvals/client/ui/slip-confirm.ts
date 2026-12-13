/**
 * 审批签条上两件要判断的事：成员写的「不批会怎样」「也可以这样」怎么出；哪些卡批准前要先就地再确认一次、确认区怎么写。
 * 删除、推送、改配置三类硬操作不可撤时，批准前都先复述后果再让你点一次；可撤的和别的类别直接批。
 * 类别跟审批后端 plugins/approvals/state.mjs 的 HARD_DELETE_CATEGORIES 同一份，单测对着它查，界面不引后端代码。
 */

/** 批准前要二次确认的类别（不可撤时）：删除、推送、改配置。 */
export const CONFIRM_CATEGORIES: readonly string[] = ['delete', 'push', 'config'];

/** 确认区要写的：那句后果、确认和不确认两颗按钮的字、整块的读屏名。 */
export interface SlipConfirm {
  readonly text: string;
  readonly action: string;
  readonly actionTitle: string;
  readonly stay: string;
  readonly label: string;
}

interface ConfirmWords {
  /** 后果：撤不回来的那句。 */
  readonly consequence: string;
  /** 没列路径时接在后果后面问的那句。 */
  readonly ask: string;
  readonly action: string;
  readonly stay: string;
  readonly label: string;
}

const WORDS: Readonly<Record<string, ConfirmWords>> = {
  delete: {
    consequence: '删了就找不回来',
    ask: '确定要删吗？',
    action: '删除',
    stay: '先不删',
    label: '删除确认',
  },
  push: {
    consequence: '推上去别人就能看到，撤不回来',
    ask: '确定要推吗？',
    action: '推送',
    stay: '先不推',
    label: '推送确认',
  },
  config: {
    consequence: '改了配置撤不回来，要自己改回去',
    ask: '确定要改吗？',
    action: '改配置',
    stay: '先不改',
    label: '改配置确认',
  },
};

/**
 * 这张卡批准前要不要二次确认：三类硬操作且不可撤才要，回确认区的字；不要回 null。
 * 列了路径就把路径接在后果后面（路径用传进来的写法缩短），没列就问一句。
 */
export function slipConfirm(
  card: {
    readonly category: string;
    readonly reversible: boolean;
    readonly paths: readonly string[];
  },
  short: (path: string) => string = (path) => path,
): SlipConfirm | null {
  if (card.reversible || !CONFIRM_CATEGORIES.includes(card.category)) return null;
  const words = WORDS[card.category];
  if (words === undefined) return null;
  return {
    text:
      card.paths.length > 0
        ? `${words.consequence}：${card.paths.map(short).join('、')}`
        : `${words.consequence}，${words.ask}`,
    action: words.action,
    actionTitle: `确认${words.action}`,
    stay: words.stay,
    label: words.label,
  };
}

/**
 * 「不批会怎样」「也可以这样」两栏各占一行，成员没填的那栏不出；两栏都空就一行都没有。
 * 替代做法的话已经整句写在「不批会怎样」里时（成员驱动的卡两栏常是同一句），不再重复一行。
 */
export function slipNotes(card: {
  readonly ifNot: string;
  readonly alternative: string;
}): string[] {
  const ifNot = card.ifNot.trim();
  const alternative = card.alternative.trim();
  const notes: string[] = [];
  if (ifNot !== '') notes.push(`不批会怎样：${ifNot}`);
  if (alternative !== '' && !ifNot.includes(alternative)) notes.push(`也可以这样：${alternative}`);
  return notes;
}
