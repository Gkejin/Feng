/**
 * 时间线分组（纯函数）：你说的每句话一行，成员每一轮一行。
 *
 * - 成员的同一轮（成员 + 轮次）收成一行，别的成员插进来也不打散，避免两路输出交错；
 * - 换成员接手时的提示排在新成员那一轮的最前面，他真开口说的话接在同一轮里；
 * - 一轮里的工具调用和计划收进一段执行条，放在第一次动手的位置；
 * - 一轮里每次调模型的思考并成一行，放在第一次思考的位置：同一时刻只有一个「思考中…」，不往下堆；
 * - 用量挂在这一轮末尾，配置变化和上下文压缩各占一行提示；
 * - 一句话同时发给几个成员（一问多答），各成员这一轮并排成一行，排在最先开口的那位的位置；
 * - 「回到这句之前」收起的连成一段折成一行，展开后那几行灰着画。
 */
import { isUserItem, type TimelineItem, type WorkBlock } from '@host';
import { isNoticeRole } from './notice';

export type Block =
  | { readonly kind: 'text'; readonly item: TimelineItem }
  | ThoughtBlock
  | { readonly kind: 'notice'; readonly item: TimelineItem }
  | { readonly kind: 'handoff'; readonly item: TimelineItem }
  | WorkBlock;

/**
 * 一轮里的思考并成的一行（走查第 65 条）：items 是这一轮每次调模型的思考，item 是第一段（跳转定位用）；
 * active 是这一轮最新那条正是还在长的思考，只有它算「思考中」。前面几段的 streaming 要等这一轮回完才清，
 * 不能拿来判。
 */
export interface ThoughtBlock {
  readonly kind: 'thought';
  readonly item: TimelineItem;
  readonly items: readonly TimelineItem[];
  readonly active: boolean;
}

export interface UserEntry {
  readonly kind: 'user';
  readonly key: string;
  readonly at: number;
  readonly item: TimelineItem;
}

export interface AppEntry {
  readonly kind: 'app';
  readonly key: string;
  readonly at: number;
  readonly item: TimelineItem;
}

export interface TurnEntry {
  readonly kind: 'turn';
  readonly key: string;
  readonly memberId: string;
  readonly round: number;
  readonly at: number;
  readonly blocks: readonly Block[];
  readonly usage: TimelineItem | null;
}

/** 一问多答：同一句话的几位成员各答一轮，并排放。 */
export interface AskEntry {
  readonly kind: 'ask';
  readonly key: string;
  readonly askId: string;
  readonly at: number;
  readonly turns: readonly TurnEntry[];
}

export type Entry = UserEntry | AppEntry | TurnEntry | AskEntry;

/** 时间线一行里的各轮：普通一轮就是它自己，一问多答是并排的那几轮。 */
export function turnsOf(entry: Entry): readonly TurnEntry[] {
  if (entry.kind === 'turn') return [entry];
  if (entry.kind === 'ask') return entry.turns;
  return [];
}

interface TurnDraft {
  key: string;
  memberId: string;
  round: number;
  at: number;
  /** 这一轮从什么时候起算，见 WorkBlock.startedAt。 */
  startedAt: number;
  blocks: Block[];
  usage: TimelineItem | null;
  work: { steps: TimelineItem[]; plan: TimelineItem | null } | null;
  workIndex: number;
  thoughts: TimelineItem[];
  thoughtIndex: number;
  /** 这一轮最新到的一条：判思考是不是还在长。 */
  last: TimelineItem | null;
  askId: string;
}

/** 排好序的条目分成时间线的行：你说的每句话一行，成员每一轮一行。 */
export function buildEntries(
  items: readonly TimelineItem[],
  sessionCreatedAt = 0,
): readonly Entry[] {
  /** 最近一句你说的话的时刻；各成员上一轮最后一条的时刻。 */
  let lastUserAt = 0;
  const lastOfMember = new Map<string, number>();
  const rows: (UserEntry | AppEntry | TurnDraft)[] = [];
  const turns = new Map<string, TurnDraft>();
  /** 各成员最近一条接手提示所在的轮：成员随后开口时并进这一轮，不另起一行。 */
  const handoffs = new Map<string, TurnDraft>();
  /** 只有接手提示的那些轮：成员真开口前，轮次口径可能对不上（0 与 1），照样并进来。 */
  const noticeOnly = (turn: TurnDraft): boolean =>
    turn.blocks.length > 0 && turn.blocks.every((block) => block.kind === 'handoff');
  const kickoff = (memberId: string, at: number): number => {
    const start = Math.max(sessionCreatedAt, lastUserAt, lastOfMember.get(memberId) ?? 0);
    return start > 0 && start <= at ? start : at;
  };
  const startTurn = (key: string, memberId: string, round: number, at: number): TurnDraft => {
    const turn: TurnDraft = {
      key,
      memberId,
      round,
      at,
      startedAt: kickoff(memberId, at),
      blocks: [],
      usage: null,
      work: null,
      workIndex: -1,
      thoughts: [],
      thoughtIndex: -1,
      last: null,
      askId: '',
    };
    rows.push(turn);
    return turn;
  };
  let spoken = 0;
  for (const item of items) {
    if (isUserItem(item)) {
      lastUserAt = Math.max(lastUserAt, item.at);
      spoken += 1;
      rows.push({ kind: 'user', key: item.id, at: item.at, item });
      continue;
    }
    // 应用以自己的名义说的话单独一行：左列写「风」，不冒充任何成员。
    if (item.memberId === 'app') {
      rows.push({ kind: 'app', key: item.id, at: item.at, item });
      continue;
    }
    // 不知道是第几轮的老消息（round 为 0）只和同一句话之后的连在一起，不跨过你说的话往回并。
    const turnKey =
      item.round > 0 ? `${item.memberId}:${item.round}` : `${item.memberId}:0:${spoken}`;
    let turn = turns.get(turnKey);
    if (turn === undefined) {
      // 接手提示先建了轮、成员这一轮的号又对不上时，把话接进提示那一轮。
      const pending = handoffs.get(item.memberId);
      if (pending !== undefined && noticeOnly(pending)) {
        turn = pending;
        turns.set(turnKey, turn);
      }
    }
    if (turn === undefined) {
      turn = startTurn(`turn:${turnKey}`, item.memberId, item.round, item.at);
      turns.set(turnKey, turn);
    }
    lastOfMember.set(item.memberId, Math.max(lastOfMember.get(item.memberId) ?? 0, item.at));
    turn.last = item;
    if (item.role === 'handoff') {
      turn.blocks.push({ kind: 'handoff', item });
      handoffs.set(item.memberId, turn);
      turns.set(turnKey, turn);
      continue;
    }
    if (noticeOnly(turn)) {
      handoffs.delete(item.memberId);
    }
    if (turn.askId === '' && item.askId !== undefined) {
      turn.askId = item.askId;
    }
    if (item.role === 'tool_call' || item.role === 'plan') {
      if (turn.work === null) {
        turn.work = { steps: [], plan: null };
        turn.workIndex = turn.blocks.length;
        turn.blocks.push({
          kind: 'work',
          key: `${turn.key}:work`,
          steps: [],
          plan: null,
          startedAt: turn.startedAt,
        });
      }
      if (item.role === 'plan') {
        turn.work.plan = item;
      } else {
        turn.work.steps.push(item);
      }
      turn.blocks[turn.workIndex] = {
        kind: 'work',
        key: `${turn.key}:work`,
        steps: [...turn.work.steps],
        plan: turn.work.plan,
        startedAt: turn.startedAt,
      };
    } else if (item.role === 'usage') {
      turn.usage = item;
    } else if (item.role === 'thought') {
      if (turn.thoughtIndex < 0) {
        turn.thoughtIndex = turn.blocks.length;
        turn.blocks.push({ kind: 'thought', item, items: [], active: false });
      }
      turn.thoughts.push(item);
      turn.blocks[turn.thoughtIndex] = {
        kind: 'thought',
        item: turn.thoughts[0] ?? item,
        items: [...turn.thoughts],
        active: false,
      };
    } else if (isNoticeRole(item.role)) {
      turn.blocks.push({ kind: 'notice', item });
    } else {
      turn.blocks.push({ kind: 'text', item });
    }
  }
  const toTurn = (row: TurnDraft): TurnEntry => ({
    kind: 'turn',
    key: row.key,
    memberId: row.memberId,
    round: row.round,
    at: row.at,
    blocks: row.blocks.map((block, index) =>
      index === row.thoughtIndex && block.kind === 'thought'
        ? { ...block, active: row.last?.role === 'thought' && row.last.streaming }
        : block,
    ),
    usage: row.usage,
  });
  // 一问多答：同一编号有两轮以上才并排；只有一位开口的照普通一轮放。
  const askTurns = new Map<string, TurnDraft[]>();
  for (const row of rows) {
    if ('item' in row || row.askId === '') continue;
    const list = askTurns.get(row.askId) ?? [];
    list.push(row);
    askTurns.set(row.askId, list);
  }
  const out: Entry[] = [];
  for (const row of rows) {
    if ('item' in row) {
      out.push(row);
      continue;
    }
    const group = row.askId === '' ? undefined : askTurns.get(row.askId);
    if (group === undefined || group.length < 2) {
      out.push(toTurn(row));
      continue;
    }
    if (group[0] !== row) continue;
    out.push({
      kind: 'ask',
      key: 'ask:' + row.askId,
      askId: row.askId,
      at: row.at,
      turns: group.map(toTurn),
    });
  }
  return out;
}

/** 一轮里排在最前的那条：「回到这句之前」按它判这一轮收没收起。 */
function firstItem(turn: TurnEntry): TimelineItem | null {
  const block = turn.blocks[0];
  if (block === undefined) return turn.usage;
  if (block.kind === 'work') return block.steps[0] ?? block.plan;
  return block.item;
}

/** 这一行是不是被「回到这句之前」收起了：一问多答要每一轮都收起才算。 */
export function isRewound(entry: Entry): boolean {
  if (entry.kind === 'user' || entry.kind === 'app') return entry.item.rewound === true;
  const turns = turnsOf(entry);
  return turns.length > 0 && turns.every((turn) => firstItem(turn)?.rewound === true);
}

/** 时间线实际画的行：没收起的照常一行；收起的连成一段折成一行，展开后那几行跟在后面、灰着画。 */
export type Row =
  | {
      readonly kind: 'entry';
      readonly key: string;
      readonly entry: Entry;
      readonly rewound: boolean;
    }
  | {
      readonly kind: 'fold';
      readonly key: string;
      readonly at: number;
      /** 收起从哪句话起：这段第一行的编号（你说的那句话就是消息编号）。 */
      readonly messageId: string;
      readonly entries: readonly Entry[];
      readonly open: boolean;
    };

export function foldRows(entries: readonly Entry[], opened: ReadonlySet<string>): readonly Row[] {
  const rows: Row[] = [];
  let run: Entry[] = [];
  const flush = (): void => {
    const first = run[0];
    if (first === undefined) return;
    const key = 'fold:' + first.key;
    const open = opened.has(key);
    rows.push({ kind: 'fold', key, at: first.at, messageId: first.key, entries: run, open });
    if (open) {
      for (const entry of run) rows.push({ kind: 'entry', key: entry.key, entry, rewound: true });
    }
    run = [];
  };
  for (const entry of entries) {
    if (isRewound(entry)) {
      run.push(entry);
      continue;
    }
    flush();
    rows.push({ kind: 'entry', key: entry.key, entry, rewound: false });
  }
  flush();
  return rows;
}

/** 按条件找要滚到的那一行；它在一段收着的里面时回那段的编号，先展开再找。 */
export function findRow(
  rows: readonly Row[],
  test: (entry: Entry) => boolean,
):
  | { readonly kind: 'row'; readonly index: number }
  | { readonly kind: 'fold'; readonly key: string }
  | null {
  for (const [index, row] of rows.entries()) {
    if (row.kind === 'entry' && test(row.entry)) return { kind: 'row', index };
    if (row.kind === 'fold' && !row.open && row.entries.some(test))
      return { kind: 'fold', key: row.key };
  }
  return null;
}

/** 每句你说的话之后还有几行没收起：还原菜单写「从这句起的 N 条」时再加上这句本身。 */
export function laterCounts(entries: readonly Entry[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  let after = 0;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    if (entry.kind === 'user') counts.set(entry.key, after);
    if (!isRewound(entry)) after += 1;
  }
  return counts;
}
