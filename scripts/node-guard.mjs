/**
 * 出包、跑受影响检查前先看这次用的是哪个 Node：PATH 上有两个 Node 时，Marvis 自带的那个可能排在前面，
 * 用它跑会版本对不上、原生模块装不起来，报错看着像产品坏了。落在 Marvis 目录下就当场停下说清楚。
 */
import process from 'node:process';

const MARVIS_DIR_RE = /[\\/]marvis[\\/]/iu;

/** 这次的 Node 在 Marvis 目录下就回说明，否则回空串。 */
export function marvisNodeProblem(execPath = process.execPath) {
  const path = String(execPath ?? '');
  if (!MARVIS_DIR_RE.test(path)) return '';
  return (
    '这次用的 Node 是 Marvis 自带的（' +
    path +
    '）：PATH 上有两个 Node，Marvis 的排在前面了。' +
    '把系统装的 Node 挪到 PATH 前面，或用它的完整路径再跑一遍。'
  );
}

/** 落在 Marvis 目录下就抛错。 */
export function assertNotMarvisNode(execPath = process.execPath) {
  const problem = marvisNodeProblem(execPath);
  if (problem !== '') throw new Error(problem);
}
