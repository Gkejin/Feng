/**
 * 左栏会话分组（界面架构重整，走查 13、14、15、95、30、12）：没有小组这一层，
 * 主会话在上、侧边会话挂在分出它的那条下面、派出会话单独一组能按执行者筛、归档的只在「已归档」里。
 */
import { describe, expect, it } from 'vitest';
import type { GroupView, SessionView } from '../../apps/ui/src/host/contracts/workspace';
import {
  buildSidebar,
  executorOf,
  inArchive,
  isTrashedOnly,
  nextShownAfter,
  originOf,
  sessionTipLines,
  titleMatches,
} from '../../plugins/groups/client/ui/sidebar-model';
import { connectedProducts } from '../../plugins/groups/client/ui/ProductList';

function session(id: string, updatedAt: number, extra: Partial<SessionView> = {}): SessionView {
  return { id, groupId: 'g', title: id, archived: false, updatedAt, ...extra };
}

const groups: GroupView[] = [
  {
    id: 'g-old',
    name: '老小组',
    members: [{ id: 'codex', label: 'Codex' }],
    roles: [],
    createdAt: 1,
  },
];

describe('左栏分组', () => {
  it('主会话在上、最近的在前；老数据没有 origin 也算主会话', () => {
    const model = buildSidebar({
      sessions: [
        session('旧主', 10),
        session('新主', 30, { origin: 'main' }),
        session('派出', 40, { origin: 'dispatched' }),
      ],
      groups: [],
    });
    expect(model.main.map((row) => row.session.id)).toEqual(['新主', '旧主']);
    expect(model.dispatched.map((item) => item.id)).toEqual(['派出']);
    expect(originOf(session('x', 1))).toBe('main');
  });

  it('侧边会话挂在分出它的主会话下面；原会话不在列表里就单独一行', () => {
    const model = buildSidebar({
      sessions: [
        session('主', 10, { origin: 'main' }),
        session('侧一', 20, { origin: 'side', sourceSessionId: '主' }),
        session('侧二', 30, { origin: 'side', sourceSessionId: '主' }),
        session('孤', 5, { origin: 'side', sourceSessionId: '不见了' }),
      ],
      groups: [],
    });
    expect(model.main.map((row) => row.session.id)).toEqual(['主', '孤']);
    expect(model.main[0]?.sides.map((item) => item.id)).toEqual(['侧二', '侧一']);
    expect(model.main[1]?.sides).toEqual([]);
  });

  it('派出会话按执行者筛：执行者按最近有动静的先后排，筛了分组头的总数不变', () => {
    const data = {
      sessions: [
        session('a', 10, { origin: 'dispatched', primaryMemberId: 'claude' }),
        session('b', 30, { origin: 'dispatched', members: ['codex', 'claude'] }),
        session('c', 20, { origin: 'dispatched', groupId: 'g-old' }),
      ],
      groups,
    };
    const all = buildSidebar(data);
    expect(all.executors).toEqual(['codex', 'claude']);
    expect(all.dispatchedTotal).toBe(3);
    const onlyCodex = buildSidebar(data, 'codex');
    expect(onlyCodex.dispatched.map((item) => item.id)).toEqual(['b', 'c']);
    expect(onlyCodex.dispatchedTotal).toBe(3);
  });

  it('执行者：新建时接的那位，没有就名单第一位，再没有退到老小组第一位，都没有是空串', () => {
    expect(executorOf(session('x', 1, { primaryMemberId: 'p', members: ['m'] }))).toBe('p');
    expect(executorOf(session('x', 1, { members: ['m'] }))).toBe('m');
    expect(executorOf(session('x', 1, { groupId: 'g-old' }), groups)).toBe('codex');
    expect(executorOf(session('x', 1))).toBe('');
  });

  it('归档的和老「最近删除」里的都不进上面两组，只在「已归档」里，最近归档的在前', () => {
    const model = buildSidebar({
      sessions: [
        session('活', 50),
        session('归档早', 10, { archived: true, archivedAt: 100 }),
        session('归档晚', 10, { archived: true, archivedAt: 200, origin: 'dispatched' }),
        session('删了', 10, { deletedAt: 150 }),
      ],
      groups: [],
    });
    expect(model.main.map((row) => row.session.id)).toEqual(['活']);
    expect(model.dispatchedTotal).toBe(0);
    expect(model.archived.map((item) => item.id)).toEqual(['归档晚', '删了', '归档早']);
    expect(isTrashedOnly(session('删了', 1, { deletedAt: 1 }))).toBe(true);
    expect(isTrashedOnly(session('都有', 1, { deletedAt: 1, archived: true }))).toBe(false);
    expect(inArchive(session('删了', 1, { deletedAt: 1 }))).toBe(true);
  });

  it('正看着的被拿走后换到最近的主会话或侧边会话，不落到派出会话和归档上；一条不剩是空串', () => {
    const data = {
      sessions: [
        session('看着', 90),
        session('派出', 80, { origin: 'dispatched' }),
        session('归档', 70, { archived: true }),
        session('侧', 60, { origin: 'side', sourceSessionId: '看着' }),
      ],
    };
    expect(nextShownAfter(data, new Set(['看着']))).toBe('侧');
    expect(nextShownAfter(data, new Set(['看着', '侧']))).toBe('');
  });
});

describe('悬停提示和搜索', () => {
  const context = {
    labelOf: (id: string) => ({ feng: '风', codex: 'Codex' })[id] ?? id,
    titleOf: (id: string) => (id === '主' ? '整理周报' : ''),
    whenOf: () => '3 分钟前',
  };

  it('派出会话写谁派的、谁执行、属于哪个主会话，不写小字', () => {
    const lines = sessionTipLines(
      session('派', 5, {
        origin: 'dispatched',
        fullTitle: '把周报里的数字核一遍',
        dispatchedBy: 'feng',
        primaryMemberId: 'codex',
        mainSessionId: '主',
      }),
      context,
    );
    expect(lines).toEqual([
      '把周报里的数字核一遍',
      '由 风 派出',
      '执行：Codex',
      '属于主会话「整理周报」',
      '最近 3 分钟前',
    ]);
  });

  it('侧边会话写从哪分出来；老数据写原来在哪个小组', () => {
    const lines = sessionTipLines(
      session('侧', 5, {
        origin: 'side',
        sourceSessionId: '主',
        members: ['codex'],
        legacyGroupName: '网店上新',
      }),
      context,
    );
    expect(lines).toEqual([
      '侧',
      '接话：Codex',
      '从「整理周报」分出',
      '原来在「网店上新」里',
      '最近 3 分钟前',
    ]);
  });

  it('按标题搜：后端结果在前，再补老小组名里有这个词的，同一条只出一次', () => {
    const hit = session('a', 1, { legacyGroupName: '网店上新' });
    const found = titleMatches(
      {
        matches: [hit],
        sessions: [hit, session('b', 2, { legacyGroupName: '网店客服' }), session('c', 3)],
      },
      '网店',
    );
    expect(found.map((item) => item.id)).toEqual(['a', 'b']);
    expect(titleMatches({ matches: [hit], sessions: [hit] }, '  ')).toEqual([]);
  });
});

describe('已接入的产品', () => {
  it('只列在岗、这台电脑上装了的；带后缀的成员按前缀认没装', () => {
    const list = connectedProducts(
      [
        { id: 'claude', label: 'Claude' },
        { id: 'codex', label: 'Codex', onDuty: false },
        { id: 'antigravity-claude', label: 'Antigravity' },
        { id: 'gemini', label: 'Gemini', onDuty: true },
      ],
      new Set(['antigravity']),
    );
    expect(list.map((member) => member.id)).toEqual(['claude', 'gemini']);
  });
});
