/** 停手这么久才把草稿交后端存：一边打字一边存太勤，切会话、发出去时会当场存。 */
export const DRAFT_SAVE_DELAY_MS = 600;

/**
 * 输入框里显示哪段字：你正在改的优先，其次是别的地方塞进来的（比如「问管家」），
 * 再其次是这个会话上次没发的草稿；Composer 的 textarea 直接取这个值。
 */
export function composerValue(
  localValue: string | null,
  pushed: { readonly text: string } | undefined,
  saved?: { readonly text: string },
): string {
  return localValue ?? pushed?.text ?? saved?.text ?? '';
}
