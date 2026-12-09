import { describe, expect, it } from 'vitest';
import type { ConnectionState } from './connection';
import { canRecheck, statusText, toneOfState } from './status-text';

/** 照 connection.ts 的 EMPTY 造一份状态；只想改哪个字段就传哪个。 */
function state(overrides: Partial<ConnectionState> = {}): ConnectionState {
  return {
    link: 'checking',
    host: '',
    launch: null,
    error: '',
    copied: '',
    extensionReady: null,
    bootstrapReady: null,
    oldConnector: false,
    connectorVersion: '',
    keepChats: false,
    keepPending: '',
    keepBefore: null,
    keepError: '',
    ...overrides,
  };
}

/** 676f048 定稿的状态字：写全句钉住，以后改字就要改这里。 */
const FOLDER_NOT_READY =
  '扩展文件夹还没准备好：里面的文件还没放好，现在去 Chrome 里选会装不上。稍等一会儿点「重新检查」，还不行就重开一次风。';
const BOOTSTRAP_MISSING =
  '没能完成扩展配对：扩展文件夹里少了配对信息，扩展装上了也连不上风。点「重新检查」再看一遍，还不行就重开一次风。';
const CONNECTED = '已连上 Chrome 里的 Gemini 网页版，可以直接提问和做深度研究。';
const CONNECTED_BY_OTHER =
  '已连上 Chrome 里的 Gemini 网页版（正由别的 AI 工具连着），可以直接提问和做深度研究，关掉风也不会断。';
const PORT_BUSY =
  '没能连上 Chrome 扩展：要用的端口被别的程序占着（多半是别的 AI 工具带起的 Gemini 连接）。关掉那个工具再点「重新检查」。';
function oldConnectorText(version: string): string {
  return `没能连上 Chrome 扩展：有旧版的 Gemini 连接器占着（${version}），多半是别的 AI 工具按旧配置带起来的。关掉那个工具，或把它的配置换成下面「给别的 AI 客户端接上」里的新配置，再重开风。`;
}

describe('Gemini 连接页状态字：扩展文件夹没备好', () => {
  it('没连上且扩展文件没放好：说文件夹没备好，状态点警示，给重新检查', () => {
    for (const link of ['never', 'disconnected'] as const) {
      const s = state({ link, extensionReady: false });
      expect(statusText(s)).toBe(FOLDER_NOT_READY);
      expect(toneOfState(s)).toBe('warn');
      expect(canRecheck(s)).toBe(true);
    }
  });

  it('连上了即使扩展文件没放好也不顶替：照连上那句，不给重新检查', () => {
    const s = state({ link: 'connected', host: 'feng', extensionReady: false });
    expect(statusText(s)).toBe(CONNECTED);
    expect(toneOfState(s)).toBe('ok');
    expect(canRecheck(s)).toBe(false);
  });

  it('没连上但少了配对信息（扩展文件没问题）：说配对那句，状态点警示，给重新检查', () => {
    const s = state({ link: 'disconnected', extensionReady: true, bootstrapReady: false });
    expect(statusText(s)).toBe(BOOTSTRAP_MISSING);
    expect(toneOfState(s)).toBe('warn');
    expect(canRecheck(s)).toBe(true);
  });

  it('扩展文件和配对信息都没报（老后端）：照原来那句', () => {
    expect(statusText(state({ link: 'never' }))).toBe(
      '还没检测到 Chrome 扩展，按下面的步骤装一次就能开始用。',
    );
    expect(statusText(state({ link: 'disconnected' }))).toBe(
      '没能连上 Chrome 扩展：没找到在运行的扩展。确认 Chrome 开着、扩展已打开，再点「重新检查」。',
    );
  });
});

describe('Gemini 连接页状态字：端口被占与连接器', () => {
  it('旧版连接器占着且有版本号：说版本 x', () => {
    const s = state({ link: 'port-busy', oldConnector: true, connectorVersion: '1.2.3' });
    expect(statusText(s)).toBe(oldConnectorText('版本 1.2.3'));
  });

  it('旧版连接器占着但没版本号：说版本不明', () => {
    const s = state({ link: 'port-busy', oldConnector: true, connectorVersion: '' });
    expect(statusText(s)).toBe(oldConnectorText('版本不明'));
  });

  it('不是旧版连接器占着：照原来端口被占那句，版本号不顶替', () => {
    const s = state({ link: 'port-busy', oldConnector: false, connectorVersion: '1.2.3' });
    expect(statusText(s)).toBe(PORT_BUSY);
  });

  it('别的 AI 工具带起的连接器连着：补一句正由别的 AI 工具连着', () => {
    expect(statusText(state({ link: 'connected', host: 'connector' }))).toBe(CONNECTED_BY_OTHER);
  });
});

describe('Gemini 连接页状态点语气', () => {
  it('连上是好、检查中和没检测到是中性、出问题警示', () => {
    expect(toneOfState(state({ link: 'connected' }))).toBe('ok');
    expect(toneOfState(state({ link: 'checking' }))).toBe('idle');
    expect(toneOfState(state({ link: 'never' }))).toBe('idle');
    expect(toneOfState(state({ link: 'port-busy', oldConnector: true }))).toBe('warn');
  });
});

describe('Gemini 连接页：给不给「重新检查」', () => {
  it('正在看、没登录、页面出错、已连上都不给', () => {
    expect(canRecheck(state({ link: 'checking' }))).toBe(false);
    expect(canRecheck(state({ link: 'not-logged-in' }))).toBe(false);
    expect(canRecheck(state({ link: 'page-error' }))).toBe(false);
    expect(canRecheck(state({ link: 'connected' }))).toBe(false);
  });

  it('断开、端口被占都给', () => {
    expect(canRecheck(state({ link: 'disconnected' }))).toBe(true);
    expect(canRecheck(state({ link: 'port-busy' }))).toBe(true);
  });
});
