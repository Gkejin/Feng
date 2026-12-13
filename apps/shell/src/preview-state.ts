/**
 * S26 预览窗格的失败回执：文件不在与没加载出来都写「打不开这个文件」。
 * 路径单独一个字段，界面第二行可以中间省略、悬停看全；英文错误码不进界面。
 */
import { PREVIEW_ADDRESS_EXTERNAL, PREVIEW_ADDRESS_INVALID } from '@feng/contracts';
export type PreviewStatus = 'idle' | 'loading' | 'ready' | 'failed';

export type PreviewFailureReason =
  'missing' | 'unsupported' | 'load-failed' | 'invalid-address' | 'external-address';

export interface PreviewFailure {
  readonly reason: PreviewFailureReason;
  readonly title: string;
  readonly message: string;
  readonly filePath: string;
}

export interface PreviewSourceView {
  readonly path: string;
  readonly name: string;
  readonly kind: 'html' | 'image' | 'pdf' | 'app';
}

export interface PreviewStateView {
  readonly status: PreviewStatus;
  readonly visible: boolean;
  readonly url: string;
  readonly source: PreviewSourceView | null;
  readonly failure: PreviewFailure | null;
}

/** 失败文案只展示去掉用户名密码的地址，凭据不进状态与界面。 */
function safeReference(reference: string): string {
  try {
    const url = new URL(reference);
    if (url.username !== '' || url.password !== '') {
      url.username = '';
      url.password = '';
      return url.href;
    }
  } catch {
    // 不是网址就原样留给下面的分支处理。
  }
  return reference;
}

/** 失败各一句中文：文件不在、没加载出来、地址格式不对、不是本机地址。 */
export function previewFailure(reason: PreviewFailureReason, reference: string): PreviewFailure {
  const safe = safeReference(reference);
  const detail = safe === '' ? '地址是空的' : safe;
  if (reason === 'invalid-address') {
    return { reason, title: PREVIEW_ADDRESS_INVALID, message: '', filePath: detail };
  }
  if (reason === 'external-address') {
    return {
      reason,
      title: PREVIEW_ADDRESS_EXTERNAL,
      message: '',
      filePath: detail,
    };
  }
  if (reason === 'load-failed' && /^https?:\/\//i.test(safe)) {
    return {
      reason,
      title: '打不开这个网页',
      message: `没连上 ${detail}，确认应用在跑，再点重试`,
      filePath: detail,
    };
  }
  return {
    reason,
    title: '打不开这个文件',
    message: reason === 'missing' ? `文件不在了：${detail}` : `没加载出来：${detail}`,
    filePath: detail,
  };
}

export function idlePreview(): PreviewStateView {
  return { status: 'idle', visible: false, url: '', source: null, failure: null };
}

export function loadingPreview(source: PreviewSourceView, url: string): PreviewStateView {
  return { status: 'loading', visible: false, url, source, failure: null };
}

export function loadedPreview(source: PreviewSourceView, url: string): PreviewStateView {
  return { status: 'ready', visible: true, url, source, failure: null };
}

/** 失败时把原生视图藏起来：人话画在占位格里，画在原生视图下面等于看不见。 */
export function failedPreview(
  source: PreviewSourceView | null,
  failure: PreviewFailure,
  url: string,
): PreviewStateView {
  return { status: 'failed', visible: false, url, source, failure };
}

export function shownPreview(state: PreviewStateView): PreviewStateView {
  return { ...state, visible: state.status === 'ready' };
}
