/**
 * 斜杠菜单和 @ 菜单共用的键位：↑↓ 在这一类里挑（跳过挑不了的行）、←→ 换类、回车或 Tab 放进框里、Esc 关掉。
 * 纯逻辑：给按的键和此刻挑到哪，回该做什么，界面照着改状态。
 */

export interface NavRow {
  /** 挑不了的行（比如不在岗的成员）：上下键跳过它，回车也不放它。 */
  readonly off?: boolean;
}

export interface NavState {
  readonly rows: readonly NavRow[];
  /** 现在挑中的是第几行（按整份行数算），没有能挑的是 -1。 */
  readonly active: number;
  readonly tabCount: number;
  readonly tab: number;
}

export type NavAction =
  | { readonly kind: 'move'; readonly active: number }
  | { readonly kind: 'tab'; readonly tab: number }
  | { readonly kind: 'pick'; readonly active: number }
  | { readonly kind: 'close' };

/** 一类里头一个能挑的行；一行都挑不了回 -1。 */
export function firstPickable(rows: readonly NavRow[]): number {
  return rows.findIndex((row) => row.off !== true);
}

/** 现在挑的那行要是挑不了（换了关键字、行变了），落到头一个能挑的。 */
export function settleActive(rows: readonly NavRow[], active: number): number {
  const row = rows[active];
  return row !== undefined && row.off !== true ? active : firstPickable(rows);
}

/** 从 active 往 step 方向走到下一个能挑的行，走到头绕回来。 */
export function stepRow(rows: readonly NavRow[], active: number, step: 1 | -1): number {
  const total = rows.length;
  if (total === 0 || firstPickable(rows) < 0) return -1;
  let at = active < 0 ? (step === 1 ? -1 : 0) : active;
  for (let tries = 0; tries < total; tries += 1) {
    at = (at + step + total) % total;
    if (rows[at]?.off !== true) return at;
  }
  return -1;
}

/**
 * 按了一个键该做什么；null 是菜单不管，按键照常进输入框（比如一行都挑不了时回车照常发出去）。
 * 输入法正在选字时一律不管。
 */
export function navKey(
  key: string,
  state: NavState,
  modifiers: { readonly shift?: boolean; readonly ctrl?: boolean; readonly composing?: boolean },
): NavAction | null {
  if (modifiers.composing === true) return null;
  if (key === 'Escape') return { kind: 'close' };
  if ((key === 'ArrowLeft' || key === 'ArrowRight') && state.tabCount > 1) {
    const step = key === 'ArrowRight' ? 1 : -1;
    return { kind: 'tab', tab: (state.tab + step + state.tabCount) % state.tabCount };
  }
  const active = settleActive(state.rows, state.active);
  if (active < 0) return null;
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    return { kind: 'move', active: stepRow(state.rows, active, key === 'ArrowDown' ? 1 : -1) };
  }
  if ((key === 'Enter' || key === 'Tab') && modifiers.shift !== true && modifiers.ctrl !== true) {
    return { kind: 'pick', active };
  }
  return null;
}
