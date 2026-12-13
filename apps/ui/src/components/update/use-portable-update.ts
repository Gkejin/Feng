import { useCallback, useEffect, useRef, useState } from 'react';
import { messageOf } from '@host';
import {
  EMPTY_PORTABLE_UPDATE_STATE,
  type PortableReleaseChoice,
  type PortableUpdateState,
} from '@feng/contracts';
import { oneAtATime } from './one-at-a-time';

export interface PortableUpdateActions {
  readonly state: PortableUpdateState;
  readonly check: () => void;
  readonly apply: () => void;
  readonly install: (id: string) => void;
  readonly releases: () => Promise<readonly PortableReleaseChoice[]>;
}

/** 「关于与更新」和状态栏共用：主进程是唯一真源，这里只照抄它推过来的状态。 */
export function usePortableUpdate(): PortableUpdateActions {
  const [state, setState] = useState<PortableUpdateState>(EMPTY_PORTABLE_UPDATE_STATE);
  useEffect(() => {
    const app = window.fengApp;
    if (typeof app?.onPortableUpdate !== 'function') return undefined;
    const stop = app.onPortableUpdate(setState);
    void app
      .getPortableUpdate()
      .then(setState)
      .catch(() => undefined);
    return stop;
  }, []);
  const gate = useRef(oneAtATime());
  const call = useCallback((run: () => Promise<PortableUpdateState>) => {
    // 上一下还没回话时再点不发：免得「重启完成更新」「装这个」连点发两遍。
    const sent = gate.current(run);
    if (sent === null) return;
    void sent.then(setState).catch((error: unknown) => {
      setState((previous) => ({
        ...previous,
        phase: 'error',
        message: messageOf(error),
      }));
    });
  }, []);
  return {
    state,
    check: () => call(() => window.fengApp.checkPortableUpdate()),
    apply: () => call(() => window.fengApp.applyPortableUpdate()),
    install: (id) => call(() => window.fengApp.installPortableUpdate(id)),
    releases: () => window.fengApp.listPortableReleases(),
  };
}

/** 打包时间给人看：11-29 19:40；读不出来给空串。 */
export function buildTime(iso: string): string {
  const time = new Date(iso);
  if (iso === '' || Number.isNaN(time.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`;
}

export function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 打开设置页，定位到「关于与更新」里的「更新」那一行。 */
export function openUpdateSettings(): void {
  window.dispatchEvent(
    new CustomEvent('feng-open-setting', { detail: { targetId: 'about.update' } }),
  );
}
