import { useEffect, useState } from 'react';
import { parseDispatchRulesStateEvent } from '@feng/contracts';

/** 没在分工规则里选过主助手时，由风的管家当。 */
export const BUTLER_SESSION = 'butler';

/** 从分工规则的一帧状态里取主助手；这帧没带规则就返回 null，调用方保持原值。 */
export function mainSessionFrom(rules: unknown): string | null {
  if (typeof rules !== 'object' || rules === null || Array.isArray(rules)) return null;
  const value = (rules as Record<string, unknown>)['mainSession'];
  return typeof value === 'string' && value !== '' ? value : BUTLER_SESSION;
}

/** 现在谁当主助手：跟着分工规则里的设置走，成员列表据此标「主助手」。 */
export function useMainSession(): string {
  const [main, setMain] = useState(BUTLER_SESSION);
  useEffect(() => {
    const off = window.fengApp.onPluginEvent((raw) => {
      const event = parseDispatchRulesStateEvent(raw);
      if (event === null) return;
      const next = mainSessionFrom(event.state.rules);
      if (next !== null) setMain(next);
    });
    window.fengApp.dispatchRulesCommand({ op: 'get' }).catch(() => undefined);
    return off;
  }, []);
  return main;
}

/** 规则里存 butler 的意思是由风来主持主会话，标在风这个成员身上。 */
export const BUTLER_MEMBER_ID = 'feng';

/** 成员名后面那个身份词：本来的身份（比如风是管家）加上「主助手」标记。 */
export function memberRoleText(memberId: string, baseRole: string, mainSession: string): string {
  const isMain =
    memberId === mainSession || (mainSession === BUTLER_SESSION && memberId === BUTLER_MEMBER_ID);
  if (!isMain) return baseRole;
  return baseRole === '' ? '主会话' : `${baseRole} · 主会话`;
}
