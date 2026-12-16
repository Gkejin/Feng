import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { messageOf } from '@host';
import {
  definitionOf,
  validateSettingValue,
  type SettingProblem,
  type SettingsRestoreResult,
  type SettingsRestoreTarget,
} from '@feng/contracts';
import { fixHintFor, settingTitleOf, type RejectedSetting } from '../SettingsForm';
import { modifiedSettingKeys } from './settings-changes';
import { SettingsForm, type SettingsDeclarationLike } from '../SettingsForm';
import { DispatchMembers } from './DispatchMembers';
import { ModelServices } from './ModelServices';
import { THINKING_LEVEL_SETTING_KEY, ThinkingLevelRow } from './ThinkingLevelRow';
import { DispatchRules } from './DispatchRules';
import { ThemeSettings } from './ThemeSettings';
import { requestOpenUsage } from '../status/UsageCard';
import { UpdateRows } from '../update/UpdateRows';
import { LoginItemRow } from './LoginItemRow';
import { SettingsNav } from './SettingsNav';
import { PLUGIN_DETAIL_SETTINGS } from '../plugin-center/model';
import { Slot, useRuntime } from '../../host/react';
import {
  PLUGIN_SETTING_OPEN_COMMANDS,
  pluginOfSettingGroup,
  pluginSettingPlaceText,
  providePluginSettingsForm,
  requestPluginSetting,
} from '../../host/plugin-settings';

// 插件页里的「设置」分区（记忆页、资料库）和这页用同一份表单：装载时交给宿主。
providePluginSettingsForm(SettingsForm);
import { useFocusFence, useOpenerFocus } from '../preview/overlay';
import { PageHead } from '../../host/kit/PageFrame';
import { attachTruncationTitles } from '../../layout';
import './settings-page.css';

/** 路径只留头尾，中段用省略号；完整路径仍保留在元素的悬停提示里。 */
function middleEllipsis(path: string): string {
  if (path.length <= 40) return path;
  return path.slice(0, 22) + '…' + path.slice(-15);
}

/**
 * 搜不到时给的建议词：写设置页上看得到的那几项的名字（字号那项现在叫「界面缩放」）。
 * 只从现有设置项里挑，挑不出就不显示；单测查每个词都还是某一项的名字，改名时跟着改。
 */
export const PREFERRED_SUGGESTIONS = ['界面缩放', '主题', '免打扰'] as const;
const THEME_KEYS = new Set(['theme', 'theme.package', 'theme.custom']);
const FLASH_MS = 1500;

/** 试发失败只按错误码给用户后果话，原始报错不进界面。 */
function notifyFailureReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : '';
  const maybeCode =
    error instanceof Error && 'code' in error ? (error as { code?: unknown }).code : undefined;
  const directCode = typeof maybeCode === 'string' ? maybeCode : '';
  const code =
    directCode ||
    (raw.includes('[PLUGIN_NOT_FOUND]')
      ? 'PLUGIN_NOT_FOUND'
      : raw.includes('[COMMAND_TIMEOUT]')
        ? 'COMMAND_TIMEOUT'
        : raw.includes('[BASE_NOT_READY]') || raw.includes('[BASE_DISCONNECTED]')
          ? 'BASE_DISCONNECTED'
          : '');
  if (code === 'BASE_NOT_READY' || code === 'BASE_DISCONNECTED') {
    return '没能试发提醒：风的后台还没连上，稍等一会儿再点「发一条试试」';
  }
  if (code === 'COMMAND_TIMEOUT') {
    return '没能试发提醒：等了太久没回话，再点一次「发一条试试」';
  }
  if (code === 'PLUGIN_NOT_FOUND') {
    return '没能试发提醒：风的提醒功能暂时用不了，重启风再试';
  }
  return '没能试发提醒：系统提醒暂时用不了。看看系统的通知开着没有，再点「发一条试试」';
}

/** 免打扰跨夜：结束早于开始也算在时段里，和壳侧判定一致。 */
function isQuietNow(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (match === null) return false;
  const minute = new Date().getHours() * 60 + new Date().getMinutes();
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  return start <= end ? minute >= start && minute < end : minute >= start || minute < end;
}

/** 成员组由派活配置.json 支撑，不在通用声明的 schema 里，搜索单列。 */
export const DISPATCH_INDEX = [
  // 订阅额度不在设置里改，在底栏「用量」里看：排最前，搜「额度」第一项落到这里，点了打开用量浮层。
  {
    key: 'usage.quota',
    groupName: '模型服务',
    name: '订阅额度',
    aliases: ['额度', '5 小时额度', '周额度', '还剩多少', '额度用完'],
  },
  {
    key: 'dispatch.feng.limit',
    groupName: '成员',
    name: '同时最多干几件',
    aliases: ['并发上限', '风上限', '风并发', '风的并发上限'],
  },
  {
    key: 'dispatch.feng.rest',
    groupName: '成员',
    name: '定时休息',
    aliases: ['定时暂停接活', '风休息', '风休息时间', '风的休息'],
  },
  {
    key: 'dispatch.feng.mcp',
    groupName: '成员',
    name: '外部工具',
    aliases: ['MCP', 'MCP 服务器', '风的工具', '联网搜索', '看图', 'deepwiki'],
  },
  {
    key: 'dispatch.feng.rules',
    groupName: '成员',
    name: '风的系统提示词',
    aliases: ['风的规矩', '风的固定规矩', '系统提示词', '风的提示词', '固定规矩'],
  },
  {
    key: 'dispatch.feng.magpie',
    groupName: 'Magpie 换模型',
    name: '插件文件夹位置',
    aliases: [
      'Magpie 换模型',
      '用 Magpie 换模型',
      '接进 Magpie',
      'Magpie',
      'Magpie 插件',
      '风的模型',
      '给风换模型',
    ],
  },
  {
    key: 'dispatch.chatDefaultTarget',
    groupName: '分工规则',
    name: '没点名时发给',
    aliases: ['默认发给', '默认对象', '默认成员', '没点名', '没 @ 时发给谁', '不点名发给谁'],
  },
  {
    key: 'dispatch.rules',
    groupName: '分工规则',
    name: '先派给谁、用哪个模型',
    aliases: ['分工规则', '派活规则', '成员擅长', '模型路由', '派活预检'],
  },
  {
    key: 'dispatch.marvis.limit',
    groupName: '成员',
    name: '同时最多干几件',
    aliases: ['并发上限', 'Marvis上限', 'Marvis并发'],
  },
  {
    key: 'dispatch.marvis.rest',
    groupName: '成员',
    name: '定时休息',
    aliases: ['Marvis休息', 'Marvis休息时间'],
  },
  {
    key: 'models.services',
    groupName: '模型服务',
    name: '添加服务',
    aliases: [
      '自己接入的模型',
      '第三方模型',
      '接入模型',
      '服务商',
      'API 密钥',
      'Anthropic',
      'OpenAI',
    ],
  },
  {
    key: 'butler.model',
    groupName: '模型服务',
    name: '主会话用的模型',
    aliases: ['管家模型', '管家服务商', '主会话模型'],
  },
  {
    key: 'feng.model',
    groupName: '模型服务',
    name: '风用的模型',
    aliases: ['风的模型', '风成员模型', '路由组'],
  },
  {
    key: 'feng.thinkingLevel',
    groupName: '模型服务',
    name: '思考程度',
    aliases: ['思考深度', '推理强度', '思考档', '想多深'],
  },
  {
    key: 'knowledge.chatModel',
    groupName: '模型服务',
    name: '资料库主力模型',
    aliases: ['资料库模型', '问答模型', '补词重排', '知识问答模型'],
  },
  {
    key: 'knowledge.embeddingModel',
    groupName: '模型服务',
    name: '资料库按意思找用的模型',
    aliases: ['按意思找', '知识问答按意思找用的模型', '嵌入模型', '向量模型'],
  },
  // 风改自己的两处：各有专门的界面，不在通用声明里，搜索单列。
  {
    key: 'theme.custom',
    groupName: '外观',
    name: '自己的主题',
    aliases: ['自定义主题', '主题文件夹', '配色文件', '改颜色'],
  },
  {
    key: 'plugins.userApproved',
    groupName: '通用',
    name: '数据文件夹里的插件',
    aliases: ['自己的插件', '插件文件夹', '装插件', '风做的插件'],
  },
] as const;

export interface IndexItem {
  readonly key: string;
  readonly groupName: string;
  readonly name: string;
  readonly aliases: readonly string[];
  /** 搬进插件自己页里的项：归哪个插件；还在设置页里的没有这一项。 */
  readonly pluginId?: string;
  /** 搬进插件中心的项（插件开关、数据文件夹里的插件）。 */
  readonly inPluginCenter?: true;
}

/**
 * 整张搬进插件中心的设置项：设置页不再渲染，搜到时指向插件中心。
 * Magpie 换模型那一项跟着插件搬进插件中心的详情（走查 60）。
 */
const PLUGIN_CENTER_KEYS: readonly string[] = [
  'plugins.disabled',
  'plugins.userApproved',
  'dispatch.feng.magpie',
];

/** 声明里去掉搬进插件中心的项；去掉以后空了的组也不留。 */
function withoutPluginCenterKeys(
  declarations: readonly SettingsDeclarationLike[],
): readonly SettingsDeclarationLike[] {
  return declarations
    .map((declaration) => ({
      ...declaration,
      schema: {
        ...declaration.schema,
        properties: Object.fromEntries(
          Object.entries(declaration.schema.properties ?? {}).filter(
            ([key]) => !PLUGIN_CENTER_KEYS.includes(key),
          ),
        ),
      },
    }))
    .filter((declaration) => Object.keys(declaration.schema.properties ?? {}).length > 0);
}

/**
 * 设置搜索的索引：专门界面那几项在前，声明里的每一项跟在后面。
 * 搬进插件页的组（记忆、资料库）照样进索引，带上归哪个插件，结果行据此写去哪找。
 */
export function settingsIndex(
  declarations: readonly SettingsDeclarationLike[],
): readonly IndexItem[] {
  return [
    ...DISPATCH_INDEX.map((item) =>
      PLUGIN_CENTER_KEYS.includes(item.key) ? { ...item, inPluginCenter: true as const } : item,
    ),
    ...declarations.flatMap((declaration) =>
      Object.keys(declaration.schema?.properties ?? {}).map((key) => {
        const definition = definitionOf(key);
        const pluginId = pluginOfSettingGroup(declaration.id);
        return {
          key,
          groupName: declaration.group,
          name: settingTitleOf(key),
          aliases: definition?.aliases ?? [],
          ...(pluginId === '' ? {} : { pluginId }),
          ...(PLUGIN_CENTER_KEYS.includes(key) ? { inPluginCenter: true as const } : {}),
        };
      }),
    ),
  ];
}

/** 不在这页上的项：搬进了插件自己的页，或搬进了插件中心。 */
function isMoved(item: IndexItem): boolean {
  return item.pluginId !== undefined || item.inPluginCenter === true;
}

/** 设置值里停用的插件编号。 */
function disabledPlugins(values: Readonly<Record<string, unknown>>): readonly string[] {
  const list = values['plugins.disabled'];
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
}

/** 搜索按名称、别名和组名命中（不分大小写），照索引里的先后排；空词不命中。 */
export function searchHits(index: readonly IndexItem[], query: string): readonly IndexItem[] {
  const term = query.trim().toLowerCase();
  if (term === '') return [];
  return index.filter((item) =>
    [item.name, ...item.aliases, item.groupName].some((text) => text.toLowerCase().includes(term)),
  );
}

/**
 * 搜索时这页留下哪些：命中、又还在这页上的设置项。没在搜、或一项都没命中（那时出「没找到」），回 null 表示全显示。
 * 整块自画的节（成员、分工规则、模型服务、外观主题、Magpie）按里头有没有命中的项决定留不留；
 * 插件带来的节、恢复默认和关于这类搜不到的，搜索时一律收起，清空搜索再出来。
 */
export function searchShownKeys(
  index: readonly IndexItem[],
  query: string,
): ReadonlySet<string> | null {
  const hits = searchHits(index, query);
  if (hits.length === 0) return null;
  return new Set(hits.filter((item) => !isMoved(item)).map((item) => item.key));
}

/** 搜索时某一整块节留不留：没在搜都留；在搜时它管的项有一项命中才留。 */
function sectionShown(shown: ReadonlySet<string> | null, keys: Iterable<string>): boolean {
  if (shown === null) return true;
  for (const key of keys) if (shown.has(key)) return true;
  return false;
}

/**
 * 主题那块（主题包、明暗、自己的主题）留不留（复审 R17）：看过滤前有没有外观这组，不看过滤后的。
 * theme.custom 只在搜索索引里、外观声明把它藏着，搜它的别名时过滤后的外观组是空的，以前整块就不画了。
 * 「只看我改过的」开着时，主题这几项要有改过的才留。
 */
export function themeSectionShown(options: {
  readonly hasAppearance: boolean;
  readonly shownKeys: ReadonlySet<string> | null;
  readonly onlyModified: boolean;
  readonly modified: ReadonlySet<string>;
}): boolean {
  if (!options.hasAppearance) return false;
  if (!sectionShown(options.shownKeys, THEME_KEYS)) return false;
  if (!options.onlyModified) return true;
  for (const key of THEME_KEYS) if (options.modified.has(key)) return true;
  return false;
}

/** 自画的节各管哪几项：照 DISPATCH_INDEX 的组名分。 */
function dispatchKeysOf(groupName: string, except: readonly string[] = []): readonly string[] {
  return DISPATCH_INDEX.filter(
    (item) => item.groupName === groupName && !except.includes(item.key),
  ).map((item) => item.key);
}

export interface SettingsPageProps {
  readonly values: Readonly<Record<string, unknown>>;
  /** 当前版本号，只在「关于」区块显示。 */
  readonly version: string;
  /** 深链 #/settings/<id> 的 id；为 null 时不定位。 */
  readonly deepLinkId: string | null;
  readonly onClose: () => void;
  readonly onChange: (values: Readonly<Record<string, unknown>>) => void;
  readonly onRestore: (target: SettingsRestoreTarget) => Promise<SettingsRestoreResult>;
  readonly onRestart: () => Promise<boolean>;
  readonly securityOff: boolean;
  readonly onSecurityReenable: () => void;
  /** 启动时从盘上读到的坏值，已经退回上一个能用的值。 */
  readonly startupProblems: readonly SettingProblem[];
  /** 打开插件中心整页：搜到插件开关、或搬走的设置所在插件关着时用。 */
  readonly onOpenPluginCenter?: () => void;
  /** 打开「边看边改」面板：设置页先收起，面板贴在窗口一侧。 */
  readonly onOpenDesignPanel?: () => void;
  readonly startMenuPresent: boolean;
  readonly onToggleShortcut: () => void;
  readonly onOpenLogin: (member: 'claude' | 'codex') => void;
}

/** S09 设置页骨架：全屏单列、顶部搜索、别名定位、深链直达。渲染器沿用 S08。 */
export function SettingsPage({
  values,
  version,
  deepLinkId,
  onClose,
  onChange,
  onRestore,
  onRestart,
  securityOff,
  onSecurityReenable,
  startupProblems,
  onOpenPluginCenter,
  onOpenDesignPanel,
  startMenuPresent,
  onToggleShortcut,
  onOpenLogin,
}: SettingsPageProps) {
  const [declarations, setDeclarations] = useState<readonly SettingsDeclarationLike[]>([]);
  const [query, setQuery] = useState('');
  const [matchCount, setMatchCount] = useState<number | null>(null);
  const [onlyModified, setOnlyModified] = useState(false);
  const lastTerm = useRef('');
  const [snapshotPath, setSnapshotPath] = useState('');
  const [restoreError, setRestoreError] = useState('');
  const [restoreEpoch, setRestoreEpoch] = useState(0);
  const [rejected, setRejected] = useState<readonly RejectedSetting[]>([]);
  const [focusedProblemKey, setFocusedProblemKey] = useState('');
  const [notifyResult, setNotifyResult] = useState('');
  const [notifyToast, setNotifyToast] = useState('');
  const [notifyWarning, setNotifyWarning] = useState('');
  const [activeMembers, setActiveMembers] = useState<readonly string[]>([]);
  const [aboutPaths, setAboutPaths] = useState<{ program: string; data: string; logs: string }>({
    program: '',
    data: '',
    logs: '',
  });
  const toastTimer = useRef<number | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const flashTimer = useRef<number | null>(null);

  // 一打开焦点进搜索框，关上还给打开前的地方；开着时 Tab 不往背后跑，标题栏的窗口按钮照常能到。
  useOpenerFocus(searchRef);
  // 左栏常驻：焦点可以去左栏（点对话回到对话），只拦漏到中栏背后的。
  useFocusFence(rootRef, searchRef, '.titlebar, .col-left');

  // 窗口窄了成员名、左侧目录会被截断：指针移上去时截断了才补悬停全名。
  useEffect(() => {
    const root = rootRef.current;
    return root === null
      ? undefined
      : attachTruncationTitles(root, '.settings-member-name, .settings-nav-item');
  }, []);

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

  const index = useMemo(() => settingsIndex(declarations), [declarations]);

  /** 滚到那一项并闪一下；moveFocus 为假时只滚不抢焦点（边打字边搜，字不能打进别的框）。 */
  const locate = useCallback((key: string, moveFocus = true) => {
    const root = rootRef.current;
    if (root === null) return;
    // 「section:<节名>」按节标题找：没有专门设置键的节（插件带来的那几节）从插件中心「去看看」过来用。
    const target = key.startsWith('section:')
      ? (Array.from(root.querySelectorAll<HTMLElement>('.settings-scroll h2')).find(
          (heading) => heading.textContent?.trim() === key.slice('section:'.length),
        ) ?? null)
      : root.querySelector<HTMLElement>('[data-settings-key="' + key + '"]');
    if (target === null) return;
    // 收在「高级」里的项先展开再滚过去。
    const fold = target.closest('details');
    if (fold !== null) fold.open = true;
    target.scrollIntoView({ behavior: 'auto', block: 'center' });
    // 深链落点常在长组中部：组标题会被吸顶搜索栏压住，额外让出吸顶栏的高度。
    const sticky = root.querySelector<HTMLElement>('.settings-sticky');
    const groupTitle = target
      .closest<HTMLElement>('.settings-group')
      ?.querySelector<HTMLElement>('.settings-group-title');
    if (sticky !== null && groupTitle !== null && groupTitle !== undefined) {
      const overlap =
        sticky.getBoundingClientRect().bottom - groupTitle.getBoundingClientRect().top;
      if (overlap > 0) root.scrollTop -= overlap + 8;
    }
    // 「去改上限」落点就是数字输入框；主题卡落点是单选按钮，跳过去后都能直接改。
    // 一项里有好几个按钮时，标了 data-deeplink-focus 的那个接焦点（比如关面板回来落在「边看边改」上）。
    if (moveFocus && key.startsWith('section:')) {
      // 按节标题找到的：焦点落在标题上（标题本来不接焦点，临时让它接一次）。
      if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    } else if (moveFocus) {
      (
        target.querySelector<HTMLElement>('[data-deeplink-focus]') ??
        target.querySelector<HTMLElement>('input, select, button')
      )?.focus({ preventScroll: true });
    }
    target.classList.remove('is-flash');
    // 强制回流：连续命中同一项时动画也能重新播一遍。
    void target.offsetWidth;
    target.classList.add('is-flash');
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => {
      target.classList.remove('is-flash');
      flashTimer.current = null;
    }, FLASH_MS);
  }, []);

  useEffect(
    () => () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    },
    [],
  );

  const modified = useMemo(() => modifiedSettingKeys(values), [values]);

  // 搜索按名称与别名命中，命中后滚到第一项并闪一下，焦点留在搜索框；回车才跳进那一项去改。没命中给三条建议。
  useEffect(() => {
    const term = query.trim().toLowerCase();
    if (term === '') {
      lastTerm.current = '';
      setMatchCount(null);
      return;
    }
    const hits = searchHits(index, term);
    setMatchCount(hits.length);
    if (hits.length === 0) return;
    // 「只看我改过的」开着、搜到的都被筛掉了：换了搜索词时先关掉筛选，不然说找到了却不滚也不定位。
    const termChanged = lastTerm.current !== term;
    lastTerm.current = term;
    if (termChanged && onlyModified && !hits.some((item) => modified.has(item.key))) {
      setOnlyModified(false);
    }
    // 搬进插件页的项不在这页上：滚到第一个还在这页的；全是搬走的就不滚，看上面那几行。
    const first = hits.find((item) => !isMoved(item));
    if (first === undefined) return;
    const frame = window.requestAnimationFrame(() => locate(first.key, false));
    return () => window.cancelAnimationFrame(frame);
  }, [query, index, locate, onlyModified, modified]);

  // 深链：#/settings/<id> 打开后直接定位到那一项。成员组异步读配置，多给一帧。
  useEffect(() => {
    if (deepLinkId === null || declarations.length === 0) return;
    const frame = window.requestAnimationFrame(() => locate(deepLinkId));
    return () => window.cancelAnimationFrame(frame);
  }, [deepLinkId, declarations, locate]);

  // 成员单独渲染；记忆、资料库这些插件的设置组搬进了插件自己的页（插件中心规格 3.6），这页不再出。
  // 插件开关和数据文件夹里的插件整张搬进了插件中心（插件中心规格 3.6 最后一行）。
  const formDeclarations = withoutPluginCenterKeys(
    declarations.filter(
      (declaration) => declaration.id !== 'members' && pluginOfSettingGroup(declaration.id) === '',
    ),
  );
  const runtime = useRuntime();
  const disabled = disabledPlugins(values);
  const movedHits = searchHits(index, query).filter(isMoved);
  /** 点了搬走的那一项：插件开着就收起设置、打开那张页并定位；关着（或打不开）就去插件开关那里。 */
  const openMoved = (item: IndexItem): void => {
    if (item.inPluginCenter === true) {
      onOpenPluginCenter?.();
      return;
    }
    const pluginId = item.pluginId ?? '';
    const command = PLUGIN_SETTING_OPEN_COMMANDS[pluginId];
    if (!disabled.includes(pluginId) && command !== undefined) {
      requestPluginSetting(pluginId, item.key);
      if (runtime.runCommand(command)) {
        onClose();
        return;
      }
      requestPluginSetting('', '');
    }
    // 插件关着（或打不开）：去插件中心把它打开。
    onOpenPluginCenter?.();
  };
  const suggestions = PREFERRED_SUGGESTIONS.filter((term) =>
    index.some((item) => item.name === term),
  );

  // 搜索也是过滤器：只留命中的项和它们所在的小节，清空搜索恢复全部（2026-12-14 真机走查：只跳过去不藏，一屏还是一大堆）。
  const shownKeys = useMemo(() => searchShownKeys(index, query), [index, query]);
  // 「只看我改过的」也是过滤器：只留含已改项的组与项；两个一起开时两样都要满足。
  const visibleDeclarations = useMemo(() => {
    if (!onlyModified && shownKeys === null) return formDeclarations;
    return formDeclarations
      .map((declaration) => ({
        ...declaration,
        schema: {
          ...declaration.schema,
          properties: Object.fromEntries(
            Object.entries(declaration.schema.properties ?? {}).filter(
              ([key]) =>
                (!onlyModified || modified.has(key)) && (shownKeys === null || shownKeys.has(key)),
            ),
          ),
        },
      }))
      .filter((declaration) => Object.keys(declaration.schema.properties ?? {}).length > 0);
  }, [formDeclarations, onlyModified, modified, shownKeys]);

  // 主题两项由 ThemeSettings 渲染；阅读项仍走统一 SettingsForm，组顺序与恢复范围不变。
  const appearanceIndex = formDeclarations.findIndex((item) => item.id === 'appearance');
  const leadingIds = new Set(
    appearanceIndex < 0
      ? []
      : formDeclarations.slice(0, appearanceIndex).map((declaration) => declaration.id),
  );
  const trailingIds = new Set(
    appearanceIndex < 0
      ? formDeclarations.map((declaration) => declaration.id)
      : formDeclarations.slice(appearanceIndex + 1).map((declaration) => declaration.id),
  );
  const leadingDeclarations = visibleDeclarations.filter((item) => leadingIds.has(item.id));
  const trailingDeclarations = visibleDeclarations.filter((item) => trailingIds.has(item.id));
  const appearanceDeclaration = visibleDeclarations.find((item) => item.id === 'appearance');
  const appearanceReadingDeclarations = useMemo(() => {
    if (appearanceDeclaration === undefined) return [];
    const properties = Object.fromEntries(
      Object.entries(appearanceDeclaration.schema.properties ?? {}).filter(
        ([key]) => !THEME_KEYS.has(key),
      ),
    );
    if (Object.keys(properties).length === 0) return [];
    return [
      {
        ...appearanceDeclaration,
        group: '',
        schema: { ...appearanceDeclaration.schema, properties },
      },
    ];
  }, [appearanceDeclaration]);

  const startupByKey = useMemo(
    () => new Map(startupProblems.map((problem) => [problem.key, problem] as const)),
    [startupProblems],
  );
  const fieldErrors = useMemo(
    () => new Map(rejected.map((item) => [item.key, item.message] as const)),
    [rejected],
  );
  // 主界面横幅的「定位」走深链进来，那一项要把坏值与现值写清楚。
  useEffect(() => {
    if (deepLinkId !== null && startupByKey.has(deepLinkId)) setFocusedProblemKey(deepLinkId);
  }, [deepLinkId, startupByKey]);
  const validateField = useCallback((key: string, value: unknown): void => {
    const verdict = validateSettingValue(key, value);
    setRejected((current) => {
      const rest = current.filter((item) => item.key !== key);
      return verdict.ok ? rest : [...rest, { key, message: fixHintFor(key, verdict.message) }];
    });
  }, []);
  // 开始菜单入口不在时系统通知弹不出来，给就地补救入口。
  useEffect(() => {
    let active = true;
    void window.fengApp
      .getPortableState()
      .then((state) => {
        if (active) {
          if (state.startMenu !== 'present') {
            setNotifyWarning('这台电脑上没放开始菜单入口，系统通知弹不出来');
          }
          setAboutPaths({
            program: state.programRoot,
            data: state.dataRoot.replace(/[\\/]+$/, ''),
            logs: state.logsDir,
          });
        }
      })
      .catch(() => {
        // 取不到便携状态时先不提示，设置页其余部分照常用。
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const sync = (): void => {
      void window.fengApp
        .getWakeLockStatus()
        .then((status) => {
          if (active) setActiveMembers(status.activeMembers);
        })
        .catch(() => {
          // 基座暂时读不到状态时保持上一次的值，下一拍再试。
        });
    };
    sync();
    const timer = window.setInterval(sync, 400);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  /** 页顶提示条闪 6 秒：点了没做成的动作在这里说原因，不让人以为没反应。 */
  const flash = useCallback((text: string): void => {
    setNotifyToast(text);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setNotifyToast('');
      toastTimer.current = null;
    }, 6000);
  }, []);

  const wakeEnabled = values['wakeLock.enabled'] === true;
  const wakeStatus = !wakeEnabled
    ? '现在：电脑照常睡'
    : activeMembers.length > 0
      ? '现在：' + activeMembers.length + ' 个成员在干活，电脑不会睡'
      : '现在：都空闲，电脑照常睡';

  const placeShortcut = useCallback(() => {
    void window.fengApp.placeStartMenuShortcut().then((result) => {
      if (result.ok) setNotifyWarning('');
    });
  }, []);

  const tryNotify = useCallback(() => {
    const mode = values['notify.mode'];
    const background = !document.hasFocus();
    void (async () => {
      try {
        await window.fengApp.firePluginTestEvent('sample/notify', {
          title: '试试的提醒',
          body: '这是一条试试的提醒',
          taskComplete: false,
        });
        // 壳侧同一套判定（永不 / 后台才弹 / 免打扰），测试环境只记假通知，不真弹。
        // 没弹的原因按判定顺序说：永不在前，窗口在前面挡住「只在后台提醒」其次，最后才是免打扰。
        const blockedReason =
          mode === 'never'
            ? '没弹：设成了从不'
            : mode === 'background' && !background
              ? '没弹：设成了只在后台提醒，现在窗口正开在前面'
              : isQuietNow(values['notify.quietHours'])
                ? '没弹：现在是免打扰时段'
                : '';
        setNotifyResult(
          blockedReason !== ''
            ? blockedReason
            : values['notify.sound'] === true
              ? '弹了系统通知，响了一声'
              : '弹了系统通知，没响',
        );
        setNotifyToast('这是一条试试的提醒');
        if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
        toastTimer.current = window.setTimeout(() => {
          setNotifyToast('');
          toastTimer.current = null;
        }, 6000);
      } catch (error: unknown) {
        const reason = notifyFailureReason(error);
        setNotifyResult(reason);
        setNotifyToast(reason);
        if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
        toastTimer.current = window.setTimeout(() => {
          setNotifyToast('');
          toastTimer.current = null;
        }, 6000);
      }
    })();
  }, [values]);

  const locateProblem = useCallback(
    (problem: SettingProblem): void => {
      setFocusedProblemKey(problem.key);
      locate(problem.key);
    },
    [locate],
  );

  const runRestore = useCallback(
    async (
      target: SettingsRestoreTarget,
      announce = false,
    ): Promise<SettingsRestoreResult | null> => {
      try {
        const result = await onRestore(target);
        setRestoreError('');
        setRestoreEpoch((epoch) => epoch + 1);
        if (announce) setSnapshotPath(result.snapshotPath);
        else if ('from' in target) setSnapshotPath('');
        return result;
      } catch (cause: unknown) {
        setRestoreError(messageOf(cause));
        return null;
      }
    },
    [onRestore],
  );

  const renderSettingsForm = (items: readonly SettingsDeclarationLike[]) =>
    items.length === 0 ? null : (
      <SettingsForm
        key={'settings-' + items.map((item) => item.id).join(',') + '-' + restoreEpoch}
        declarations={items}
        values={values}
        onChange={onChange}
        modified={modified}
        onRestoreKey={(key) => {
          void runRestore({ scope: 'key', key });
        }}
        onRestoreGroup={(group) => {
          void runRestore({ scope: 'group', group });
        }}
        onRestart={() => {
          void onRestart();
        }}
        resetToken={restoreEpoch}
        fieldErrors={fieldErrors}
        onFieldBlur={validateField}
        startupProblems={startupByKey}
        focusedProblemKey={focusedProblemKey}
        notifyResult={notifyResult}
        onTryNotify={tryNotify}
        notifyWarning={notifyWarning}
        onPlaceShortcut={placeShortcut}
        wakeStatus={wakeStatus}
        startMenuPresent={startMenuPresent}
        onToggleShortcut={onToggleShortcut}
      />
    );

  return (
    <div className="settings-page" role="dialog" aria-label="设置" ref={rootRef}>
      {/* 页头（和别的整页同一套）与搜索合成一个吸顶区；搜索框和内容列共用同一条内容宽度。 */}
      <div className="settings-sticky">
        <PageHead title="设置" onClose={onClose} closeLabel="关闭设置" />
        <div className="settings-inner">
          <div className="settings-searchbar">
            <div className="settings-search-wrap">
              <svg className="settings-search-icon" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="M16.5 16.5L21 21" />
              </svg>
              <input
                ref={searchRef}
                className="settings-search"
                type="search"
                data-testid="settings-search"
                aria-label="搜索设置"
                aria-keyshortcuts="Control+F"
                placeholder="搜索设置"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  const hits = searchHits(index, query);
                  const first = hits.find((item) => !isMoved(item));
                  event.preventDefault();
                  if (first !== undefined) locate(first.key);
                  else if (hits[0] !== undefined) openMoved(hits[0]);
                }}
              />
              {query !== '' ? (
                <button
                  type="button"
                  className="settings-search-clear"
                  data-testid="settings-search-clear"
                  aria-label="清空搜索"
                  onClick={() => setQuery('')}
                >
                  清空
                </button>
              ) : null}
            </div>
            {matchCount !== null && matchCount > 0 ? (
              <span className="settings-match-count" data-testid="settings-match-count">
                找到 {matchCount} 项，回车跳到第一项
              </span>
            ) : null}
            <button
              type="button"
              className="settings-modified-toggle"
              data-testid="settings-only-modified"
              aria-pressed={onlyModified}
              onClick={() => setOnlyModified((current) => !current)}
            >
              {/* 规格 05 第 378 行：计数为零不显示 */}
              只看我改过的{modified.size > 0 ? ` ${String(modified.size)}` : ''}
            </button>
          </div>
          {startupProblems.length > 0 ? (
            <div className="settings-startup-banner" role="alert">
              有 {startupProblems.length} 项设置读出来不对，已退回上次能用的值
              {/* 按钮写设置项的名字：好几项时并排一串「定位」，看和读屏都分不清哪个对哪项。 */}
              {startupProblems.map((problem) => (
                <button
                  key={problem.key}
                  type="button"
                  className="link-btn"
                  data-testid={'settings-bad-locate-' + problem.key}
                  onClick={() => locateProblem(problem)}
                >
                  {settingTitleOf(problem.key)}
                </button>
              ))}
            </div>
          ) : null}
          {rejected.length > 0 ? (
            <div
              className="settings-error-summary"
              role="alert"
              data-testid="settings-error-summary"
            >
              <span>没能保存这 {rejected.length} 项设置，点名字跳过去看原因：</span>
              {rejected.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className="link-btn"
                  data-testid={'settings-error-link-' + item.key}
                  onClick={() => locate(item.key)}
                >
                  {settingTitleOf(item.key)}
                </button>
              ))}
            </div>
          ) : null}
          {securityOff ? (
            <div className="settings-security-banner" role="status">
              危险动作现在不拦了，删文件、改系统都会直接做
              <button type="button" className="link-btn" onClick={onSecurityReenable}>
                重新打开
              </button>
            </div>
          ) : null}
          {restoreError !== '' ? (
            <p className="settings-field-error" role="alert">
              没能恢复：{restoreError}
            </p>
          ) : null}
          {snapshotPath !== '' ? (
            <div className="settings-restore-bar" role="status" data-testid="settings-restore-bar">
              {/* 整条路径只放悬停提示：正文露本机绝对路径，普通使用者看不懂也用不上。 */}
              <span title={snapshotPath}>
                已恢复全部默认，原来的设置另存了一份，点「还原」能换回来
              </span>
              <button
                type="button"
                className="link-btn"
                data-testid="settings-snapshot-restore"
                onClick={() => {
                  void runRestore({ from: snapshotPath });
                }}
              >
                还原
              </button>
              <button type="button" className="link-btn" onClick={() => setSnapshotPath('')}>
                关上
              </button>
            </div>
          ) : null}
        </div>
      </div>
      {notifyToast !== '' ? (
        <div className="settings-try-toast" role="status" data-testid="settings-try-toast">
          {notifyToast}
        </div>
      ) : null}
      <SettingsNav rootRef={rootRef} />
      <div className="settings-scroll">
        <div className="settings-inner">
          {matchCount === 0 ? (
            <div className="settings-no-result" data-testid="settings-no-result">
              <p className="settings-no-result-text">没有找到相关设置，试试：</p>
              <div className="settings-suggestions">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    className="settings-suggestion"
                    onClick={() => setQuery(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {matchCount === 0 ? null : declarations.length === 0 ? (
            <p className="settings-loading">设置项加载中…</p>
          ) : (
            <>
              {movedHits.length === 0 ? null : (
                <div className="settings-moved-hits" data-testid="settings-moved-hits">
                  {movedHits.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className="settings-memory-entry"
                      data-testid="settings-moved-hit"
                      onClick={() => openMoved(item)}
                    >
                      <span>{`${item.groupName} › ${item.name}`}</span>
                      <span>
                        {item.inPluginCenter === true
                          ? '在插件中心'
                          : pluginSettingPlaceText(
                              item.pluginId ?? '',
                              !disabled.includes(item.pluginId ?? ''),
                            )}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {sectionShown(shownKeys, [
                ...dispatchKeysOf('成员'),
                ...index.filter((item) => item.groupName === '成员').map((item) => item.key),
              ]) ? (
                <DispatchMembers deepLinkId={deepLinkId} onOpenLogin={onOpenLogin} />
              ) : null}
              {sectionShown(shownKeys, dispatchKeysOf('分工规则')) ? <DispatchRules /> : null}
              {sectionShown(shownKeys, dispatchKeysOf('模型服务', ['usage.quota'])) ? (
                <ModelServices
                  thinking={
                    <ThinkingLevelRow
                      value={values[THINKING_LEVEL_SETTING_KEY]}
                      modified={modified.has(THINKING_LEVEL_SETTING_KEY)}
                      onChange={(level) => onChange({ [THINKING_LEVEL_SETTING_KEY]: level })}
                      onRestore={() => {
                        void runRestore({ scope: 'key', key: THINKING_LEVEL_SETTING_KEY });
                      }}
                    />
                  }
                />
              ) : null}
              {sectionShown(shownKeys, ['usage.quota']) ? (
                <button
                  type="button"
                  className="settings-memory-entry"
                  data-settings-key="usage.quota"
                  data-testid="settings-usage-entry"
                  onClick={() => {
                    onClose();
                    // 设置收起、焦点回去之后再开浮层，免得浮层一开就被焦点移走收掉。
                    window.setTimeout(() => requestOpenUsage(), 0);
                  }}
                >
                  <span>订阅额度</span>
                  <span>在底栏「用量」里看</span>
                </button>
              ) : null}
              {renderSettingsForm(leadingDeclarations)}
              {!themeSectionShown({
                hasAppearance: appearanceIndex >= 0,
                shownKeys,
                onlyModified,
                modified,
              }) ? null : (
                <ThemeSettings
                  values={values}
                  modified={modified}
                  onChange={onChange}
                  onRestoreKey={(key) => {
                    void runRestore({ scope: 'key', key });
                  }}
                  onRestoreGroup={() => {
                    void runRestore({ scope: 'group', group: '外观' });
                  }}
                  fieldErrors={fieldErrors}
                  startupProblems={startupByKey}
                  focusedProblemKey={focusedProblemKey}
                  {...(onOpenDesignPanel === undefined ? {} : { onOpenDesignPanel })}
                />
              )}
              <div className="settings-theme-reading">
                {renderSettingsForm(appearanceReadingDeclarations)}
              </div>
              {renderSettingsForm(trailingDeclarations)}
              {shownKeys === null ? (
                <>
                  {/* 插件自己的设置（Magpie 换模型、清理帮手对话）在插件中心各插件详情里，这里不画（走查 60）。 */}
                  <Slot name="settings.section" except={PLUGIN_DETAIL_SETTINGS} />
                  <section className="settings-about" data-testid="settings-about">
                    <h2 className="settings-about-title">关于与更新</h2>
                    <dl className="settings-about-list">
                      <UpdateRows
                        fallbackVersion={version}
                        mode={values['update.mode'] === 'manual' ? 'manual' : 'auto'}
                        onEditSource={() => locate('update.source')}
                      />
                      <LoginItemRow />
                      {[
                        {
                          label: '程序文件夹',
                          path: aboutPaths.program,
                          testId: 'settings-about-program',
                        },
                        {
                          label: '数据文件夹',
                          path: aboutPaths.data,
                          testId: 'settings-about-data',
                        },
                        {
                          label: '日志文件夹',
                          path: aboutPaths.logs,
                          testId: 'settings-about-logs',
                        },
                      ].map((row) => (
                        <div className="settings-about-row" key={row.testId}>
                          <dt>{row.label}</dt>
                          <dd>
                            <span className="settings-about-path" title={row.path}>
                              {row.path === '' ? '现在读不到' : middleEllipsis(row.path)}
                            </span>
                            <button
                              type="button"
                              className="link-btn"
                              data-testid={
                                'settings-about-open-' + row.testId.slice('settings-about-'.length)
                              }
                              disabled={row.path === ''}
                              onClick={() => {
                                const open =
                                  row.testId === 'settings-about-logs'
                                    ? window.fengApp
                                        .openLogsFolder()
                                        .then(
                                          (result) =>
                                            result.ok ||
                                            Promise.reject(new Error(result.reason ?? '')),
                                        )
                                    : window.fengApp.previewOpenExternal({ path: row.path });
                                void open
                                  .then((ok) => {
                                    if (ok === false) {
                                      flash(`没能打开${row.label}，可以照左边写的位置自己打开`);
                                    }
                                  })
                                  .catch((error: unknown) => {
                                    flash(`没能打开${row.label}：${messageOf(error)}`);
                                  });
                              }}
                              aria-label={`打开${row.label}`}
                            >
                              打开
                            </button>
                          </dd>
                        </div>
                      ))}
                      {/* 画布去掉了 React Flow 画面角上的署名，按它的要求在这里致谢。 */}
                      <div className="settings-about-row" data-testid="settings-about-credits">
                        <dt>致谢</dt>
                        <dd>画布用的是 React Flow（xyflow 团队，MIT 许可）</dd>
                      </div>
                    </dl>
                  </section>
                  {/* 恢复全部默认放在整页最后、不用红框：要用时找得到，平时不抢眼（走查 61）。 */}
                  <section className="settings-danger" data-testid="settings-danger-zone">
                    <h2 className="settings-danger-title">恢复全部默认</h2>
                    <p className="settings-danger-note">
                      恢复前会先把现在的设置另存一份，不满意能一键还原
                    </p>
                    <button
                      type="button"
                      className="settings-danger-button"
                      data-testid="settings-restore-all"
                      onClick={() => {
                        void runRestore({ scope: 'all' }, true);
                      }}
                    >
                      恢复全部默认
                    </button>
                  </section>
                </>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
