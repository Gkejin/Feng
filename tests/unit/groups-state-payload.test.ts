/** M8：状态事件不再背整份消息。8000 条消息的会话，载荷里只有最新一页，整份只在 listMessages 命令里给。 */
import { beforeAll, describe, expect, it } from 'vitest';

const {
  PAGE_SIZE,
  appendMessage,
  createGroup,
  createGroupState,
  createSession,
  listMessages,
  viewState,
} = await import('../../plugins/groups/state.mjs');

type GroupState = Parameters<typeof appendMessage>[0];

/** 界面一屏放不下、状态一推就上兆的那个量级：8000 条。 */
const TOTAL = 8000;
/** 不带整份消息后，状态载荷应该只剩群、会话和最新一页这几十 KB。 */
const MAX_PAYLOAD_BYTES = 100_000;

interface PageView {
  readonly cursor: string;
  readonly messages: readonly { readonly id: string; readonly text: string }[];
  readonly summary: { readonly count: number; readonly total: number };
}

let state: GroupState;
let sessionId = '';
let view: Record<string, unknown>;
let page: PageView;

beforeAll(() => {
  state = createGroupState(1);
  const group = createGroup(state, { name: '甲群', members: ['feng'] });
  const session = createSession(state, { id: 's-big', groupId: group.id, title: '大对话' });
  sessionId = session.id;
  for (let i = 0; i < TOTAL; i += 1) {
    appendMessage(state, {
      id: `m-${i}`,
      sessionId,
      text: `第 ${i} 条消息正文，写得长一点，好看出整份和分页在载荷上的差别`,
      memberId: 'feng',
      role: 'member',
      at: 1000 + i,
      seq: i,
    });
  }
  view = viewState(state, sessionId);
  page = view['page'] as PageView;
});

describe('群状态载荷只带最新一页', () => {
  it('状态里没有整份 messages，序列化后只剩几十 KB', () => {
    expect('messages' in view).toBe(false);
    expect(JSON.stringify(view).length).toBeLessThan(MAX_PAYLOAD_BYTES);
  });

  it('page 还是最新 30 条，总数照实报', () => {
    expect(page.messages).toHaveLength(PAGE_SIZE);
    expect(page.summary.total).toBe(TOTAL);
    expect(page.messages.map((item) => item.id)).toEqual(
      Array.from({ length: PAGE_SIZE }, (_unused, index) => `m-${TOTAL - PAGE_SIZE + index}`),
    );
    expect(page.messages.at(-1)?.text).toContain(`第 ${TOTAL - 1} 条`);
  });

  it('整份消息只在 listMessages 命令里返回', () => {
    expect(listMessages(state, { sessionId })).toHaveLength(TOTAL);
  });
});
