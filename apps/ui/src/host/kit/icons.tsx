import IconAlertTriangle from '@tabler/icons-react/icons/IconAlertTriangle';
import IconArrowBackUp from '@tabler/icons-react/icons/IconArrowBackUp';
import IconArrowDown from '@tabler/icons-react/icons/IconArrowDown';
import IconArrowsMove from '@tabler/icons-react/icons/IconArrowsMove';
import IconAt from '@tabler/icons-react/icons/IconAt';
import IconBooks from '@tabler/icons-react/icons/IconBooks';
import IconBrain from '@tabler/icons-react/icons/IconBrain';
import IconBulb from '@tabler/icons-react/icons/IconBulb';
import IconCheck from '@tabler/icons-react/icons/IconCheck';
import IconChevronDown from '@tabler/icons-react/icons/IconChevronDown';
import IconChevronRight from '@tabler/icons-react/icons/IconChevronRight';
import IconCircle from '@tabler/icons-react/icons/IconCircle';
import IconCircleCheck from '@tabler/icons-react/icons/IconCircleCheck';
import IconCircleMinus from '@tabler/icons-react/icons/IconCircleMinus';
import IconCircleX from '@tabler/icons-react/icons/IconCircleX';
import IconClock from '@tabler/icons-react/icons/IconClock';
import IconCopy from '@tabler/icons-react/icons/IconCopy';
import IconCornerUpLeft from '@tabler/icons-react/icons/IconCornerUpLeft';
import IconDots from '@tabler/icons-react/icons/IconDots';
import IconExternalLink from '@tabler/icons-react/icons/IconExternalLink';
import IconFile from '@tabler/icons-react/icons/IconFile';
import IconFileExport from '@tabler/icons-react/icons/IconFileExport';
import IconFolder from '@tabler/icons-react/icons/IconFolder';
import IconGauge from '@tabler/icons-react/icons/IconGauge';
import IconGitBranch from '@tabler/icons-react/icons/IconGitBranch';
import IconGripVertical from '@tabler/icons-react/icons/IconGripVertical';
import IconLayoutBoard from '@tabler/icons-react/icons/IconLayoutBoard';
import IconLayoutSidebar from '@tabler/icons-react/icons/IconLayoutSidebar';
import IconLayoutSidebarRight from '@tabler/icons-react/icons/IconLayoutSidebarRight';
import IconList from '@tabler/icons-react/icons/IconList';
import IconMessage from '@tabler/icons-react/icons/IconMessage';
import IconMessageQuestion from '@tabler/icons-react/icons/IconMessageQuestion';
import IconPaperclip from '@tabler/icons-react/icons/IconPaperclip';
import IconPencil from '@tabler/icons-react/icons/IconPencil';
import IconPhoto from '@tabler/icons-react/icons/IconPhoto';
import IconPlayerPause from '@tabler/icons-react/icons/IconPlayerPause';
import IconPlayerPlay from '@tabler/icons-react/icons/IconPlayerPlay';
import IconPlayerStop from '@tabler/icons-react/icons/IconPlayerStop';
import IconPlug from '@tabler/icons-react/icons/IconPlug';
import IconPlus from '@tabler/icons-react/icons/IconPlus';
import IconPuzzle from '@tabler/icons-react/icons/IconPuzzle';
import IconQuote from '@tabler/icons-react/icons/IconQuote';
import IconRefresh from '@tabler/icons-react/icons/IconRefresh';
import IconSearch from '@tabler/icons-react/icons/IconSearch';
import IconSend from '@tabler/icons-react/icons/IconSend';
import IconSettings from '@tabler/icons-react/icons/IconSettings';
import IconShieldCheck from '@tabler/icons-react/icons/IconShieldCheck';
import IconSlash from '@tabler/icons-react/icons/IconSlash';
import IconTemplate from '@tabler/icons-react/icons/IconTemplate';
import IconTerminal from '@tabler/icons-react/icons/IconTerminal';
import IconTrash from '@tabler/icons-react/icons/IconTrash';
import IconUsers from '@tabler/icons-react/icons/IconUsers';
import IconWorld from '@tabler/icons-react/icons/IconWorld';
import IconX from '@tabler/icons-react/icons/IconX';

/**
 * 图标只从这里取：统一 Tabler outline（24 网格、1.5 描边、圆头圆角），逐枚子路径引入，
 * 不整包打进去。换图标只改这一个文件；相对旧自画路径的意思最近对照见施工交回。
 */
const ICONS = {
  search: IconSearch,
  users: IconUsers,
  file: IconFile,
  undo: IconArrowBackUp,
  branch: IconGitBranch,
  // 对话头：顺便问一句、导出这个对话
  ask: IconMessageQuestion,
  export: IconFileExport,
  at: IconAt,
  paperclip: IconPaperclip,
  send: IconSend,
  plug: IconPlug,
  puzzle: IconPuzzle,
  x: IconX,
  plus: IconPlus,
  chevronRight: IconChevronRight,
  chevronDown: IconChevronDown,
  // 时间线「有新内容」胶囊：点了跟到底
  arrowDown: IconArrowDown,
  check: IconCheck,
  // 消息下面那行的「复制」
  copy: IconCopy,
  stop: IconPlayerStop,
  pause: IconPlayerPause,
  play: IconPlayerPlay,
  terminal: IconTerminal,
  pencil: IconPencil,
  trash: IconTrash,
  globe: IconWorld,
  alert: IconAlertTriangle,
  bulb: IconBulb,
  list: IconList,
  dots: IconDots,
  refresh: IconRefresh,
  'external-link': IconExternalLink,
  photo: IconPhoto,
  circle: IconCircle,
  // 体检卡（规格 05 第 75、78 行）：卡头盾牌勾，四态圆圈勾、三角叹号、圆圈叉、圆圈横线
  shieldCheck: IconShieldCheck,
  circleCheck: IconCircleCheck,
  circleX: IconCircleX,
  circleMinus: IconCircleMinus,
  move: IconArrowsMove,
  // 排队条每句左边的拖动柄（规格 01 第 86 行）
  grip: IconGripVertical,
  // 左栏底的入口：记忆管理、资料库、定时任务、设置
  brain: IconBrain,
  books: IconBooks,
  clock: IconClock,
  settings: IconSettings,
  board: IconLayoutBoard,
  // 窄档标题栏那一组栏按钮：左栏、右栏各画在哪一边，一眼分得开（走查第 83 条）
  sidebarLeft: IconLayoutSidebar,
  sidebarRight: IconLayoutSidebarRight,
  // 输入框：文件夹芯片、引用块、回复、@ 会话、斜杠菜单的模板和命令、对话容量按钮
  folder: IconFolder,
  quote: IconQuote,
  reply: IconCornerUpLeft,
  message: IconMessage,
  slash: IconSlash,
  template: IconTemplate,
  gauge: IconGauge,
};

export type IconName = keyof typeof ICONS;

/** 工具类别对应的图标：读、改、删、跑、搜、联网各一个，不随场景换。 */
export const TOOL_ICONS: Readonly<Record<string, IconName>> = {
  read: 'file',
  edit: 'pencil',
  delete: 'trash',
  move: 'move',
  search: 'search',
  execute: 'terminal',
  think: 'bulb',
  fetch: 'globe',
  switch_mode: 'list',
  other: 'terminal',
};

export function Icon({ name, small = false }: { name: IconName; small?: boolean }) {
  const Glyph = ICONS[name];
  return <Glyph className={small ? 'i i-small' : 'i'} size={16} stroke={1.5} aria-hidden="true" />;
}
