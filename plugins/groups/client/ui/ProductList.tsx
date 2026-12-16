/**
 * 已接入的产品（走查 16a）：替掉原来的「小组成员」。只列这位用户接好了的成员：
 * 成员注册表报来的名单（availableMembers，插件关掉的已经不在里面），去掉标了不在岗的，
 * 再去掉体检确定这台电脑上没装的（useMissingMembers，和新建、定时任务的可选项同一个口径）。
 * 官方图标，默认折叠。点一个开一个和它的新会话；行尾留着原来的「暂停这一轮」。
 */
import { FoldToggle, Icon, MemberAvatar, type MemberOption } from '@host';
import type { RowMember } from './SessionRow';

/** 名单里哪些算已接入：在岗、而且不是确定没装的。成员编号带后缀的（antigravity-claude）按前缀认没装。 */
export function connectedProducts(
  members: readonly MemberOption[],
  missing: ReadonlySet<string>,
): readonly MemberOption[] {
  return members.filter(
    (member) =>
      member.onDuty !== false &&
      !missing.has(member.id) &&
      !missing.has(member.id.split(/[-_:]/u)[0] ?? ''),
  );
}

export interface ProductState {
  readonly paused: boolean;
  readonly asking: boolean;
  readonly busy: boolean;
}

export interface ProductListProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly products: readonly RowMember[];
  readonly stateOf: (memberId: string) => ProductState;
  /** 正在给谁开新会话：那一行按钮先不让再点。 */
  readonly starting: string;
  readonly onStart: (member: RowMember) => void;
  readonly onTogglePause: (member: RowMember) => void;
  readonly onOpenPluginCenter: () => void;
}

export function ProductList({
  open,
  onToggle,
  products,
  stateOf,
  starting,
  onStart,
  onTogglePause,
  onOpenPluginCenter,
}: ProductListProps) {
  return (
    <section className="side-group side-products" aria-label="已接入的产品">
      <FoldToggle
        className="side-fold"
        open={open}
        onToggle={onToggle}
        label="已接入的产品"
        count={products.length}
        aria-controls="side-products"
      />
      {open && (
        <div id="side-products">
          {products.length === 0 ? (
            <div className="side-empty">
              还没有接好的产品。
              <button type="button" className="link-btn" onClick={onOpenPluginCenter}>
                去插件中心接入
              </button>
            </div>
          ) : (
            <ul className="person-list" aria-label="已接入的产品">
              {products.map((member) => {
                const state = stateOf(member.id);
                const word = state.paused
                  ? { text: '暂停中', tone: 'is-paused' }
                  : state.asking
                    ? { text: '等你批准', tone: 'is-hot' }
                    : state.busy
                      ? { text: '在回话', tone: 'is-live' }
                      : null;
                return (
                  <li key={member.id} className="person product" data-member-id={member.id}>
                    <button
                      type="button"
                      className="product-start"
                      aria-label={`和 ${member.label} 开一个新会话`}
                      aria-disabled={starting !== ''}
                      onClick={() => {
                        if (starting === '') onStart(member);
                      }}
                    >
                      <MemberAvatar
                        memberId={member.id}
                        label={member.label}
                        color={member.color}
                      />
                      <span className="person-name">
                        {starting === member.id ? `正在和 ${member.label} 开新会话…` : member.label}
                      </span>
                    </button>
                    <span className="person-end">
                      {word === null ? null : <em className={word.tone}>{word.text}</em>}
                      <button
                        type="button"
                        className="icon-btn member-pause"
                        aria-label={
                          state.paused ? `继续 ${member.label}` : `暂停 ${member.label} 这一轮`
                        }
                        aria-pressed={state.paused}
                        onClick={() => onTogglePause(member)}
                      >
                        <Icon name={state.paused ? 'play' : 'pause'} small />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
