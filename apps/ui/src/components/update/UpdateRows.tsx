import { useEffect, useRef, useState } from 'react';
import { isNewerBuild, type PortableReleaseChoice } from '@feng/contracts';
import { selfReleaseText, useSelfRelease, useSelfReleaseActions } from './SelfReleaseRow';
import { buildTime, megabytes, usePortableUpdate } from './use-portable-update';
import { messageOf } from '@host';
import './update.css';

/** 路径只留头尾，中段用省略号；完整路径在悬停提示里。 */
function shortPath(path: string): string {
  return path.length <= 40 ? path : `${path.slice(0, 22)}…${path.slice(-15)}`;
}

interface UpdateRowsProps {
  /** 主进程还没推状态时显示的版本号。 */
  readonly fallbackVersion: string;
  /** 设置里的「怎么更新」，只用来写没查过时的那句提示。 */
  readonly mode: 'auto' | 'manual';
  /** 「更新来源」在通用设置里改：点「改」跳过去。 */
  readonly onEditSource: () => void;
}

/** 设置页「关于与更新」里和更新有关的几行：版本、更新、更新来源、别的版本。 */
export function UpdateRows({ fallbackVersion, mode, onEditSource }: UpdateRowsProps) {
  const { state, check, apply, install, releases } = usePortableUpdate();
  const [choices, setChoices] = useState<readonly PortableReleaseChoice[] | null>(null);
  const [listing, setListing] = useState('');
  const release = useSelfRelease();
  const actions = useSelfReleaseActions(release);
  // 新版刚出好就查一次更新，更新程序在后台备好，用户只用点「重启完成更新」；同一版只查一次。
  const checkedRelease = useRef<number | null>(null);
  const doneAt = release?.status === 'done' ? release.finishedAt : null;
  useEffect(() => {
    if (doneAt === null || checkedRelease.current === doneAt || !state.canUpdate) return;
    checkedRelease.current = doneAt;
    check();
  }, [doneAt, state.canUpdate, check]);
  const busy =
    state.phase === 'checking' || state.phase === 'downloading' || state.phase === 'applying';
  const newer =
    state.canUpdate &&
    state.latestVersion !== '' &&
    isNewerBuild(
      { version: state.latestVersion, builtAt: state.latestBuiltAt },
      { version: state.currentVersion, builtAt: state.currentBuiltAt },
    );
  const built = buildTime(state.currentBuiltAt);
  const idleText =
    mode === 'manual' ? '不自动查新版，要查就点「检查更新」' : '还没查过，打开风半分钟后会自己查';
  // 来源为空串只在填得不对时出现（不填默认是 GitHub）：这行说清查不了、去哪改，不说成「还没查过」。
  const noSourceText =
    state.source === '' ? '更新来源填得不对，查不了新版：在「更新来源」那行点「改」改好' : '';
  const text =
    state.message !== ''
      ? state.message
      : noSourceText !== '' || !state.canUpdate
        ? noSourceText
        : idleText;
  const progress =
    state.phase === 'downloading' && state.totalBytes > 0
      ? `${megabytes(state.receivedBytes)} / ${megabytes(state.totalBytes)}`
      : '';
  // 「更新」这一行先说哪件：更新程序在下载、换版、已备好时说它的；
  // 风在做新版，或做好了正在查时，说做新版这一段。没做成不占这行，写在行下面，检查更新照常能用。
  const updaterFirst =
    state.phase === 'downloading' || state.phase === 'applying' || state.phase === 'staged';
  const selfStage =
    release === null || updaterFirst
      ? null
      : release.status === 'running'
        ? 'running'
        : release.status === 'done' &&
            release.version !== state.currentVersion &&
            (!state.canUpdate || state.phase === 'checking')
          ? 'done'
          : null;
  const failed = release !== null && release.status === 'failed' ? release : null;
  const lineText =
    release !== null && selfStage !== null
      ? selfReleaseText(release, Date.now(), state.canUpdate)
      : text;
  const lineTone = selfStage === null && state.phase === 'error' ? 'error' : undefined;

  const loadChoices = (): void => {
    setListing('正在列…');
    void releases()
      .then((list) => {
        setChoices(list);
        setListing(list.length === 0 ? '更新来源里没有别的版本' : '');
      })
      .catch((error: unknown) => {
        setListing(`没能列出别的版本：${messageOf(error)}。点「再列一次」试试`);
      });
  };

  return (
    <>
      <div className="settings-about-row">
        <dt>版本</dt>
        <dd>
          <span className="settings-about-version" data-testid="settings-about-version">
            {state.currentVersion || fallbackVersion}
          </span>
          {built === '' ? null : <span className="settings-update-muted">{built} 出的</span>}
        </dd>
      </div>
      <div
        className="settings-about-row"
        data-settings-key="about.update"
        data-self-release={selfStage ?? (failed === null ? undefined : 'failed')}
      >
        <dt>更新</dt>
        <dd className="settings-update">
          <span className="settings-update-line">
            <span
              className="settings-update-text"
              data-tone={lineTone}
              role="status"
              data-testid="settings-update-text"
            >
              {lineText}
              {selfStage !== null || progress === '' ? null : (
                <span className="settings-update-muted"> {progress}</span>
              )}
            </span>
            {/* 风在做新版、做好了正在查时不给更新的按钮：这时候只有一件事在进行。 */}
            {!state.canUpdate || selfStage !== null ? null : state.phase === 'staged' ? (
              <button
                type="button"
                className="btn btn-primary"
                data-testid="settings-update-apply"
                onClick={apply}
              >
                重启完成更新
              </button>
            ) : newer && !busy ? (
              <button
                type="button"
                className="link-btn"
                data-testid="settings-update-install"
                onClick={() => install('latest')}
              >
                更新到 {state.latestVersion}
              </button>
            ) : (
              <button
                type="button"
                className="link-btn"
                data-testid="settings-update-check"
                disabled={busy}
                onClick={check}
              >
                检查更新
              </button>
            )}
          </span>
          {failed === null ? null : (
            <span className="settings-update-line">
              <span
                className="settings-update-text"
                data-tone="error"
                role="status"
                data-testid="settings-self-release-failed"
              >
                {selfReleaseText(failed, Date.now(), state.canUpdate)}
              </span>
              {/* 没有日志就不摆「看日志」：那句话也只叫人点「再做一次」。 */}
              {failed.logFile === '' ? null : (
                <button
                  type="button"
                  className="link-btn"
                  data-testid="settings-self-release-log"
                  onClick={actions.openLog}
                >
                  看日志
                </button>
              )}
              <button
                type="button"
                className="link-btn"
                data-testid="settings-self-release-retry"
                disabled={actions.retrying}
                onClick={actions.retry}
              >
                再做一次
              </button>
            </span>
          )}
          {actions.problem === '' ? null : (
            <span className="settings-update-text" data-tone="error" role="alert">
              {actions.problem}
            </span>
          )}
          {(newer || state.phase === 'staged') && state.notes !== '' ? (
            <span className="settings-update-notes">{state.notes}</span>
          ) : null}
        </dd>
      </div>
      <div className="settings-about-row">
        <dt>更新来源</dt>
        <dd>
          <span className="settings-about-path" title={state.source}>
            {state.source === '' ? '没填对：要填 https 网址或本机文件夹' : shortPath(state.source)}
          </span>
          <button type="button" className="link-btn" aria-label="改更新来源" onClick={onEditSource}>
            改
          </button>
        </dd>
      </div>
      {state.canUpdate ? (
        <div className="settings-about-row">
          <dt>别的版本</dt>
          <dd className="settings-update">
            {choices === null || listing !== '' ? (
              <span className="settings-update-line">
                {listing === '' ? null : <span className="settings-update-muted">{listing}</span>}
                <button
                  type="button"
                  className="link-btn"
                  data-testid="settings-update-releases"
                  disabled={listing === '正在列…'}
                  onClick={loadChoices}
                >
                  {choices === null && !listing.startsWith('没能') ? '列出来' : '再列一次'}
                </button>
              </span>
            ) : null}
            {choices === null || choices.length === 0 ? null : (
              <ul className="settings-releases">
                {choices.map((choice) => (
                  <li key={choice.id}>
                    <span className="settings-about-version">{choice.version}</span>
                    <span className="settings-update-muted">
                      {buildTime(choice.builtAt === '' ? choice.date : choice.builtAt)}
                    </span>
                    {choice.current ? (
                      <span className="settings-update-muted">正在用</span>
                    ) : (
                      <button
                        type="button"
                        className="link-btn"
                        disabled={busy}
                        aria-label={`装这个（${choice.version}）`}
                        onClick={() => install(choice.id)}
                      >
                        装这个
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
      ) : null}
    </>
  );
}
