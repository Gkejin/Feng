/**
 * 设置页「按键录入」：把一次按键换成 Electron 的快捷键写法（CommandOrControl+Shift+Space），
 * 外壳拿它直接去注册。只认带 Ctrl、Alt、Win（macOS 上 ⌘、Control、Option）的组合，F1 到 F24 可以单按：
 * 只按一个字母、数字或只加 Shift，会把平时打字截走。
 */
import type { KeyPlatform } from './shortcut-label';

/** 键盘事件里用得上的几项；React 和原生的 KeyboardEvent 都满足。 */
export interface RecordedKey {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
}

export type RecordResult =
  /** 只按着修饰键，还在等主键。 */
  | { readonly kind: 'pending' }
  /** 单按 Esc：不改了。 */
  | { readonly kind: 'cancel' }
  | { readonly kind: 'done'; readonly accelerator: string }
  /** 这组键不能用，reason 是给人看的一句。 */
  | { readonly kind: 'invalid'; readonly reason: string };

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'OS']);

/** 不是字母、数字的键：按 code 认（不受输入法、键盘布局影响），换成 Electron 认的名字。 */
const CODE_NAMES: Readonly<Record<string, string>> = {
  Space: 'Space',
  Enter: 'Return',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec',
};

/** 主键的 Electron 名字；认不出是 null。 */
export function mainKeyName(code: string): string | null {
  const letter = /^Key([A-Z])$/u.exec(code);
  if (letter !== null) return letter[1] ?? null;
  const digit = /^Digit([0-9])$/u.exec(code);
  if (digit !== null) return digit[1] ?? null;
  const numpad = /^Numpad([0-9])$/u.exec(code);
  if (numpad !== null) return `num${numpad[1] ?? ''}`;
  const fn = /^F([1-9]|1[0-9]|2[0-4])$/u.exec(code);
  if (fn !== null) return code;
  return CODE_NAMES[code] ?? null;
}

export const NEED_MODIFIER = '要带 Ctrl 或 Alt 一起按，单按一个键会挡住平时打字';
export const UNKNOWN_KEY = '这个键认不出来，换一个';

/**
 * 一次按键换成快捷键。Windows、Linux 上 Ctrl 写成 CommandOrControl（和默认值一个写法），
 * Win 键写 Super；macOS 上 ⌘ 写 CommandOrControl，Control 照写。
 */
/** 存进设置的写法，不在界面上显示（界面用 shortcutLabel 换成按键帽）。 */
const STORED_CTRL = 'CommandOrControl'; // 文案检查：放行

export function recordKey(event: RecordedKey, platform: KeyPlatform): RecordResult {
  const noModifier = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
  if (event.key === 'Escape' && noModifier) return { kind: 'cancel' };
  if (MODIFIER_KEYS.has(event.key)) return { kind: 'pending' };
  const main = mainKeyName(event.code);
  if (main === null) return { kind: 'invalid', reason: UNKNOWN_KEY };
  const parts: string[] = [];
  if (platform === 'mac') {
    if (event.metaKey) parts.push(STORED_CTRL);
    if (event.ctrlKey) parts.push('Control');
  } else {
    if (event.ctrlKey) parts.push(STORED_CTRL);
    if (event.metaKey) parts.push('Super');
  }
  if (event.altKey) parts.push('Alt');
  const strong = parts.length > 0;
  if (event.shiftKey) parts.push('Shift');
  if (!strong && !/^F[0-9]+$/u.test(main)) return { kind: 'invalid', reason: NEED_MODIFIER };
  return { kind: 'done', accelerator: [...parts, main].join('+') };
}
