import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { modifiedSettingKeys } from '../components/settings/settings-changes';
import { useStore } from './kit/store';
import {
  pluginSettingRequest,
  pluginSettingsForm,
  settingGroupsOf,
  takePluginSettingRequest,
  type SettingsDeclarationLike,
} from './plugin-settings';
import { useHost } from './react';

/** 外壳的设置接口：插件那份类型检查看不到 preload 的全局声明，照 index.ts 的做法收窄着取。 */
interface SettingsApi {
  getSettings(): Promise<{ readonly values: Readonly<Record<string, unknown>> }>;
  onSettingsChange(
    callback: (view: { readonly values: Readonly<Record<string, unknown>> }) => void,
  ): () => void;
  patchSettings(values: Record<string, unknown>): Promise<unknown>;
  restoreSetting(key: string): Promise<unknown>;
  restoreSettingsGroup(group: string): Promise<unknown>;
}

function settingsApi(): SettingsApi {
  return (window as unknown as { fengApp: SettingsApi }).fengApp;
}

/** 读声明：和设置页同一个接口；读不到当没有。 */
function useDeclarations(): readonly SettingsDeclarationLike[] | null {
  const [declarations, setDeclarations] = useState<readonly SettingsDeclarationLike[] | null>(null);
  useEffect(() => {
    let active = true;
    void fetch('/settings/declarations')
      .then(
        (response) => response.json() as Promise<{ groups?: readonly SettingsDeclarationLike[] }>,
      )
      .then((view) => {
        if (active) setDeclarations(Array.isArray(view.groups) ? view.groups : []);
      })
      .catch(() => {
        if (active) setDeclarations([]);
      });
    return () => {
      active = false;
    };
  }, []);
  return declarations;
}

/** 读设置值，设置一变跟着变。 */
function useSettingValues(): Readonly<Record<string, unknown>> | null {
  const [values, setValues] = useState<Readonly<Record<string, unknown>> | null>(null);
  useEffect(() => {
    let active = true;
    const read = (): void => {
      void settingsApi()
        .getSettings()
        .then((view) => {
          if (active) setValues(view.values);
        })
        .catch(() => undefined);
    };
    read();
    const off = settingsApi().onSettingsChange((view) => {
      if (active) setValues(view.values);
    });
    return () => {
      active = false;
      off();
    };
  }, []);
  return values;
}

/** 滚到那一项、焦点落到它的输入框上；收在「高级」里的先展开。 */
function focusSetting(root: HTMLElement, key: string): boolean {
  const target = root.querySelector<HTMLElement>(`[data-settings-key="${CSS.escape(key)}"]`);
  if (target === null) return false;
  const fold = target.closest('details');
  if (fold !== null) fold.open = true;
  target.scrollIntoView({ block: 'center' });
  const field = target.querySelector<HTMLElement>('input, select, textarea, button');
  (field ?? target).focus({ preventScroll: true });
  return true;
}

/**
 * 插件页里的「设置」分区：只渲染这个插件自己那几组（按插件编号取，取不到别人的），
 * 表单和设置页同一套。设置页搜索点了「在…› 设置」过来时，滚到那一项、焦点落上去。
 */
export function PluginSettings() {
  const { pluginId } = useHost();
  const declarations = useDeclarations();
  const values = useSettingValues();
  const root = useRef<HTMLDivElement>(null);
  const [epoch, setEpoch] = useState(0);
  const own = useMemo(
    () => (declarations === null ? [] : settingGroupsOf(pluginId, declarations)),
    [declarations, pluginId],
  );
  const modified = useMemo(() => modifiedSettingKeys(values ?? {}), [values]);
  const pending = useStore(pluginSettingRequest, (state) =>
    state.pluginId === pluginId ? state.key : '',
  );
  const ready = values !== null && own.length > 0;
  useEffect(() => {
    if (!ready || pending === '' || root.current === null) return undefined;
    const frame = window.requestAnimationFrame(() => {
      if (root.current !== null && focusSetting(root.current, pending)) {
        takePluginSettingRequest(pluginId);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [ready, pending, pluginId]);
  const restored = useCallback(() => setEpoch((current) => current + 1), []);

  if (declarations === null || values === null) {
    return <p className="settings-loading">设置项加载中…</p>;
  }
  const SettingsForm = pluginSettingsForm();
  if (own.length === 0 || SettingsForm === null) {
    return <p className="settings-loading">这里没有可改的设置</p>;
  }
  return (
    <div ref={root} className="plugin-settings" data-testid={`plugin-settings-${pluginId}`}>
      <SettingsForm
        key={`plugin-settings-${epoch}`}
        declarations={own}
        values={values}
        modified={modified}
        resetToken={epoch}
        onChange={(next) => {
          void settingsApi().patchSettings({ ...next });
        }}
        onRestoreKey={(key) => {
          void settingsApi().restoreSetting(key).then(restored);
        }}
        onRestoreGroup={(group) => {
          void settingsApi().restoreSettingsGroup(group).then(restored);
        }}
      />
    </div>
  );
}

/** 设置页搜索要打开本插件的设置分区：插件页据此切到「设置」，接走由 PluginSettings 定位后做。 */
export function usePluginSettingPending(): boolean {
  const { pluginId } = useHost();
  return useStore(pluginSettingRequest, (state) => state.pluginId === pluginId && state.key !== '');
}
