/**
 * 已接入的产品（走查 16a）的纯逻辑：成员注册表报来的名单里哪些算这位用户接好了的。
 * 放在 .ts 里，单测不必拉起 React。
 */
import type { MemberOption } from '@host';

/** 名单里哪些算已接入：在岗、而且不是确定没装的。成员编号带后缀的（antigravity-claude）按前缀认没装。 */
export function connectedProducts(
  members: readonly MemberOption[],
  missing: ReadonlySet<string>,
): readonly MemberOption[] {
  return members.filter(
    (member) =>
      member.onDuty !== false &&
      !missing.has(member.id) &&
      !missing.has(member.id.split(/[-_:]/u)[0] ?? ''),
  );
}
