import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { currentKeyPlatform, shortcutLabel } from '../quick-ask/shortcut-label';
import { recordKey } from '../quick-ask/shortcut-recorder';

const RECORDING_HINT = '按下新的组合键，Esc 不改了';

/**
 * 快捷键设置项：显示成人认得的键名（Ctrl + Shift + Space），点一下进入录键，按下组合键就换上。
 * 录键期间请外壳先放掉全局键，不然按下现在这组键会被系统截走、这里收不到；录完、点开、关页都还回去。
 */
export function ShortcutRecorder({
  common,
  value,
  onChange,
}: {
  readonly common: {
    readonly id: string;
    readonly disabled: boolean;
    readonly 'aria-invalid': boolean | undefined;
    readonly 'aria-labelledby': string;
    readonly 'aria-describedby': string | undefined;
  };
  readonly value: unknown;
  readonly onChange: (value: unknown, path: readonly (string | number)[]) => void;
}) {
  const platform = currentKeyPlatform();
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState(RECORDING_HINT);
  const recordingRef = useRef(false);

  const setHostRecording = (on: boolean): void => {
    if (recordingRef.current === on) return;
    recordingRef.current = on;
    window.fengApp.setShortcutRecording?.(on);
  };

  useEffect(
    () => () => {
      // 录到一半关了设置页：把全局键还回去。
      if (recordingRef.current) window.fengApp.setShortcutRecording?.(false);
    },
    [],
  );

  const stop = (): void => {
    setRecording(false);
    setHint(RECORDING_HINT);
    setHostRecording(false);
  };

  const start = (): void => {
    setRecording(true);
    setHint(RECORDING_HINT);
    setHostRecording(true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (!recording) return;
    // 录键时这一下只当录入：Tab、空格、回车都不走默认动作。
    event.preventDefault();
    event.stopPropagation();
    const result = recordKey(event, platform);
    if (result.kind === 'pending') return;
    if (result.kind === 'cancel') {
      stop();
      return;
    }
    if (result.kind === 'invalid') {
      setHint(result.reason);
      return;
    }
    onChange(result.accelerator, []);
    stop();
  };

  const current = typeof value === 'string' ? value : '';
  return (
    <button
      {...common}
      type="button"
      className="settings-control settings-control-shortcut"
      aria-pressed={recording}
      data-testid={`settings-shortcut-${common.id}`}
      onClick={() => (recording ? stop() : start())}
      onKeyDown={onKeyDown}
      onBlur={() => {
        if (recording) stop();
      }}
    >
      <span aria-live="polite">
        {recording ? hint : current === '' ? '没设，点一下录入' : shortcutLabel(current, platform)}
      </span>
    </button>
  );
}
