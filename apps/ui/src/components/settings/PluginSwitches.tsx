import { useEffect, useState } from 'react';
import { PROTECTED_PLUGIN_IDS } from '@feng/contracts';
import { joinTitles, pluginsNeededBy, pluginsStoppedBy, type PluginDepEntry } from './plugin-deps';
import { UserPluginList } from './UserPlugins';

const FIXED_NOTE = '这个关了应用就用不了';

/** 关不了的几个固定插件；目录里有就用目录里的名字，没有（旧版基座）就用这里的。 */
const FIXED_ROWS: readonly PluginDepEntry[] = [
  { pluginId: 'core', title: '内核', requires: [] },
  { pluginId: 'butler', title: '管家', requires: [] },
  { pluginId: 'health', title: '体检', requires: [] },
  { pluginId: 'settings', title: '设置', requires: [] },
  { pluginId: 'ui-frame', title: '界面框架', requires: [] },
];

function isFixed(pluginId: string): boolean {
  return pluginId === 'core' || PROTECTED_PLUGIN_IDS.includes(pluginId);
}

/** 基座 /plugin-catalog：全部插件和各自硬依赖的插件；读不到返回 null，退回只列带界面的插件。 */
function useCatalog(): readonly PluginDepEntry[] | null {
  const [catalog, setCatalog] = useState<readonly PluginDepEntry[] | null>(null);
  useEffect(() => {
    let active = true;
    void fetch('/plugin-catalog')
      .then((response) => (response.ok ? (response.json() as Promise<unknown>) : null))
      .then((list) => {
        if (active && Array.isArray(list)) setCatalog(list as PluginDepEntry[]);
      })
      .catch(() => {
        // 读不到目录就照旧只列带界面的插件，开关照常能用，只是不提示连带。
      });
    return () => {
      active = false;
    };
  }, []);
  return catalog;
}

/** 等人点头的一次改动：关一个连带停几个，或开一个要先开几个。 */
interface Pending {
  readonly pluginId: string;
  readonly off: boolean;
  readonly others: readonly PluginDepEntry[];
}

/**
 * 设置「插件」里的开关列表。规格见记忆仓库 项目/风/调研/界面参考/设置插件开关.md「定下的做法」：
 * 没有连带的直接翻面；关一个而开着的插件里有靠它的、或开一个而它靠的关着，先在这一行下面说清连带哪些，
 * 点「一起关掉 N 个」「一起打开 N 个」才改。
 */
export function PluginSwitches({
  value,
  uiPlugins,
  onChange,
  onApply,
}: {
  readonly value: unknown;
  readonly uiPlugins: readonly { readonly pluginId: string; readonly title: string }[];
  /** 跟上表单自己的值，开关当场翻面。 */
  readonly onChange: (next: readonly string[]) => void;
  /** 落盘：这几个插件一起关或一起开。 */
  readonly onApply: ((pluginIds: readonly string[], off: boolean) => void) | undefined;
}) {
  const disabled = Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string')
    : [];
  const catalog = useCatalog();
  const [pending, setPending] = useState<Pending | null>(null);

  const deps = catalog ?? [];
  const rows: readonly PluginDepEntry[] =
    catalog === null
      ? [...FIXED_ROWS, ...uiPlugins.map((entry) => ({ ...entry, requires: [] }))]
      : [
          ...FIXED_ROWS.filter((row) => !catalog.some((entry) => entry.pluginId === row.pluginId)),
          ...catalog,
        ].sort((a, b) => Number(isFixed(b.pluginId)) - Number(isFixed(a.pluginId)));

  function apply(pluginIds: readonly string[], off: boolean): void {
    const next = off
      ? [...disabled.filter((id) => !pluginIds.includes(id)), ...pluginIds]
      : disabled.filter((id) => !pluginIds.includes(id));
    setPending(null);
    onChange(next);
    onApply?.(pluginIds, off);
  }

  function flip(pluginId: string, off: boolean): void {
    const others = off
      ? pluginsStoppedBy(deps, disabled, pluginId)
      : pluginsNeededBy(deps, disabled, pluginId);
    if (others.length === 0) apply([pluginId], off);
    else setPending({ pluginId, off, others });
  }

  return (
    <div className="settings-plugin-groups">
      <div className="settings-plugin-list" role="list">
        {rows.map((row) => {
          const fixed = isFixed(row.pluginId);
          const off = disabled.includes(row.pluginId);
          const asking = pending?.pluginId === row.pluginId ? pending : null;
          const needs = off ? pluginsNeededBy(deps, disabled, row.pluginId) : [];
          const upstream = deps.filter((entry) => row.requires.includes(entry.pluginId));
          const note = fixed
            ? FIXED_NOTE
            : needs.length > 0
              ? `要先打开${joinTitles(needs)}才起得来`
              : upstream.length > 0
                ? `靠${joinTitles(upstream)}`
                : '可以单独关';
          return (
            <div
              className="settings-plugin-item"
              key={row.pluginId}
              role="listitem"
              data-testid={'settings-plugin-' + row.pluginId}
            >
              <div className="settings-plugin-row">
                <div className="settings-field-text">
                  <label className="settings-field-label" htmlFor={'plugin-' + row.pluginId}>
                    {row.title}
                  </label>
                  <p className="settings-field-description">{note}</p>
                </div>
                <div className="settings-field-control">
                  <button
                    id={'plugin-' + row.pluginId}
                    type="button"
                    role="switch"
                    aria-checked={!off}
                    aria-disabled={fixed ? true : undefined}
                    aria-label={row.title}
                    aria-expanded={asking === null ? undefined : true}
                    className={'settings-switch' + (!off ? ' is-on' : '')}
                    disabled={fixed}
                    onClick={() => flip(row.pluginId, !off)}
                  >
                    <span className="settings-switch-thumb" />
                  </button>
                </div>
              </div>
              {asking !== null ? (
                <div className="settings-plugin-confirm" role="alert">
                  <p>
                    {asking.off
                      ? `${joinTitles(asking.others)}靠「${row.title}」，关掉它会跟着停`
                      : `「${row.title}」要先打开${joinTitles(asking.others)}才起得来`}
                  </p>
                  <div className="settings-plugin-confirm-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() =>
                        apply(
                          [row.pluginId, ...asking.others.map((entry) => entry.pluginId)],
                          asking.off,
                        )
                      }
                    >
                      {asking.off
                        ? `一起关掉 ${String(asking.others.length + 1)} 个`
                        : `一起打开 ${String(asking.others.length + 1)} 个`}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      autoFocus
                      onClick={() => setPending(null)}
                    >
                      {asking.off ? '先不关' : '先不开'}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <UserPluginList />
    </div>
  );
}
