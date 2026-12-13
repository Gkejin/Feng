/**
 * 对话头上的两件事：旁问（问一句，不写进这个对话）、导出（这个对话存成 Markdown）。
 * 命令面板和按钮共用这一份：面板里点「分出新对话」也是把头上的旁问框打开。
 */
import { createStore, exportSession, messageOf } from '@host';

export interface SessionToolsState {
  /** 旁问框开着没有。 */
  readonly asideOpen: boolean;
  /** 刚做完的那件事的结果：导出存到了哪、没成为什么；null 不显示。 */
  readonly notice: { readonly kind: 'done' | 'error'; readonly text: string } | null;
}

/** 成功的提示过这么久自己收起；没成的留着，等你看完点「知道了」。 */
const DONE_NOTICE_MS = 8000;

export const sessionTools = createStore<SessionToolsState>(() => ({
  asideOpen: false,
  notice: null,
}));

let noticeTimer: ReturnType<typeof setTimeout> | null = null;

export function showNotice(kind: 'done' | 'error', text: string): void {
  if (noticeTimer !== null) clearTimeout(noticeTimer);
  noticeTimer = null;
  sessionTools.setState({ notice: { kind, text } });
  if (kind === 'done') {
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      sessionTools.setState({ notice: null });
    }, DONE_NOTICE_MS);
  }
}

export function clearNotice(): void {
  if (noticeTimer !== null) clearTimeout(noticeTimer);
  noticeTimer = null;
  sessionTools.setState({ notice: null });
}

export function setAsideOpen(open: boolean): void {
  sessionTools.setState({ asideOpen: open });
}

/** 导出对话：交给群服务拼正文、本体弹另存为；存好后资源管理器里会选中它。 */
export async function exportCurrent(sessionId: string): Promise<void> {
  if (sessionId === '') {
    showNotice('error', '没能导出对话：这个对话还没有消息，先说一句再导出');
    return;
  }
  try {
    const result = await exportSession(sessionId);
    if (result.ok) {
      showNotice('done', `已导出到 ${result.path}`);
    } else if (result.canceled !== true) {
      showNotice('error', `没能导出对话：${result.reason}。换个位置再导出一次试试`);
    }
  } catch (error: unknown) {
    showNotice('error', `没能导出对话：${messageOf(error)}。再导出一次试试`);
  }
}

/** 卸下插件时收掉定时器和提示。 */
export function resetSessionTools(): void {
  clearNotice();
  sessionTools.setState({ asideOpen: false });
}
