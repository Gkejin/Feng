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

/** 权限档照切换模式时的叫法写（member-claude 的 MODES），不露英文原值；没认出来的只说「自定义」。 */
const PERMISSION_TEXT: Readonly<Record<string, string>> = {
  default: '每次改动都问',
  ask: '每次改动都问',
  acceptEdits: '自动改文件，跑命令还问',
  plan: '只出方案，不动手',
  bypassPermissions: '什么都不用问',
};

export function permissionText(mode: string): string {
  return mode === '' ? '' : (PERMISSION_TEXT[mode] ?? '自定义');
}

function EnvRow({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="side-env-row">
      <dt>{label}</dt>
      <dd title={title ?? value}>{value === '' ? '还没拿到' : value}</dd>
    </div>
  );
}

/**
 * 右栏第一组「环境」：每个在回话的成员一块，写它在哪个文件夹干活、用的哪个模型、权限是什么档。
 * 数据来自群后端转进 groups/state 的 env（acp-driver 的 session/env）。
 * 规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。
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
        <p className="side-empty">成员开始干活后，这里会显示它在哪个文件夹、用的模型和权限</p>
      ) : (
        <div className="side-cards">
          {members.map(([memberId, item]) => (
            <div key={memberId} className="side-env" data-member={memberId}>
              <p className="side-env-name">{memberDisplayName(look(memberId).label, memberId)}</p>
              <dl className="side-env-list">
                <EnvRow label="文件夹" value={shortPath(item.cwd)} title={item.cwd} />
                <EnvRow label="模型" value={item.model} />
                <EnvRow label="权限" value={permissionText(item.permissionMode)} />
              </dl>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
