/**
 * 会话导出成 Markdown：群聊导出一段对话、外壳导出单件任务资料包都用这一份，排版只改这里。
 * 只拼正文，不碰文件系统；时间、标题由调用方给。
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

export interface SessionMarkdownOptions {
  readonly title?: string;
  readonly now?: number;
}

/** 执行条有没有东西：一条执行条、一步都没有，就是这一路会话没留下记录。 */
export function sessionRunIsEmpty(run: unknown): boolean {
  const bars = isRecord(run) && Array.isArray(run['bars']) ? run['bars'] : [];
  const steps = isRecord(run) && Array.isArray(run['steps']) ? run['steps'] : [];
  return bars.length === 0 && steps.length === 0;
}

/** 会话消息 + 执行条 -> Markdown 正文。 */
export function renderSessionMarkdown(
  messages: readonly unknown[],
  run: unknown,
  options: SessionMarkdownOptions = {},
): string {
  const record: Record<string, unknown> = isRecord(options) ? options : {};
  const bars = isRecord(run) && Array.isArray(run['bars']) ? (run['bars'] as unknown[]) : [];
  const steps = isRecord(run) && Array.isArray(run['steps']) ? (run['steps'] as unknown[]) : [];
  const title = textOf(record['title'], '会话导出');
  const at = typeof record['now'] === 'number' ? record['now'] : Date.now();
  const lines = [`# ${title}`, `导出时间：${new Date(at).toISOString()}`, ''];

  for (const message of Array.isArray(messages) ? messages : []) {
    const row = isRecord(message) ? message : {};
    const name = textOf(row['memberName'], textOf(row['memberId'], '成员'));
    const messageAt = typeof row['at'] === 'number' ? row['at'] : at;
    lines.push(`## ${name} · ${new Date(messageAt).toISOString()}`, '', textOf(row['text']), '');
  }

  lines.push('## 执行条', '');
  if (bars.length === 0 && steps.length === 0) {
    lines.push('- 无执行条');
  }
  for (const bar of bars) {
    const row = isRecord(bar) ? bar : {};
    lines.push(`- ${textOf(row['title'], '步骤')}：${textOf(row['body'], textOf(row['raw'], ''))}`);
  }
  for (const step of steps) {
    const row = isRecord(step) ? step : {};
    const params = isRecord(row['params']) ? row['params'] : {};
    const result = textOf(row['result'], textOf(params['result'], textOf(params['text'], '')));
    lines.push(
      `- ${textOf(row['name'], textOf(row['id'], '步骤'))}：${textOf(row['status'], '完成')}${
        result === '' ? '' : ` · ${result}`
      }`,
    );
  }
  return lines.join('\n');
}
