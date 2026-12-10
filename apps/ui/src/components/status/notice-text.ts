/**
 * 提示条文字怎么拆：第一行是现象（加粗），其余是说明；「」括起来的对象名单独成段，
 * 太长时界面截断、悬停看全名；数字连单位整块不拆行。纯函数，单测直接测。
 * 规格见 design-manual 场景/10-AI产品界面.md「提示条用人话分行写」。
 */

export interface NoticeLines {
  /** 加粗的第一行；文字里没有换行时是 null，整段照旧一段。 */
  readonly title: string | null;
  readonly body: string;
}

/** 按第一个换行拆成现象一行和说明；没有换行、或拆出来有一边是空的，就照旧一段。 */
export function splitNoticeLines(text: string): NoticeLines {
  const index = text.indexOf('\n');
  if (index < 0) return { title: null, body: text };
  const title = text.slice(0, index).trim();
  const body = text
    .slice(index + 1)
    .replace(/\s*\n\s*/gu, ' ')
    .trim();
  if (title === '') return { title: null, body };
  if (body === '') return { title: null, body: title };
  return { title, body };
}

export type NoticePiece =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'num'; readonly value: string }
  | { readonly kind: 'name'; readonly value: string };

const PIECE = /(「[^」\n]+」)|(\d+(?:\.\d+)?\s*(?:分钟|件事|个|件|条|次|轮|秒))/gu;

/** 一行字切成普通字、数字连单位、「」对象名三种段。 */
export function noticePieces(line: string): readonly NoticePiece[] {
  const pieces: NoticePiece[] = [];
  let last = 0;
  for (const match of line.matchAll(PIECE)) {
    const index = match.index ?? 0;
    if (index > last) pieces.push({ kind: 'text', value: line.slice(last, index) });
    pieces.push({
      kind: match[1] === undefined ? 'num' : 'name',
      value: match[0],
    });
    last = index + match[0].length;
  }
  if (last < line.length) pieces.push({ kind: 'text', value: line.slice(last) });
  return pieces;
}
