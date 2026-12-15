import {
  UsageScope,
  useConversationNoUsage,
  useConversationUsage,
} from '../../host/kit/activity-store';
import { UsageCard } from '../status/UsageCard';
import { useContextPinned } from './context-pin';
import { useShownConversation } from './shown-conversation';
import './side-panel.css';

/**
 * 右栏「对话容量」：平时不摆，对话头上的容量按钮（ContextButton）点开看；在那里勾了「常驻显示」才摆在右栏。
 * 这次对话里每个成员一张用量卡，和状态栏「用量」浮层是同一个组件；还没有成员报过用量时整块不出。
 * 卡外包一层 UsageScope 传当前对话号，卡里的用量、没报、压缩次数就只算这段对话；
 * 状态栏浮层不包，照旧看成员全部的。
 * 还没有成员回话时整组不画；组头不挂个数（走查第 43 条：标题右边一个孤零零的「1」看不懂）。
 * 规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。
 */
export function ContextSection() {
  const conversationId = useShownConversation();
  const usage = useConversationUsage(conversationId);
  const noUsage = useConversationNoUsage(conversationId);
  const members = [...new Set([...Object.keys(usage), ...noUsage])];
  const pinned = useContextPinned();
  if (!pinned || members.length === 0) return null;
  return (
    <section className="side-group" aria-label="对话容量" data-kind="side-context">
      <h3 className="side-head">
        <span>对话容量</span>
      </h3>
      <UsageScope.Provider value={conversationId}>
        <div className="side-cards">
          {members.map((memberId) => (
            <UsageCard key={memberId} memberId={memberId} />
          ))}
        </div>
      </UsageScope.Provider>
    </section>
  );
}
