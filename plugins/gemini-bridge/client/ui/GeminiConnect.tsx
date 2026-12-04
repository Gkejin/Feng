import {
  copyExtensionsPage,
  openExtensionFolder,
  recheck,
  useConnection,
  type GeminiLink,
} from './connection';

/** 状态文字照 Antigravity 定稿；「重新检查」只是再看一眼，扩展断了会自己重连。 */
const STATUS_TEXT: Readonly<Record<GeminiLink, string>> = {
  checking: '正在看扩展连没连上…',
  never: '还没检测到 Chrome 扩展，按下面的步骤装一次就能开始用。',
  disconnected: '暂时没连上扩展，请确认 Chrome 已打开且扩展没有被关掉，然后点「重新检查」试试。',
  connected: '已连上 Chrome 里的 Gemini，现在可以直接让风帮你提问和做深度研究了。',
  'not-logged-in':
    'Chrome 里还没登录 Gemini，请打开 gemini.google.com 登录你的谷歌账号，登好后会自动恢复。',
  'page-error': 'Gemini 网页出了点问题，请切回 Chrome 刷新一下 Gemini 页面，确认能正常聊天后再试。',
};

/** 状态点的语气：连上是好，出问题是警示，其余中性。 */
function toneOf(link: GeminiLink): 'ok' | 'warn' | 'idle' {
  if (link === 'connected') return 'ok';
  if (link === 'not-logged-in' || link === 'page-error' || link === 'disconnected') return 'warn';
  return 'idle';
}

/** 安装四步：一步一个动作，第 1、3 步各带一个按钮。 */
function InstallSteps() {
  const state = useConnection();
  return (
    <ol className="gb-steps" data-testid="gb-steps">
      <li>
        <span>复制扩展页地址，粘贴到 Chrome 地址栏并按回车打开。</span>
        <button
          type="button"
          className="gb-btn"
          data-testid="gb-copy"
          onClick={() => void copyExtensionsPage()}
        >
          {state.copied ? '已复制' : '复制扩展页地址'}
        </button>
      </li>
      <li>
        <span>在页面右上角，把「开发者模式」开关打开。</span>
      </li>
      <li>
        <span>点左上角「加载已解压的扩展程序」，选中风提供的扩展文件夹。</span>
        <button
          type="button"
          className="gb-btn"
          data-testid="gb-open-folder"
          onClick={() => void openExtensionFolder()}
        >
          打开扩展文件夹
        </button>
      </li>
      <li>
        <span>选完就装好了，稍等几秒扩展会自动连上风，不用再设置；风以后换版也不用重装扩展。</span>
      </li>
    </ol>
  );
}

/** 设置页里的「连接你的 Gemini」：状态一行、安装步骤、隐私说明。连上后步骤收起，要重装时再展开。 */
export function GeminiConnectPanel() {
  const state = useConnection();
  const connected = state.link === 'connected';
  return (
    <section className="settings-group" data-group="连接你的 Gemini" data-testid="gemini-connect">
      <h2 className="settings-group-title">连接你的 Gemini</h2>
      <p className="gb-lead">
        装上风自带的 Chrome 扩展后，风就能用你自己的 Gemini
        账号帮你提问、做深度研究并取回答案，不花额外的钱，也不用把密码交给风。
      </p>
      <div
        className="gb-status"
        role="status"
        data-testid="gb-status"
        data-tone={toneOf(state.link)}
      >
        <span className="gb-dot" aria-hidden="true" />
        <span className="gb-status-text">{STATUS_TEXT[state.link]}</span>
        {state.link === 'disconnected' ? (
          <button
            type="button"
            className="gb-btn"
            data-testid="gb-recheck"
            onClick={() => void recheck()}
          >
            重新检查
          </button>
        ) : null}
      </div>
      {connected ? (
        <details className="gb-reinstall">
          <summary>重新安装扩展的步骤</summary>
          <InstallSteps />
        </details>
      ) : (
        <InstallSteps />
      )}
      {state.error !== '' ? (
        <p className="gb-error" role="alert" data-testid="gb-error">
          {state.error}
        </p>
      ) : null}
      <p className="gb-note">
        这个扩展只在 gemini.google.com
        页面工作，不会读取你的其他网页和浏览记录；不过谷歌条款对这类代填操作没有明文禁止也没有明文允许，使用存在一定账号风险，请自行权衡。
      </p>
    </section>
  );
}
