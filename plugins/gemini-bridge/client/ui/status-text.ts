/**
 * 「Gemini 网页版」状态那一行写什么、什么语气、给不给「重新检查」：只看连接状态，不碰界面，单测直接测。
 * 文字照定稿：记忆仓库 项目/风/调研/界面参考/Gemini设置接连接器/Gemini设置接连接器.md。
 */
import type { ConnectionState, GeminiLink } from './connection';

/** 「重新检查」只是再看一眼，扩展断了会自己重连。 */
const STATUS_TEXT: Readonly<Record<Exclude<GeminiLink, 'connected'>, string>> = {
  checking: '正在看 Chrome 扩展连没连上…',
  never: '还没检测到 Chrome 扩展，按下面的步骤装一次就能开始用。',
  disconnected:
    '没能连上 Chrome 扩展：没找到在运行的扩展。确认 Chrome 开着、扩展已打开，再点「重新检查」。',
  'not-logged-in':
    'Chrome 里还没登录 Gemini 网页版，请打开 gemini.google.com 登录你的谷歌账号，登好后会自动恢复。',
  'page-error':
    '没能用上 Gemini 网页版：网页没加载好或要重新验证。切回 Chrome 刷新一下页面，确认能正常聊天后再试。',
  'port-busy':
    '没能连上 Chrome 扩展：要用的端口被别的程序占着（多半是别的 AI 工具带起的 Gemini 连接）。关掉那个工具再点「重新检查」。',
};

/**
 * 扩展文件夹备没备好：文件没放好时现在去选会装不上，少了配对信息时装上了也连不上风。
 * 只在还没装或连不上时说：这时它就是连不上的原因，顶替那一句；别的问题更具体，先说别的。
 * 老后端不报（null）时当没问题。
 */
function folderText(state: ConnectionState): string {
  if (state.link !== 'never' && state.link !== 'disconnected') return '';
  if (state.extensionReady === false) {
    return '扩展文件夹还没准备好：里面的文件还没放好，现在去 Chrome 里选会装不上。稍等一会儿点「重新检查」，还不行就重开一次风。';
  }
  if (state.bootstrapReady === false) {
    return '没能完成扩展配对：扩展文件夹里少了配对信息，扩展装上了也连不上风。点「重新检查」再看一遍，还不行就重开一次风。';
  }
  return '';
}

/**
 * 连上了只说连上；别的 AI 工具带起的连接器连着时补一句，关掉风也不断。出问题时只报问题。
 * 占着端口的是旧版连接器时说清是什么、怎么让出来，不只说「端口被占」；
 * 风自己的连接器要等旧的退出后重开风才接得上，所以句尾叫人重开风。
 */
export function statusText(state: ConnectionState): string {
  const { link, host } = state;
  const folder = folderText(state);
  if (folder !== '') return folder;
  if (link === 'port-busy' && state.oldConnector) {
    const version = state.connectorVersion === '' ? '版本不明' : `版本 ${state.connectorVersion}`;
    return `没能连上 Chrome 扩展：有旧版的 Gemini 连接器占着（${version}），多半是别的 AI 工具按旧配置带起来的。关掉那个工具，或把它的配置换成下面「给别的 AI 客户端接上」里的新配置，再重开风。`;
  }
  if (link !== 'connected') return STATUS_TEXT[link];
  if (host === 'connector') {
    return '已连上 Chrome 里的 Gemini 网页版（正由别的 AI 工具连着），可以直接提问和做深度研究，关掉风也不会断。';
  }
  return '已连上 Chrome 里的 Gemini 网页版，可以直接提问和做深度研究。';
}

/** 状态点的语气：连上是好，出问题是警示，其余中性。 */
function toneOf(link: GeminiLink): 'ok' | 'warn' | 'idle' {
  if (link === 'connected') return 'ok';
  if (link === 'checking' || link === 'never') return 'idle';
  return 'warn';
}

/** 状态点的语气：扩展文件夹没备好按警示，其余照连接状态。 */
export function toneOfState(state: ConnectionState): 'ok' | 'warn' | 'idle' {
  return folderText(state) === '' ? toneOf(state.link) : 'warn';
}

/** 断了、本机连接被占、扩展文件夹没备好时给「重新检查」；别的状态扩展自己会报上来。 */
export function canRecheck(state: ConnectionState): boolean {
  return state.link === 'disconnected' || state.link === 'port-busy' || folderText(state) !== '';
}
