import {
  UsageScope,
  useConversationNoUsage,
  useConversationUsage,
} from '../../host/kit/activity-store';
import { UsageCard } from '../status/UsageCard';
import { useShownConversation } from './shown-conversation';
import './side-panel.css';

/**
 * 右栏第二组「对话容量」：这次对话里每个成员一张用量卡，和状态栏「用量」浮层是同一个组件。
 * 卡外包一层 UsageScope 传当前对话号，卡里的用量、没报、压缩次数就只算这段对话；
 * 状态栏浮层不包，照旧看成员全部的。
 * 规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。
 */
export function ContextSection() {
  const conversationId = useShownConversation();
  const usage = useConversationUsage(conversationId);
  const noUsage = useConversationNoUsage(conversationId);
  const members = [...new Set([...Object.keys(usage), ...noUsage])];
  return (
    <section className="side-group" aria-label="对话容量" data-kind="side-context">
      <h3 className="side-head">
        <span>对话容量</span>
        {members.length > 0 && <span>{members.length}</span>}
      </h3>
      {members.length === 0 ? (
        <p className="side-empty">这次对话的成员开始回话后显示对话容量</p>
      ) : (
        <UsageScope.Provider value={conversationId}>
          <div className="side-cards">
            {members.map((memberId) => (
              <UsageCard key={memberId} memberId={memberId} />
            ))}
          </div>
        </UsageScope.Provider>
      )}
    </section>
  );
}
