import { memberDisplayName, useMemberLook, useService, WORKSPACE } from '@host';
import { useMemberEnv } from '../../host/kit/activity-store';
import './side-panel.css';

/** 工作目录太长时只留最后两层，完整路径放进悬停提示：右栏 272px 放不下整条路径。 */
export function shortPath(cwd: string): string {
  const parts = cwd
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part !== '');
  return parts.length <= 2 ? cwd : '…/' + parts.slice(-2).join('/');
}

function EnvRow({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="side-env-row">
      <dt>{label}</dt>
      <dd title={title ?? value}>{value === '' ? '没报' : value}</dd>
    </div>
  );
}

/**
 * 右栏第一组「环境」：每个在回话的成员一块，写它在哪个目录干活、用的哪个模型、权限是什么档。
 * 数据来自群后端转进 groups/state 的 env（acp-driver 的 session/env）。
 * 规格见记忆仓库 项目/风/调研/界面参考/右侧面板.md「定下的做法」。
 */
export function EnvSection() {
  const env = useMemberEnv();
  const look = useMemberLook(useService(WORKSPACE));
  const members = Object.entries(env).sort(([, a], [, b]) => b.at - a.at);
  return (
    <section className="side-group" aria-label="工作环境" data-kind="side-env">
      <h3 className="side-head">
        <span>工作环境</span>
        {members.length > 0 && <span>{members.length}</span>}
      </h3>
      {members.length === 0 ? (
        <p className="side-empty">还没有成员报告工作目录</p>
      ) : (
        <div className="side-cards">
          {members.map(([memberId, item]) => (
            <div key={memberId} className="side-env" data-member={memberId}>
              <p className="side-env-name">{memberDisplayName(look(memberId).label, memberId)}</p>
              <dl className="side-env-list">
                <EnvRow label="目录" value={shortPath(item.cwd)} title={item.cwd} />
                <EnvRow label="模型" value={item.model} />
                <EnvRow label="权限" value={item.permissionMode} />
              </dl>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
