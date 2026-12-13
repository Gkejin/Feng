export type EmptyKind =
  'no-content' | 'no-match' | 'no-approvals' | 'no-tasks' | 'prerequisite' | 'failed';
export type ErrorLevel = 'inline' | 'banner' | 'screen';

export interface EmptyView {
  readonly reason: string;
  readonly expectation: string;
  readonly action: string;
  readonly tone: 'neutral' | 'error';
}

export interface ErrorView {
  readonly level: ErrorLevel;
  readonly code: string;
  readonly message: string;
}

export function loadingLabel(elapsedMs: number): string {
  if (elapsedMs >= 10000) {
    return '已经十秒了，可以取消';
  }
  if (elapsedMs >= 1000) {
    return '正在读取对话…';
  }
  if (elapsedMs >= 300) {
    return '正在加载…';
  }
  return '';
}

export function emptyState(kind: EmptyKind, keyword = ''): EmptyView {
  switch (kind) {
    case 'no-content':
      return {
        reason: '这个帮手小组还没有消息',
        expectation: '说一句要做什么，成员会在这里回话',
        action: '发一条消息',
        tone: 'neutral',
      };
    case 'no-match':
      return {
        reason: `没找到含「${keyword}」的内容`,
        expectation: '换个说法试试，或者清除筛选看全部',
        action: '清除筛选',
        tone: 'neutral',
      };
    case 'no-approvals':
      return {
        reason: '没有待批准的事',
        expectation: '只读动作已按你的设置自动放行，去设置里改',
        action: '去设置里改',
        tone: 'neutral',
      };
    case 'no-tasks':
      return {
        reason: '这个帮手小组还没有任务',
        expectation: '要几步配合才做得完的事，主助手会拆成任务列在这里',
        action: '发一条任务',
        tone: 'neutral',
      };
    case 'prerequisite':
      return {
        reason: `这台机器上还没找到 ${keyword}`,
        expectation: '装好并登录后就能干活，这句话我先记下了',
        action: '去看安装方式',
        tone: 'neutral',
      };
    case 'failed':
      return {
        reason: '这段内容没加载出来',
        expectation: '重试后会重新读取，已填的内容不会丢',
        action: '重试',
        tone: 'error',
      };
  }
}

/** 界面只显示错误码与一句人话，不显示堆栈（工程约定 02-11）。 */
export function errorLayer(level: ErrorLevel, code: string, message: string): ErrorView {
  return { level, code, message: message.split('\n')[0] ?? message };
}
