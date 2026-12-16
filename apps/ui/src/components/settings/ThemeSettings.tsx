import {
  definitionOf,
  THEME_MODES,
  THEME_PACKAGE_DEFINITIONS,
  type SettingProblem,
  type ThemeMode,
  type ThemePackage,
} from '@feng/contracts';
import { Icon } from '../../host/kit/icons';
import { UserThemeField } from './UserThemes';

const MODE_LABELS: Readonly<Record<ThemeMode, string>> = {
  light: '浅色',
  dark: '深色',
  system: '跟随系统',
};

export interface ThemeSettingsProps {
  readonly values: Readonly<Record<string, unknown>>;
  readonly modified: ReadonlySet<string>;
  readonly onChange: (values: Readonly<Record<string, unknown>>) => void;
  readonly onRestoreKey: (key: string) => void;
  readonly onRestoreGroup: () => void;
  readonly fieldErrors: ReadonlyMap<string, string>;
  readonly startupProblems: ReadonlyMap<string, SettingProblem>;
  readonly focusedProblemKey: string;
  /** 打开「边看边改」面板；不给就不出这个按钮。 */
  readonly onOpenDesignPanel?: () => void;
}

function packageValue(value: unknown): ThemePackage {
  return THEME_PACKAGE_DEFINITIONS.some((item) => item.id === value)
    ? (value as ThemePackage)
    : 'eye-care';
}

function modeValue(value: unknown): ThemeMode {
  return THEME_MODES.includes(value as ThemeMode) ? (value as ThemeMode) : 'system';
}

/** 启动时读坏的那项现在用的值，按界面上的叫法说（主题包名、浅色深色），不露内部取值。 */
function valueLabel(key: string, value: unknown): string {
  if (key === 'theme' && THEME_MODES.includes(value as ThemeMode)) {
    return MODE_LABELS[value as ThemeMode];
  }
  if (key === 'theme.package') {
    const found = THEME_PACKAGE_DEFINITIONS.find((item) => item.id === value);
    if (found !== undefined) return found.label;
  }
  return '默认值';
}

/** 外观组保留三段式字段外壳；主题包用卡片展示每套介绍，明暗仍存旧 theme 值。 */
export function ThemeSettings({
  values,
  modified,
  onChange,
  onRestoreKey,
  onRestoreGroup,
  fieldErrors,
  startupProblems,
  focusedProblemKey,
  onOpenDesignPanel,
}: ThemeSettingsProps) {
  const selectedPackage = packageValue(values['theme.package']);
  const selectedMode = modeValue(values['theme']);
  const changedCount = [...modified].filter((key) => definitionOf(key)?.group === '外观').length;

  const problemFor = (key: string) => {
    const error = fieldErrors.get(key);
    const startup = focusedProblemKey === key ? startupProblems.get(key) : undefined;
    if (error === undefined && startup === undefined) return null;
    return (
      <>
        {error === undefined ? null : (
          <p
            className="settings-field-error"
            role="alert"
            data-testid={'settings-field-error-' + key}
          >
            {error}
          </p>
        )}
        {startup === undefined ? null : (
          <p className="settings-field-startup" data-testid={'settings-field-startup-' + key}>
            刚才读出来的值不对，现在用的是「{valueLabel(key, startup.value)}」
          </p>
        )}
      </>
    );
  };

  return (
    <section className="settings-group settings-theme-group" data-group="外观">
      <h2 className="settings-group-title">
        <span>外观</span>
        {changedCount > 0 ? (
          <>
            <span className="settings-group-modified" data-testid="settings-group-modified-外观">
              本组已改 {changedCount} 项
            </span>
            <button
              type="button"
              className="link-btn settings-restore-group"
              data-testid="settings-restore-group-外观"
              onClick={onRestoreGroup}
            >
              恢复本组默认
            </button>
          </>
        ) : null}
      </h2>
      <div className="settings-group-fields">
        <div className="settings-field settings-field-stacked" data-settings-key="theme.package">
          <div className="settings-field-text">
            <span className="settings-field-label">
              主题包
              {modified.has('theme.package') ? (
                <span
                  className="settings-modified-tag"
                  data-testid="settings-modified-theme.package"
                >
                  已改
                </span>
              ) : null}
            </span>
            <p className="settings-field-description">
              每套都有自己的浅色与深色版本，布局保持一致。
            </p>
            {problemFor('theme.package')}
          </div>
          <div className="settings-field-control settings-theme-control">
            {modified.has('theme.package') ? (
              <button
                type="button"
                className="link-btn settings-restore-link"
                data-testid="settings-restore-theme.package"
                aria-label="恢复默认主题包"
                onClick={() => onRestoreKey('theme.package')}
              >
                恢复
              </button>
            ) : null}
            <div className="settings-theme-cards" role="radiogroup" aria-label="主题包">
              {THEME_PACKAGE_DEFINITIONS.map((item) => (
                <label
                  key={item.id}
                  className="settings-theme-card"
                  data-preview={item.id}
                  data-testid={'settings-theme-package-' + item.id}
                >
                  <input
                    className="settings-theme-input"
                    type="radio"
                    name="theme-package"
                    value={item.id}
                    checked={selectedPackage === item.id}
                    onChange={() => onChange({ 'theme.package': item.id })}
                  />
                  {/* 选中只靠边框加勾，不写「已选」（走查 39） */}
                  <span className="settings-theme-check" aria-hidden="true">
                    <Icon name="check" small />
                  </span>
                  <span className="settings-theme-previews" aria-hidden="true">
                    {(['light', 'dark'] as const).map((tone) => (
                      <span key={tone} className="settings-theme-mini" data-tone={tone}>
                        <span className="settings-theme-mini-side" />
                        <span className="settings-theme-mini-main">
                          <span className="settings-theme-mini-bubble" />
                          <span className="settings-theme-mini-bubble is-user" />
                          <span className="settings-theme-mini-input">
                            <span className="settings-theme-mini-send" />
                          </span>
                        </span>
                      </span>
                    ))}
                  </span>
                  <span className="settings-theme-card-text">
                    <span className="settings-theme-name">{item.label}</span>
                    <span
                      className="settings-theme-description"
                      id={'settings-theme-description-' + item.id}
                    >
                      {item.description}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>
        <div className="settings-field settings-theme-mode" data-settings-key="theme">
          <div className="settings-field-text">
            <span className="settings-field-label" id="settings-theme-mode-label">
              明暗模式
              {modified.has('theme') ? (
                <span className="settings-modified-tag" data-testid="settings-modified-theme">
                  已改
                </span>
              ) : null}
            </span>
            <p className="settings-field-description" id="settings-theme-mode-description">
              跟随系统会使用当前主题包自己的浅色或深色版本。
            </p>
            {problemFor('theme')}
          </div>
          <div className="settings-field-control">
            {modified.has('theme') ? (
              <button
                type="button"
                className="link-btn settings-restore-link"
                data-testid="settings-restore-theme"
                aria-label="恢复默认明暗模式"
                onClick={() => onRestoreKey('theme')}
              >
                恢复
              </button>
            ) : null}
            <div
              className="settings-segmented"
              role="radiogroup"
              aria-labelledby="settings-theme-mode-label"
              aria-describedby="settings-theme-mode-description"
              data-testid="settings-segmented-theme"
            >
              {THEME_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={selectedMode === mode}
                  className={'settings-segment' + (selectedMode === mode ? ' is-selected' : '')}
                  data-testid={'settings-segment-theme-' + mode}
                  onClick={() => onChange({ theme: mode })}
                >
                  {MODE_LABELS[mode]}
                </button>
              ))}
            </div>
          </div>
        </div>
        <UserThemeField values={values} onChange={onChange} />
        {/* 颜色、字号、间距和圆角在「边看边改」面板里改：设置页盖着整个窗口，看不到别的页面。 */}
        <div className="settings-field" data-settings-key="theme.overrides">
          <div className="settings-field-text">
            {/* 这一项和打开的面板同叫「边看边改」，按钮只写「打开」，不在相邻两处用两个名字。 */}
            <span className="settings-field-label">
              边看边改
              {modified.has('theme.overrides') ? (
                <span className="settings-modified-tag">已改</span>
              ) : null}
            </span>
            <p className="settings-field-description">
              颜色、字号、间距和圆角，边改边去各页看效果。
            </p>
            {problemFor('theme.overrides')}
          </div>
          <div className="settings-field-control">
            {modified.has('theme.overrides') ? (
              <button
                type="button"
                className="link-btn settings-restore-link"
                onClick={() => onRestoreKey('theme.overrides')}
              >
                清除自定义调整
              </button>
            ) : null}
            {onOpenDesignPanel === undefined ? null : (
              <button
                type="button"
                className="btn"
                data-testid="settings-open-design-panel"
                data-deeplink-focus=""
                aria-label="打开边看边改面板"
                onClick={onOpenDesignPanel}
              >
                打开
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
