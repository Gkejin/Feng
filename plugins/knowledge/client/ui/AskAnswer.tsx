/**
 * 资料库问答的「直接回答」：拿这次没标「不用这段」的几段，请资料库主力模型就这几段作答，答案摆在结果上方。
 * 回答里的【1】【2】是送去的第几段，点了跳到那一段；后端只回 { ok, answer, reason }，这里按外部数据收。
 */

/** 送去作答的一段：后端只要正文，出处由界面按序号对回去。 */
export interface AnswerSource {
  readonly key: string;
  readonly text: string;
}

/** 后端回的那一包，逐字段兜底：不是对象、没写 ok 的都当没答成。 */
export interface AnswerReply {
  readonly ok: boolean;
  readonly answer: string;
  readonly reason: string;
}

export function answerReplyFrom(raw: unknown): AnswerReply {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, answer: '', reason: '' };
  }
  const record = raw as Record<string, unknown>;
  const answer = typeof record['answer'] === 'string' ? record['answer'].trim() : '';
  const reason = typeof record['reason'] === 'string' ? record['reason'].trim() : '';
  return { ok: record['ok'] === true && answer !== '', answer, reason };
}

/** 发给后端的那份：只带正文，顺序就是回答里【n】的 n。 */
export function answerPayload(
  question: string,
  sources: readonly AnswerSource[],
): { readonly op: 'ask'; readonly question: string; readonly passages: { text: string }[] } {
  return { op: 'ask', question, passages: sources.map((source) => ({ text: source.text })) };
}

/** 回答拆成一截截：普通字、和能点的引用（只认 1 到送去段数之间的号，别的原样当字）。 */
export type AnswerPiece =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'cite'; readonly value: string; readonly index: number };

const CITE = /【(\d{1,3})】|\[(\d{1,3})\]/gu;

export function answerPieces(answer: string, count: number): AnswerPiece[] {
  const pieces: AnswerPiece[] = [];
  let last = 0;
  for (const match of answer.matchAll(CITE)) {
    const index = Number(match[1] ?? match[2]);
    if (!Number.isInteger(index) || index < 1 || index > count) continue;
    const at = match.index;
    if (at > last) pieces.push({ kind: 'text', value: answer.slice(last, at) });
    pieces.push({ kind: 'cite', value: `【${index}】`, index });
    last = at + match[0].length;
  }
  if (last < answer.length) pieces.push({ kind: 'text', value: answer.slice(last) });
  return pieces;
}

/** 后端说没答成时那句：没给原因写一句兜底，再接下一步；已经找到的原文照旧在下面。 */
export function answerFailureText(reason: string): string {
  const why = reason.replace(/[。.]$/u, '');
  if (/主力对话模型|对话模型/u.test(why)) {
    return '没能直接回答：还没接资料库主力模型。到设置里选好「资料库主力模型」再点一次，或点「交给风回答」';
  }
  return `没能直接回答：${why === '' ? '模型没给出回答' : why}。下面找到的原文还在，稍后再点一次「直接回答」，或点「交给风回答」`;
}

/** 没接资料库主力模型时按钮旁那句。 */
export const ANSWER_NEEDS_MODEL = '要先在设置里选好「资料库主力模型」才能直接回答';

/** 答案那块：小标题、正文（引用能点）、一行说明这是按哪几段答的。 */
export function AskAnswer({
  id,
  answer,
  count,
  onJump,
}: {
  /** 答到了要把焦点挪过来：外面按这个 id 找到它。 */
  readonly id: string;
  readonly answer: string;
  readonly count: number;
  /** 点了【n】：跳到送去的第 n 段。 */
  readonly onJump: (index: number) => void;
}) {
  return (
    <section
      id={id}
      tabIndex={-1}
      className="knowledge-answer"
      aria-label="直接回答"
      data-testid="knowledge-answer"
    >
      <h3 className="knowledge-answer-title">直接回答</h3>
      <p className="knowledge-answer-text">
        {answerPieces(answer, count).map((piece, index) =>
          piece.kind === 'text' ? (
            <span key={index}>{piece.value}</span>
          ) : (
            <button
              key={index}
              type="button"
              className="link-btn knowledge-answer-cite"
              aria-label={`跳到第 ${piece.index} 段原文`}
              onClick={() => onJump(piece.index)}
            >
              {piece.value}
            </button>
          ),
        )}
      </p>
      <p className="knowledge-hint">
        只按下面没标「不用这段」的 {count} 段原文回答，点【数字】跳到那段。
      </p>
    </section>
  );
}
