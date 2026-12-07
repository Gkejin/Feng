/**
 * 体检卡里「打开日志文件夹」「去登录」「换个数据目录」没成时，在那一行下面写的一句：
 * 原因照外壳回执或抛出的错，后面接按钮名和下一步。成了、或挑文件夹时点了取消（回执没原因）不说话。
 */
import { messageOf } from '../../host/kit/format';

export type HealthActionKind = 'logs' | 'login' | 'path';

function trimReason(reason: string): string {
  return reason.trim().replace(/[。.]+$/u, '');
}

/** 外壳回执是 { ok, reason? }：ok 为 false 且带原因才算要说的失败。 */
export function actionFailureReason(result: unknown): string {
  if (typeof result !== 'object' || result === null) return '';
  const record = result as { readonly ok?: unknown; readonly reason?: unknown };
  if (record.ok !== false || typeof record.reason !== 'string') return '';
  return trimReason(record.reason);
}

export function actionFailureText(kind: HealthActionKind, reason: string): string {
  const why = trimReason(reason);
  if (why === '') return '';
  if (kind === 'logs') return `没能打开日志文件夹：${why}。再点一次「打开日志文件夹」试试`;
  if (kind === 'login') {
    return `没能打开登录窗口：${why}。再点一次「去登录」试试，或点「问风怎么处理」`;
  }
  return `没能换数据目录：${why}。再点一次「换个数据目录」，挑一个能写的文件夹`;
}

/** 调外壳的一个动作，回那一行该写的话；入口不在、抛错、回执没成都算没成。 */
export async function runHealthAction(
  kind: HealthActionKind,
  call: (() => unknown) | undefined,
): Promise<string> {
  if (call === undefined) return actionFailureText(kind, '这个版本的风没有这个入口');
  try {
    return actionFailureText(kind, actionFailureReason(await call()));
  } catch (error: unknown) {
    return actionFailureText(kind, messageOf(error) || '没拿到原因');
  }
}
