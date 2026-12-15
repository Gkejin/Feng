/**
 * 把 Electron 的快捷键写法（CommandOrControl+Shift+Space）换成用户认得的键名：
 * Windows、Linux 上 CommandOrControl 写 Ctrl，macOS 写 ⌘；其余键照常，键之间用「 + 」隔开。
 */
export type KeyPlatform = 'mac' | 'other';

const NAMES: Readonly<Record<string, { mac: string; other: string }>> = {
  commandorcontrol: { mac: '⌘', other: 'Ctrl' },
  cmdorctrl: { mac: '⌘', other: 'Ctrl' },
  command: { mac: '⌘', other: 'Win' },
  cmd: { mac: '⌘', other: 'Win' },
  super: { mac: '⌘', other: 'Win' },
  meta: { mac: '⌘', other: 'Win' },
  control: { mac: 'Control', other: 'Ctrl' },
  ctrl: { mac: 'Control', other: 'Ctrl' },
  alt: { mac: 'Option', other: 'Alt' },
  option: { mac: 'Option', other: 'Alt' },
  altgr: { mac: 'AltGr', other: 'AltGr' },
  shift: { mac: 'Shift', other: 'Shift' },
  space: { mac: 'Space', other: 'Space' },
  return: { mac: 'Return', other: 'Enter' },
  enter: { mac: 'Return', other: 'Enter' },
  esc: { mac: 'Esc', other: 'Esc' },
  escape: { mac: 'Esc', other: 'Esc' },
};

/** 一个快捷键拆成一颗颗按键帽上的字：「Ctrl」「Shift」「Space」。旧写法、新写法都照读。 */
export function shortcutKeys(accelerator: string, platform: KeyPlatform): readonly string[] {
  // 「Ctrl+Plus」「Alt++」这类最后一键就是加号的，先认出来，别被当成分隔符吃掉。
  const raw = accelerator.trim();
  const plusKey = raw.endsWith('++') ? '+' : '';
  const body = plusKey === '' ? raw : raw.slice(0, -2);
  const parts = body
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (plusKey !== '') parts.push(plusKey);
  return parts.map(
    (part) =>
      NAMES[part.toLowerCase()]?.[platform] ?? (part.length === 1 ? part.toUpperCase() : part),
  );
}

export function shortcutLabel(accelerator: string, platform: KeyPlatform): string {
  return shortcutKeys(accelerator, platform).join(' + ');
}

/** 按键录入时收到的一次按键，只取认键要用的几项，单测好造。 */
export interface KeyPress {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/** 物理键位 → Electron 快捷键里的键名；字母、数字、F 键另算。 */
const CODE_NAMES: Readonly<Record<string, string>> = {
  Space: 'Space',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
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
};

const MODIFIER_CODES = /^(?:Control|Shift|Alt|Meta|OS)(?:Left|Right)?$/;

/** 一次按键里不算修饰键的那一键（Electron 写法）；只按了修饰键或认不出的键给空串。 */
function mainKeyOf(press: KeyPress): string {
  const { code } = press;
  if (MODIFIER_CODES.test(code)) return '';
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter !== null) return letter[1] ?? '';
  const digit = /^Digit(\d)$/.exec(code);
  if (digit !== null) return digit[1] ?? '';
  const numpad = /^Numpad(\d)$/.exec(code);
  if (numpad !== null) return 'num' + (numpad[1] ?? '');
  if (/^F(?:[1-9]|1\d|2[0-4])$/.test(code)) return code;
  return CODE_NAMES[code] ?? '';
}

/** 按键录入的结果：done 是录好的 Electron 写法；pending 是只按了修饰键，先把已按的显示出来。 */
export type RecordedShortcut =
  | { readonly kind: 'done'; readonly accelerator: string }
  | { readonly kind: 'pending'; readonly accelerator: string }
  | { readonly kind: 'invalid' };

/**
 * 把一次按键换成 Electron 快捷键写法，存回设置的格式和原来一样（CommandOrControl+Shift+Space、Alt+Shift+N）：
 * Windows、Linux 上的 Ctrl 和 macOS 上的 ⌘ 都存成 CommandOrControl；除 F 键外至少带 Ctrl、Alt 这类修饰键。
 */
export function acceleratorFromKeyPress(press: KeyPress, platform: KeyPlatform): RecordedShortcut {
  const modifiers: string[] = [];
  const commandKey = platform === 'mac' ? press.metaKey : press.ctrlKey;
  if (commandKey) modifiers.push('CommandOrControl'); // 文案检查：放行（存进设置的写法，不显示）
  if (platform === 'mac' && press.ctrlKey) modifiers.push('Control');
  if (platform !== 'mac' && press.metaKey) modifiers.push('Super');
  if (press.altKey) modifiers.push('Alt');
  if (press.shiftKey) modifiers.push('Shift');
  const main = mainKeyOf(press);
  if (main === '') {
    return modifiers.length > 0
      ? { kind: 'pending', accelerator: modifiers.join('+') }
      : { kind: 'invalid' };
  }
  // 只按 Shift 加字母会把大写字母占掉：除 F 键外至少要有 Ctrl、Alt 这类修饰键。
  const strong = modifiers.some((name) => name !== 'Shift');
  if (!strong && !/^F\d+$/.test(main)) return { kind: 'invalid' };
  return { kind: 'done', accelerator: [...modifiers, main].join('+') };
}

/** 界面跑在哪种系统上：只分 macOS 和别的。 */
export function currentKeyPlatform(): KeyPlatform {
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? 'mac' : 'other';
}
