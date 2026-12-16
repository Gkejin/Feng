import {
  parseSettingsDeclarations,
  parseSettingsIndex,
  SETTING_DEFINITIONS,
} from '@feng/contracts';

/** 分组按使用频率排；组名用名词，不带「设置」后缀。 */
export const SETTING_GROUPS = [
  { id: 'members', group: '成员', aliases: ['队友', '队员', '群成员'], description: '谁在团队里' },
  {
    id: 'memory',
    group: '记忆',
    aliases: ['记性', '历史', '记住', 'Magpie 建议'],
    description: '记住哪些事',
  },
  {
    id: 'memory-sync',
    group: '记忆同步',
    aliases: ['同步记忆', '客户端记忆', '记忆同步'],
    description: '记忆同步到哪',
  },
  {
    id: 'memory-remote',
    group: '远程同步',
    aliases: ['推送到 Git', '远程记忆仓库', 'Git 同步'],
    description: '记忆推到自己的仓库',
  },
  {
    id: 'skills',
    group: '技能同步',
    aliases: ['技能复制', '技能来源', '技能同步'],
    description: '技能怎么同步',
  },
  {
    id: 'review',
    group: '对话复查',
    aliases: ['对话复盘', '会话复查', '定时复查', '反复结论'],
    description: '定时复查会话',
  },
  {
    id: 'sessions',
    group: '会话',
    aliases: ['对话', '新会话', '目标模式', '问答卡'],
    description: '新会话和会话里的模式',
  },
  {
    id: 'appearance',
    group: '外观',
    aliases: ['界面', '主题', '看不清'],
    description: '界面怎么显示',
  },
  {
    id: 'reading',
    group: '阅读',
    aliases: ['字号', '行距', '阅读宽度'],
    description: '正文怎么读',
  },
  { id: 'notify', group: '通知', aliases: ['提醒', '别打扰', '消息'], description: '什么时候提醒' },
  {
    id: 'security',
    group: '安全',
    aliases: ['保护', '危险动作', '拦截'],
    description: '危险动作先确认',
  },
  {
    id: 'backup',
    group: '备份',
    aliases: ['备份频率', '多久备份一次', '自动备份', '备份间隔'],
    description: '设置库多久备份',
  },
  { id: 'general', group: '通用', aliases: ['其它', '常规', '系统'], description: '其它系统行为' },
  {
    id: 'quick-memo',
    group: '随手记',
    aliases: ['速记', '记一笔', '随手记快捷键'],
    description: '随手记怎么呼出',
  },
  {
    id: 'task-center',
    group: '任务日记',
    aliases: ['任务中心', '今日记录', '任务记录'],
    description: '任务记录怎么留',
  },
  {
    id: 'knowledge',
    group: '资料库',
    aliases: ['知识', '笔记', '图片搜索', '知识库'],
    description: '本地知识资料',
  },
];

// 这几项由设置页的专门界面管，不进通用表单：成员的并发上限与休息只认派活配置.json，
// concurrency.marvis 只给 Marvis 插件当兜底上限；实时改设计读写 theme.overrides；
// sidebar.pluginOrder 由左栏插件入口拖动排序时写；plugins.userApproved
// 是数据文件夹插件开关的存值，列在「插件」里；自己的主题在「外观」里选。
const HIDDEN_KEYS = new Set([
  'concurrency.marvis',
  'recovery.dismissedRestoreAt',
  'theme.overrides',
  'sidebar.pluginOrder',
  'plugins.userApproved',
  'theme.custom',
  'dispatch.builtinTakesFengPins',
]);

function visibleDefinitions(group) {
  return SETTING_DEFINITIONS.filter(
    (definition) => definition.group === group && !HIDDEN_KEYS.has(definition.key),
  );
}

function schemaFor(group) {
  const properties = Object.fromEntries(
    visibleDefinitions(group).map((definition) => [
      definition.key,
      {
        type: definition.kind === 'stringArray' ? 'array' : definition.kind,
        ...(definition.kind === 'stringArray' ? { items: { type: 'string' } } : {}),
        ...(definition.allowed === undefined ? {} : { enum: definition.allowed }),
        ...(definition.min === undefined ? {} : { minimum: definition.min }),
        ...(definition.max === undefined ? {} : { maximum: definition.max }),
      },
    ]),
  );
  return { type: 'object', title: group, properties };
}

export const SETTINGS_DECLARATIONS = SETTING_GROUPS.map((entry) => ({
  id: entry.id,
  group: entry.group,
  schema: schemaFor(entry.group),
  aliases: [...entry.aliases],
  description: entry.description,
}));

/** 深链只指向设置项 id；界面拿到 `#/settings/<id>` 后自行滚动定位。 */
export const SETTINGS_INDEX = [
  ...SETTING_DEFINITIONS.filter((definition) => !HIDDEN_KEYS.has(definition.key)).map(
    (definition) => ({ id: definition.key, route: `#/settings/${definition.key}` }),
  ),
  ...['feng', 'marvis'].flatMap((member) => [
    { id: `dispatch.${member}.limit`, route: `#/settings/dispatch.${member}.limit` },
    { id: `dispatch.${member}.rest`, route: `#/settings/dispatch.${member}.rest` },
  ]),
  { id: 'dispatch.feng.rules', route: '#/settings/dispatch.feng.rules' },
];

export const SETTINGS_DECLARATIONS_VIEW = {
  groups: SETTINGS_DECLARATIONS,
  index: SETTINGS_INDEX,
};

export default async function apply(_ctx, resources) {
  if (parseSettingsDeclarations(SETTINGS_DECLARATIONS) === null) {
    throw new Error('这个扩展的设置分组格式不对，暂时无法加载');
  }
  if (parseSettingsIndex(SETTINGS_INDEX) === null) {
    throw new Error('这个扩展的设置跳转地址不对，暂时无法打开');
  }
  resources.provide('declarations', SETTINGS_DECLARATIONS_VIEW);
}
