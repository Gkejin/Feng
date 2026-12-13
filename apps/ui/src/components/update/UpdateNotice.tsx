import { openUpdateSettings, usePortableUpdate } from './use-portable-update';
import './update.css';

/** 状态栏上的一句：新版备好了、上次更新没成。点了打开「关于与更新」，在那里重启，不在状态栏一点就重启。 */
export function UpdateNotice() {
  const { state } = usePortableUpdate();
  if (state.notice === '') return null;
  return (
    <button
      type="button"
      className="statusbar-update"
      data-tone={state.phase === 'staged' ? 'ready' : 'warning'}
      data-testid="statusbar-update"
      onClick={openUpdateSettings}
    >
      {state.phase === 'staged' ? `${state.notice} · 去「关于与更新」重启` : state.notice}
    </button>
  );
}
