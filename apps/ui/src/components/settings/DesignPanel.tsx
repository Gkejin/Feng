import { THEME_MODES, THEME_PACKAGE_DEFINITIONS, type ThemeMode } from '@feng/contracts';
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import '../../styles/settings-form.css';
import './settings-page.css';
import './design-panel.css';
import { rangeFill, rangeSpecOf, snapRange } from '../reading/range';
import {
  COLOR_TOKENS,
  colorsFor,
  contrastRatio,
  cssColorToHex,
  MIN_TEXT_CONTRAST,
  parseThemeOverrides,
  pixelsOf,
  resolveAppearance,
  serializeThemeOverrides,
  themeScope,
  withColor,
  withDensity,
  type ThemeColorKey,
  type ThemeOverrides,
} from './theme-settings';

/** 外观三项：打开面板时记下它们，「取消改动」原样写回。 */
export const DESIGN_PANEL_KEYS = [
  'theme',
  'theme.package',
  'theme.overrides',
  'reading.fontSize',
] as const;

const COLOR_FIELDS: readonly { readonly key: ThemeColorKey; readonly label: string }[] = [
  { key: 'accent', label: '强调色' },
  { key: 'canvas', label: '背景色' },
  { key: 'foreground', label: '正文色' },
];

const MODE_LABELS: Readonly<Record<ThemeMode, string>> = {
  light: '浅色',
  dark: '深色',
  system: '跟随系统',
};

const DENSITY_OPTIONS = [
  { value: 'compact', label: '紧凑' },
  { value: 'standard', label: '标准' },
  { value: 'comfortable', label: '宽松' },
] as const;

/** 主题包自己的取值，不含「边看边改」的覆盖。 */
interface PackageTokens {
  readonly colors: Readonly<Record<ThemeColorKey, string>>;
  /** 按钮实底上的字色，量强调色够不够用。 */
  readonly onSolid: string;
  readonly radius: number | undefined;
}

const NO_TOKENS: PackageTokens = {
  colors: { accent: '', canvas: '', foreground: '' },
  onSolid: '',
  radius: undefined,
};

const PACKAGE_TOKEN_NAMES = [...Object.values(COLOR_TOKENS), '--radius-md'];

/**
 * 读当前主题包自己的取值：等主题写进页面后的下一帧，先摘掉页面上的覆盖读、读完原样放回，
 * 同一帧里做完，不会闪。不在代码里写死某一套的取值。
 */
function usePackageTokens(packageId: string, mode: string, overrides: unknown): PackageTokens {
  const [tokens, setTokens] = useState<PackageTokens>(NO_TOKENS);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const root = document.documentElement;
      const saved: readonly (readonly [string, string])[] = PACKAGE_TOKEN_NAMES.map((name) => [
        name,
        root.style.getPropertyValue(name),
      ]);
      for (const [name] of saved) root.style.removeProperty(name);
      const style = getComputedStyle(root);
      const read = (name: string): string => cssColorToHex(style.getPropertyValue(name));
      const next: PackageTokens = {
        colors: {
          accent: read(COLOR_TOKENS.accent),
          canvas: read(COLOR_TOKENS.canvas),
          foreground: read(COLOR_TOKENS.foreground),
        },
        onSolid: read('--c-fg-on-solid'),
        radius: pixelsOf(style.getPropertyValue('--radius-md')),
      };
      for (const [name, value] of saved) {
        if (value !== '') root.style.setProperty(name, value);
      }
      setTokens(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [packageId, mode, overrides]);
  return tokens;
}

/** 跟随系统时要知道系统现在是深是浅，颜色才记进对的那一套。 */
function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => setDark(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return dark;
}

function Segmented<T extends string>({
  labelledBy,
  options,
  value,
  onSelect,
}: {
  readonly labelledBy: string;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly value: T;
  readonly onSelect: (value: T) => void;
}) {
  return (
    <div className="settings-segmented" role="radiogroup" aria-labelledby={labelledBy}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          className={'settings-segment' + (value === option.value ? ' is-selected' : '')}
          onClick={() => onSelect(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** 滑杆一行：名字左、当前值右，滑杆单占下一行；已走过的一段用主题暖色 --c-accent 画（蓝色只给焦点框）。 */
function RangeField({
  label,
  min,
  max,
  value,
  unit,
  step,
  fill: givenFill,
  onChange,
}: {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly value: number;
  readonly unit: string;
  readonly step?: number;
  readonly fill?: string;
  readonly onChange: (value: number) => void;
}) {
  const id = useId();
  const fill = givenFill ?? `${(((value - min) / (max - min)) * 100).toFixed(2)}%`;
  return (
    <div className="design-panel-field">
      <label htmlFor={id}>{label}</label>
      <span className="design-panel-value">
        {value}
        {unit}
      </span>
      <input
        id={id}
        className="settings-range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ '--range-fill': fill } as CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </div>
  );
}

/** 取色框旁边带一格色值：设计稿里抄来的色值能直接粘进来，填满六位就用上。 */
function ColorField({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <div className="design-panel-field">
      <label htmlFor={id}>{label}</label>
      <span className="design-panel-color">
        <input
          id={id}
          type="color"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <input
          className="settings-control design-panel-hex"
          type="text"
          aria-label={`${label}色值`}
          spellCheck={false}
          maxLength={7}
          value={draft}
          onChange={(event) => {
            const text = event.target.value.trim();
            setDraft(text);
            const hex = (text.startsWith('#') ? text : `#${text}`).toLowerCase();
            if (/^#[0-9a-f]{6}$/.test(hex)) onChange(hex);
          }}
          onBlur={() => setDraft(value)}
        />
      </span>
    </div>
  );
}

export interface DesignPanelProps {
  readonly values: Readonly<Record<string, unknown>>;
  readonly onChange: (values: Readonly<Record<string, unknown>>) => void;
  /** 保留改动，关掉面板；面板里按 Esc 也是它。 */
  readonly onDone: () => void;
  /** 写回打开面板前的样子，关掉面板。 */
  readonly onCancel: () => void;
}

/**
 * 边看边改：贴在窗口一侧的浮动面板，不挡另一侧，也不拦别的页面，开着就能去各页看效果。
 * 每一下改动马上存进设置、用到整个窗口和插件面板；「取消改动」回到打开面板前，「完成」留下。
 */
export function DesignPanel({ values, onChange, onDone, onCancel }: DesignPanelProps) {
  const id = useId();
  const rootRef = useRef<HTMLElement | null>(null);
  const [side, setSide] = useState<'left' | 'right'>('right');
  const systemDark = useSystemDark();
  const modeValue = THEME_MODES.includes(values['theme'] as ThemeMode)
    ? (values['theme'] as ThemeMode)
    : 'system';
  const appearance = resolveAppearance(values['theme'], values['theme.package'], systemDark);
  const scope = themeScope(appearance.packageId, appearance.mode);
  const overrides = parseThemeOverrides(values['theme.overrides']);
  const tokens = usePackageTokens(appearance.packageId, appearance.mode, values['theme.overrides']);
  const scoped = colorsFor(overrides, scope);
  const shown: Readonly<Record<ThemeColorKey, string>> = {
    accent: scoped.accent ?? tokens.colors.accent,
    canvas: scoped.canvas ?? tokens.colors.canvas,
    foreground: scoped.foreground ?? tokens.colors.foreground,
  };
  const textContrast = contrastRatio(shown.foreground, shown.canvas);
  const buttonContrast = contrastRatio(tokens.onSolid, shown.accent);
  const packageLabel =
    THEME_PACKAGE_DEFINITIONS.find((item) => item.id === appearance.packageId)?.label ?? '';
  // 字号就是「阅读」里那一项：两处改的是同一个值。
  const fontSize =
    typeof values['reading.fontSize'] === 'number' ? values['reading.fontSize'] : 100;
  const radius = overrides.radius ?? tokens.radius ?? 8;
  // 面板自己用主题包原来的三种颜色：改出看不清的颜色时，「取消改动」还认得出来、点得到。
  const panelColors =
    tokens.colors.accent === ''
      ? undefined
      : ({
          [COLOR_TOKENS.accent]: tokens.colors.accent,
          [COLOR_TOKENS.canvas]: tokens.colors.canvas,
          [COLOR_TOKENS.foreground]: tokens.colors.foreground,
        } as CSSProperties);

  const save = (next: ThemeOverrides): void => {
    onChange({ 'theme.overrides': serializeThemeOverrides(next) });
  };

  // 一打开就把焦点交给面板，键盘用户不用从窗口别处找过来。
  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    onDone();
  };

  return (
    <section
      ref={rootRef}
      className="design-panel"
      data-side={side}
      data-testid="design-panel"
      role="dialog"
      aria-modal="false"
      aria-labelledby={`${id}-title`}
      tabIndex={-1}
      style={panelColors}
      onKeyDown={onKeyDown}
    >
      <header className="design-panel-head">
        <h2 id={`${id}-title`} className="design-panel-title">
          边看边改
        </h2>
        <button
          type="button"
          className="link-btn"
          onClick={() => setSide(side === 'right' ? 'left' : 'right')}
        >
          {side === 'right' ? '挪到左边' : '挪到右边'}
        </button>
      </header>
      <div className="design-panel-body">
        <div className="design-panel-field">
          <label htmlFor={`${id}-package`}>主题包</label>
          <select
            id={`${id}-package`}
            className="settings-control design-panel-select"
            value={appearance.packageId}
            onChange={(event) => onChange({ 'theme.package': event.target.value })}
          >
            {THEME_PACKAGE_DEFINITIONS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
        <div className="design-panel-field">
          <span id={`${id}-mode`}>明暗模式</span>
          <Segmented
            labelledBy={`${id}-mode`}
            options={THEME_MODES.map((mode) => ({ value: mode, label: MODE_LABELS[mode] }))}
            value={modeValue}
            onSelect={(mode) => onChange({ theme: mode })}
          />
        </div>

        <h3 className="design-panel-section">
          {packageLabel} · {MODE_LABELS[appearance.mode]}的颜色
        </h3>
        {COLOR_FIELDS.map(({ key, label }) =>
          // 还没读到当前主题的取值时先不出取色框，免得闪一下黑色。
          shown[key] === '' ? null : (
            <ColorField
              key={key}
              label={label}
              value={shown[key]}
              onChange={(next) => save(withColor(overrides, scope, key, next))}
            />
          ),
        )}
        {/* 正文说看得出的后果和怎么调；对比度数值只放悬停提示，给想核对的人看。 */}
        {textContrast !== null && textContrast < MIN_TEXT_CONTRAST ? (
          <p
            className="design-panel-warning"
            role="status"
            title={`对比度 ${textContrast.toFixed(1)}:1，至少要 4.5:1`}
          >
            正文和背景颜色太接近，字会看不清；把其中一个调深或调浅些。
          </p>
        ) : null}
        {buttonContrast !== null && buttonContrast < MIN_TEXT_CONTRAST ? (
          <p
            className="design-panel-warning"
            role="status"
            title={`对比度 ${buttonContrast.toFixed(1)}:1，至少要 4.5:1`}
          >
            按钮上的字和强调色太接近，会看不清；把强调色调深或调浅些。
          </p>
        ) : null}

        <h3 className="design-panel-section">字号、间距和圆角</h3>
        {/* 和「阅读」里的「界面缩放」是同一个值、同一套阶梯（走查 34）。 */}
        <RangeField
          label="界面缩放"
          min={rangeSpecOf('reading.fontSize').min}
          max={rangeSpecOf('reading.fontSize').max}
          step={rangeSpecOf('reading.fontSize').step}
          value={fontSize}
          unit=" %"
          fill={rangeFill('reading.fontSize', fontSize)}
          onChange={(next) =>
            onChange({ 'reading.fontSize': snapRange('reading.fontSize', fontSize, next) })
          }
        />
        <div className="design-panel-field">
          <span id={`${id}-density`}>间距</span>
          <Segmented
            labelledBy={`${id}-density`}
            options={DENSITY_OPTIONS}
            value={overrides.density ?? 'standard'}
            onSelect={(value) => save(withDensity(overrides, value))}
          />
        </div>
        <RangeField
          label="圆角"
          min={0}
          max={24}
          value={radius}
          unit=" 像素"
          onChange={(next) => save({ ...overrides, radius: next })}
        />
        {Object.keys(overrides).length > 0 ? (
          <button type="button" className="link-btn design-panel-reset" onClick={() => save({})}>
            清除自定义调整
          </button>
        ) : null}
      </div>
      <footer className="design-panel-foot">
        <button type="button" className="btn" onClick={onCancel}>
          取消改动
        </button>
        <button type="button" className="btn btn-primary" onClick={onDone}>
          完成
        </button>
      </footer>
    </section>
  );
}
