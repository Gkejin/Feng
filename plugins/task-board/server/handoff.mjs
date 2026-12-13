import { renderSessionMarkdown, sessionRunIsEmpty } from '@feng/contracts';
import { redact } from '@feng/redact';

/**
 * 单件任务资料包：选一件任务，把任务卡、会话、交付清单、相关记忆和产物副本放进一个文件夹，交给下一个人接着做。
 * 这里只拼内容、按清单拷文件；文件读写和选文件夹由外壳注入，单测用假的。
 */

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

function list(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

/** 文件夹名：交接-任务编号-标题，Windows 不认的字符换成短横，太长的截掉。 */
export function handoffFolderName(task) {
  const title = text(task.title, '无标题')
    .replace(/[\\/:*?"<>|\r\n\t]+/gu, '-')
    .trim()
    .slice(0, 40);
  return `交接-${text(task.id, '任务')}-${title}`;
}

function memberOf(task) {
  const claim = isRecord(task.claim) ? task.claim : {};
  return text(task.lastMemberId, text(claim.memberId, '还没派'));
}

/** 任务卡：要做成什么、怎么做、怎么验、谁做的、交回了什么、验收怎么说。 */
export function taskCardMarkdown(task, now) {
  const submission = isRecord(task.submission) ? task.submission : {};
  const review = isRecord(task.review) ? task.review : {};
  const steps = list(task.steps);
  const writeScope = list(task.writeScope);
  return [
    `# ${text(task.title, '无标题')}`,
    '',
    `导出时间：${new Date(now).toLocaleString('zh-CN')}`,
    '',
    `- 编号：${text(task.id, '未知')}`,
    `- 状态：${text(task.statusLabel, text(task.status, '未知'))}`,
    `- 成员：${memberOf(task)}`,
    `- 会话：${text(task.lastSessionId, '没有')}`,
    '',
    '## 要做成什么',
    '',
    text(task.goal, '没写'),
    '',
    '## 步骤',
    '',
    ...(steps.length > 0 ? steps.map((step, index) => `${index + 1}. ${step}`) : ['没写']),
    '',
    '## 怎么验',
    '',
    text(task.verify, text(task.acceptance, '没写')),
    '',
    '## 改哪些文件',
    '',
    ...(writeScope.length > 0 ? writeScope.map((item) => `- ${item}`) : ['- 只读，或没写']),
    '',
    '## 交回',
    '',
    text(submission.summary, '还没交'),
    '',
    '## 验收',
    '',
    text(review.note, text(task.status) === 'accepted' ? '通过' : '还没验收'),
    '',
  ].join('\n');
}

/** 交付清单：改了哪些、新产物有哪些、哪些拷进了这个包、哪些没拷成和为什么。 */
export function deliveryMarkdown(task, files) {
  const submission = isRecord(task.submission) ? task.submission : {};
  const changed = list(submission.changedFiles);
  return [
    '# 交付清单',
    '',
    `改动 ${changed.length} 个文件，交付清单里一共 ${files.length} 项。拷进来的放在「产物」文件夹，目录结构和工作目录里一样。`,
    '',
    ...files.map((file) =>
      file.absolute === null
        ? `- ${file.relative}：没拷，${file.problem ?? '文件不在了'}`
        : `- ${file.relative}`,
    ),
    ...(files.length === 0 ? ['- 这件活没有交付文件'] : []),
    '',
  ].join('\n');
}

/** 相关记忆：按任务标题和要做成什么，去知识目录里找的几段原文，带出处；原文先打码，交出去不带密钥。 */
export function relatedMemoryMarkdown(related) {
  if ('problem' in related) return `# 相关记忆\n\n没找相关记忆：${related.problem}\n`;
  if (related.passages.length === 0) {
    return '# 相关记忆\n\n资料文件夹里没找到和这件活相关的段落。\n';
  }
  return [
    '# 相关记忆',
    '',
    `按任务标题和要做成什么，在资料文件夹里找到 ${related.passages.length} 段，最相关的排前面。`,
    '',
    ...related.passages.flatMap((item) => [
      `## ${item.file} 第 ${item.startLine}–${item.endLine} 行${item.heading === '' ? '' : ` · ${item.heading}`}`,
      '',
      ...redact(item.text)
        .split('\n')
        .map((line) => (line === '' ? '>' : `> ${line}`)),
      '',
    ]),
  ].join('\n');
}

/** 会话：执行条插件给的这一路会话排成 Markdown，排版和群聊导出同一份；什么都没留下就是 null。 */
export function sessionMarkdown(run, title, now) {
  return sessionRunIsEmpty(run)
    ? null
    : renderSessionMarkdown([], run, { title: `会话：${title}`, now });
}
/**
 * 从任务的 submission.changedFiles 和 artifacts 拼出交付清单：
 * 每个文件带上相对路径和（能推出来时）绝对位置；工作目录取 workspace.path 或 repoPath。
 */
export function deliveryManifestOf(task) {
  const root = text(task?.workspace?.path) || text(task?.repoPath);
  const submission = isRecord(task?.submission) ? task.submission : {};
  const entries = new Map();
  for (const file of list(submission.changedFiles)) {
    const rel = text(file);
    if (rel !== '') entries.set(rel, null);
  }
  for (const item of Array.isArray(submission.artifacts) ? submission.artifacts : []) {
    const rel = isRecord(item) ? text(item.path) : '';
    if (rel === '') continue;
    const absolutePath = text(item.absolutePath);
    entries.set(rel, absolutePath || entries.get(rel) || null);
  }
  return [...entries].map(([relative, absolutePath]) => ({
    relative,
    absolute:
      absolutePath ||
      (root ? `${root.replace(/[\\/]+$/u, '')}/${relative.split(/[\\/]/u).join('/')}` : null),
  }));
}

/**
 * 把四份说明、待拷清单和缺失项一次算好（不读写文件）。
 * 外壳拿到结果后再建目录、写文件、拷文件。
 */
export function handoffPlan(task, files, related, run, now) {
  const defaultSession =
    '# 会话\n\n这件活的会话记录没取到：会话只在风开着时存在内存里，重启过就没了。\n';
  return {
    folderName: handoffFolderName(task),
    documents: {
      '任务卡.md': taskCardMarkdown(task, now),
      '会话.md': sessionMarkdown(run, text(task?.title, '无标题'), now) ?? defaultSession,
      '交付清单.md': deliveryMarkdown(task, files),
      '相关记忆.md': relatedMemoryMarkdown(related),
    },
    files,
    missing: files.filter((file) => file.absolute === null).map((file) => file.relative),
  };
}
