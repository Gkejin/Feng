/**
 * 把一个群会话导出成 Markdown：正文由群服务拼（它手上有整段消息），存到哪由你在另存为里选，文件由窗口壳覆盖写。
 * 这里只放两件纯逻辑：认领群服务交回的正文、起一个 Windows 认的文件名。
 */

/** 文件名最多这么多字：再长资源管理器里看不全。 */
const MAX_NAME_CHARS = 60;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 文件名里 Windows 不认的字符换成空格，首尾的点和空格去掉，太长截短；什么都不剩就叫「会话导出」。 */
export function exportFileName(title: string): string {
  const cleaned = title
    // eslint-disable-next-line no-control-regex -- 控制字符同样不能进文件名
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/gu, '')
    .slice(0, MAX_NAME_CHARS)
    .trim();
  return `${cleaned === '' ? '会话导出' : cleaned}.md`;
}

/** 群服务推回的状态里认领这一次导出：请求编号对得上才算，免得拿到别人刚导的那份。 */
export function exportedMarkdown(
  groupsState: unknown,
  requestId: string,
): { title: string; markdown: string } | null {
  const event = isRecord(groupsState) ? groupsState : {};
  const state = isRecord(event['state']) ? event['state'] : {};
  const exported = isRecord(state['export']) ? state['export'] : null;
  if (exported?.['requestId'] !== requestId) return null;
  const markdown = exported['markdown'];
  if (typeof markdown !== 'string' || markdown === '') return null;
  const title = typeof exported['title'] === 'string' ? exported['title'] : '';
  return { title, markdown };
}
