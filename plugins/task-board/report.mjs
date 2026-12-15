import { redact } from '@feng/redact';

function duration(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

function activeMs(task, now) {
  return (
    (task.activeMs ?? 0) +
    (typeof task.segmentStartedAt === 'number' ? Math.max(0, now - task.segmentStartedAt) : 0)
  );
}

function artifactText(task) {
  const artifacts = Array.isArray(task.submission?.artifacts) ? task.submission.artifacts : [];
  return artifacts.length === 0
    ? '无'
    : artifacts
        .map(
          (item) =>
            `${item.path}（${item.type}，${item.absolutePath}）${item.description ? `：${item.description}` : ''}`,
        )
        .join('；');
}

function usageText(task) {
  const usage = task.usage ?? {};
  const tokens = usage.tokenReported ? `${usage.input} token` : 'token 未上报';
  const cost = usage.costReported ? `${usage.cost} ${usage.currency}`.trim() : '花费未上报';
  return `${tokens}，${cost}${usage.estimated ? '（估算）' : ''}`;
}

function addRow(rows, key, task, now) {
  const row = rows.get(key) ?? {
    tasks: 0,
    accepted: 0,
    activeMs: 0,
    input: 0,
    cost: 0,
    tokenReported: false,
    costReported: false,
    currency: '',
  };
  row.tasks += 1;
  if (task.status === 'accepted') row.accepted += 1;
  row.activeMs += activeMs(task, now);
  const usage = task.usage ?? {};
  if (usage.tokenReported) {
    row.input += usage.input ?? 0;
    row.tokenReported = true;
  }
  if (usage.costReported) {
    row.cost += usage.cost ?? 0;
    row.costReported = true;
    row.currency = usage.currency ?? row.currency;
  }
  rows.set(key, row);
}

export function buildDailyDiary(center, date = new Date()) {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const nextDay = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const tasks = (Array.isArray(center?.tasks) ? center.tasks : []).filter((task) => {
    const at = task.finishedAt ?? task.updatedAt ?? task.createdAt ?? 0;
    return at >= day.getTime() && at < nextDay.getTime();
  });
  const dateText = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  const lines = [`# ${dateText} 今天做了什么`, '', `共 ${tasks.length} 件任务有动静。`, ''];
  if (tasks.length === 0) lines.push('今天没有任务记录。', '');
  for (const task of tasks) {
    lines.push(
      `## ${task.title}`,
      '',
      `- 状态：${task.statusLabel ?? task.status}`,
      `- 类型：${task.taskType || '未分类'}`,
      `- 成员：${task.lastMemberId || task.claim?.memberId || '未派'}`,
      `- 执行时长：${duration(activeMs(task, Date.now()))}`,
      `- 改动：${task.submission?.changedFiles?.join('、') || (task.readOnly ? '只读' : '未交改动')}`,
      `- 新产物：${artifactText(task)}`,
      `- 结果：${task.submission?.summary || task.review?.note || '暂无结果'}`,
      '',
    );
  }
  return { date: dateText, filename: `风-日记-${dateText}.md`, text: redact(lines.join('\n')) };
}

/** 只要统计：状态广播按心跳发，三份全文另按 kind 现算，这里只留轻量的成员/类型统计。 */
/** 把一批件按成员、按类型累加进两张表；表里已有的行接着加。 */
function collectRows(tasks, now, byMember, byType) {
  for (const task of tasks) {
    // 主会话自做的件单列一行，不混进成员的件数和耗时；老存档没有 doneBySelf 的照旧。
    const memberKey = task.doneBySelf
      ? '主助手自做'
      : task.lastMemberId || task.claim?.memberId || '未派';
    addRow(byMember, memberKey, task, now);
    addRow(byType, task.taskType || '未分类', task, now);
  }
}

/**
 * 归档里那些件先按成员、按类型累加好：已结束的件不再变，归档没动就不用重算。
 * 出统计时拿它垫底，再加上活跃表里的件，全部任务的总数和挪归档前一样。
 */
export function aggregateReportRows(tasks, now = Date.now()) {
  const byMember = new Map();
  const byType = new Map();
  collectRows(Array.isArray(tasks) ? tasks : [], now, byMember, byType);
  return { byMember, byType };
}

function cloneRows(rows) {
  const out = new Map();
  if (rows instanceof Map) for (const [key, row] of rows) out.set(key, { ...row });
  return out;
}

export function buildReportStats(center, now = Date.now(), base = null) {
  const tasks = Array.isArray(center?.tasks) ? center.tasks : [];
  const byMember = cloneRows(base?.byMember);
  const byType = cloneRows(base?.byType);
  collectRows(tasks, now, byMember, byType);
  return {
    byMember: [...byMember].map(([name, row]) => ({
      name,
      ...row,
      duration: duration(row.activeMs),
    })),
    byType: [...byType].map(([name, row]) => ({ name, ...row, duration: duration(row.activeMs) })),
  };
}

/**
 * 统计按库版本缓存：同一版本只算一次，版本一变或给不出版本（-1）就重算。
 * 心跳连发、看门狗空转时库没变，就不再每次把全部件过一遍。
 * 带了归档垫底（base 和它的 key）时，归档的 key 变了也重算。
 */
export function createReportStatsCache() {
  let cachedRevision = -1;
  let cachedBaseKey = '';
  let cached = null;
  return {
    get(center, revision, now = Date.now(), base = null, baseKey = '') {
      const known = Number.isInteger(revision) && revision >= 0;
      if (cached !== null && known && revision === cachedRevision && baseKey === cachedBaseKey) {
        return cached;
      }
      cached = buildReportStats(center, now, base);
      cachedRevision = known ? revision : -1;
      cachedBaseKey = baseKey;
      return cached;
    },
    clear() {
      cached = null;
      cachedRevision = -1;
      cachedBaseKey = '';
    },
  };
}

export function buildTaskReports(center, now = Date.now()) {
  const tasks = Array.isArray(center?.tasks) ? center.tasks : [];
  const stats = buildReportStats(center, now);
  const accepted = tasks.filter((task) => task.status === 'accepted');
  const lines = [
    '# 全部任务汇总',
    '',
    `生成时间：${new Date(now).toLocaleString('zh-CN')}`,
    `任务：${tasks.length} 件；通过：${accepted.length} 件；未完成：${tasks.length - accepted.length} 件。`,
    '',
    '## 成员统计',
    '',
    '| 成员 | 任务 | 通过 | 执行时长 | token | 花费 |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...stats.byMember.map(
      (row) =>
        `| ${row.name} | ${row.tasks} | ${row.accepted} | ${row.duration} | ${row.tokenReported ? row.input : '未上报'} | ${row.costReported ? `${row.cost} ${row.currency}`.trim() : '未上报'} |`,
    ),
    '',
    '## 任务类型统计',
    '',
    '| 类型 | 任务 | 通过 | 执行时长 | token | 花费 |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...stats.byType.map(
      (row) =>
        `| ${row.name} | ${row.tasks} | ${row.accepted} | ${row.duration} | ${row.tokenReported ? row.input : '未上报'} | ${row.costReported ? `${row.cost} ${row.currency}`.trim() : '未上报'} |`,
    ),
    '',
    '## 任务中心',
    '',
  ];
  for (const task of tasks) {
    lines.push(
      `### ${task.id} ${task.title}`,
      '',
      `- 状态：${task.statusLabel ?? task.status}`,
      `- 类型：${task.taskType || '未分类'}`,
      `- 成员：${task.lastMemberId || task.claim?.memberId || '未派'}`,
      `- 执行时长：${duration(activeMs(task, now))}`,
      `- 用量：${usageText(task)}`,
      `- 目标：${task.goal || '未写'}`,
      `- 改动：${task.submission?.changedFiles?.join('、') || (task.readOnly ? '只读' : '未交改动')}`,
      `- 新产物：${artifactText(task)}`,
      `- 交回：${task.submission?.summary || '未交'}`,
      `- 验收：${task.review?.note || (task.status === 'accepted' ? '通过' : '未验收')}`,
      '',
    );
  }
  const changes = ['# 完工改动清单', '', `生成时间：${new Date(now).toLocaleString('zh-CN')}`, ''];
  for (const task of accepted) {
    changes.push(
      `## ${task.id} ${task.title}`,
      '',
      `成员：${task.lastMemberId || task.claim?.memberId || '未派'}；类型：${task.taskType || '未分类'}；执行：${duration(activeMs(task, now))}；用量：${usageText(task)}。`,
      '',
      task.submission?.summary ?? '未写交回说明。',
      '',
      ...(task.submission?.changedFiles?.length
        ? task.submission.changedFiles.map((file) => `- ${file}`)
        : ['- 只读，或没有文件改动。']),
      '',
      `新产物：${artifactText(task)}`,
      '',
    );
  }
  if (accepted.length === 0) changes.push('还没有通过的任务。', '');
  return {
    stats,
    handoff: redact(lines.join('\n')),
    changes: redact(changes.join('\n')),
    diary: buildDailyDiary(center, new Date(now)),
  };
}
