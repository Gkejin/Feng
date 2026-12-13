/**
 * render-run 后端状态（M6）：把 ACP/M5 的事件整理成执行条数据，并提供
 * 编辑重发排队插话、确定性标记与按步重跑。
 *
 * 全部为纯逻辑，命令执行走注入的包装函数；测试用假成员与 spy，
 * 本模块不执行任何真实命令、不打开编辑器、不读登录文件。
 */
import { createHash } from 'node:crypto';

export const UPDATE_KINDS = Object.freeze([
  'message',
  'thought',
  'tool_call',
  'plan',
  'config',
  'usage',
  'compaction',
]);

export const DETERMINACY_LEVELS = Object.freeze(['certain', 'likely', 'uncertain']);

export const RESTORE_MODES = Object.freeze(['code', 'conversation', 'both']);

/** 单会话执行条上限：超了丢最旧的，前面留一条收起说明。 */
export const BAR_LIMIT = 200;
/** 单条正文保留的行数：头 8 行给折叠态看，尾 2000 行给展开态看，中间超出的收起。 */
const BAR_TEXT_HEAD_LINES = 8;
const BAR_TEXT_TAIL_LINES = 2000;
const BAR_TEXT_KEEP_LINES = BAR_TEXT_HEAD_LINES + BAR_TEXT_TAIL_LINES;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 正文超长丢中间，留头 8 行与尾 2000 行（界面折叠/展开要显示的都切不到），并标出收起。 */
function clipText(text) {
  if (typeof text !== 'string') return { text: '', truncated: false };
  const lines = text.split('\n');
  if (lines.length <= BAR_TEXT_KEEP_LINES) return { text, truncated: false };
  const omitted = lines.length - BAR_TEXT_KEEP_LINES;
  return {
    text: [
      ...lines.slice(0, BAR_TEXT_HEAD_LINES),
      `… 中间 ${omitted} 行已收起（正文过长，已截断）…`,
      ...lines.slice(-BAR_TEXT_TAIL_LINES),
    ].join('\n'),
    truncated: true,
  };
}

/** 执行条数据：新建一份空运行状态。 */
export function createRunState() {
  return {
    bars: [],
    steps: [],
    // 后端没给就不出标记（规格 01 第 71 行）：成员一轮做完才有
    determinacy: '',
    summary: '',
  };
}

/** M19：只认 `[记忆:块编号]`、可选 `#L行` / `#L起-止`；坏标号原样留在正文里。 */
export function extractCitations(text, options = {}) {
  const body = typeof text === 'string' ? text : '';
  const record = isRecord(options) ? options : {};
  const resolve = typeof record['resolve'] === 'function' ? record['resolve'] : null;
  const citations = [];
  const pattern = /\[记忆:([^\]\s#]+)(?:#L(\d+)(?:-(\d+))?)?\]/g;
  let match = pattern.exec(body);
  while (match !== null) {
    const blockId = match[1];
    const from = match[2] === undefined ? null : Number(match[2]);
    const to = match[3] === undefined ? from : Number(match[3]);
    const citation = {
      blockId,
      from,
      to,
      start: match.index,
      end: match.index + match[0].length,
      marker: match[0],
    };
    let resolved = null;
    if (resolve !== null) {
      try {
        resolved = resolve(blockId);
      } catch {
        resolved = null;
      }
    }
    if (isRecord(resolved)) {
      const rawVersion = resolved['version'];
      citation.version =
        rawVersion === undefined || rawVersion === null || rawVersion === ''
          ? hashContent(resolved['content'])
          : rawVersion;
      if (typeof resolved['title'] === 'string') {
        citation.title = resolved['title'];
      }
      if (typeof resolved['scope'] === 'string') {
        citation.scope = resolved['scope'];
      }
      if (typeof resolved['groupId'] === 'string') {
        citation.groupId = resolved['groupId'];
      }
      if (typeof resolved['memberId'] === 'string') {
        citation.memberId = resolved['memberId'];
      }
    }
    citations.push(citation);
    match = pattern.exec(body);
  }
  return citations;
}

function hashContent(content) {
  return createHash('sha256')
    .update(typeof content === 'string' ? content : '', 'utf8')
    .digest('hex');
}

/**
 * 七类事件到执行条数据的整理。每类产出一条形状稳定的 bar：
 * { kind, title, body, raw, collapsed, determinacy }。
 */
export function projectUpdate(state, update, options = {}) {
  const record = isRecord(update) ? update : {};
  const kind = UPDATE_KINDS.includes(record.kind) ? record.kind : 'config';
  const text = typeof record.text === 'string' ? record.text : '';
  const identity = identityOf(kind, text, record);
  const bar = buildBar(kind, text, record, options);
  Object.assign(bar, {
    memberId: identity.memberId,
    round: identity.round,
    toolCallId: identity.toolCallId,
  });
  if (identity.round !== null) {
    const existing = state.bars.find(
      (item) =>
        item.kind === bar.kind &&
        item.memberId === bar.memberId &&
        item.round === bar.round &&
        item.toolCallId === bar.toolCallId &&
        item.compactionId === bar.compactionId,
    );
    if (existing !== undefined) {
      // 重发或乱序迟到的同一帧：就地更新那一条，不另起一根条。
      // 带上 kind 和 compactionId，用量与压缩、同轮不同压缩各归各的条。
      for (const key of Object.keys(existing)) delete existing[key];
      Object.assign(existing, bar);
      sortBars(state);
      return existing;
    }
  }
  state.bars.push(bar);
  sortBars(state);
  state.bars = capBars(state.bars);
  return bar;
}

function identityOf(kind, text, record) {
  const memberId = typeof record.memberId === 'string' ? record.memberId : '';
  const round =
    typeof record.round === 'number' && Number.isFinite(record.round) ? record.round : null;
  let toolCallId = typeof record.toolCallId === 'string' ? record.toolCallId : '';
  if (toolCallId === '' && kind === 'tool_call') {
    // 驱动把 ACP 的工具帧整包塞进 text，工具编号在那包里。
    try {
      const parsed = JSON.parse(text);
      if (isRecord(parsed) && typeof parsed.toolCallId === 'string') {
        toolCallId = parsed.toolCallId;
      }
    } catch {
      toolCallId = '';
    }
  }
  return { memberId, round, toolCallId };
}

function sortBars(state) {
  state.bars.sort((left, right) => {
    if (left.kind === 'notice') return right.kind === 'notice' ? 0 : -1;
    if (right.kind === 'notice') return 1;
    return roundOf(left) - roundOf(right);
  });
}

function roundOf(bar) {
  return typeof bar.round === 'number' && Number.isFinite(bar.round)
    ? bar.round
    : Number.POSITIVE_INFINITY;
}

function buildBar(kind, text, record, options) {
  const body = clipText(text);
  const raw = clipText(typeof record.raw === 'string' ? record.raw : text);
  const base = {
    kind,
    title: titleFor(kind),
    body: body.text,
    raw: raw.text,
    citations: extractCitations(text, options),
    collapsed: true,
    ...(body.truncated || raw.truncated ? { truncated: true } : {}),
  };
  if (kind === 'tool_call') {
    return {
      ...base,
      tool: typeof record.tool === 'string' ? record.tool : '',
      status: typeof record.status === 'string' ? record.status : 'pending',
    };
  }
  if (kind === 'plan') {
    return { ...base, steps: Array.isArray(record.steps) ? record.steps.slice() : [] };
  }
  if (kind === 'usage') {
    return {
      ...base,
      used: typeof record.used === 'number' ? record.used : 0,
      size: typeof record.size === 'number' ? record.size : 0,
    };
  }
  if (kind === 'compaction') {
    return {
      ...base,
      compactionId:
        typeof record.compactionId === 'string' ? record.compactionId : `compact-${kind}`,
    };
  }
  return base;
}

function titleFor(kind) {
  const titles = {
    message: '成员消息',
    thought: '思考',
    tool_call: '工具调用',
    plan: '计划',
    config: '配置',
    usage: '用量',
    compaction: '上下文压缩',
  };
  return titles[kind] ?? '事件';
}

/**
 * 条数封顶：留最新 BAR_LIMIT 条，更旧的丢掉，最前留一条收起说明。
 * 已有说明条时把它的旧计数并进来，重复调用不会累积出多条说明。
 */
export function capBars(bars) {
  const list = Array.isArray(bars) ? bars : [];
  const content = [];
  let prior = 0;
  for (const bar of list) {
    if (!isRecord(bar)) continue;
    if (bar.kind === 'notice') {
      prior += typeof bar.collapsedCount === 'number' ? bar.collapsedCount : 0;
    } else {
      content.push(bar);
    }
  }
  if (content.length + prior <= BAR_LIMIT) return content;
  const dropped = content.length + prior - BAR_LIMIT;
  return [
    {
      kind: 'notice',
      title: '收起说明',
      body: `更早的 ${dropped} 条已收起`,
      raw: '',
      citations: [],
      collapsed: false,
      collapsedCount: dropped,
    },
    ...content.slice(-BAR_LIMIT),
  ];
}

/** 七类整理后每类都能在状态里找到对应 bar（验收用）。 */
export function groupedBars(state) {
  const groups = {};
  for (const kind of UPDATE_KINDS) {
    groups[kind] = state.bars.filter((bar) => bar.kind === kind);
  }
  return groups;
}

/** 三档确定性标记 + 摘要口径：「拿不准」只说事实，不写界面上没有的确认动作。 */
export function setDeterminacy(state, level, summary) {
  const safe = DETERMINACY_LEVELS.includes(level) ? level : 'uncertain';
  let text = typeof summary === 'string' ? summary : '';
  if (safe === 'uncertain') {
    text = text.replace(/[，,]?需要你确认.*$/, '').trim();
    if (text === '' || text.includes('不确定')) {
      text = '这一步的结果没核实';
    }
  }
  state.determinacy = safe;
  state.summary = text;
  return { determinacy: safe, summary: text };
}

/** 等批准、等回答、停下了：这一轮还没有交回结果，标记清掉，不把「在等」说成「拿不准」。 */
export function clearDeterminacy(state) {
  state.determinacy = '';
  state.summary = '';
  return { determinacy: '', summary: '' };
}

/** 编辑重发：记录一条“改后重发”，把原文与改文都留在步骤里。 */
export function editResend(state, stepId, newText) {
  const step = state.steps.find((item) => item.id === stepId);
  if (step === undefined) {
    return null;
  }
  step.resends.push({
    from: step.params.text ?? '',
    to: typeof newText === 'string' ? newText : '',
  });
  step.params.text = typeof newText === 'string' ? newText : '';
  step.status = 'pending';
  return step;
}

/** 记录一个执行步骤（含失败步），供按步重跑定位。 */
export function recordStep(state, step) {
  const entry = {
    id: typeof step?.id === 'string' ? step.id : '',
    status: typeof step?.status === 'string' ? step.status : 'ok',
    params: isRecord(step?.params) ? { ...step.params } : {},
    resends: [],
    runs: 0,
  };
  state.steps.push(entry);
  return entry;
}

/**
 * 按步重跑：只对目标步调用一次注入的 executor（假成员），不动整轮。
 * 返回调用次数，测试断言失败步改参数后只多一次该步调用。
 */
export function rerunStep(state, stepId, patch, executor) {
  const step = state.steps.find((item) => item.id === stepId);
  if (step === undefined) {
    return 0;
  }
  if (isRecord(patch)) {
    Object.assign(step.params, patch);
  }
  step.status = 'pending';
  let calls = 0;
  if (typeof executor === 'function') {
    calls = 1;
    executor({ stepId: step.id, params: { ...step.params } });
  }
  step.runs += calls;
  step.status = 'ok';
  return calls;
}
