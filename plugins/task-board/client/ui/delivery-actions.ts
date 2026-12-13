/**
 * 交回文件那几个按钮（复制位置、打开、在文件夹里显示）的状态：
 * 同一个文件等回执时再点不再发；没成的原因写在那个文件下；复制成了先写「已复制位置」，过一会儿换回来。
 */
import type { DeliveryFileAction } from './handoff';
import { withNextStep } from './center-actions';

/** 打开、在文件夹里显示、复制位置没成时各自的说法。 */
/** 没成以后能做的下一步：打不开、显示不了先核对文件还在不在；复制没成的原因里已经写了怎么办。 */
const NEXT_STEP: Readonly<Record<DeliveryFileAction, string>> = {
  open: '点「复制位置」核对文件还在不在',
  reveal: '点「复制位置」核对文件还在不在',
  copyPath: '',
};

export const FAILED: Readonly<Record<DeliveryFileAction, string>> = {
  open: '没能打开',
  reveal: '没能在文件夹里显示',
  copyPath: '没能复制位置',
};

/** 「已复制位置」停多久再换回「复制位置」。 */
export const COPIED_MS = 2_000;

/** 交回文件那几个按钮眼下的样子。 */
export interface DeliveryState {
  /** 正在等回执的文件和它在做的事。 */
  readonly busy: Readonly<Record<string, DeliveryFileAction>>;
  /** 每个文件上一次没成的原因，成了是空串。 */
  readonly errors: Readonly<Record<string, string>>;
  /** 刚复制了位置的那个文件，没有是空串。 */
  readonly copied: string;
}

/** 刚展开时：没在等回执、没出错、没复制过。 */
export const EMPTY_DELIVERY: DeliveryState = { busy: {}, errors: {}, copied: '' };

/** 点了、回执回来、复制成没成、「已复制位置」到点。 */
export type DeliveryEvent =
  | { readonly type: 'start'; readonly file: string; readonly action: DeliveryFileAction }
  | {
      readonly type: 'finish';
      readonly file: string;
      readonly action: DeliveryFileAction;
      /** 没成的原因；成了是空串。 */
      readonly problem: string;
    }
  | { readonly type: 'copied'; readonly file: string }
  | { readonly type: 'copyFailed'; readonly file: string }
  | { readonly type: 'copiedExpired'; readonly file: string };

/** 收一件事，回新状态；不该理的（等回执时又点）原样返回同一个对象。 */
export function deliveryActions(state: DeliveryState, event: DeliveryEvent): DeliveryState {
  const { file } = event;
  switch (event.type) {
    case 'start':
      if (state.busy[file] !== undefined) return state;
      return {
        ...state,
        busy: { ...state.busy, [file]: event.action },
        errors: { ...state.errors, [file]: '' },
      };
    case 'finish': {
      const busy = { ...state.busy };
      delete busy[file];
      const next = NEXT_STEP[event.action];
      const error =
        event.problem === ''
          ? ''
          : next === ''
            ? `${FAILED[event.action]}：${event.problem}`
            : withNextStep(FAILED[event.action], event.problem, next);
      return { ...state, busy, errors: { ...state.errors, [file]: error } };
    }
    case 'copied':
      return { ...state, copied: file, errors: { ...state.errors, [file]: '' } };
    case 'copyFailed':
      return {
        ...state,
        copied: state.copied === file ? '' : state.copied,
        errors: {
          ...state.errors,
          [file]: `${FAILED.copyPath}：剪贴板暂时用不了，手动选中上面的位置复制`,
        },
      };
    case 'copiedExpired':
      return state.copied === file ? { ...state, copied: '' } : state;
  }
}
