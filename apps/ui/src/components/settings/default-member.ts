/**
 * 设置「会话」一节的「新会话默认成员」：能选谁、现在显示谁。
 * 名单取成员注册表报来的成员（群服务的 availableMembers），拿掉这台电脑上确定没装的（和新建、定时任务的可选项同一条规矩）；
 * 风是内置成员，名单里没有也排第一个。存的成员不在名单里（没装好、插件关了、被移走）时显示成风，
 * 由界面改回风并说一次原因，免得界面写着风、新会话却还交给用不了的那位。纯函数，单测直接引。
 */
import { DEFAULT_SESSION_MEMBER } from '@feng/contracts';

export interface MemberChoice {
  readonly id: string;
  readonly label: string;
}

/** 风的显示名：注册表没报名单时也写得出来。 */
export const FENG_LABEL = '风';

/** 可选成员：风在最前，其余照注册表的先后；编号重复的只留第一个，确定没装的不列。 */
export function defaultMemberChoices(
  available: readonly { readonly id: string; readonly label: string }[],
  missing: ReadonlySet<string>,
): readonly MemberChoice[] {
  const seen = new Set<string>([DEFAULT_SESSION_MEMBER]);
  const reported = available.find((member) => member.id === DEFAULT_SESSION_MEMBER)?.label.trim();
  const fengLabel = reported === undefined || reported === '' ? FENG_LABEL : reported;
  const choices: MemberChoice[] = [{ id: DEFAULT_SESSION_MEMBER, label: fengLabel }];
  for (const member of available) {
    const id = member.id.trim();
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    // 成员编号带后缀的（antigravity-claude）按前缀认装没装，和 withoutMissing 同一个认法。
    if (missing.has(id) || missing.has(id.split(/[-_:]/u)[0] ?? '')) continue;
    const label = member.label.trim();
    choices.push({ id, label: label === '' ? id : label });
  }
  return choices;
}

export type DefaultMemberView =
  /** 名单还没到：不下结论，控件先不让点。 */
  | { readonly kind: 'loading' }
  /** 存的成员在名单里（或没存过，就是风）。 */
  | { readonly kind: 'ok'; readonly shown: string }
  /** 存的成员现在用不了：显示成风，savedId 是原来存的那位。 */
  | { readonly kind: 'fallback'; readonly shown: string; readonly savedId: string };

/**
 * 现在该显示谁。ready 为假（群服务还没给第一份状态）时只说在读；
 * 存的值不是文字或空着，按没设过算，就是风，不算回退。
 */
export function defaultMemberView(
  saved: unknown,
  choices: readonly MemberChoice[],
  ready: boolean,
): DefaultMemberView {
  const savedId = typeof saved === 'string' ? saved.trim() : '';
  if (savedId === '' || savedId === DEFAULT_SESSION_MEMBER) {
    return { kind: 'ok', shown: DEFAULT_SESSION_MEMBER };
  }
  if (!ready) return { kind: 'loading' };
  if (choices.some((choice) => choice.id === savedId)) return { kind: 'ok', shown: savedId };
  return { kind: 'fallback', shown: DEFAULT_SESSION_MEMBER, savedId };
}

/** 回退时那一句：说原来是谁、现在怎样、之后能怎么办。 */
export function fallbackText(savedLabel: string): string {
  return `原来选的「${savedLabel}」现在用不了（没装好或插件关了），新会话已改回风接；装好后可以再选它`;
}

/** 方向键在一排成员里挪：到头绕回另一头。 */
export function stepChoice(
  choices: readonly MemberChoice[],
  currentId: string,
  step: 1 | -1,
): string {
  if (choices.length === 0) return currentId;
  const at = choices.findIndex((choice) => choice.id === currentId);
  const next = at < 0 ? 0 : (at + step + choices.length) % choices.length;
  return choices[next]?.id ?? currentId;
}
