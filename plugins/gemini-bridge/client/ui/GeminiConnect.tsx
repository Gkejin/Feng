import { useId } from 'react';
import { jsonConfig, tomlConfig } from './client-config';
import {
  copyClientConfig,
  copyExtensionsPage,
  openExtensionFolder,
  recheck,
  useConnection,
  type ConnectionState,
  type GeminiLink,
} from './connection';

/**
 * 文字和显隐照定稿：记忆仓库 项目/风/调研/界面参考/设置页/Gemini设置接连接器.md。
 * 「重新检查」只是再看一眼，扩展断了会自己重连。
 */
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
function statusText(state: ConnectionState): string {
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

/** 状态点的语气：扩展文件夹没备好按警示，其余照连接状态。 */
function toneOfState(state: ConnectionState): 'ok' | 'warn' | 'idle' {
  return folderText(state) === '' ? toneOf(state.link) : 'warn';
}

/** 状态点的语气：连上是好，出问题是警示，其余中性。 */
function toneOf(link: GeminiLink): 'ok' | 'warn' | 'idle' {
  if (link === 'connected') return 'ok';
  if (link === 'checking' || link === 'never') return 'idle';
  return 'warn';
}

/** 断了、本机连接被占、扩展文件夹没备好时给「重新检查」；别的状态扩展自己会报上来。 */
function canRecheck(state: ConnectionState): boolean {
  return state.link === 'disconnected' || state.link === 'port-busy' || folderText(state) !== '';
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
          {state.copied === 'page' ? '已复制' : '复制扩展页地址'}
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
        <span>
          选完就装好了，稍等几秒会自动连上，不用再设置；平时保持「开发者模式」开着，风以后更新到新版也不用重装扩展。
        </span>
      </li>
    </ol>
  );
}

/** 一份能直接贴的配置：标签、复制按钮、单行不折可横滚的配置框；还没读到配置时按钮不能点。 */
function ConfigBox({
  label,
  kind,
  text,
  hint,
}: {
  readonly label: string;
  readonly kind: 'json' | 'toml';
  readonly text: string;
  readonly hint?: string;
}) {
  const state = useConnection();
  const labelId = useId();
  return (
    <div className="gb-config">
      <div className="gb-config-head">
        <span className="gb-config-label" id={labelId}>
          {label}
        </span>
        {/* 两个按钮字一样，读屏名带上是哪一份。 */}
        <button
          type="button"
          className="gb-btn"
          data-testid={'gb-copy-' + kind}
          aria-label={(state.copied === kind ? '已复制' : '复制配置') + '（' + label + '）'}
          disabled={text === ''}
          onClick={() => void copyClientConfig(kind)}
        >
          {state.copied === kind ? '已复制' : '复制配置'}
        </button>
      </div>
      {/*
       * 能横滚的框要能用键盘进去（带名字的 region）；点一下或 Tab 进来就整段选中，
       * 剪贴板不让写时按 Ctrl+C 拿到的也是完整配置。
       */}
      <pre
        className="gb-config-text"
        role="region"
        aria-labelledby={labelId}
        tabIndex={0}
        onFocus={(event) => window.getSelection()?.selectAllChildren(event.currentTarget)}
      >
        {text === '' ? '正在准备配置内容…' : text}
      </pre>
      {hint === undefined ? null : <p className="gb-config-hint">{hint}</p>}
    </div>
  );
}

/**
 * 给别的 AI 客户端接上（可选）：一直默认收着，只在风里用的人不用管。
 * 还没收到状态时照样在（免得打开设置页跳一下）；收到了却没带启动配置（老后端）整块不出。
 */
function ClientSetup() {
  const state = useConnection();
  const launch = state.launch;
  if (launch === null && state.link !== 'checking') return null;
  return (
    <details className="gb-fold" data-testid="gb-clients">
      <summary>给别的 AI 客户端接上（可选）</summary>
      <p className="gb-fold-lead">
        只在风里用的不用管这一块。平时还用 Claude Code、Codex 这类别的 AI 客户端、想在里面直接问
        Gemini
        网页版的，把风自带的连接器登记进它的外部工具配置（MCP），客户端一开就会带起连接器，风关着也能用。
      </p>
      <ol className="gb-steps">
        <li>
          <span>
            先按上面的步骤装好 Chrome 扩展，等上面显示「已连上」（和风共用同一个扩展，不用重装）。
          </span>
        </li>
        <li>
          <span>复制下面对应的配置，贴进那个客户端的外部工具配置（MCP）：</span>
          <ConfigBox
            label="Claude Code、Antigravity 这类"
            kind="json"
            text={launch === null ? '' : jsonConfig(launch)}
            hint={
              '贴进个人主文件夹下的 .gemini\\config\\mcp_config.json（Antigravity 用），或项目文件夹根目录的 .mcp.json（Claude Code 用）；个人主文件夹在资源管理器地址栏输入 %USERPROFILE% 回车就能打开。文件里已经有 "mcpServers" 的，只把 "gemini" 这一项加进去。'
            }
          />
          <ConfigBox
            label="Codex"
            kind="toml"
            text={launch === null ? '' : tomlConfig(launch)}
            hint={
              '贴进个人主文件夹下的 .codex\\config.toml（Codex 用）；个人主文件夹在资源管理器地址栏输入 %USERPROFILE% 回车就能打开。'
            }
          />
        </li>
        <li>
          <span>
            保存后重启那个客户端，工具里多出
            gemini_ask（提问）、gemini_wait（等回答）、gemini_result（查状态）就是接好了。
          </span>
        </li>
      </ol>
      <p className="gb-fold-lead">
        风和别的 AI 客户端共用同一个 Chrome 扩展，谁先开就由谁连着，同时开着也不会打架。
      </p>
    </details>
  );
}

/**
 * 设置页里的「Gemini 网页版」：状态一行、装扩展四步、给别的 AI 客户端接上、隐私说明。
 * 装扩展四步只在从没连上过时摊开，别的状态收进折叠（还没收到状态时也收着，免得先摊开又塌回去）。
 */
export function GeminiConnectPanel() {
  const state = useConnection();
  return (
    <section className="settings-group" data-group="Gemini 网页版" data-testid="gemini-connect">
      <h2 className="settings-group-title">Gemini 网页版</h2>
      <p className="gb-lead">
        装上风自带的 Chrome 扩展，就能用你自己的 Gemini
        网页版账号提问、做深度研究并取回答案，不额外花钱，也不用交密码。
      </p>
      <div
        className="gb-status"
        role="status"
        data-testid="gb-status"
        data-tone={toneOfState(state)}
      >
        <span className="gb-dot" aria-hidden="true" />
        <span className="gb-status-text">{statusText(state)}</span>
        {canRecheck(state) ? (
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
      {state.link === 'never' ? (
        <>
          <h3 className="gb-subtitle">安装 Chrome 扩展</h3>
          <InstallSteps />
        </>
      ) : (
        <details className="gb-fold">
          <summary>安装或重装扩展的步骤</summary>
          <InstallSteps />
        </details>
      )}
      <ClientSetup />
      {state.error !== '' ? (
        <p className="gb-error" role="alert" data-testid="gb-error">
          {state.error}
        </p>
      ) : null}
      <p className="gb-note">
        这个扩展只在 Gemini 网页版（gemini.google.com）和谷歌搜索页（google.com，查谷歌搜索 AI
        模式的实时网页用）工作，只在你的电脑上和风传消息，不会读取你的其他网页和浏览记录，也不会保存你的谷歌账号密码；不过谷歌条款对在网页里替你提问、取回答案这类操作没有明文禁止也没有明文允许，使用存在一定账号风险，请自行权衡。
      </p>
    </section>
  );
}
