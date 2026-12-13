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

export function shortcutLabel(accelerator: string, platform: KeyPlatform): string {
  return accelerator
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map(
      (part) =>
        NAMES[part.toLowerCase()]?.[platform] ?? (part.length === 1 ? part.toUpperCase() : part),
    )
    .join(' + ');
}

/** 界面跑在哪种系统上：只分 macOS 和别的。 */
export function currentKeyPlatform(): KeyPlatform {
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? 'mac' : 'other';
}
