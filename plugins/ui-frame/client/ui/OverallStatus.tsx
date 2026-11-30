import { useHost, useMemberLook, useService, WORKSPACE } from '@host';
import { useOverall, type OverallState } from './session';

/** 名字多了只写头两个：状态栏一行放不下长名单。 */
const NAMES_SHOWN = 2;

const WORDS: Readonly<Record<OverallState, string>> = {
  需输入: '要你回话',
  阻塞: '有成员卡住了',
  运行中: '成员在干活',
  就绪: '成员都就绪',
};

function namesText(names: readonly string[]): string {
  if (names.length <= NAMES_SHOWN) return names.join('、');
  return `${names.slice(0, NAMES_SHOWN).join('、')} 等 ${names.length} 个`;
}

/**
 * 底部状态栏里成员的总体状态：要你回话 > 卡住了 > 在干活 > 都就绪，取最要紧的那一档。
 * 要你回话、卡住了点得开收件箱；还没有成员报过状态就不画。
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
  if (!ready || !anyone) return null;
  const names = namesText(ids.map((id) => lookOf(id).label));
  const word =
    status === '需输入' || status === '阻塞'
      ? `${WORDS[status]}：${names}`
      : status === '运行中'
        ? `${WORDS[status]}：${ids.length} 个`
        : WORDS[status];
  const tone =
    status === '需输入'
      ? 'warn'
      : status === '阻塞'
        ? 'danger'
        : status === '运行中'
          ? 'info'
          : 'idle';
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
