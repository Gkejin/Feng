/**
 * 设置里的快捷键输入：平时按键帽显示现在的键，点一下开始录，按下想要的组合就存；Esc 放弃、点别处也放弃。
 * 存回去的值保持 Electron 写法（CommandOrControl+Shift+Space），旧值照读。允许清空的（随手记）多一个「不用」。
 */
import { useState, type KeyboardEvent } from 'react';
import { Keycaps } from '../../host/kit/Keycaps';
import { acceleratorFromKeyPress, currentKeyPlatform } from './shortcut-label';
import './shortcut-input.css';

export interface ShortcutInputProps {
  readonly id: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly labelId: string;
  readonly descriptionId: string | undefined;
  /** 清空表示不要这个键；随手问清空了外壳也照旧用原来的键，所以只给随手记开。 */
  readonly allowClear: boolean;
  readonly onChange: (accelerator: string) => void;
}

export function ShortcutInput({
  id,
  value,
  disabled,
  invalid,
  labelId,
  descriptionId,
  allowClear,
  onChange,
}: ShortcutInputProps) {
  const [recording, setRecording] = useState(false);
  const [pending, setPending] = useState('');
  const [hint, setHint] = useState('');
  const platform = currentKeyPlatform();

  const stop = (): void => {
    setRecording(false);
    setPending('');
    setHint('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (!recording) return;
    // 录键时所有按键都归这里，不让 Tab、回车之类再去动页面。
    event.preventDefault();
    event.stopPropagation();
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    if (plain && event.key === 'Escape') {
      stop();
      return;
    }
    const result = acceleratorFromKeyPress(event, platform);
    if (result.kind === 'pending') {
      setPending(result.accelerator);
      setHint('');
      return;
    }
    if (result.kind === 'invalid') {
      setPending('');
      setHint('再加一个 Ctrl 或 Alt');
      return;
    }
    stop();
    if (result.accelerator !== value) onChange(result.accelerator);
  };

  const shown = recording ? pending : value;
  return (
    <div className="settings-shortcut-input">
      <button
        id={id}
        type="button"
        className={'settings-control settings-shortcut-button' + (recording ? ' is-recording' : '')}
        data-testid={'settings-shortcut-input-' + id}
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        aria-invalid={invalid ? true : undefined}
        aria-pressed={recording}
        disabled={disabled}
        onClick={() => {
          if (recording) {
            stop();
          } else {
            setRecording(true);
          }
        }}
        onKeyDown={onKeyDown}
        onBlur={stop}
      >
        {shown !== '' ? (
          <Keycaps shortcut={shown} platform={platform} />
        ) : (
          <span className="settings-shortcut-placeholder">
            {recording ? '按下新的组合' : '不用'}
          </span>
        )}
      </button>
      {recording && hint !== '' ? (
        <span className="settings-shortcut-hint" role="status">
          {hint}
        </span>
      ) : null}
      {allowClear && !recording && value !== '' ? (
        <button
          type="button"
          className="link-btn"
          data-testid={'settings-shortcut-clear-' + id}
          disabled={disabled}
          onClick={() => onChange('')}
        >
          不用
        </button>
      ) : null}
    </div>
  );
}
