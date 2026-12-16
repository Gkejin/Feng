import type { ResolvedExternalPath } from './portable.js';
import { MEMORY_AUTO_RECORD_INTERVALS } from './memory.js';
import { DEFAULT_THINKING_LEVEL, THINKING_LEVELS } from './thinking-level.js';
import { THEME_CUSTOM_SETTING_KEY, USER_PLUGINS_APPROVED_SETTING_KEY } from './user-extensions.js';
import {
  DEFAULT_PERMISSION_TIER,
  DEFAULT_PERMISSION_TIER_SETTING_KEY,
  PERMISSION_TIERS,
} from './session-scope.js';
import { DEFAULT_SESSION_MEMBER, DEFAULT_SESSION_MEMBER_SETTING_KEY } from './session-model.js';
import {
  DEFAULT_GOAL_MAX_ROUNDS,
  DEFAULT_QUESTION_SKIP_SECONDS,
  GOAL_MAX_ROUNDS_LIMIT,
  GOAL_MAX_ROUNDS_SETTING_KEY,
  QUESTION_SKIP_SECONDS_MAX,
  QUESTION_SKIP_SECONDS_SETTING_KEY,
} from './chat-mode.js';

export const SETTINGS_VERSION = 'v1';

/** 正式插件停用清单：值是插件编号数组，空数组表示不停用任何插件。 */
export const DISABLED_PLUGINS_SETTING_KEY = 'plugins.disabled';

/** 插件中心侧栏的插件顺序：值是插件编号数组，空数组表示按默认顺序。 */
export const SIDEBAR_PLUGIN_ORDER_SETTING_KEY = 'sidebar.pluginOrder';

/**
 * 插件组左栏入口的默认顺序：照原来左栏的顺序，记忆管理、定时任务、资料库、画布；
 * Gemini 和别的新入口排在最后。顺序里一个都没写时按它排，老用户第一次打开新版时也按它写一次
 * sidebar.pluginOrder（插件中心规格 3.7）。
 */
export const DEFAULT_PLUGIN_ORDER: readonly string[] = Object.freeze([
  'memory',
  'schedule',
  'knowledge',
  'page:canvas',
  'page:gemini-bridge',
]);

/** 设置库自动备份的档位：每小时、每天、每周。基座按它决定备份间隔和查勤节奏。 */
export const BACKUP_SCHEDULE_SETTING_KEY = 'backup.schedule';

/** 随手问全局快捷键的设置键与默认值；外壳启动时按它注册，设置里改了就重新注册。 */
export const QUICK_ASK_SETTING_KEY = 'hotkey.quickAsk';
export const DEFAULT_QUICK_ASK_ACCELERATOR = 'CommandOrControl+Shift+Space';
/** 随手记：任何软件里按它弹出速记小窗；清空就是不要这个键。 */
export const QUICK_MEMO_SETTING_KEY = 'hotkey.quickMemo';
export const DEFAULT_QUICK_MEMO_ACCELERATOR = 'Alt+Shift+N';
/** 随手记的桌面边缘悬浮按钮，默认不开。 */
export const QUICK_MEMO_FLOATING_BUTTON_SETTING_KEY = 'quickMemo.floatingButton';

/**
 * 安全模式必须保留的基础插件。即使设置里误写进停用清单，装载时也要忽略。
 * ui-frame 现在界面上叫「基础界面」。
 */
export const PROTECTED_PLUGIN_IDS: readonly string[] = Object.freeze([
  'butler',
  'health',
  'settings',
  'ui-frame',
]);

/**
 * 随风一起、不进插件中心、不许关的基础插件编号。与 PROTECTED_PLUGIN_IDS 的区别：
 * 这里管插件中心的名单范围，那边管停用清单里不许写的。
 */
export const CORE_PLUGIN_IDS: readonly string[] = Object.freeze([
  'acp-driver',
  'approvals',
  'butler',
  'dispatch',
  'dispatch-rules',
  'groups',
  'guard',
  'health',
  'member-registry',
  'model-services',
  'plugin-host',
  'render-run',
  'settings',
  'task-board',
  'ui-frame',
  'undo-center',
  'worktrees',
]);

export type SettingSource = 'default' | 'local' | 'session';
export type SettingKind = 'string' | 'number' | 'boolean' | 'enum' | 'stringArray';

/** 明暗模式保留旧设置值；system 由渲染进程按当前主题包解析成 light 或 dark。 */
export const THEME_MODES = ['light', 'dark', 'system'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

/** 主题包决定整套视觉参数，light/dark 只决定该包的明暗变体。 */
export const DEFAULT_THEME_PACKAGE = 'eye-care' as const;
export const THEME_PACKAGES = ['eye-care', 'paper', 'ink'] as const;
export type ThemePackage = (typeof THEME_PACKAGES)[number];

export interface ThemePackageDefinition {
  readonly id: ThemePackage;
  readonly label: string;
  readonly description: string;
}

/** 设置页按这份清单渲染主题卡；介绍与存储编号分开，改文案不会改坏旧设置。 */
export const THEME_PACKAGE_DEFINITIONS: readonly ThemePackageDefinition[] = Object.freeze([
  {
    id: 'eye-care',
    label: '暖灰',
    description: '暖灰低饱和，朱红提示操作、墨蓝标注焦点，适合长时间专注。',
  },
  {
    id: 'paper',
    label: '米白',
    description: '米白纸色与衬线标题，排版宽松如文稿，适合阅读与写方案。',
  },
  {
    id: 'ink',
    label: '墨黑',
    description: '近黑底配亮灰字与小圆角，压住眩光且层级清晰，适合低光环境。',
  },
]);

export interface SettingDefinition {
  readonly key: string;
  readonly group: string;
  readonly kind: SettingKind;
  readonly defaultValue: string | number | boolean | readonly string[];
  readonly aliases: readonly string[];
  readonly description: string;
  readonly allowed?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly requiresRestart?: boolean;
  readonly cannotOverride?: boolean;
  readonly pattern?: string;
  /** 大多数人用不着、填错了会出事的项：设置页收进本组底部的「高级」，搜索和深链会自动展开。 */
  readonly advanced?: boolean;
}

/**
 * 能落地的设置项。成员的并发上限与休息由设置页成员组读写派活配置.json；
 * 下面的 concurrency.marvis 只给群聊派活兜底读，设置页不显示（settings 插件的 REMOVED_KEYS）。
 */
export const SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  {
    key: 'concurrency.marvis',
    group: '成员',
    kind: 'number',
    defaultValue: 2,
    min: 1,
    max: 16,
    aliases: ['Marvis 并发', 'Marvis 同时跑几个', 'Marvis 会话上限'],
    description: 'Marvis 并发上限',
  },
  {
    key: 'autoConfirm.marvis',
    group: '安全',
    kind: 'boolean',
    defaultValue: true,
    aliases: ['Marvis 自动确认', '自动点确认', 'Marvis 确认卡片'],
    description: 'Marvis 自动确认（含你自己的对话）',
  },
  {
    key: 'dispatch.builtinTakesFengPins',
    advanced: true,
    group: '通用',
    kind: 'boolean',
    // 默认开：关着时点名给风的活没人起会话，一直排队。
    defaultValue: true,
    aliases: ['内置派活接管点名风', '内置派活接管点名给风的活', '不再交给派满风'],
    description: '内置派活接管点名风，不再交给派满风',
  },
  {
    key: 'update.mode',
    group: '通用',
    kind: 'enum',
    defaultValue: 'auto',
    allowed: ['auto', 'manual'],
    aliases: ['怎么更新', '自动更新', '手动更新', '自动检查更新'],
    description: '自己查新版，或你点了才查',
  },
  {
    key: 'update.source',
    advanced: true,
    group: '通用',
    kind: 'string',
    defaultValue: '',
    aliases: ['更新来源', '更新地址', '从哪更新', '本机发布文件夹'],
    description: '留空从 GitHub 取新版',
    pattern: '^(?:|https://[^/@\\s]+(?:/\\S*)?|[A-Za-z]:[\\\\/].*)$',
  },
  {
    key: 'theme',
    group: '外观',
    kind: 'enum',
    defaultValue: 'system',
    allowed: THEME_MODES,
    aliases: ['主题', '深色模式', '跟随系统', '界面颜色'],
    description: '浅色、深色或跟随系统',
  },
  {
    key: 'theme.package',
    group: '外观',
    kind: 'enum',
    defaultValue: DEFAULT_THEME_PACKAGE,
    allowed: THEME_PACKAGES,
    aliases: ['主题包', '视觉主题', '暖灰', '米白', '墨黑', '护眼', '纸面'],
    description: '整套视觉样式，含浅深两版',
  },
  {
    key: 'reading.fontSize',
    group: '阅读',
    kind: 'number',
    defaultValue: 100,
    min: 100,
    max: 200,
    aliases: ['字号', '文字大小', '看不清', '文字缩放'],
    description: '正文缩放，最高两百',
  },
  {
    key: 'reading.lineHeight',
    group: '阅读',
    kind: 'number',
    defaultValue: 160,
    min: 120,
    max: 220,
    aliases: ['行高', '行距', '读得累', '段落疏密'],
    description: '正文行距百分比',
  },
  {
    key: 'reading.maxWidth',
    group: '阅读',
    kind: 'number',
    // 600 ÷ 15 = 每行最多 40 字（WCAG 1.4.8、jlreq 中日韩每行不超过 40 字），可调 30–50 字；窗口窄时正文跟着中栏收窄。
    defaultValue: 600,
    min: 450,
    max: 750,
    aliases: ['行宽', '行长', '每行字数', '正文宽度'],
    description: '正文行宽上限像素',
  },
  {
    key: 'reading.lineFocus',
    group: '阅读',
    kind: 'enum',
    defaultValue: 'off',
    allowed: ['off', '1', '3', '5'],
    aliases: ['行聚焦', '聚焦行', '逐行阅读', '只亮几行'],
    description: '一次只突出几行正文',
  },
  {
    key: 'notify.mode',
    group: '通知',
    kind: 'enum',
    defaultValue: 'background',
    allowed: ['never', 'background', 'always'],
    aliases: ['通知', '提醒', '别打扰', '通知开关'],
    description: '从不、后台或总是提醒',
  },
  {
    key: 'notify.sound',
    group: '通知',
    kind: 'boolean',
    defaultValue: true,
    aliases: ['声音', '提示音', '静音', '响一下'],
    description: '通知是否带声音',
  },
  {
    key: 'notify.quietHours',
    group: '通知',
    kind: 'string',
    defaultValue: 'off',
    aliases: ['免打扰', '勿扰', '安静时段', '休息时段'],
    description: '免打扰时段，关为全天可提醒',
    pattern: '^(off|(?:[01]\\d|2[0-3]):[0-5]\\d-(?:[01]\\d|2[0-3]):[0-5]\\d)$',
  },
  {
    key: 'notify.taskCompletion',
    group: '通知',
    kind: 'boolean',
    defaultValue: true,
    aliases: ['任务完成', '做完提醒', '完成通知', '结束提醒'],
    description: '任务完成时是否提醒',
  },
  {
    key: 'wakeLock.enabled',
    group: '通用',
    kind: 'boolean',
    defaultValue: true,
    aliases: ['阻止睡眠', '不休眠', '干活时休眠', '唤醒锁'],
    description: '干活时阻止空闲睡眠',
  },
  {
    key: QUICK_ASK_SETTING_KEY,
    group: '通用',
    kind: 'string',
    defaultValue: DEFAULT_QUICK_ASK_ACCELERATOR,
    aliases: ['随手问快捷键', '随手问', '随手问按键', '全局快捷键'],
    description: '任何软件里按它，直接跳到风的对话框',
    requiresRestart: false,
  },
  {
    key: QUICK_MEMO_SETTING_KEY,
    group: '随手记',
    kind: 'string',
    defaultValue: DEFAULT_QUICK_MEMO_ACCELERATOR,
    aliases: ['随手记快捷键', '随手记', '速记快捷键', '记一笔'],
    description: '任何软件里按它，弹出随手记小框',
    requiresRestart: false,
  },
  {
    key: QUICK_MEMO_FLOATING_BUTTON_SETTING_KEY,
    group: '随手记',
    kind: 'boolean',
    defaultValue: false,
    aliases: ['随手记悬浮按钮', '悬浮按钮', '桌面边缘按钮', '速记按钮'],
    description: '屏幕边缘放一个随手记小按钮',
    requiresRestart: false,
  },
  {
    key: 'memory.shareAcrossGroups',
    group: '记忆',
    kind: 'boolean',
    defaultValue: false,
    aliases: ['跨群共享记忆', '共享私有记忆', '按群隔离记忆'],
    description: '',
  },
  {
    key: 'memory.loadRules',
    group: '记忆',
    kind: 'boolean',
    defaultValue: false,
    // 头一个别名是设置页上显示的名字，跟记忆页那个开关同名；老叫法留作别名，老配置和搜索都靠它。
    // 说明限 20 字：打开后新对话的第一条消息带上通用记忆（记忆文件夹里的规则文本），便签不归这个开关管。
    aliases: ['新对话带上通用记忆', '加载记忆规则', '勾选规则文本', '规则文本'],
    description: '通用记忆即规则文本，便签始终带上',
  },
  {
    key: 'memory.autoRecord',
    group: '记忆',
    kind: 'enum',
    defaultValue: 'off',
    allowed: MEMORY_AUTO_RECORD_INTERVALS,
    aliases: ['自动记录要求', '自动记录', '自动记忆', '记录频率'],
    description: '按所选频率后台自动记录要求',
  },
  {
    key: 'memory.rulesPath',
    advanced: true,
    group: '记忆',
    kind: 'string',
    defaultValue: '',
    aliases: ['规则文本路径', '记忆规则文件', '规则文件路径'],
    description: '',
  },
  {
    key: 'memory.syncEnabled',
    group: '记忆同步',
    kind: 'boolean',
    defaultValue: false,
    aliases: ['保存自动同步记忆', '自动同步记忆', '同步记忆'],
    description: '保存后同步已打码记忆',
  },
  {
    key: 'memory.syncDirectory',
    advanced: true,
    group: '记忆同步',
    kind: 'string',
    defaultValue: '',
    aliases: ['记忆同步目录', '同步目录', '客户端记忆目录'],
    description: '只写风-记忆同步.md',
  },
  {
    key: 'taskCenter.diaryDirectory',
    group: '任务日记',
    kind: 'string',
    defaultValue: '',
    aliases: ['日记目录', '今日日记目录', '任务日记路径'],
    description: '每天写任务日记',
  },
  {
    key: 'taskCenter.autoDiary',
    group: '任务日记',
    kind: 'boolean',
    defaultValue: false,
    aliases: ['自动写日记', '自动记录今天做了什么', '任务日记'],
    description: '开启后按小时更新今天的任务日记',
  },
  {
    key: 'memory.syncClients',
    group: '记忆同步',
    kind: 'stringArray',
    defaultValue: [],
    allowed: ['claude', 'codex', 'antigravity', 'feng'],
    aliases: ['同步到哪些客户端', '记忆客户端', '同步客户端'],
    description: '默认不修改客户端文件',
  },
  {
    key: 'memory.clientHome',
    advanced: true,
    group: '记忆同步',
    kind: 'string',
    defaultValue: '',
    aliases: ['客户端根目录', 'AI 客户端目录', '客户端 home'],
    description: '留空使用当前用户目录',
  },
  {
    key: 'memory.gitRemoteUrl',
    advanced: true,
    group: '远程同步',
    kind: 'string',
    defaultValue: '',
    // 地址里带 user:token@ 的一律拒收：风不经手任何凭据，登录交给系统 Git 凭据管理器。
    pattern: '^(?![A-Za-z][A-Za-z0-9+.-]*://[^/]*@)\\S*$',
    aliases: ['记忆仓库地址', 'Git 仓库地址', '远程记忆仓库'],
    description: '我的和设置一起推到这个私有仓库',
  },
  {
    key: 'memory.gitAutoPush',
    advanced: true,
    group: '远程同步',
    kind: 'boolean',
    defaultValue: false,
    aliases: ['保存后自动推送', '自动上传记忆', '自动推 Git'],
    description: '保存记忆后自动推',
  },
  {
    key: 'memory.syncSkills',
    group: '技能同步',
    kind: 'boolean',
    defaultValue: false,
    aliases: ['同步技能', '技能复制', '技能同步'],
    description: '复制技能，不覆盖真实目录',
  },
  {
    key: 'memory.skillsDirectory',
    advanced: true,
    group: '技能同步',
    kind: 'string',
    defaultValue: '',
    aliases: ['技能目录', '技能源目录', '技能来源'],
    description: '技能同步的源目录；留空不同步技能',
  },
  {
    key: 'memory.sessionDirectory',
    advanced: true,
    group: '对话复查',
    kind: 'string',
    defaultValue: '',
    aliases: ['会话记录目录', '会话日志目录', '复查目录'],
    description: '只读 JSONL 会话记录',
  },
  {
    key: 'memory.sessionReviewEnabled',
    group: '对话复查',
    kind: 'boolean',
    defaultValue: false,
    aliases: ['定时复查会话', '会话复查', '自动复盘'],
    description: '每天复查，不自动改记忆',
  },
  {
    key: 'memory.reviewHour',
    group: '对话复查',
    kind: 'number',
    defaultValue: 3,
    min: 0,
    max: 23,
    aliases: ['几点复查', '复查时间', '复查时刻'],
    description: '每天几点复查一次',
  },
  {
    key: 'memory.reviewLookbackDays',
    advanced: true,
    group: '对话复查',
    kind: 'number',
    defaultValue: 7,
    min: 1,
    max: 30,
    aliases: ['回看几天', '复查范围', '复查多久的会话'],
    description: '复查最近几天的会话',
  },
  {
    key: 'memory.repeatMinCount',
    advanced: true,
    group: '对话复查',
    kind: 'number',
    defaultValue: 3,
    min: 2,
    max: 10,
    aliases: ['反复几次', '重复结论', '说过几次算反复'],
    description: '几个会话说过算反复',
  },
  {
    key: 'memory.magpieEnabled',
    group: '记忆',
    kind: 'boolean',
    defaultValue: false,
    aliases: ['接入 Magpie 记忆', 'Magpie 待确认', 'Magpie 记忆建议'],
    description: '只读待确认，不联网',
  },
  {
    key: 'memory.magpieIndexPath',
    advanced: true,
    group: '记忆',
    kind: 'string',
    defaultValue: '',
    aliases: ['Magpie 记忆索引', 'Magpie index.json', 'Magpie 索引路径'],
    description: '留空使用 Magpie 默认索引',
  },
  {
    key: 'theme.overrides',
    advanced: true,
    group: '外观',
    kind: 'string',
    defaultValue: '',
    aliases: ['自定义主题', '实时改设计', '主题覆盖'],
    description: '实时颜色字号圆角覆盖',
  },
  {
    // 下面三项由设置页的「模型服务」一节专门渲染，不进通用表单；清单存成 JSON 文本，不含密钥。
    key: 'models.services',
    group: '模型服务',
    kind: 'string',
    defaultValue: '',
    aliases: ['第三方模型', '接入模型', '服务商', 'API 密钥', 'Anthropic', 'OpenAI'],
    description: '自己接入的模型服务清单',
  },
  {
    key: 'butler.model',
    group: '模型服务',
    kind: 'string',
    defaultValue: '',
    // 第一个别名是名字；后两个是旧叫法，留着让人照旧能搜到。
    aliases: ['主会话用的模型', '主会话模型', '主助手模型', '主助手用的模型', '主助手服务商'],
    description: '主会话用的模型，空着用风现在用的那个',
  },
  {
    key: 'feng.model',
    group: '模型服务',
    kind: 'string',
    defaultValue: '',
    aliases: ['风的模型', '风成员模型', '风用的服务商'],
    description: '风用的模型，空着走路由组',
  },
  {
    key: 'feng.thinkingLevel',
    group: '模型服务',
    kind: 'enum',
    defaultValue: DEFAULT_THINKING_LEVEL,
    allowed: THINKING_LEVELS,
    aliases: ['思考程度', '思考深度', '推理强度', '思考档'],
    description: '风自己用哪一档思考，默认自动',
  },
  {
    key: 'knowledge.chatModel',
    group: '模型服务',
    kind: 'string',
    defaultValue: 'feng',
    aliases: ['知识库主力对话模型', '知识库对话模型', '问答模型'],
    description: '知识库问答与扩词对话模型',
  },
  {
    key: 'knowledge.embeddingModel',
    advanced: true,
    group: '模型服务',
    kind: 'string',
    defaultValue: '',
    aliases: ['按意思找的模型', '嵌入模型', '向量模型'],
    description: '按意思找用的可选模型，空着只按词',
  },
  {
    key: 'knowledge.directory',
    group: '资料库',
    kind: 'string',
    defaultValue: '',
    aliases: ['资料文件夹', '知识', '知识库目录', '知识目录', '笔记目录', '图片目录'],
    description: '资料库读笔记和图片的文件夹，只读不改',
  },
  {
    key: 'knowledge.repoRoot',
    group: '资料库',
    kind: 'string',
    defaultValue: '',
    aliases: ['风的源码位置', '源码仓库', '代码仓库位置', '仓库根目录'],
    advanced: true,
    description: '风的源码位置，有值就收代码说明',
  },
  {
    key: 'security.mode',
    group: '安全',
    kind: 'enum',
    defaultValue: 'on',
    allowed: ['on', 'off'],
    aliases: ['安全模式', '危险动作拦截', '保护', '危险确认'],
    description: '危险动作是否先拦截',
    cannotOverride: true,
  },
  {
    key: DEFAULT_PERMISSION_TIER_SETTING_KEY,
    group: '安全',
    kind: 'enum',
    defaultValue: DEFAULT_PERMISSION_TIER,
    allowed: [...PERMISSION_TIERS],
    aliases: ['默认权限档', '新会话权限', '权限档', '会话权限'],
    description: '新会话先用这一档，每个会话还能单独换',
  },
  {
    // 会话这一组（新会话接谁、目标几轮、问答卡等多久）由设置页的「会话」一节画；成员编号由成员选择写入。
    key: DEFAULT_SESSION_MEMBER_SETTING_KEY,
    group: '会话',
    kind: 'string',
    defaultValue: DEFAULT_SESSION_MEMBER,
    aliases: ['新会话默认成员', '默认接话成员', '新会话接谁'],
    description: '点「新对话」后先由它接话；只列这台电脑上装好的成员',
  },
  {
    key: GOAL_MAX_ROUNDS_SETTING_KEY,
    group: '会话',
    kind: 'number',
    defaultValue: DEFAULT_GOAL_MAX_ROUNDS,
    min: 1,
    max: GOAL_MAX_ROUNDS_LIMIT,
    aliases: ['目标最多几轮', '目标模式轮数', '自动推进轮数'],
    description:
      '目标还没达成时成员自己接着做，做满这么多轮就停下等你；单个会话切目标模式时还能另定',
  },
  {
    key: QUESTION_SKIP_SECONDS_SETTING_KEY,
    group: '会话',
    kind: 'number',
    defaultValue: DEFAULT_QUESTION_SKIP_SECONDS,
    min: 0,
    max: QUESTION_SKIP_SECONDS_MAX,
    aliases: ['问答卡没人答几秒后跳过', '问答卡超时', '问答卡静默跳过', '没人答多久跳过'],
    description: '填 0 一直等；到点没人答，成员按没人回答接着做',
  },
  {
    key: BACKUP_SCHEDULE_SETTING_KEY,
    group: '备份',
    kind: 'enum',
    defaultValue: 'weekly',
    allowed: ['hourly', 'daily', 'weekly'],
    aliases: ['备份频率', '多久备份一次', '自动备份', '备份间隔'],
    description: '设置库多久自动备份一次',
  },
  {
    key: 'recovery.dismissedRestoreAt',
    group: '备份',
    kind: 'number',
    defaultValue: 0,
    min: 0,
    aliases: ['恢复知道了', '恢复横幅', '忽略恢复提醒'],
    description: '备份恢复横幅点过『知道了』的那次恢复时刻',
  },
  {
    key: DISABLED_PLUGINS_SETTING_KEY,
    group: '通用',
    kind: 'stringArray',
    defaultValue: [],
    aliases: ['停用的插件', '禁用插件', '插件停用清单'],
    description: '停用的插件编号清单，改动后立即生效',
    requiresRestart: false,
  },
  {
    key: SIDEBAR_PLUGIN_ORDER_SETTING_KEY,
    group: '通用',
    kind: 'stringArray',
    defaultValue: [],
    aliases: ['侧栏插件顺序', '插件侧栏顺序', '插件中心侧栏顺序'],
    description: '侧栏插件顺序，改动后立即生效',
    requiresRestart: false,
  },
  {
    key: USER_PLUGINS_APPROVED_SETTING_KEY,
    group: '通用',
    kind: 'stringArray',
    defaultValue: [],
    aliases: ['装上的插件', '我的插件', '数据文件夹里的插件'],
    description: '数据文件夹里点过装上的插件',
    requiresRestart: false,
  },
  {
    key: THEME_CUSTOM_SETTING_KEY,
    group: '外观',
    kind: 'string',
    defaultValue: '',
    aliases: ['我的主题', '自己的主题', '自定义主题'],
    description: '盖在主题上的自己的颜色，留空不用',
    pattern: '^(?:|[^\\\\/:*?"<>|\\s][^\\\\/:*?"<>|]{0,39})$',
  },
];

export interface SettingVerdict {
  readonly ok: boolean;
  readonly message: string;
}

export interface SettingProblem {
  readonly key: string;
  readonly message: string;
  readonly badValue: unknown;
  readonly value: unknown;
}

export interface SettingsView {
  readonly values: Readonly<Record<string, unknown>>;
  readonly origins: Readonly<Record<string, SettingSource>>;
  readonly changedDefaults: readonly string[];
  readonly problems: readonly SettingProblem[];
  /** 存外部路径的项在这台电脑上解析的结果；找不到时界面给「找不到，重新选」。 */
  readonly externalPaths?: Readonly<Record<string, ResolvedExternalPath>>;
}

/** 派活配置.json 在设置页的成员组视图。读不到时 error 非空，members 为空，不给默认值。 */
export interface MemberHealthCheckView {
  readonly name: string;
  readonly status: '正常' | '有问题' | '查不了';
  readonly detail: string;
  readonly fix: string | null;
  readonly executablePath: string | null;
  readonly version: string | null;
}

export interface MemberHealthRowView {
  readonly id: string;
  readonly label: string;
  readonly status: '正常' | '有问题' | '查不了';
  readonly line: string;
  readonly fix: string | null;
  readonly checks: readonly MemberHealthCheckView[];
}

export interface MemberHealthReportView {
  readonly checkedAt: number;
  readonly rows: readonly MemberHealthRowView[];
}

export interface DispatchMemberView {
  readonly name: string;
  readonly id: string;
  readonly runningCount: number;
  readonly limit: number | null;
  readonly restEnabled: boolean;
  /** 首次开始时刻的 HH:MM 部分。 */
  readonly restFirst: string;
  readonly restEvery: number | null;
  readonly restDuration: number | null;
  /** 下次休息「几点到几点」的现成文案。 */
  readonly nextRest: string;
  readonly note: string;
}

export interface DispatchConfigView {
  readonly path: string;
  readonly members: readonly DispatchMemberView[];
  /** 五名固定成员在不在岗；配置读不到时为 null，键与体检行编号一致。 */
  readonly duty: Readonly<Record<string, boolean>> | null;
  /** 最近一次体检结论；还没跑过时为 null。 */
  readonly health: MemberHealthReportView | null;
  readonly error: string;
}

export interface DispatchRestPatch {
  readonly enabled: boolean;
  /** HH:MM；开启且原来没配时必填。 */
  readonly first?: string;
  readonly every?: number;
  readonly duration?: number;
}

export interface DispatchMemberPatch {
  readonly name: string;
  /** 动态执行成员的稳定编号；固定成员可由名字推导。 */
  readonly id?: string;
  readonly limit?: number;
  readonly rest?: DispatchRestPatch;
  readonly duty?: boolean;
  readonly addExecutionMember?: {
    readonly id: string;
    readonly label: string;
  };
  readonly removeExecutionMember?: boolean;
  readonly restoreExecutionMember?: boolean;
}

export interface SettingsChangeEvent {
  readonly type: 'settings/changed';
  readonly requestId: string | null;
  readonly view: SettingsView;
}

export interface SettingsPatchResult {
  readonly view: SettingsView;
  readonly applied: readonly string[];
  readonly rejected: readonly SettingVerdict[];
}

export interface SettingsRestoreResult {
  readonly view: SettingsView;
  readonly snapshotPath: string;
}

export type SettingsRestoreTarget =
  | { readonly scope: 'all' }
  | { readonly scope: 'key'; readonly key: string }
  | { readonly scope: 'group'; readonly group: string }
  | { readonly from: string };

export function isSettingsRestoreTarget(value: unknown): value is SettingsRestoreTarget {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (typeof record['from'] === 'string' && record['from'].trim() !== '') {
    return (
      record['scope'] === undefined && record['key'] === undefined && record['group'] === undefined
    );
  }
  if (record['scope'] === 'all') {
    return (
      record['key'] === undefined && record['group'] === undefined && record['from'] === undefined
    );
  }
  if (record['scope'] === 'key') {
    return (
      typeof record['key'] === 'string' &&
      record['key'].trim() !== '' &&
      record['group'] === undefined &&
      record['from'] === undefined
    );
  }
  if (record['scope'] === 'group') {
    return (
      typeof record['group'] === 'string' &&
      record['group'].trim() !== '' &&
      record['key'] === undefined &&
      record['from'] === undefined
    );
  }
  return false;
}

const OK: SettingVerdict = { ok: true, message: '' };

export function isKnownSetting(key: string): boolean {
  return SETTING_DEFINITIONS.some((definition) => definition.key === key);
}

export function definitionOf(key: string): SettingDefinition | undefined {
  return SETTING_DEFINITIONS.find((definition) => definition.key === key);
}

export function defaultSettingValues(): Record<string, unknown> {
  return Object.fromEntries(SETTING_DEFINITIONS.map((item) => [item.key, item.defaultValue]));
}

/** 读停用清单时一律清洗：只留非空编号，去重，并剔除受保护的基础插件。 */
export function normalizeDisabledPluginIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const ids = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') {
      continue;
    }
    const id = item.trim();
    if (id === '' || PROTECTED_PLUGIN_IDS.includes(id)) {
      continue;
    }
    ids.add(id);
  }
  return [...ids];
}

export function validateSettingValue(key: string, value: unknown): SettingVerdict {
  const definition = definitionOf(key);
  if (definition === undefined) {
    return { ok: false, message: `不认识的设置项：${key}` };
  }
  if (definition.kind === 'boolean') {
    return typeof value === 'boolean' ? OK : { ok: false, message: `${key} 只能填开或关` };
  }
  if (definition.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, message: `${key} 要填数字` };
    }
    if (
      (definition.min !== undefined && value < definition.min) ||
      (definition.max !== undefined && value > definition.max)
    ) {
      return {
        ok: false,
        message: `${key} 要在 ${definition.min ?? 0} 到 ${definition.max ?? 0} 之间`,
      };
    }
    return OK;
  }
  if (definition.kind === 'stringArray') {
    if (
      !Array.isArray(value) ||
      value.some((item) => typeof item !== 'string' || item.trim() === '')
    ) {
      return { ok: false, message: `${key} 要填文字编号数组` };
    }
    // 带白名单的数组设置逐项查：认不出的那一项直接点名，整条值不收。
    const allowed = definition.allowed;
    const items: readonly unknown[] = value;
    if (allowed !== undefined && allowed.length > 0) {
      const rejected = items.find((item) => typeof item === 'string' && !allowed.includes(item));
      if (typeof rejected === 'string') {
        return {
          ok: false,
          message: `${key} 不认 ${rejected}，只能填 ${allowed.join('、')}`,
        };
      }
    }
    if (
      definition.key === DISABLED_PLUGINS_SETTING_KEY &&
      value.some((item) => typeof item === 'string' && PROTECTED_PLUGIN_IDS.includes(item))
    ) {
      return { ok: false, message: `${key} 不能停用基础插件` };
    }
    return OK;
  }
  if (typeof value !== 'string') {
    return { ok: false, message: `${key} 要填文字` };
  }
  if (definition.kind === 'enum' && !definition.allowed?.includes(value)) {
    return { ok: false, message: `${key} 只能选 ${definition.allowed?.join('、') ?? ''}` };
  }
  if (definition.pattern !== undefined && !new RegExp(definition.pattern).test(value)) {
    return { ok: false, message: `${key} 的格式不对` };
  }
  return OK;
}

export function isSettingsView(value: unknown): value is SettingsView {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record['values'] === 'object' &&
    record['values'] !== null &&
    typeof record['origins'] === 'object' &&
    record['origins'] !== null &&
    Array.isArray(record['changedDefaults']) &&
    Array.isArray(record['problems'])
  );
}

export function parseSettingsChange(value: unknown): SettingsChangeEvent | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const requestId = record['requestId'];
  if (
    record['type'] !== 'settings/changed' ||
    !(requestId === null || typeof requestId === 'string') ||
    !isSettingsView(record['view'])
  ) {
    return null;
  }
  return {
    type: 'settings/changed',
    requestId,
    view: record['view'],
  };
}
