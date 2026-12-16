/**
 * 输入框旁要用的两项设置（默认权限档、目标模式默认最多几轮）：照别的插件的读法用宿主的 getSettings，
 * 打开输入框时读一次，打开档位、模式浮层时再读一次，设置页刚改过也跟得上。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getSettings, messageOf } from '@host';
import type { SettingsRead } from './composer-scope';

export function useScopeSettings(): {
  readonly settings: SettingsRead;
  readonly reload: () => void;
} {
  const [settings, setSettings] = useState<SettingsRead>({ phase: 'loading' });
  const alive = useRef(true);
  const reload = useCallback((): void => {
    getSettings()
      .then((view) => {
        if (alive.current) setSettings({ phase: 'ready', values: view.values });
      })
      .catch((error: unknown) => {
        // 读过一次就留着上次的：再读失败不把已知的档名抹掉。
        if (alive.current) {
          setSettings((current) =>
            current.phase === 'ready' ? current : { phase: 'error', message: messageOf(error) },
          );
        }
      });
  }, []);
  useEffect(() => {
    alive.current = true;
    reload();
    return () => {
      alive.current = false;
    };
  }, [reload]);
  return { settings, reload };
}
