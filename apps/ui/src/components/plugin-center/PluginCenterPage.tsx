import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { DISABLED_PLUGINS_SETTING_KEY } from '@feng/contracts';
import { FoldLabel, messageOf } from '@host';
import { Icon } from '../../host/kit/icons';
import { MemberAvatar } from '../../host/kit/MemberAvatar';
import { memberIcon } from '../../host/kit/member-icons';
import { useMissingMembers } from '../../host/kit/member-installed';
import { PageHead } from '../../host/kit/PageFrame';
import { missingText, REGISTRY_MEMBERS } from '../settings/member-registry';
import { Slot } from '../../host/react';
import { FengMagpie } from '../settings/FengMagpie';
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
  memberOfPlugin,
  nextDisabled,
  openedNoticeText,
  openedPlace,
  PLUGIN_DETAIL_SETTINGS,
  pluginIconOf,
  SIDE_PLUGINS,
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

/** 插件的图标：成员插件用这个成员的官方图标，其余用插件自己的图标，没有的用统一的占位符号。 */
function PluginGlyph({ pluginId }: { readonly pluginId: string }) {
  const member = memberOfPlugin(pluginId);
  if (memberIcon(member) !== '') {
    return <MemberAvatar memberId={member} label={pluginId} className="plugin-center-glyph" />;
  }
  return (
    <span className="plugin-center-glyph" aria-hidden="true">
      <Icon name={pluginIconOf(pluginId)} />
    </span>
  );
}

/**
 * 插件中心整页（走查 82）：按分类列插件，每行只有图标、名字和开关；点名字进详情，
 * 详情里是介绍、它自己的设置和开关。开关逻辑沿用设置里的插件开关（有连带先就地问一句），
 * 写盘期间这一行忙着，写不上翻回并写原因。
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
  const missing = useMissingMembers();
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
  // 正在看哪个插件的详情；null 是列表。
  const [detailId, setDetailId] = useState<string | null>(null);
  // 从详情回列表时焦点回到点进去的那个名字上。
  const returnTo = useRef<string | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    heading.current?.focus();
    return () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    };
  }, []);
  // 设置推来新值就以它为准。
  const savedKey = saved.join('\n');
  useEffect(() => setOptimistic(null), [savedKey]);

  useEffect(() => {
    if (detailId !== null) {
      detailHeading.current?.focus();
      return;
    }
    const back = returnTo.current;
    if (back === null) return;
    returnTo.current = null;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-testid="plugin-center-open-${back}"]`)
      ?.focus();
  }, [detailId]);

  const all = useMemo(() => withCoreApp(rows ?? []), [rows]);
  const groups = useMemo(() => groupRows(filterRows(all, query)), [all, query]);
  const detail = detailId === null ? undefined : all.find((row) => row.pluginId === detailId);

  function openDetail(pluginId: string): void {
    returnTo.current = pluginId;
    setPending(null);
    setDetailId(pluginId);
  }

  function closeDetail(): void {
    setPending(null);
    setDetailId(null);
  }

  function goTo(place: OpenedPlace): void {
    // 设置在详情里的插件：就在插件中心里翻到它的详情，不出页。
    if (place.kind === 'detail') {
      openDetail(place.pluginId);
      return;
    }
    onGoTo(place);
  }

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
        // 在详情里打开的不用再说去哪儿找：设置就在眼前。
        if (!off && pluginIds.length === 1 && detailId === null) showOpened(row);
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
    const busyCount = off ? busyCountOf(row.pluginId, running) : 0;
    if (others.length === 0 && busyCount === 0) apply(row, [row.pluginId], off);
    else setPending({ pluginId: row.pluginId, off, others, busy: busyCount });
  }

  /** 开关：列表行和详情页头用同一个；随风一起的没有开关。 */
  function renderSwitch(row: CatalogRow) {
    if (categoryOf(row) === CORE_CATEGORY) return null;
    const off = disabled.includes(row.pluginId);
    const rowBusy = busy.has(row.pluginId);
    return (
      <button
        type="button"
        role="switch"
        aria-checked={!off}
        aria-label={`${off ? '打开' : '关掉'}${row.title}`}
        aria-busy={rowBusy || undefined}
        aria-expanded={pending?.pluginId === row.pluginId ? true : undefined}
        className={'settings-switch' + (off ? '' : ' is-on')}
        disabled={rowBusy}
        data-testid={`plugin-center-switch-${row.pluginId}`}
        onClick={() => flip(row, !off)}
      >
        <span className="settings-switch-thumb" />
      </button>
    );
  }

  /** 开关下面就地问的那句和写不上的原因：列表行和详情里一样。 */
  function renderAsk(row: CatalogRow) {
    const asking = pending?.pluginId === row.pluginId ? pending : null;
    return (
      <>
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
      </>
    );
  }

  function renderRow(row: CatalogRow) {
    return (
      <li
        key={row.pluginId}
        className="plugin-center-row"
        data-testid={`plugin-center-row-${row.pluginId}`}
        aria-busy={busy.has(row.pluginId) || undefined}
      >
        <div className="plugin-center-line">
          <PluginGlyph pluginId={row.pluginId} />
          <div className="plugin-center-text">
            <button
              type="button"
              className="plugin-center-name"
              data-testid={`plugin-center-open-${row.pluginId}`}
              onClick={() => openDetail(row.pluginId)}
            >
              {row.title}
            </button>
          </div>
          {renderSwitch(row)}
        </div>
        {renderAsk(row)}
      </li>
    );
  }

  /** 详情里「它的设置」那块：设置在详情里的画出来；有自己页的、成员给去处；别的没有设置。 */
  function renderSettings(row: CatalogRow, off: boolean) {
    if (off) return null;
    if (row.pluginId === 'magpie-agent') {
      return (
        <div className="settings-group-fields">
          <FengMagpie highlighted={false} />
        </div>
      );
    }
    if (PLUGIN_DETAIL_SETTINGS.includes(row.pluginId)) {
      return <Slot name="settings.section" only={[row.pluginId]} />;
    }
    if (SIDE_PLUGINS.includes(row.pluginId)) {
      return (
        <button
          type="button"
          className="btn"
          data-testid="plugin-center-detail-go"
          onClick={() => onGoTo({ kind: 'side', pluginId: row.pluginId })}
        >
          打开{row.title}
        </button>
      );
    }
    if (row.pluginId.startsWith('member-')) {
      return (
        <button
          type="button"
          className="btn"
          data-testid="plugin-center-detail-go"
          onClick={() => onGoTo({ kind: 'member' })}
        >
          到设置的「成员」里看
        </button>
      );
    }
    return null;
  }

  function renderDetail(row: CatalogRow) {
    const core = categoryOf(row) === CORE_CATEGORY;
    const off = disabled.includes(row.pluginId);
    const needs = !core && off ? pluginsNeededBy(rows ?? [], disabled, row.pluginId) : [];
    // 老版本里关过的基础插件：停用表里还写着它，给一个就地打开的按钮（保护名单里的本来就照跑，不提）。
    const oldOff = core && off && !isProtectedPlugin(row.pluginId);
    const settings = renderSettings(row, off);
    // 成员插件：这台电脑上没装这个成员时直说，和设置「成员」里同一句（走查 27）。
    const registered = REGISTRY_MEMBERS.find(
      (member) => member.id === memberOfPlugin(row.pluginId),
    );
    const notInstalled = registered !== undefined && missing.has(registered.id);
    return (
      <div className="plugin-center-detail" data-testid={`plugin-center-detail-${row.pluginId}`}>
        <button
          type="button"
          className="link-btn plugin-center-detail-back"
          data-testid="plugin-center-detail-back"
          onClick={closeDetail}
        >
          ← 全部插件
        </button>
        <div
          className="plugin-center-detail-head"
          data-testid={`plugin-center-row-${row.pluginId}`}
        >
          <PluginGlyph pluginId={row.pluginId} />
          <h2 className="plugin-center-detail-name" ref={detailHeading} tabIndex={-1}>
            {row.title}
          </h2>
          {renderSwitch(row)}
        </div>
        {renderAsk(row)}
        {row.summary === undefined || row.summary === '' ? null : (
          <p className="plugin-center-detail-summary">{row.summary}</p>
        )}
        {core ? <p className="plugin-center-detail-summary">随风一起运行，关不了</p> : null}
        {notInstalled ? (
          <p className="plugin-center-detail-summary" data-testid="plugin-center-detail-missing">
            {missingText(registered)}
          </p>
        ) : null}
        {needs.length > 0 ? (
          <p className="plugin-center-detail-summary">{`要先打开${joinTitles(needs)}才起得来`}</p>
        ) : null}
        {oldOff ? (
          <button
            type="button"
            className="link-btn"
            disabled={busy.has(row.pluginId)}
            onClick={() => apply(row, [row.pluginId], false)}
          >
            旧版里关掉了，点这里打开
          </button>
        ) : null}
        {settings === null ? null : (
          <section className="plugin-center-detail-settings" aria-label="设置">
            <h3 className="plugin-center-detail-title">设置</h3>
            {settings}
          </section>
        )}
      </div>
    );
  }

  return (
    <section
      className="plugin-page plugin-center"
      aria-labelledby={titleId}
      data-testid="plugin-center-page"
    >
      <PageHead
        title="插件中心"
        titleId={titleId}
        titleRef={heading}
        titleTestId="plugin-page-title"
        onClose={onBack}
        closeTestId="plugin-page-back"
      />
      <div className="page-frame-body plugin-center-body">
        <div className="page-content plugin-center-inner" ref={listRef}>
          {notice === null ? null : (
            <div className="plugin-center-notice" role="status" data-testid="plugin-center-notice">
              <span>{notice.text}</span>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setNotice(null);
                  goTo(notice.place);
                }}
              >
                去看看
              </button>
            </div>
          )}
          {detail !== undefined ? (
            renderDetail(detail)
          ) : (
            <>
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
            </>
          )}
        </div>
      </div>
    </section>
  );
}
