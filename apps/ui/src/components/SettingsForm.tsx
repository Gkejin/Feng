import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { IChangeEvent } from '@rjsf/core';
import Form from '@rjsf/shadcn';
import type { FieldTemplateProps, ObjectFieldTemplateProps, RJSFSchema } from '@rjsf/utils';
import validator from '@rjsf/validator-ajv8';
import {
  DEFAULT_SESSION_MEMBER_SETTING_KEY,
  definitionOf,
  PERMISSION_TIER_LABELS,
  QUICK_ASK_SETTING_KEY,
  QUICK_MEMO_SETTING_KEY,
  THINKING_LEVEL_LABELS,
  validateSettingValue,
  type SettingProblem,
} from '@feng/contracts';
import {
  isReadingRangeKey,
  rangeFill,
  rangeSpecOf,
  rangeValueOf,
  snapRange,
} from './reading/range';
import { FoldLabel, messageOf } from '@host';
import { PluginSwitches } from './settings/PluginSwitches';
import { DefaultMemberPicker } from './settings/DefaultMemberPicker';
import {
  externalChanges,
  recordEmitted,
  withExternalValues,
  type PendingEchoes,
} from './settings/form-sync';
import { ShortcutInput } from './quick-ask/ShortcutInput';
import '../styles/settings-form.css';

/** 设置页所有 RJSF 表单共用的 id 前缀，避免和聊天区同 id 串台。 */
export const SETTINGS_ID_PREFIX = 'settings';

/** 控件里只露中文，存进配置的原始取值不变。契约里新加 enum 设置要在这里配中文，单测会查。 */
export const OPTION_LABELS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  theme: { light: '浅色', dark: '深色', system: '跟随系统' },
  'reading.lineFocus': { off: '不聚焦', '1': '1 行', '3': '3 行', '5': '5 行' },
  'notify.mode': { never: '从不', background: '在后台时', always: '总是' },
  'update.mode': { auto: '自动', manual: '手动' },
  'backup.schedule': { hourly: '每小时', daily: '每天', weekly: '每周' },
  'memory.autoRecord': {
    off: '不自动记',
    '15m': '每 15 分钟',
    '30m': '每 30 分钟',
    '1h': '每小时',
    '3h': '每 3 小时',
    '1d': '每天一次',
  },
  // 八档和三档的名字在契约里一处定义，这里直接引，不另写一份；输入框底栏的权限档也用这份。
  'feng.thinkingLevel': THINKING_LEVEL_LABELS,
  'security.defaultPermissionTier': PERMISSION_TIER_LABELS,
};

/**
 * 不经下拉露原值、不用在上面配中文的 enum 设置：
 * security.mode 画成开关（on/off 只当开和关），theme.package 由主题设置按主题包的中文名单独画。
 */
export const OPTION_LABELS_NOT_NEEDED: ReadonlySet<string> = new Set([
  'security.mode',
  'theme.package',
]);
/** 规格页定的改名；搜索别名仍保留旧的叫法。 */
const TITLE_OVERRIDES: Readonly<Record<string, string>> = {
  'security.mode': '危险动作先拦下',
  'notify.mode': '什么时候提醒',
  'plugins.disabled': '插件',
  'reading.fontSize': '界面缩放',
};
const DESCRIPTION_OVERRIDES: Readonly<Record<string, string>> = {
  'plugins.disabled': '',
  'reading.fontSize': '字号和间距一起按阶梯放大',
  'reading.lineHeight': '正文行与行之间的距离',
  'reading.maxWidth': '记忆这类整页正文约是它的三分之二；窗口窄时跟着收窄',
  'security.mode': '删文件、改系统这类动作先问你',
  'notify.mode': '在后台时：窗口不在最前面才弹',
  'notify.sound': '提醒时响一声',
  'notify.taskCompletion': '成员做完一件事时提醒你',
  'notify.quietHours': '这段时间里不弹也不响',
  'wakeLock.enabled': '成员干活时电脑不睡，都空闲了照常睡',
  'update.mode':
    '自动：打开风时和之后每隔几小时查新版，查到就在后台备好；手动：你点「检查更新」才查',
  'update.source': '留空从 GitHub 取新版；也可以填 https:// 开头的地址，或本机发布文件夹的完整路径',
};

export function settingTitleOf(key: string): string {
  return TITLE_OVERRIDES[key] ?? definitionOf(key)?.aliases[0] ?? key;
}

/** 后端校验消息说编号，界面按规格页翻成「怎么改」。 */
export function fixHintFor(key: string, message: string): string {
  if (key === 'notify.quietHours') return '时刻写成 22:00 这样';
  if (key === 'memory.gitRemoteUrl') {
    return '填 https://… 或 git@主机:路径 的仓库地址；不要带用户名、口令或令牌，登录交给系统 Git';
  }
  if (key === 'update.source') {
    return '留空，或填 https:// 开头的地址，或 D:\\… 这样带盘符的完整文件夹路径；地址里不要带账号密码';
  }
  const definition = definitionOf(key);
  if (definition?.kind === 'number') {
    if (definition.min !== undefined && definition.max !== undefined) {
      return `要填 ${definition.min} 到 ${definition.max} 之间的整数`;
    }
    return '要填整数';
  }
  return message;
}

export function settingValueText(value: unknown): string {
  if (typeof value === 'string') return value;
  // 只给搜索结果、改动记录这类没有开关可看的地方用。
  if (typeof value === 'boolean') return value ? '开' : '关'; // 文案检查：放行
  if (Array.isArray(value)) return value.map((item) => settingValueText(item)).join('、');
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return JSON.stringify(value) ?? '';
}

/**
 * 已改与恢复入口走 context 传给模板，不打包进模板组件类型：
 * 值每次改动都变，若拿它生成模板组件会让 RJSF 重挂字段，输入框打字时丢焦点。
 */
interface SettingsUiContextValue {
  readonly modified: ReadonlySet<string>;
  readonly groupKeys: ReadonlyMap<string, readonly string[]>;
  readonly onRestoreKey: ((key: string) => void) | undefined;
  readonly onRestoreGroup: ((group: string) => void) | undefined;
  readonly onRestart: (() => void) | undefined;
  readonly fieldErrors: ReadonlyMap<string, string>;
  readonly invalidKeys: ReadonlySet<string>;
  readonly startupProblems: ReadonlyMap<string, SettingProblem>;
  readonly focusedProblemKey: string;
  readonly onFieldBlur: ((key: string, value: unknown) => void) | undefined;
  readonly readingFocus: string;
  readonly notifyResult: string;
  readonly onTryNotify: (() => void) | undefined;
  readonly notifyWarning: string;
  readonly onPlaceShortcut: (() => void) | undefined;
  readonly wakeStatus: string;
  readonly plugins: readonly { readonly pluginId: string; readonly title: string }[];
  readonly onTogglePlugin: ((pluginIds: readonly string[], disabled: boolean) => void) | undefined;
  readonly startMenuPresent: boolean;
  readonly onToggleShortcut: (() => void) | undefined;
}
const EMPTY_MAP: ReadonlyMap<string, string> = new Map();
const EMPTY_PROBLEMS: ReadonlyMap<string, SettingProblem> = new Map();
const EMPTY_MODIFIED: ReadonlySet<string> = new Set();
const SettingsUiContext = createContext<SettingsUiContextValue>({
  modified: EMPTY_MODIFIED,
  groupKeys: new Map(),
  onRestoreKey: undefined,
  onRestoreGroup: undefined,
  onRestart: undefined,
  fieldErrors: EMPTY_MAP,
  invalidKeys: EMPTY_MODIFIED,
  startupProblems: EMPTY_PROBLEMS,
  focusedProblemKey: '',
  onFieldBlur: undefined,
  readingFocus: 'off',
  notifyResult: '',
  onTryNotify: undefined,
  notifyWarning: '',
  onPlaceShortcut: undefined,
  wakeStatus: '',
  plugins: [],
  onTogglePlugin: undefined,
  startMenuPresent: false,
  onToggleShortcut: undefined,
});

/** 后端 settings 插件给出的一组声明（只取渲染需要的字段，不另造 Schema）。 */
export interface SettingsDeclarationLike {
  readonly id: string;
  readonly group: string;
  readonly schema: { readonly properties?: Record<string, unknown> };
  readonly description?: string;
}

/**
 * 把后端已有的声明拼成一棵 RJSF Schema：字段、类型、枚举、范围全部照抄声明里的 schema，
 * 只补三段式需要的 title（别名首条）与精简后的说明句。
 */
export function schemaFromDeclarations(
  declarations: readonly SettingsDeclarationLike[],
): RJSFSchema {
  const properties: Record<string, RJSFSchema> = {};
  for (const declaration of declarations) {
    const groupProperties: Record<string, RJSFSchema> = {};
    for (const [key, raw] of Object.entries(declaration.schema.properties ?? {})) {
      const name = settingTitleOf(key);
      const description = DESCRIPTION_OVERRIDES[key] ?? definitionOf(key)?.description ?? '';
      const rawSchema = raw as RJSFSchema;
      // 后端把枚举写成 type:'enum'，不是合法 JSON Schema：规范化成 string + enum。
      const schema: RJSFSchema =
        (rawSchema.type as string) === 'enum' ? { ...rawSchema, type: 'string' } : rawSchema;
      groupProperties[key] = {
        ...schema,
        title: name,
        // 写不写说明只看声明：冗余说明已在声明里删掉，这里不再按文字比对过滤。
        description,
      };
    }
    properties[declaration.id] = {
      type: 'object',
      title: declaration.group,
      description: declaration.description,
      properties: groupProperties,
    };
  }
  // 根对象不设标题：内容区不另出「设置」，页面上只留顶栏那一个标题。
  return { type: 'object', properties };
}

/** 把扁平的设置值摊进按组分层的 formData，交给单个 RJSF 表单渲染。 */
export function toFormData(
  declarations: readonly SettingsDeclarationLike[],
  values: Readonly<Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  const formData: Record<string, Record<string, unknown>> = {};
  for (const declaration of declarations) {
    const group: Record<string, unknown> = {};
    for (const key of Object.keys(declaration.schema.properties ?? {})) {
      group[key] = values[key];
    }
    formData[declaration.id] = group;
  }
  return formData;
}

/** RJSF 的 formData 收回扁平设置值。 */
export function fromFormData(
  declarations: readonly SettingsDeclarationLike[],
  formData: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const declaration of declarations) {
    const group = formData[declaration.id];
    if (typeof group !== 'object' || group === null || Array.isArray(group)) {
      continue;
    }
    for (const [key, value] of Object.entries(group as Record<string, unknown>)) {
      values[key] = value;
    }
  }
  return values;
}

export interface RejectedSetting {
  readonly key: string;
  readonly message: string;
}

/** 逐项过后端校验器：坏值只剔除自己，其余照常生效。 */
export function acceptValidSettings(values: Readonly<Record<string, unknown>>): {
  readonly accepted: Record<string, unknown>;
  readonly rejected: readonly RejectedSetting[];
} {
  const accepted: Record<string, unknown> = {};
  const rejected: RejectedSetting[] = [];
  for (const [key, value] of Object.entries(values)) {
    const verdict = validateSettingValue(key, value);
    if (verdict.ok) {
      accepted[key] = value;
    } else {
      rejected.push({ key, message: verdict.message });
    }
  }
  return { accepted, rejected };
}

type ControlKind =
  | 'switch'
  | 'number'
  | 'range'
  | 'select'
  | 'segmented'
  | 'text'
  | 'textarea'
  | 'file'
  | 'quietHours'
  | 'shortcut'
  | 'member';

/** 从完整路径里取文件名，兼容 Windows 与 POSIX 分隔符。 */
export function fileNameOf(path: string): string {
  const parts = String(path).split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

function controlKind(key: string, schema: RJSFSchema): ControlKind {
  const definition = definitionOf(key);
  if (key === 'memory.rulesPath') return 'file';
  if (key === 'notify.quietHours') return 'quietHours';
  // 快捷键按按键帽显示、点一下录键（走查第 59 条），存回去仍是原来的写法。
  if (key === QUICK_ASK_SETTING_KEY || key === QUICK_MEMO_SETTING_KEY) return 'shortcut';
  if (key === 'security.mode') return 'switch';
  // 新会话默认成员存成员编号：画成一排头像加名字，只列装好的成员（走查 16）。
  if (key === DEFAULT_SESSION_MEMBER_SETTING_KEY) return 'member';
  if (key === 'notify.mode') return 'segmented';
  if (isReadingRangeKey(key)) return 'range';
  if (definition?.kind === 'boolean') return 'switch';
  if (definition?.kind === 'enum') return 'select';
  if (definition?.kind === 'stringArray' || schema.type === 'array') return 'textarea';
  if (definition?.kind === 'number' || schema.type === 'number' || schema.type === 'integer')
    return 'number';
  return 'text';
}

const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function QuietHoursControl({
  id,
  labelId,
  descriptionId,
  value,
  disabled,
  invalid,
  ariaInvalid,
  onChange,
}: {
  readonly id: string;
  readonly labelId: string;
  readonly descriptionId: string | undefined;
  readonly value: unknown;
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly ariaInvalid: boolean;
  readonly onChange: (value: unknown, path: readonly (string | number)[]) => void;
}) {
  const raw = typeof value === 'string' ? value : 'off';
  const parts = raw === 'off' ? ['22:00', '08:00'] : raw.split('-');
  const [start, setStart] = useState(parts[0] ?? '22:00');
  const [end, setEnd] = useState(parts[1] ?? '08:00');
  const [startError, setStartError] = useState('');
  const [endError, setEndError] = useState('');
  useEffect(() => {
    const next = raw === 'off' ? ['22:00', '08:00'] : raw.split('-');
    setStart(next[0] ?? '22:00');
    setEnd(next[1] ?? '08:00');
  }, [raw]);
  const on = raw !== 'off';
  const check = (which: 'start' | 'end', text: string): void => {
    const ok = CLOCK_RE.test(text);
    const message = ok ? '' : '时刻写成 22:00 这样';
    if (which === 'start') {
      setStartError(message);
      if (ok && CLOCK_RE.test(end)) onChange(text + '-' + end, []);
    } else {
      setEndError(message);
      if (ok && CLOCK_RE.test(start)) onChange(start + '-' + text, []);
    }
  };
  return (
    <div className="settings-quiet">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        aria-invalid={invalid ? true : undefined}
        className={'settings-switch' + (on ? ' is-on' : '')}
        disabled={disabled}
        onClick={() => onChange(on ? 'off' : '22:00-08:00', [])}
      >
        <span className="settings-switch-thumb" />
      </button>
      {on ? (
        <>
          <label className="settings-dispatch-field">
            <span>从</span>
            <input
              data-testid="settings-quiet-start"
              type="text"
              inputMode="numeric"
              maxLength={5}
              className="settings-control settings-control-clock"
              value={start}
              aria-label="免打扰开始时刻"
              aria-invalid={startError !== '' || ariaInvalid ? true : undefined}
              disabled={disabled}
              onChange={(e) => setStart(e.target.value)}
              onBlur={(e) => {
                e.stopPropagation();
                check('start', e.target.value);
              }}
            />
            {startError !== '' ? (
              <span className="settings-quiet-error" role="alert">
                {startError}
              </span>
            ) : null}
          </label>
          <label className="settings-dispatch-field">
            <span>到</span>
            <input
              data-testid="settings-quiet-end"
              type="text"
              inputMode="numeric"
              maxLength={5}
              className="settings-control settings-control-clock"
              value={end}
              aria-label="免打扰结束时刻"
              aria-invalid={endError !== '' || ariaInvalid ? true : undefined}
              disabled={disabled}
              onChange={(e) => setEnd(e.target.value)}
              onBlur={(e) => {
                e.stopPropagation();
                check('end', e.target.value);
              }}
            />
            {endError !== '' ? (
              <span className="settings-quiet-error" role="alert">
                {endError}
              </span>
            ) : null}
          </label>
        </>
      ) : null}
    </div>
  );
}

/** 右侧控件按内容定宽、名字说明只在左侧出现一次；控件用 aria 指向左侧文本。 */
function SettingsControl({
  kind,
  settingKey,
  id,
  labelId,
  descriptionId,
  value,
  schema,
  disabled,
  invalid,
  uiPlugins,
  onPluginToggle,
  onChange,
}: {
  readonly kind: ControlKind;
  readonly settingKey: string;
  readonly uiPlugins: readonly { readonly pluginId: string; readonly title: string }[];
  readonly onPluginToggle: ((pluginIds: readonly string[], disabled: boolean) => void) | undefined;
  readonly id: string;
  readonly labelId: string;
  readonly descriptionId: string | undefined;
  readonly value: unknown;
  readonly schema: RJSFSchema;
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly onChange: (value: unknown, path: readonly (string | number)[]) => void;
}) {
  const common = {
    id,
    disabled,
    'aria-invalid': invalid ? true : undefined,
    'aria-labelledby': labelId,
    'aria-describedby': descriptionId,
  };
  if (kind === 'switch') {
    // 枚举型开关（security.mode）存的是 on/off 字符串，按字符串回写，不能写成布尔。
    const ternary = settingKey === 'security.mode';
    const on = ternary ? value === 'on' : value === true;
    return (
      <button
        {...common}
        type="button"
        role="switch"
        aria-checked={on}
        className={'settings-switch' + (on ? ' is-on' : '')}
        onClick={() => onChange(ternary ? (on ? 'off' : 'on') : !on, [])}
      >
        <span className="settings-switch-thumb" />
      </button>
    );
  }
  if (kind === 'file') {
    return (
      <FileControl
        common={common}
        path={typeof value === 'string' ? value : ''}
        onPick={(picked) => onChange(picked, [])}
      />
    );
  }
  if (kind === 'quietHours') {
    return (
      <QuietHoursControl
        id={id}
        labelId={labelId}
        descriptionId={descriptionId}
        value={value}
        disabled={disabled}
        invalid={invalid}
        ariaInvalid={invalid}
        onChange={onChange}
      />
    );
  }
  if (kind === 'shortcut') {
    return (
      <ShortcutInput
        id={id}
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        invalid={invalid}
        labelId={labelId}
        descriptionId={descriptionId}
        allowClear={settingKey === QUICK_MEMO_SETTING_KEY}
        onChange={(next) => onChange(next, [])}
      />
    );
  }
  if (kind === 'member') {
    return (
      <DefaultMemberPicker
        id={id}
        labelId={labelId}
        descriptionId={descriptionId}
        value={value}
        disabled={disabled}
        onChange={(next) => onChange(next, [])}
      />
    );
  }
  if (kind === 'range' && isReadingRangeKey(settingKey)) {
    const spec = rangeSpecOf(settingKey);
    const current = rangeValueOf(settingKey, value);
    return (
      <span className="settings-range-row">
        <input
          {...common}
          type="range"
          className="settings-range"
          min={spec.min}
          max={spec.max}
          step={spec.step}
          value={current}
          style={{ '--range-fill': rangeFill(settingKey, current) } as CSSProperties}
          onChange={(event) =>
            onChange(snapRange(settingKey, current, Number(event.target.value)), [])
          }
        />
        <output className="settings-range-value" htmlFor={id}>
          {spec.show(current)}
        </output>
      </span>
    );
  }
  if (kind === 'number') {
    return (
      <input
        {...common}
        type="number"
        className="settings-control settings-control-number"
        value={typeof value === 'number' ? value : ''}
        min={schema.minimum}
        max={schema.maximum}
        onChange={(event) =>
          onChange(event.target.value === '' ? undefined : Number(event.target.value), [])
        }
      />
    );
  }
  if (kind === 'segmented') {
    const options = (schema.enum ?? []) as readonly string[];
    return (
      <div
        {...common}
        role="radiogroup"
        className="settings-segmented"
        data-testid={'settings-segmented-' + settingKey}
      >
        {options.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={value === option}
            className={'settings-segment' + (value === option ? ' is-selected' : '')}
            data-testid={'settings-segment-' + settingKey + '-' + option}
            onClick={() => onChange(option, [])}
          >
            {OPTION_LABELS[settingKey]?.[option] ?? option}
          </button>
        ))}
      </div>
    );
  }
  if (kind === 'select') {
    const options = (schema.enum ?? []) as readonly string[];
    return (
      <select
        {...common}
        className="settings-control settings-control-select"
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => onChange(event.target.value, [])}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {OPTION_LABELS[settingKey]?.[option] ?? option}
          </option>
        ))}
      </select>
    );
  }
  if (kind === 'textarea' && settingKey === 'plugins.disabled') {
    return (
      <PluginSwitches
        value={value}
        uiPlugins={uiPlugins}
        onChange={(next) => onChange(next, [])}
        onApply={onPluginToggle}
      />
    );
  }
  if (kind === 'textarea') {
    const lines = Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
    return (
      <textarea
        {...common}
        className="settings-control settings-control-textarea"
        rows={3}
        value={lines.join('\n')}
        onChange={(event) =>
          onChange(
            event.target.value
              .split('\n')
              .map((line) => line.trim())
              .filter((line) => line !== ''),
            [],
          )
        }
      />
    );
  }
  return (
    <input
      {...common}
      type="text"
      className="settings-control settings-control-text"
      value={typeof value === 'string' ? value : ''}
      onChange={(event) => onChange(event.target.value, [])}
    />
  );
}

/**
 * 单项布局：左侧名字与说明只出现一次；右侧控件按内容定宽；多行文字放名字下面占满整行。
 * 只有真设置项（路径恰为 [组, 键] 两层）才套这套外壳，根节点与分组由 ObjectFieldTemplate 排版。
 */
export function SettingsFieldTemplate({
  id,
  label,
  rawDescription,
  rawErrors,
  children,
  fieldPathId,
  required,
  hidden,
  schema,
  formData,
  disabled,
  readonly,
  onChange,
}: FieldTemplateProps) {
  const ui = useContext(SettingsUiContext);
  if (hidden) {
    return <div className="settings-field-hidden">{children}</div>;
  }
  if (fieldPathId.path.length !== 2) {
    return <div className="settings-field-item">{children}</div>;
  }
  const key = String(fieldPathId.path[1]);
  const definition = definitionOf(key);
  const kind = controlKind(key, schema);
  const error = ui.fieldErrors.get(key);
  const startup = ui.focusedProblemKey === key ? ui.startupProblems.get(key) : undefined;
  const labelId = id + '-label';
  const shownDescription = rawDescription;
  const descriptionId = shownDescription ? id + '-desc' : undefined;
  return (
    <div
      className={
        'settings-field' +
        (kind === 'textarea' ? ' settings-field-stacked' : '') +
        (disabled || readonly ? ' settings-field-disabled' : '')
      }
      data-field-id={id}
      data-settings-key={key}
      onBlur={() => ui.onFieldBlur?.(key, formData)}
    >
      <div className="settings-field-text">
        {/* 说明不再在名字下面挂一行灰色小字（走查第 81 条）：鼠标停在名字上看，读屏照旧经 aria-describedby 念。 */}
        <label
          className="settings-field-label"
          id={labelId}
          htmlFor={id}
          title={shownDescription ? String(shownDescription) : undefined}
        >
          {label}
          {required ? ' *' : null}
          {ui.modified.has(key) ? (
            <span className="settings-modified-tag" data-testid={'settings-modified-' + key}>
              已改
            </span>
          ) : null}
        </label>
        {shownDescription ? (
          <span className="sr-only" id={descriptionId}>
            {shownDescription}
          </span>
        ) : null}
        {definition?.requiresRestart === true ? (
          <p className="settings-restart-note">
            重启后生效
            {ui.onRestart ? (
              <button type="button" className="link-btn" onClick={ui.onRestart}>
                立即重启
              </button>
            ) : null}
          </p>
        ) : null}
        {key === 'wakeLock.enabled' && ui.wakeStatus !== '' ? (
          <p className="settings-field-description" data-testid="settings-wake-status">
            {ui.wakeStatus}
          </p>
        ) : null}
        {key === 'reading.lineFocus' ? (
          <div className="settings-reading-preview" data-testid="settings-reading-preview">
            {[1, 2, 3, 4, 5].map((line) => {
              const radius = ui.readingFocus === 'off' ? -1 : (Number(ui.readingFocus) - 1) / 2;
              const dim = radius >= 0 && Math.abs(line - 3) > Math.floor(radius);
              return (
                <p key={line} className={'settings-reading-preview-line' + (dim ? ' is-dim' : '')}>
                  示例正文第 {line} 行：读消息时只让附近几行清楚。
                </p>
              );
            })}
          </div>
        ) : null}
        {error !== undefined ? (
          <p
            className="settings-field-error"
            role="alert"
            data-testid={'settings-field-error-' + key}
          >
            {error}
          </p>
        ) : (
          rawErrors?.map((message, index) => (
            <p className="settings-field-error" role="alert" key={id + '-error-' + index}>
              {message}
            </p>
          ))
        )}
        {startup !== undefined ? (
          <p className="settings-field-startup" data-testid={'settings-field-startup-' + key}>
            刚才读到的是 {settingValueText(startup.badValue)}，现在用的是{' '}
            {settingValueText(startup.value)}
          </p>
        ) : null}
      </div>
      <div className="settings-field-control">
        {ui.modified.has(key) && ui.onRestoreKey ? (
          <button
            type="button"
            className="link-btn settings-restore-link"
            data-testid={'settings-restore-' + key}
            onClick={() => ui.onRestoreKey?.(key)}
          >
            恢复
          </button>
        ) : null}
        <SettingsControl
          kind={kind}
          settingKey={key}
          id={id}
          labelId={labelId}
          descriptionId={descriptionId}
          value={formData as unknown}
          schema={schema}
          disabled={disabled || readonly}
          invalid={error !== undefined}
          uiPlugins={ui.plugins}
          onPluginToggle={ui.onTogglePlugin}
          onChange={(next) => onChange(next, fieldPathId.path)}
        />
      </div>
    </div>
  );
}

/** 分组容器：一组一段标题，组内一行一项；三段排版交给 FieldTemplate，这里只管分组。 */
export function SettingsObjectFieldTemplate({ title, properties }: ObjectFieldTemplateProps) {
  const ui = useContext(SettingsUiContext);
  const group = typeof title === 'string' ? title : '';
  const changed = (ui.groupKeys.get(group) ?? []).filter((key) => ui.modified.has(key)).length;
  // 大多数人用不着的项收进组底的「高级」；里面有改过的项就默认展开，免得改了找不着。
  const advanced = properties.filter((property) => definitionOf(property.name)?.advanced === true);
  const advancedOpen = advanced.some((property) => ui.modified.has(property.name));
  return (
    <section className="settings-group" data-group={group === '' ? undefined : group}>
      {group !== '' ? (
        <h2 className="settings-group-title">
          <span>{group}</span>
          {changed > 0 ? (
            <>
              <span
                className="settings-group-modified"
                data-testid={'settings-group-modified-' + group}
              >
                本组已改 {changed} 项
              </span>
              {ui.onRestoreGroup ? (
                <button
                  type="button"
                  className="link-btn settings-restore-group"
                  data-testid={'settings-restore-group-' + group}
                  onClick={() => ui.onRestoreGroup?.(group)}
                >
                  恢复本组默认
                </button>
              ) : null}
            </>
          ) : null}
        </h2>
      ) : null}
      <div className="settings-group-fields">
        {properties
          .filter((property) => definitionOf(property.name)?.advanced !== true)
          .map((property) => (
            <div className="settings-group-row" key={property.name}>
              {property.content}
              {/* 规格 07 第 104 行：开始菜单入口不在时，「什么时候提醒」下面就地给补救入口 */}
              {property.name === 'notify.mode' && ui.notifyWarning !== '' ? (
                <p className="settings-notify-warning">
                  {ui.notifyWarning}
                  <button type="button" className="link-btn" onClick={ui.onPlaceShortcut}>
                    放一个
                  </button>
                </p>
              ) : null}
            </div>
          ))}
        {group === '通用' && ui.onToggleShortcut ? (
          <div className="settings-group-row settings-shortcut-row">
            <div className="settings-field-text">
              <label
                className="settings-field-label"
                id="settings-shortcut-label"
                title="放着才能弹系统通知"
              >
                开始菜单入口
              </label>
              <span className="sr-only" id="settings-shortcut-desc">
                放着才能弹系统通知
              </span>
            </div>
            <div className="settings-field-control">
              <button
                id="settings-shortcut"
                type="button"
                role="switch"
                aria-checked={ui.startMenuPresent}
                aria-labelledby="settings-shortcut-label"
                aria-describedby="settings-shortcut-desc"
                data-testid="settings-shortcut"
                className={'settings-switch' + (ui.startMenuPresent ? ' is-on' : '')}
                onClick={ui.onToggleShortcut}
              >
                <span className="settings-switch-thumb" />
              </button>
            </div>
          </div>
        ) : null}
        {group === '通知' ? (
          <div className="settings-group-row settings-notify-try">
            <div className="settings-field-text">
              <button
                type="button"
                className="btn"
                data-testid="settings-notify-try"
                title="看看提醒长什么样"
                onClick={ui.onTryNotify}
              >
                发一条试试
              </button>
              <span className="settings-notify-result" data-testid="settings-notify-result">
                {ui.notifyResult}
              </span>
            </div>
          </div>
        ) : null}
        {advanced.length > 0 ? (
          <details className="settings-advanced" open={advancedOpen || undefined}>
            <summary className="settings-advanced-summary">
              <FoldLabel label="高级" count={advanced.length} unit="项" />
            </summary>
            {advanced.map((property) => (
              <div className="settings-group-row" key={property.name}>
                {property.content}
              </div>
            ))}
          </details>
        ) : null}
      </div>
    </section>
  );
}

export interface SettingsFormProps {
  readonly declarations: readonly SettingsDeclarationLike[];
  readonly values: Readonly<Record<string, unknown>>;
  /** 只在值合法时回传：坏值被拦下，其余项原样交给上层生效。 */
  readonly onChange?: (values: Readonly<Record<string, unknown>>) => void;
  /** 单项校验拦下的坏值（键 + 消息），给上层定位用。 */
  readonly onRejected?: (rejected: readonly RejectedSetting[]) => void;
  /** 和出厂值不同的项；由设置页按当前值算好，表单只负责显示与挂恢复入口。 */
  readonly modified?: ReadonlySet<string>;
  readonly onRestoreKey?: (key: string) => void;
  readonly onRestoreGroup?: (group: string) => void;
  readonly onRestart?: () => void;
  /** 三级恢复之后外部换了值，表单要重取一遍；只在恢复时变，不干扰打字。 */
  readonly resetToken?: number;
  /** 失焦校验的结果：按编号给每一项自己的提示，坏值留在表单里但不写盘。 */
  readonly fieldErrors?: ReadonlyMap<string, string>;
  readonly onFieldBlur?: (key: string, value: unknown) => void;
  /** 启动时读到的坏值：定位到那一项后写清「读到什么／现在用什么」。 */
  readonly startupProblems?: ReadonlyMap<string, SettingProblem>;
  readonly focusedProblemKey?: string;
  readonly notifyResult?: string;
  readonly onTryNotify?: () => void;
  readonly notifyWarning?: string;
  readonly onPlaceShortcut?: () => void;
  readonly wakeStatus?: string;
  readonly plugins?: readonly { readonly pluginId: string; readonly title: string }[];
  readonly onTogglePlugin?: (pluginIds: readonly string[], disabled: boolean) => void;
  readonly startMenuPresent?: boolean;
  readonly onToggleShortcut?: () => void;
}

/** 统一 Schema 渲染器：整份声明只用一个 RJSF 表单，所有设置项共用同一套三段式模板。 */
export function SettingsForm({
  declarations,
  values,
  onChange,
  onRejected,
  modified,
  onRestoreKey,
  onRestoreGroup,
  onRestart,
  resetToken,
  fieldErrors,
  onFieldBlur,
  startupProblems,
  focusedProblemKey,
  notifyResult,
  onTryNotify,
  notifyWarning,
  onPlaceShortcut,
  wakeStatus,
  plugins,
  onTogglePlugin,
  startMenuPresent,
  onToggleShortcut,
}: SettingsFormProps) {
  const schema = useMemo(() => schemaFromDeclarations(declarations), [declarations]);
  const initialFormData = useMemo(
    () => toFormData(declarations, values),
    // 挂载时取当前值；之后坏值留在表单里显示错误，好值由 onChange 生效，别处改的值由下面按项写进来。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [currentFormData, setCurrentFormData] = useState(initialFormData);
  const formRef = useRef(currentFormData);
  formRef.current = currentFormData;
  const groupKeys = useMemo(
    () =>
      new Map(
        declarations.map(
          (declaration) =>
            [declaration.group, Object.keys(declaration.schema.properties ?? {})] as const,
        ),
      ),
    [declarations],
  );
  const uiValue = useMemo<SettingsUiContextValue>(
    () => ({
      modified: modified ?? EMPTY_MODIFIED,
      groupKeys,
      onRestoreKey,
      onRestoreGroup,
      onRestart,
      fieldErrors: fieldErrors ?? EMPTY_MAP,
      invalidKeys: new Set((fieldErrors ?? EMPTY_MAP).keys()),
      startupProblems: startupProblems ?? EMPTY_PROBLEMS,
      focusedProblemKey: focusedProblemKey ?? '',
      onFieldBlur,
      readingFocus:
        typeof values['reading.lineFocus'] === 'string' ? values['reading.lineFocus'] : 'off',
      notifyResult: notifyResult ?? '',
      onTryNotify,
      notifyWarning: notifyWarning ?? '',
      onPlaceShortcut,
      wakeStatus: wakeStatus ?? '',
      plugins: plugins ?? [],
      onTogglePlugin,
      startMenuPresent: startMenuPresent ?? false,
      onToggleShortcut,
    }),
    [
      modified,
      groupKeys,
      onRestoreKey,
      onRestoreGroup,
      onRestart,
      fieldErrors,
      startupProblems,
      focusedProblemKey,
      onFieldBlur,
      values,
      notifyResult,
      onTryNotify,
      notifyWarning,
      onPlaceShortcut,
      wakeStatus,
      plugins,
      onTogglePlugin,
      startMenuPresent,
      onToggleShortcut,
    ],
  );
  // 恢复后整份重取；普通改动表单自己持有，后端推回来的回声不写回，避免打字被打断。
  const latestRef = useRef({ declarations, values });
  latestRef.current = { declarations, values };
  useEffect(() => {
    setCurrentFormData(toFormData(latestRef.current.declarations, latestRef.current.values));
  }, [resetToken]);
  // 别处改的值（外观面板、另一个窗口、快捷键）推回来时写进表单；表单自己改的回声不写，打字不被打断。
  const pendingRef = useRef<PendingEchoes>(new Map());
  const seenValuesRef = useRef(values);
  useEffect(() => {
    const previous = seenValuesRef.current;
    seenValuesRef.current = values;
    if (previous === values) return;
    const changes = externalChanges(previous, values, pendingRef.current);
    if (Object.keys(changes).length === 0) return;
    setCurrentFormData((form) => withExternalValues(form, changes));
  }, [values]);
  // 依赖设置：加载记忆规则关着时规则文本路径禁用；取自表单当前值，切换即生效。
  const rulesEnabled =
    (currentFormData['memory']?.['memory.loadRules'] ?? values['memory.loadRules']) === true;
  const uiSchema = useMemo(
    () => ({ memory: { 'memory.rulesPath': { 'ui:disabled': !rulesEnabled } } }),
    [rulesEnabled],
  );

  const handleChange = (event: IChangeEvent): void => {
    const raw = event.formData as unknown;
    const formData: Readonly<Record<string, unknown>> =
      typeof raw === 'object' && raw !== null && !Array.isArray(raw)
        ? (raw as Readonly<Record<string, unknown>>)
        : {};
    const before = fromFormData(declarations, formRef.current);
    formRef.current = formData as Record<string, Record<string, unknown>>;
    setCurrentFormData(formRef.current);
    const flat = fromFormData(declarations, formData);
    const { accepted, rejected } = acceptValidSettings(flat);
    recordEmitted(pendingRef.current, before, accepted);
    onChange?.(accepted);
    onRejected?.(rejected);
  };

  return (
    <SettingsUiContext.Provider value={uiValue}>
      <Form
        className="settings-form"
        schema={schema}
        validator={validator}
        uiSchema={uiSchema}
        formData={currentFormData}
        templates={{
          FieldTemplate: SettingsFieldTemplate,
          ObjectFieldTemplate: SettingsObjectFieldTemplate,
        }}
        liveValidate={false}
        showErrorList={false}
        focusOnFirstError={false}
        idPrefix={SETTINGS_ID_PREFIX}
        noHtml5Validate
        onChange={handleChange}
      >
        <div />
      </Form>
    </SettingsUiContext.Provider>
  );
}

/** 选文件：选窗口打不开时在旁边说一句，不让人点了没反应。 */
function FileControl({
  common,
  path,
  onPick,
}: {
  readonly common: Record<string, unknown>;
  readonly path: string;
  readonly onPick: (picked: string) => void;
}) {
  const [problem, setProblem] = useState('');
  return (
    <div className="settings-file-control">
      <button
        {...common}
        type="button"
        className="settings-control settings-file-button"
        onClick={() => {
          setProblem('');
          window.fengApp
            .pickFile()
            .then((picked) => {
              if (picked !== null) onPick(picked);
            })
            .catch((error: unknown) => {
              setProblem(`没打开选文件的窗口：${messageOf(error)}`);
            });
        }}
      >
        选择文件
      </button>
      {path !== '' ? (
        <>
          <span className="settings-file-name" title={path}>
            {fileNameOf(path)}
          </span>
          <button
            type="button"
            className="settings-file-clear"
            aria-label="清除已选文件"
            onClick={() => onPick('')}
          >
            清除
          </button>
        </>
      ) : null}
      {problem === '' ? null : (
        <span className="settings-file-problem" role="alert">
          {problem}
        </span>
      )}
    </div>
  );
}
