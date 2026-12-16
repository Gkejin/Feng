/**
 * 项目页上的一张项目卡：名字、分类、路径、体检摘要和操作按钮。
 * 文件夹找不到时把「重新定位」放到最前；长名字一行省略，长路径任意处折行。
 */
import { dayLabel, Icon } from '@host';
import { gateLine, statusText, visibilityLabel, type ProjectView } from './model';

export function ProjectCard({
  project,
  now,
  pending,
  onReveal,
  onGate,
  onMemory,
  onEdit,
  onRelocate,
  onRemove,
}: {
  readonly project: ProjectView;
  readonly now: number;
  readonly pending: boolean;
  readonly onReveal: () => void;
  readonly onGate: () => void;
  readonly onMemory: () => void;
  readonly onEdit: () => void;
  readonly onRelocate: () => void;
  readonly onRemove: () => void;
}) {
  const problem = statusText(project.status);
  const usable = problem === '';
  const openSource = project.visibility === 'open-source';
  return (
    <li className={usable ? 'pj-card' : 'pj-card is-broken'}>
      <div className="pj-card-head">
        <h2 className="pj-card-name" title={project.name}>
          {project.name}
        </h2>
        <span className={openSource ? 'pj-tag is-open' : 'pj-tag is-private'}>
          {visibilityLabel(project.visibility)}
        </span>
        {project.readonlyGuard ? <span className="pj-tag is-guard">只读保护</span> : null}
      </div>
      <p className="pj-path" title={project.rootPath}>
        {project.rootPath}
      </p>
      {usable ? null : (
        <p className="pj-card-problem" role="status">
          <Icon name="alert" small />
          {problem}
        </p>
      )}
      {project.note === null ? null : <p className="pj-card-note">{project.note}</p>}
      {openSource ? (
        <p className="pj-card-meta">
          {gateLine(
            project.lastGate,
            project.lastGate === null ? '' : dayLabel(project.lastGate.at, now),
          )}
        </p>
      ) : null}
      <div className="pj-card-actions">
        {usable ? (
          <button type="button" className="btn" onClick={onReveal}>
            打开文件夹
          </button>
        ) : (
          <button type="button" className="btn btn-primary" disabled={pending} onClick={onRelocate}>
            {pending ? '正在选文件夹…' : '重新定位'}
          </button>
        )}
        {openSource ? (
          <button type="button" className="btn" disabled={!usable} onClick={onGate}>
            公开体检
          </button>
        ) : null}
        {project.memoryProject === null ? null : (
          <button type="button" className="btn" onClick={onMemory}>
            看资料
          </button>
        )}
        <button type="button" className="btn" onClick={onEdit}>
          编辑
        </button>
        {usable ? (
          <button type="button" className="btn" disabled={pending} onClick={onRelocate}>
            {pending ? '正在选文件夹…' : '重新定位'}
          </button>
        ) : null}
        <button type="button" className="btn" onClick={onRemove}>
          移出清单
        </button>
      </div>
    </li>
  );
}
