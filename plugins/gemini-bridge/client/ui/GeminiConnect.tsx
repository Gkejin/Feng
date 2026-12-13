import { useId, type ReactNode } from 'react';
import { jsonConfig, tomlConfig } from './client-config';
import {
  copyClientConfig,
  copyExtensionsPage,
  openExtensionFolder,
  recheck,
  setKeepChats,
  useConnection,
} from './connection';
import { keepSwitchView } from './keep-chats';
import { canRecheck, statusLines, toneOfState } from './status-text';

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

/** 「用完删掉 Gemini 里的会话」：开关值 = !keepChats；翻动就存，存不上翻回并写原因。 */
function KeepChatsRow() {
  const state = useConnection();
  const view = keepSwitchView(state);
  const descId = useId();
  return (
    <div className="gb-keep" data-testid="gb-keep-chats">
      <div className="gb-keep-head">
        <span className="gb-keep-label">用完删掉 Gemini 里的会话</span>
        {view.hint === '' ? null : <span className="gb-keep-hint">{view.hint}</span>}
        <button
          type="button"
          role="switch"
          aria-checked={view.checked}
          aria-label="用完删掉 Gemini 里的会话"
          aria-describedby={descId}
          aria-busy={view.busy}
          className={'settings-switch' + (view.checked ? ' is-on' : '')}
          disabled={view.disabled}
          data-testid="gb-keep-switch"
          onClick={() => setKeepChats(!view.checked)}
        >
          <span className="settings-switch-thumb" />
        </button>
      </div>
      <p className="gb-keep-desc" id={descId}>
        每次问完就把这次在 Gemini 网页版里开的会话删掉，你的 Gemini
        历史里不留。关掉就留着，方便以后回去看。
      </p>
      {state.keepError === '' ? null : (
        <p className="gb-error" role="alert" data-testid="gb-keep-error">
          {state.keepError}
        </p>
      )}
    </div>
  );
}

/**
 * 状态卡：页面里最先看到的东西。第一行加粗说现象，第二行说原因和要做什么，需要时右边带「重新检查」；
 * 状态一变读屏会念（polite）；点了「重新检查」当场变「检查中…」点不动，查完结果就在卡里换，不弹窗。
 * 按钮做不成的原因（复制、打开文件夹没成）也收进卡底部，不另占一块。
 */
function StatusCard() {
  const state = useConnection();
  const lines = statusLines(state);
  return (
    <div
      className="gb-status"
      role="status"
      aria-live="polite"
      data-testid="gb-status"
      data-tone={toneOfState(state)}
    >
      <span className="gb-dot" aria-hidden="true" />
      <div className="gb-status-text">
        <strong className="gb-status-title">{lines.title}</strong>
        <span className="gb-status-detail">{lines.detail}</span>
      </div>
      {canRecheck(state) ? (
        <button
          type="button"
          className="gb-btn gb-recheck"
          data-testid="gb-recheck"
          disabled={state.rechecking}
          aria-busy={state.rechecking}
          onClick={() => void recheck()}
        >
          {state.rechecking ? '检查中…' : '重新检查'}
        </button>
      ) : null}
      {state.error !== '' ? (
        <p className="gb-error gb-status-error" role="alert" data-testid="gb-error">
          {state.error}
        </p>
      ) : null}
    </div>
  );
}

/** 一个区：小标题加内容；区和区之间隔一大档，区里各项隔一小档。 */
function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  const id = useId();
  return (
    <section className="gb-section" aria-labelledby={id}>
      <h3 className="gb-section-title" id={id}>
        {title}
      </h3>
      {children}
    </section>
  );
}

/**
 * 左栏「Gemini 网页版」点进来的整页，分四区（参考包 项目/风/调研/界面参考/Gemini网页版 第 3 节）：
 * 状态卡（主角，不加小标题）、使用设置、安装扩展、隐私和账号风险。页头「← 回到对话」和页名由外壳的整页外框给。
 * 装扩展四步只在从没连上过时摊开，别的状态收进折叠（还没收到状态时也收着，免得先摊开又塌回去）。
 */
export function GeminiPage() {
  const state = useConnection();
  return (
    <section className="gb-page" aria-label="Gemini 网页版" data-testid="gemini-connect">
      <p className="gb-lead">
        装上风自带的 Chrome 扩展，就能用你自己的 Gemini
        网页版账号提问、做深度研究并取回答案，不额外花钱，也不用交密码。
      </p>
      <StatusCard />
      <Section title="使用设置">
        <KeepChatsRow />
      </Section>
      <Section title="安装扩展">
        {state.link === 'never' ? (
          <InstallSteps />
        ) : (
          <details className="gb-fold">
            <summary>安装或重装扩展的步骤</summary>
            <InstallSteps />
          </details>
        )}
        <ClientSetup />
      </Section>
      <Section title="隐私和账号风险">
        <p className="gb-note">
          这个扩展只在 Gemini 网页版（gemini.google.com）和谷歌搜索页（google.com，查谷歌搜索 AI
          模式的实时网页用）工作，只在你的电脑上和风传消息，不会读取你的其他网页和浏览记录，也不会保存你的谷歌账号密码。
        </p>
        <p className="gb-risk">
          不过谷歌条款对在网页里替你提问、取回答案这类操作没有明文禁止也没有明文允许，使用存在一定账号风险，请自行权衡。
        </p>
      </Section>
    </section>
  );
}
