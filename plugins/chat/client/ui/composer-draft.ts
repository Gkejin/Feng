/** 停手这么久才把草稿交后端存：一边打字一边存太勤，切对话、发出去时会当场存。 */
export const DRAFT_SAVE_DELAY_MS = 600;

/**
 * 输入框里显示哪段字：你正在改的优先，其次是别的地方塞进来的（比如「问管家」），
 * 再其次是这个对话上次没发的草稿；Composer 的 textarea 直接取这个值。
 */
export function composerValue(
  localValue: string | null,
  pushed: { readonly text: string } | undefined,
  saved?: { readonly text: string },
): string {
  return localValue ?? pushed?.text ?? saved?.text ?? '';
}

/**
 * 发出去没成，原话放回哪：还在发的那个对话就放回输入框；
 * 等回话那一下切到了别的对话，就不落进新对话的框，只存回原对话的草稿，切回去还在。
 */
export function failedSendPlacement(sentKey: string, currentKey: string): 'box' | 'draft' {
  return sentKey === currentKey ? 'box' : 'draft';
}
