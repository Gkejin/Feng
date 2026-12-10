import { PathLink, revealLocalPath } from '@host';
import type { ExportedFiles } from './ExportDialog';

/** 导出结果那一行：「已导出 N 张到」+ 能点的文件夹路径 + 在文件夹中显示 + 发回群聊。 */
export function ExportedLine({
  exported,
  onSendBack,
}: {
  readonly exported: ExportedFiles;
  readonly onSendBack: () => void;
}) {
  return (
    <span className="cv-exported">
      <span>
        已导出 {exported.count} 张到{' '}
        <PathLink path={exported.folder} className="cv-exported-path">
          {exported.folder}
        </PathLink>
        {exported.rest === '' ? null : `；${exported.rest}`}
      </span>
      <span className="cv-exported-actions">
        <button
          type="button"
          className="btn"
          onClick={() => revealLocalPath(exported.written[0] ?? exported.folder)}
        >
          在文件夹中显示
        </button>
        <button type="button" className="btn" onClick={onSendBack}>
          发回群聊
        </button>
      </span>
    </span>
  );
}
