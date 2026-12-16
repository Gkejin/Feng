import { useCallback, useEffect, useState } from 'react';
import { messageOf } from '@host';
import {
  DISABLED_PLUGINS_SETTING_KEY,
  USER_PLUGINS_APPROVED_SETTING_KEY,
  type UserPluginState,
  type UserPluginView,
} from '@feng/contracts';

/** 数据文件夹里的插件多久重新问一次：风或用户往文件夹里放了新插件，几秒内列出来。 */
const REFRESH_MS = 8_000;

const STATE_TEXT: Readonly<Record<UserPluginState, string>> = {
  pending: '新放进来的，还没装：打开就装上',
  loaded: '开着，插件更新后会自动生效',
  disabled: '装过，现在关着',
  failed: '打开了，但没起来',
  invalid: '装不了',
};

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/** 数据文件夹里的插件清单：定时问一次，设置一变也马上问。 */
export function useUserPlugins(): {
  plugins: readonly UserPluginView[];
  /** 第一次读回来之前是 false：这时显示「正在读」，不说「还没有」（走查第 49 条）。 */
  loaded: boolean;
  readError: string;
  refresh: () => void;
} {
  const [plugins, setPlugins] = useState<readonly UserPluginView[]>([]);
  const [loaded, setLoaded] = useState(false);
  // 读失败要和「真没有」分开说，不然人以为插件丢了。
  const [readError, setReadError] = useState('');
  const refresh = useCallback(() => {
    window.fengApp
      .listUserPlugins()
      .then((list) => {
        setPlugins(list);
        setLoaded(true);
        setReadError('');
      })
      .catch((error: unknown) => setReadError(`没能读到插件清单：${messageOf(error)}`));
  }, []);
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    const off = window.fengApp.onSettingsChange(() => refresh());
    return () => {
      window.clearInterval(timer);
      off();
    };
  }, [refresh]);
  return { plugins, loaded, readError, refresh };
}

/**
 * 设置「插件」里内置插件下面那一块：数据文件夹里的插件（风改自己）。第一次见到的关着，
 * 打开就装上；关掉就卸下。装不了的写清原因，开关点不动。
 */
export function UserPluginList() {
  const { plugins, loaded, readError, refresh } = useUserPlugins();
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');

  async function toggle(plugin: UserPluginView, on: boolean): Promise<void> {
    setBusy(plugin.id);
    setProblem('');
    try {
      const { values } = await window.fengApp.getSettings();
      const approved = stringList(values[USER_PLUGINS_APPROVED_SETTING_KEY]);
      const disabled = stringList(values[DISABLED_PLUGINS_SETTING_KEY]);
      const result = await window.fengApp.patchSettings({
        [USER_PLUGINS_APPROVED_SETTING_KEY]: on
          ? [...new Set([...approved, plugin.id])]
          : approved.filter((id) => id !== plugin.id),
        [DISABLED_PLUGINS_SETTING_KEY]: disabled.filter((id) => id !== plugin.id),
      });
      if (result.rejected.length > 0) {
        setProblem(`没能${on ? '打开' : '关掉'}「${plugin.title}」，再点一次`);
      }
    } catch (error: unknown) {
      setProblem(`没能${on ? '打开' : '关掉'}「${plugin.title}」：${messageOf(error)}`);
    } finally {
      setBusy('');
      refresh();
    }
  }

  return (
    <div
      className="settings-user-plugins"
      data-settings-key={USER_PLUGINS_APPROVED_SETTING_KEY}
      data-testid="settings-user-plugins"
    >
      <div className="settings-user-plugins-head">
        <div className="settings-field-text">
          <span className="settings-field-label">数据文件夹里的插件</span>
          <p className="settings-field-description">
            插件能在你电脑上跑程序，只装你自己或风按你的意思做的。
          </p>
        </div>
        <button
          type="button"
          className="link-btn"
          data-testid="settings-open-user-plugins"
          onClick={() => void window.fengApp.openExtensionFolder('plugins')}
        >
          打开插件文件夹
        </button>
      </div>
      {problem !== '' ? (
        <p className="field-error" role="alert">
          {problem}
        </p>
      ) : null}
      {readError !== '' ? (
        <p className="field-error" role="alert">
          {readError}
        </p>
      ) : !loaded ? (
        <p className="settings-field-description" role="status" aria-busy="true">
          正在读插件文件夹…
        </p>
      ) : plugins.length === 0 ? (
        <p className="settings-field-description" data-testid="settings-user-plugins-empty">
          还没有。点右上角「打开插件文件夹」，把插件放进去，这里就会列出来。
        </p>
      ) : (
        <div className="settings-plugin-list" role="list">
          {plugins.map((plugin) => {
            const on = plugin.state === 'loaded' || plugin.state === 'failed';
            const fixed = plugin.state === 'invalid';
            return (
              <div
                className="settings-plugin-row"
                key={plugin.id}
                role="listitem"
                data-testid={'settings-user-plugin-' + plugin.id}
                data-state={plugin.state}
              >
                <div className="settings-field-text">
                  <label className="settings-field-label" htmlFor={'user-plugin-' + plugin.id}>
                    {plugin.title}
                  </label>
                  <p className="settings-field-description" title={plugin.dir}>
                    {plugin.reason === undefined
                      ? STATE_TEXT[plugin.state]
                      : `${STATE_TEXT[plugin.state]}：${plugin.reason}`}
                  </p>
                </div>
                <div className="settings-field-control">
                  <button
                    id={'user-plugin-' + plugin.id}
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={plugin.title}
                    className={'settings-switch' + (on ? ' is-on' : '')}
                    disabled={fixed || busy !== ''}
                    onClick={() => void toggle(plugin, !on)}
                  >
                    <span className="settings-switch-thumb" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** 窗口里的提示：数据文件夹里有新插件等着决定装不装。关掉以后，再来新的才再提示。 */
export function useNewUserPluginNotice(): { text: string; dismiss: () => void } {
  const { plugins } = useUserPlugins();
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const pending = plugins.filter(
    (plugin) => plugin.state === 'pending' && !dismissed.includes(plugin.id),
  );
  const text =
    pending.length === 0
      ? ''
      : pending.length === 1
        ? `数据文件夹里放进了新插件「${pending[0]?.title ?? ''}」，到设置的「插件」里决定装不装`
        : `数据文件夹里放进了 ${pending.length} 个新插件，到设置的「插件」里决定装不装`;
  return {
    text,
    dismiss: () => setDismissed((current) => [...current, ...pending.map((plugin) => plugin.id)]),
  };
}
