/**
 * 「用完删掉 Gemini 里的会话」开关的状态怎么变：纯函数，界面和单测共用。
 * 后台的 keepChats 为 true 是留着会话；开关显示的是「用完删掉」，所以开关值 = !keepChats。
 * 规格见记忆仓库 项目/风/调研/界面参考/插件中心/插件中心.md 3.4「例：Gemini 网页版的页」。
 */

export interface KeepChatsState {
  /** 后台记着的值；还没收到第一帧状态时为 null。 */
  readonly keepChats: boolean | null;
  /** 正在等回执的那次请求编号；空串是没在存。 */
  readonly keepPending: string;
  /** 翻之前的值：存不上时翻回去用。 */
  readonly keepBefore: boolean | null;
  /** 上一次没存上的原因，界面写成一行红字；空串是没出错。 */
  readonly keepError: string;
}

export const KEEP_CHATS_EMPTY: KeepChatsState = {
  keepChats: null,
  keepPending: '',
  keepBefore: null,
  keepError: '',
};

/** 等后台回话最多等多久；过了就当没存上，翻回去。 */
export const KEEP_CHATS_TIMEOUT_MS = 15_000;

/** 状态帧里的 keepChats：不是布尔（老后端没带）当 false，也就是默认用完就删。 */
export function keepChatsOfFrame(frame: Record<string, unknown>): boolean {
  return frame['keepChats'] === true;
}

/** 收到一帧状态（ok:true）：以它为准；是这次请求的回执就收掉「切换中」。 */
export function applyStatusFrame(
  state: KeepChatsState,
  frame: Record<string, unknown>,
): KeepChatsState {
  const settled = state.keepPending !== '' && frame['requestId'] === state.keepPending;
  // 还在等回执时别的状态帧（连接变了）不能把刚翻的开关又翻回去。
  if (state.keepPending !== '' && !settled) return state;
  return {
    keepChats: keepChatsOfFrame(frame),
    keepPending: '',
    keepBefore: null,
    keepError: settled ? '' : state.keepError,
  };
}

/** 没存上的那句：后台给的原因已经带「没存上」就照写，没带就补上。 */
export function keepChatsFailureText(error: unknown): string {
  const text = typeof error === 'string' ? error.trim() : '';
  if (text === '') return '没存上：风没说原因，稍后再点一次';
  return text.includes('没存上') ? text : `没存上：${text}`;
}

/** 收到这次请求的失败回执（或等超时）：翻回原值，记下原因。 */
export function applyFailure(
  state: KeepChatsState,
  requestId: string,
  error: unknown,
): KeepChatsState {
  if (state.keepPending === '' || requestId !== state.keepPending) return state;
  return {
    keepChats: state.keepBefore,
    keepPending: '',
    keepBefore: null,
    keepError: keepChatsFailureText(error),
  };
}

/** 点了开关：先按新值显示并标「切换中」，记下原值；还没读到值或正在存时不动。 */
export function startToggle(
  state: KeepChatsState,
  deleteAfterUse: boolean,
  requestId: string,
): KeepChatsState {
  if (state.keepChats === null || state.keepPending !== '') return state;
  return {
    keepChats: !deleteAfterUse,
    keepPending: requestId,
    keepBefore: state.keepChats,
    keepError: '',
  };
}

/** 开关怎么画：开没开、能不能点、旁边写什么。 */
export function keepSwitchView(state: KeepChatsState): {
  readonly checked: boolean;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly hint: string;
} {
  if (state.keepChats === null) {
    return { checked: false, busy: true, disabled: true, hint: '正在读取…' };
  }
  const busy = state.keepPending !== '';
  return { checked: !state.keepChats, busy, disabled: busy, hint: busy ? '正在保存…' : '' };
}
