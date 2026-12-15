/**
 * 快捷键一律画成按键帽：「Ctrl」「Shift」「Space」一颗一颗，不露程序写法（CommandOrControl 这类）。
 * 设置、命令面板、提示里凡是显示快捷键的地方都用它；屏幕阅读器读成「Ctrl 加 Shift 加 Space」。
 */
import {
  currentKeyPlatform,
  shortcutKeys,
  type KeyPlatform,
} from '../../components/quick-ask/shortcut-label';
import './keycaps.css';

export interface KeycapsProps {
  /** Electron 写法（CommandOrControl+Shift+Space）或已经是人话的（Ctrl+N、Alt+↑），两种都认。 */
  readonly shortcut: string;
  readonly platform?: KeyPlatform;
  readonly className?: string;
  /** 只是给眼睛看的（按钮上另有 aria-keyshortcuts）：读屏不念，不混进按钮名字。 */
  readonly decorative?: boolean;
}

export function Keycaps({ shortcut, platform, className, decorative = false }: KeycapsProps) {
  const keys = shortcutKeys(shortcut, platform ?? currentKeyPlatform());
  if (keys.length === 0) return null;
  return (
    <span
      className={'keycaps' + (className === undefined ? '' : ' ' + className)}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': keys.join(' 加 ') })}
    >
      {keys.map((key, index) => (
        <kbd className="keycap" key={index + key} aria-hidden="true">
          {key}
        </kbd>
      ))}
    </span>
  );
}
