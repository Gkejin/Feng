/**
 * 「Gemini 网页版」状态卡写什么、什么语气、给不给「重新检查」：只看连接状态，不碰界面，单测直接测。
 * 文字照定稿：记忆仓库 项目/风/调研/界面参考/Gemini网页版/Gemini网页版.md 3.2（由 Gemini设置接连接器 那份的整句拆成两行）。
 */
import type { ConnectionState, GeminiLink } from './connection';

/** 状态卡两行：第一行加粗说现象，第二行说原因和要做什么。 */
export interface StatusLines {
  readonly title: string;
  readonly detail: string;
}

/** 「重新检查」只是再看一眼，扩展断了会自己重连。 */
const STATUS_LINES: Readonly<Record<Exclude<GeminiLink, 'connected'>, StatusLines>> = {
  checking: { title: '正在检查连接', detail: '正在看 Chrome 扩展连没连上…' },
  never: { title: '还没装 Chrome 扩展', detail: '按下面「安装扩展」的四步装一次就能开始用。' },
  disconnected: {
    title: '没连上 Chrome 扩展',
    detail: '没找到在运行的扩展。确认 Chrome 开着、扩展已打开，再点「重新检查」。',
  },
  'not-logged-in': {
    title: 'Chrome 里还没登录 Gemini',
    detail: '打开 gemini.google.com 登录你的谷歌账号，登好后会自动恢复。',
  },
  'page-error': {
    title: 'Gemini 网页没加载好',
    detail: '网页没加载好或要重新验证。切回 Chrome 刷新一下页面，确认能正常聊天后再试。',
  },
  'port-busy': {
    title: '要用的端口被别的程序占着',
    detail: '多半是别的 AI 工具带起的 Gemini 连接。关掉那个工具再点「重新检查」。',
  },
};

/**
 * 扩展文件夹备没备好：文件没放好时现在去选会装不上，少了配对信息时装上了也连不上风。
 * 只在还没装或连不上时说：这时它就是连不上的原因，顶替那一句；别的问题更具体，先说别的。
 * 老后端不报（null）时当没问题。
 */
function folderLines(state: ConnectionState): StatusLines | null {
  if (state.link !== 'never' && state.link !== 'disconnected') return null;
  if (state.extensionReady === false) {
    return {
      title: '扩展文件夹还没准备好',
      detail:
        '里面的文件还没放好，现在去 Chrome 里选会装不上。稍等一会儿点「重新检查」，还不行就重开一次风。',
    };
  }
  if (state.bootstrapReady === false) {
    return {
      title: '扩展配对没完成',
      detail:
        '扩展文件夹里少了配对信息，装上了也连不上风。点「重新检查」再看一遍，还不行就重开一次风。',
    };
  }
  return null;
}

/**
 * 连上了只说连上；别的 AI 工具带起的连接器连着时补一句，关掉风也不断。出问题时只报问题。
 * 占着端口的是旧版连接器时说清是什么、怎么让出来，不只说「端口被占」；
 * 风自己的连接器要等旧的退出后重开风才接得上，所以句尾叫人重开风。
 * 文字定稿见记忆仓库 项目/风/调研/界面参考/Gemini网页版/Gemini网页版.md 3.2。
 */
export function statusLines(state: ConnectionState): StatusLines {
  const { link, host } = state;
  const folder = folderLines(state);
  if (folder !== null) return folder;
  if (link === 'port-busy' && state.oldConnector) {
    const version = state.connectorVersion === '' ? '版本不明' : `版本 ${state.connectorVersion}`;
    return {
      title: '旧版 Gemini 连接器占着端口',
      detail: `${version}，多半是别的 AI 工具按旧配置带起来的。关掉那个工具，或把它的配置换成下面「给别的 AI 客户端接上」里的新配置，再重开风。`,
    };
  }
  if (link !== 'connected') return STATUS_LINES[link];
  if (host === 'connector') {
    return {
      title: '已连上 Gemini 网页版',
      detail: '正由别的 AI 工具连着，可以直接提问和做深度研究，关掉风也不会断。',
    };
  }
  return { title: '已连上 Gemini 网页版', detail: '可以直接提问和做深度研究。' };
}

/** 状态点的语气：连上是好，出问题是警示，其余中性。 */
function toneOf(link: GeminiLink): 'ok' | 'warn' | 'idle' {
  if (link === 'connected') return 'ok';
  if (link === 'checking' || link === 'never') return 'idle';
  return 'warn';
}

/** 状态点的语气：扩展文件夹没备好按警示，其余照连接状态。 */
export function toneOfState(state: ConnectionState): 'ok' | 'warn' | 'idle' {
  return folderLines(state) === null ? toneOf(state.link) : 'warn';
}

/** 断了、本机连接被占、扩展文件夹没备好时给「重新检查」；别的状态扩展自己会报上来。 */
export function canRecheck(state: ConnectionState): boolean {
  return state.link === 'disconnected' || state.link === 'port-busy' || folderLines(state) !== null;
}
