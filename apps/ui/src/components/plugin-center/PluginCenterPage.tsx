import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { DISABLED_PLUGINS_SETTING_KEY } from '@feng/contracts';
import { FoldLabel, messageOf } from '@host';
import { Icon } from '../../host/kit/icons';
import { useCenterRunningCounts } from '../settings/member-running';
import { joinTitles, pluginsNeededBy, pluginsStoppedBy } from '../settings/plugin-deps';
import { UserPluginList } from '../settings/UserPlugins';
import {
  busyCountOf,
  categoryOf,
  COLLAPSED_CATEGORIES,
  CORE_CATEGORY,
  filterRows,
  groupRows,
  isProtectedPlugin,
  nextDisabled,
  openedNoticeText,
  openedPlace,
  stopAskText,
  stopConfirmLabel,
  switchFailureText,
  withCoreApp,
  type CatalogRow,
  type OpenedPlace,
} from './model';
import './plugin-center.css';

/** 打开以后那条提示几秒自己收。 */
const OPENED_NOTICE_MS = 4000;

/** 基座 /plugin-catalog：全部插件、分类、一句说明和硬依赖；读不到回空表并带原因。 */
function useCatalog(): { readonly rows: readonly CatalogRow[] | null; readonly error: string } {
  const [rows, setRows] = useState<readonly CatalogRow[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void fetch('/plugin-catalog')
      .then((response) => (response.ok ? (response.json() as Promise<unknown>) : null))
      .then((list) => {
        if (!active) return;
        if (Array.isArray(list)) setRows(list as CatalogRow[]);
        else setError('没读到插件清单，关掉插件中心再打开试试');
      })
      .catch((cause: unknown) => {
        if (active) setError(`没读到插件清单：${messageOf(cause)}`);
      });
    return () => {
      active = false;
    };
  }, []);
  return { rows, error };
}

function disabledOf(values: Readonly<Record<string, unknown>>): readonly string[] {
  const list = values[DISABLED_PLUGINS_SETTING_KEY];
  return Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : [];
}

/** 等人点头的一次改动：关一个连带停几个、关一个手上还有活的成员，或开一个要先开几个。 */
interface Pending {
  readonly pluginId: string;
  readonly off: boolean;
  readonly others: readonly CatalogRow[];
  /** 关的是成员插件时它手上在做几件；不是成员或没有活为 0。 */
  readonly busy: number;
}

/**
 * 插件中心整页：只管开和关。按分类列插件，每行图标、名字、一句说明、开关；
 * 开关逻辑沿用设置里的插件开关（有连带先就地问一句），写盘期间这一行忙着，写不上翻回并写原因。
 */
export function PluginCenterPage({
  values,
  onBack,
  onGoTo,
}: {
  readonly values: Readonly<Record<string, unknown>>;
  readonly onBack: () => void;
  /** 「去看看」：打开它的页，或打开设置页滚到那一节。 */
  readonly onGoTo: (place: OpenedPlace) => void;
}) {
  const { rows, error } = useCatalog();
  const running = useCenterRunningCounts();
  const saved = disabledOf(values);
  // 当场翻面：写盘回来前先按点的样子显示，写不上再翻回。
  const [optimistic, setOptimistic] = useState<readonly string[] | null>(null);
  const disabled = optimistic ?? saved;
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [failure, setFailure] = useState<{
    readonly pluginId: string;
    readonly text: string;
  } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<{
    readonly text: string;
    readonly place: OpenedPlace;
  } | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const titleId = useId();
  const heading = useRef<HTMLElement>(null);

  useEffect(() => {
    heading.current?.focus();
    return () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    };
  }, []);
  // 设置推来新值就以它为准。
  const savedKey = saved.join('\n');
  useEffect(() => setOptimistic(null), [savedKey]);

  const all = useMemo(() => withCoreApp(rows ?? []), [rows]);
  const groups = useMemo(() => groupRows(filterRows(all, query)), [all, query]);

  function showOpened(row: CatalogRow): void {
    const place = openedPlace(row.pluginId);
    const text = openedNoticeText(row.title, place);
    if (place === null || text === '') return;
    setNotice({ text, place });
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), OPENED_NOTICE_MS);
  }

  function apply(row: CatalogRow, pluginIds: readonly string[], off: boolean): void {
    setPending(null);
    setFailure(null);
    const before = disabled;
    setOptimistic(nextDisabled(before, pluginIds, off));
    setBusy((current) => new Set([...current, row.pluginId]));
    const done = (): void =>
      setBusy((current) => new Set([...current].filter((id) => id !== row.pluginId)));
    // 停用表以盘上为准再改：连带的几个一次写进去，免得中途别的改动插进来。
    void window.fengApp
      .getSettings()
      .then((view) =>
        window.fengApp.patchSettings({
          [DISABLED_PLUGINS_SETTING_KEY]: nextDisabled(disabledOf(view.values), pluginIds, off),
        }),
      )
      .then((result) => {
        done();
        const rejected = result.rejected.find((verdict) => !verdict.ok);
        if (rejected !== undefined) {
          setOptimistic(before);
          setFailure({ pluginId: row.pluginId, text: switchFailureText(off, rejected.message) });
          return;
        }
        if (!off && pluginIds.length === 1) showOpened(row);
      })
      .catch((cause: unknown) => {
        done();
        setOptimistic(before);
        setFailure({ pluginId: row.pluginId, text: switchFailureText(off, messageOf(cause)) });
      });
  }

  function flip(row: CatalogRow, off: boolean): void {
    const deps = rows ?? [];
    const others = off
      ? pluginsStoppedBy(deps, disabled, row.pluginId)
      : pluginsNeededBy(deps, disabled, row.pluginId);
    // 成员插件手上还有在做的活：关掉会停下这些活，先就地问一句（规格 3.3 关掉的例外）。
    const busy = off ? busyCountOf(row.pluginId, running) : 0;
    if (others.length === 0 && busy === 0) apply(row, [row.pluginId], off);
    else setPending({ pluginId: row.pluginId, off, others, busy });
  }

  function renderRow(row: CatalogRow) {
    const core = categoryOf(row) === CORE_CATEGORY;
    const off = disabled.includes(row.pluginId);
    const asking = pending?.pluginId === row.pluginId ? pending : null;
    const rowBusy = busy.has(row.pluginId);
    const summaryId = `plugin-center-summary-${row.pluginId}`;
    const needs = !core && off ? pluginsNeededBy(rows ?? [], disabled, row.pluginId) : [];
    // 老版本里关过的基础插件：停用表里还写着它，给一个就地打开的按钮（保护名单里的本来就照跑，不提）。
    const oldOff = core && off && !isProtectedPlugin(row.pluginId);
    return (
      <li
        key={row.pluginId}
        className="plugin-center-row"
        data-testid={`plugin-center-row-${row.pluginId}`}
        aria-busy={rowBusy || undefined}
      >
        <div className="plugin-center-line">
          <Icon name="puzzle" />
          <div className="plugin-center-text">
            <span className="plugin-center-name">{row.title}</span>
            {row.summary === undefined || row.summary === '' ? null : (
              <p className="plugin-center-summary" id={summaryId}>
                {row.summary}
              </p>
            )}
            {needs.length > 0 ? (
              <p className="plugin-center-summary">{`要先打开${joinTitles(needs)}才起得来`}</p>
            ) : null}
          </div>
          {core ? null : (
            <button
              type="button"
              role="switch"
              aria-checked={!off}
              aria-label={`${off ? '打开' : '关掉'}${row.title}`}
              aria-describedby={row.summary === undefined ? undefined : summaryId}
              aria-busy={rowBusy || undefined}
              aria-expanded={asking === null ? undefined : true}
              className={'settings-switch' + (off ? '' : ' is-on')}
              disabled={rowBusy}
              data-testid={`plugin-center-switch-${row.pluginId}`}
              onClick={() => flip(row, !off)}
            >
              <span className="settings-switch-thumb" />
            </button>
          )}
        </div>
        {oldOff ? (
          <button
            type="button"
            className="link-btn plugin-center-old-off"
            disabled={rowBusy}
            onClick={() => apply(row, [row.pluginId], false)}
          >
            旧版里关掉了，点这里打开
          </button>
        ) : null}
        {asking !== null ? (
          <div className="settings-plugin-confirm" role="alert">
            <p>
              {asking.off
                ? stopAskText(row.title, asking.busy, asking.others, joinTitles(asking.others))
                : `「${row.title}」要先打开${joinTitles(asking.others)}才起得来`}
            </p>
            <div className="settings-plugin-confirm-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  apply(
                    row,
                    [row.pluginId, ...asking.others.map((entry) => entry.pluginId)],
                    asking.off,
                  )
                }
              >
                {asking.off
                  ? stopConfirmLabel(asking.others.length)
                  : `一起打开 ${String(asking.others.length + 1)} 个`}
              </button>
              <button type="button" className="btn" autoFocus onClick={() => setPending(null)}>
                {asking.off ? '先不关' : '先不开'}
              </button>
            </div>
          </div>
        ) : null}
        {failure?.pluginId === row.pluginId ? (
          <p className="field-error" role="alert" data-testid="plugin-center-failure">
            {failure.text}
          </p>
        ) : null}
      </li>
    );
  }

  return (
    <section
      className="plugin-page plugin-center"
      aria-labelledby={titleId}
      data-testid="plugin-center-page"
    >
      <header className="plugin-page-head">
        <button className="btn" type="button" onClick={onBack} data-testid="plugin-page-back">
          ← 回到对话
        </button>
        <strong id={titleId} ref={heading} tabIndex={-1}>
          插件中心
        </strong>
      </header>
      <div className="plugin-page-body plugin-center-body">
        <div className="plugin-center-inner">
          <p className="plugin-center-lead">
            按需打开要用的功能。开了以后页顶会告诉你去哪儿找，关了就收起；关掉不会删你的资料。
          </p>
          {notice === null ? null : (
            <div className="plugin-center-notice" role="status" data-testid="plugin-center-notice">
              <span>{notice.text}</span>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setNotice(null);
                  onGoTo(notice.place);
                }}
              >
                去看看
              </button>
            </div>
          )}
          <div className="plugin-center-search">
            <input
              type="search"
              className="field-input"
              aria-label="搜索插件"
              placeholder="搜索插件"
              value={query}
              data-testid="plugin-center-search"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {error !== '' ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : rows === null ? (
            <p className="plugin-center-empty">正在读插件清单…</p>
          ) : groups.length === 0 ? (
            <p className="plugin-center-empty" data-testid="plugin-center-no-result">
              没找到相关的插件
              <button type="button" className="link-btn" onClick={() => setQuery('')}>
                清空
              </button>
            </p>
          ) : (
            groups.map((group) => (
              <details
                key={group.name}
                className="plugin-center-group"
                data-testid={`plugin-center-group-${group.name}`}
                // 搜索时全部展开，免得搜到的藏在收起的组里。
                open={query.trim() !== '' || !COLLAPSED_CATEGORIES.includes(group.name)}
              >
                <summary
                  className="plugin-center-group-name"
                  // 原来挂在组名后的灰色小字改成悬停提示（走查第 24、81 条）。
                  title={group.name === CORE_CATEGORY ? '关不了，随风一起运行' : undefined}
                >
                  <FoldLabel label={group.name} count={group.rows.length} />
                </summary>
                <ul className="plugin-center-list" aria-label={group.name}>
                  {group.rows.map(renderRow)}
                </ul>
              </details>
            ))
          )}
          <UserPluginList />
        </div>
      </div>
    </section>
  );
}
