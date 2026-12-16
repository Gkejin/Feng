import { useCallback, useEffect, useState } from 'react';
import { THEME_CUSTOM_SETTING_KEY, type UserThemeView } from '@feng/contracts';
import { messageOf } from '@host';

/** 选着自己的主题时多久重读一次：风或用户改了主题文件，几秒内换上，不用重启。 */
const REFRESH_MS = 4_000;

/** 主题文件夹里的主题：打开时问一次，之后定时再问。 */
export function useUserThemes(active = true): {
  themes: readonly UserThemeView[];
  /** 第一次读回来之前是 false：这时说「正在读」，不说「还没有」（走查第 49 条）。 */
  loaded: boolean;
  readError: string;
  refresh: () => void;
} {
  const [themes, setThemes] = useState<readonly UserThemeView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [readError, setReadError] = useState('');
  const refresh = useCallback(() => {
    window.fengApp
      .listUserThemes()
      .then((list) => {
        setThemes(list);
        setLoaded(true);
        setReadError('');
      })
      .catch((error: unknown) => setReadError(`没能读到主题文件夹：${messageOf(error)}`));
  }, []);
  useEffect(() => {
    if (!active) return;
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [active, refresh]);
  return { themes, loaded, readError, refresh };
}

/**
 * 自己的主题那份样式表。窗口的内容安全策略只认本应用的样式文件（style-src 'self'），
 * 往页面里塞 <style> 会被直接拦掉；用程序造的样式表不受这一条管，排在全部样式表后面，同样的选择器它说了算。
 */
let userSheet: CSSStyleSheet | null = null;
let userSheetText = '';

function applyUserSheet(css: string): void {
  userSheet ??= new CSSStyleSheet();
  if (userSheetText !== css) {
    userSheet.replaceSync(css);
    userSheetText = css;
  }
  if (!document.adoptedStyleSheets.includes(userSheet)) {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, userSheet];
  }
}

function clearUserTheme(): void {
  if (userSheet !== null) {
    const sheet = userSheet;
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet);
  }
  delete document.documentElement.dataset['themeCustom'];
}

/**
 * 外观里选了自己的主题：把那份 .css 套到页面上，根元素带上 data-theme-custom，盖在内置主题上面。
 * 文件没了、写错了就撤掉，回到内置主题。
 */
export function useUserTheme(selected: unknown): void {
  const name = typeof selected === 'string' ? selected : '';
  const { themes } = useUserThemes(name !== '');
  useEffect(() => {
    if (name === '') {
      clearUserTheme();
      return;
    }
    const theme = themes.find((item) => item.name === name && item.css !== undefined);
    if (theme?.css === undefined) {
      clearUserTheme();
      return;
    }
    applyUserSheet(theme.css);
    document.documentElement.dataset['themeCustom'] = name;
  }, [name, themes]);
  useEffect(() => clearUserTheme, []);
}

/** 外观组里「自己的主题」那一项：不用、或主题文件夹里能用的一份；用不了的列出来说清原因。 */
export function UserThemeField({
  values,
  onChange,
}: {
  readonly values: Readonly<Record<string, unknown>>;
  readonly onChange: (values: Readonly<Record<string, unknown>>) => void;
}) {
  const { themes, loaded, readError } = useUserThemes();
  const selected =
    typeof values[THEME_CUSTOM_SETTING_KEY] === 'string' ? values[THEME_CUSTOM_SETTING_KEY] : '';
  const usable = themes.filter((theme) => theme.css !== undefined);
  const broken = themes.filter((theme) => theme.problem !== undefined);
  const missing = selected !== '' && !usable.some((theme) => theme.name === selected);

  const choosable = usable.length > 0 || selected !== '';

  return (
    <div
      className="settings-field"
      data-settings-key={THEME_CUSTOM_SETTING_KEY}
      data-testid="settings-user-themes"
    >
      <div className="settings-field-text">
        <label
          className="settings-field-label"
          id="settings-user-theme-label"
          htmlFor="settings-user-theme"
        >
          自己的主题
        </label>
        <p className="settings-field-description">
          {readError !== ''
            ? readError
            : !loaded
              ? '正在读主题文件夹…'
              : usable.length === 0
                ? '主题文件夹里还没有能用的主题，放进去几秒内这里就能选。'
                : '盖在上面选的主题上，只改你写了的颜色；主题文件改了几秒内换上。'}
        </p>
        {missing ? (
          <p className="field-error" role="alert">
            选着的「{selected}」现在用不了，已先退回上面的主题
          </p>
        ) : null}
        {broken.length > 0 ? (
          <ul className="settings-user-theme-problems">
            {broken.map((theme) => (
              <li key={theme.name} title={theme.file}>
                「{theme.name}」用不了：{theme.problem}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="settings-field-control settings-user-theme-control">
        {choosable ? (
          <select
            id="settings-user-theme"
            className="settings-control settings-control-select"
            aria-labelledby="settings-user-theme-label"
            value={selected}
            onChange={(event) => onChange({ [THEME_CUSTOM_SETTING_KEY]: event.target.value })}
          >
            <option value="">不用</option>
            {usable.map((theme) => (
              <option key={theme.name} value={theme.name}>
                {theme.name}
              </option>
            ))}
            {missing ? <option value={selected}>{selected}（用不了）</option> : null}
          </select>
        ) : null}
        <button
          type="button"
          className="link-btn"
          data-testid="settings-open-user-themes"
          onClick={() => void window.fengApp.openExtensionFolder('themes')}
        >
          打开主题文件夹
        </button>
      </div>
    </div>
  );
}
