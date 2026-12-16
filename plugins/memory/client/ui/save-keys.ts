/** Ctrl+S 保存（走查 84）：Windows 上 Ctrl+S，Mac 上 ⌘S；带 Shift、Alt 的另作他用，不算。输入法拼字中不算。 */
export function isSaveShortcut(event: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly nativeEvent?: { readonly isComposing?: boolean };
}): boolean {
  if (event.nativeEvent?.isComposing === true) return false;
  if (event.shiftKey || event.altKey) return false;
  if (!(event.ctrlKey || event.metaKey)) return false;
  return event.key === 's' || event.key === 'S';
}
