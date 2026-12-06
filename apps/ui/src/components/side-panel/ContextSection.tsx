import { useNoUsageMembers, useUsageByMember } from '../../host/kit/activity-store';
import { UsageCard } from '../status/UsageCard';
import './side-panel.css';

/**
 * 右栏第二组「对话容量」：每个成员一张用量卡，和状态栏「用量」浮层是同一个组件、同一份数据。
 * 规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。
 */
export function ContextSection() {
  const usage = useUsageByMember();
  const noUsage = useNoUsageMembers();
  const members = [...new Set([...Object.keys(usage), ...noUsage])];
  return (
    <section className="side-group" aria-label="对话容量" data-kind="side-context">
      <h3 className="side-head">
        <span>对话容量</span>
        {members.length > 0 && <span>{members.length}</span>}
      </h3>
      {members.length === 0 ? (
        <p className="side-empty">成员开始回话后显示对话容量</p>
      ) : (
        <div className="side-cards">
          {members.map((memberId) => (
            <UsageCard key={memberId} memberId={memberId} />
          ))}
        </div>
      )}
    </section>
  );
}
