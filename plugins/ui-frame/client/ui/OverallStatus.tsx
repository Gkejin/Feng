import { memberDisplayName, useHost, useMemberLook, useService, WORKSPACE } from '@host';
import { useOverall, type OverallState } from './session';

/** 名字多了只写头两个：状态栏一行放不下长名单。 */
const NAMES_SHOWN = 2;

/** 后面跟冒号和名单：「要你回话：Codex」「卡住了：Claude」，不重复说「有成员」。 */
const WORDS: Readonly<Record<Exclude<OverallState, '就绪'>, string>> = {
  需输入: '要你回话',
  阻塞: '卡住了',
  运行中: '成员在干活',
};

function namesText(names: readonly string[]): string {
  if (names.length <= NAMES_SHOWN) return names.join('、');
  return `${names.slice(0, NAMES_SHOWN).join('、')} 等 ${names.length} 个`;
}

/**
 * 底部状态栏里成员的总体状态：要你回话 > 卡住了 > 在干活，取最要紧的那一档。
 * 要你回话、卡住了点得开通知；还没有成员报过状态、或都有空时不画。
 */
export function OverallStatus() {
  const host = useHost();
  const lookOf = useMemberLook(useService(WORKSPACE));
  const ready = useOverall((data) => data.ready);
  const status = useOverall((data) => data.status);
  const ids = useOverall((data) => data.members[data.status]);
  const anyone = useOverall((data) =>
    Object.values(data.members).some((members) => members.length > 0),
  );
  // 都有空时不说：成员旁已经写着状态，状态栏只留要人管的事。
  if (!ready || !anyone || status === '就绪') return null;
  // 查不到的成员写「未知成员」，不把内部编号露在状态栏上。
  const names = namesText(ids.map((id) => memberDisplayName(lookOf(id).label, id)));
  const word =
    status === '需输入' || status === '阻塞'
      ? `${WORDS[status]}：${names}`
      : `${WORDS[status]}：${ids.length} 个`;
  const tone = status === '需输入' ? 'warn' : status === '阻塞' ? 'danger' : 'info';
  const content = (
    <>
      <span className={`overall-dot is-${tone}`} aria-hidden="true" />
      {word}
    </>
  );
  if (status === '需输入' || status === '阻塞') {
    return (
      <button
        type="button"
        className="link-btn overall-status"
        data-status={status}
        title="打开通知"
        aria-label={`${word}，打开通知`}
        onClick={() => host.commands.run('groups.openInbox')}
      >
        {content}
      </button>
    );
  }
  return (
    <span className="overall-status" data-status={status}>
      {content}
    </span>
  );
}
