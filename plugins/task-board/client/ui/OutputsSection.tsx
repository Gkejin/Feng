import { useState } from 'react';
import { useHost } from '@host';
import { deliveryFile } from './handoff';
import { withNextStep } from './center-actions';
import { useTaskBoard, type CenterTaskItem } from './session';

/** 右栏只列最近几份，全部的在任务中心各项任务的「详细要求和改动」里。 */
export const OUTPUTS_SHOWN = 8;

export interface OutputRow {
  readonly key: string;
  readonly taskId: string;
  readonly taskTitle: string;
  /** 交付时写的相对路径，打开时原样交给后端校验，不在界面里拼绝对路径。 */
  readonly path: string;
  readonly name: string;
  readonly description: string;
  readonly at: number;
}

/** 各件交上来的新生成文件，作废的不算；最近交的在前，同一件里照交付顺序。 */
export function outputRows(tasks: readonly CenterTaskItem[]): OutputRow[] {
  return tasks
    .filter((task) => task.status !== 'cancelled' && task.artifacts.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .flatMap((task) =>
      task.artifacts.map((item) => ({
        key: `${task.id}:${item.path}`,
        taskId: task.id,
        taskTitle: task.title,
        path: item.path,
        name: item.path.replace(/\\/g, '/').split('/').pop() ?? item.path,
        description: item.description,
        at: task.updatedAt,
      })),
    );
}

/** 这一组要不要露出来：一份生成文件都没有就整组不画，空着只占地方。 */
export function outputsGroupShown(rows: readonly OutputRow[]): boolean {
  return rows.length > 0;
}

/**
 * 右栏第三组「生成文件」：成员交付时写明的新生成文件，点一下用系统默认程序打开。
 * 主会话自己生成的文件现在没有结构化记录，先不列。
 * 规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。
 */
export function OutputsSection() {
  const host = useHost();
  const { center } = useTaskBoard();
  const [error, setError] = useState<{ readonly key: string; readonly reason: string } | null>(
    null,
  );
  const rows = outputRows(center.tasks);
  if (!outputsGroupShown(rows)) return null;

  async function open(row: OutputRow): Promise<void> {
    setError(null);
    try {
      const result = await deliveryFile(host, row.taskId, row.path, 'open');
      if (!result.ok) setError({ key: row.key, reason: result.reason ?? '原因不明' });
    } catch {
      setError({ key: row.key, reason: '文件可能已被移动或删除' });
    }
  }

  return (
    <section className="side-group" aria-label="生成文件" data-kind="side-outputs">
      <h3 className="side-head">
        <span>生成文件</span>
        {rows.length > 0 && <span>{rows.length}</span>}
      </h3>
      <ul className="side-list">
        {rows.slice(0, OUTPUTS_SHOWN).map((row) => (
          <li key={row.key}>
            <button
              type="button"
              className="side-change"
              title={`${row.path}\n${row.description === '' ? row.taskTitle : row.description}`}
              onClick={() => void open(row)}
            >
              <span className="side-change-label">{row.name}</span>
              <span className="side-output-task">{row.taskTitle}</span>
            </button>
            {error?.key === row.key && (
              <p className="side-error" role="status">
                {withNextStep(
                  '没能打开',
                  error.reason,
                  '到任务中心这件任务的「详细要求和改动」里点「复制位置」核对',
                )}
              </p>
            )}
          </li>
        ))}
        {rows.length > OUTPUTS_SHOWN && (
          <li>
            <p className="side-empty">
              另有 {rows.length - OUTPUTS_SHOWN} 份，在任务中心各项任务的「详细要求和改动」里
            </p>
          </li>
        )}
      </ul>
    </section>
  );
}
