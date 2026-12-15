/**
 * 发布、提案、改卡、取消和它们的校验：谁能发、卡上不许写什么、依赖和写范围有没有撞。
 * 从 center.mjs 拆出来的；报错、事件、改状态这些共用小件仍从那边拿。
 */

import { HOLDING, STATUS, STATUS_LABELS, LEASE_MS, TITLE_MAX } from './constants.mjs';
import { settled } from './blocking.mjs';
import { sharedScopeHit, scopesOverlap } from './scope.mjs';
import { dependsReaches, makesCycle } from './graph.mjs';
import {
  SESSION_POLICIES,
  childrenOf,
  clone,
  contentFingerprint,
  isRecord,
  seqOfId,
  str,
  strings,
} from './core.mjs';
import {
  NEEDS_USER_PREFIX,
  NEEDS_USER_TYPE,
  checkRole,
  closeSegment,
  done,
  event,
  fail,
  settleFrom,
} from '../center.mjs';

const NEEDS_USER_TITLE = '等本人：';
/** 标成等本人的件标题带上前缀；老数据用半角冒号或已经带了的都不重复加。 */
function withNeedsUserTitle(task) {
  if (task.taskType !== NEEDS_USER_TYPE) return;
  const title = str(task.title);
  task.title = NEEDS_USER_PREFIX.test(title) ? title : NEEDS_USER_TITLE + title;
}

export const FINAL = new Set([STATUS.accepted, STATUS.cancelled]);
/** 占着写范围的状态：定义在 constants.mjs（视图索引也要用），这里照旧导出给老调用方。 */
export { HOLDING };

const EDITABLE_FIELDS = [
  'title',
  'goal',
  'repoPath',
  'writeScope',
  'readOnly',
  'steps',
  'verify',
  'stopWhen',
  'notes',
  'dependsOn',
  'order',
  'pinnedMember',
  'sessionPolicy',
  'taskType',
  'moreRounds',
  'heavy',
  'held',
];

/** 报错里说清收到的是什么类型，别让调用方照着「缺步骤」去补。 */
function receivedType(value) {
  if (value === null) return '空值';
  if (Array.isArray(value)) return '数组';
  if (typeof value === 'string') return '字符串';
  if (typeof value === 'number') return '数字';
  if (typeof value === 'boolean') return '布尔值';
  if (typeof value === 'object') return '对象';
  return typeof value;
}

function applyFields(task, input) {
  // 重活标记只收 true/false：写成别的当场报，别静默当成没表态。
  if ('heavy' in input && input.heavy !== undefined && typeof input.heavy !== 'boolean') {
    return '重活标记（heavy）只能写 true 或 false';
  }
  for (const field of EDITABLE_FIELDS) {
    if (!(field in input)) continue;
    const value = input[field];
    if (value === undefined) continue;
    if (field === 'writeScope' || field === 'steps' || field === 'dependsOn') {
      // 字段在但类型不对就直接说类型，别先转成空数组再让 missingFields 报缺什么。
      if (!Array.isArray(value)) return `${field} 要写成字符串数组，收到的是${receivedType(value)}`;
      task[field] = strings(value);
    } else if (
      field === 'readOnly' ||
      field === 'moreRounds' ||
      field === 'heavy' ||
      field === 'held'
    ) {
      if (typeof value !== 'boolean')
        return `${field} 要写成 true 或 false，收到的是${receivedType(value)}`;
      task[field] = value;
    } else if (field === 'order') {
      task.order = Number.isFinite(value) ? value : task.order;
    } else if (field === 'sessionPolicy') {
      task.sessionPolicy = SESSION_POLICIES.has(value) ? value : 'auto';
    } else {
      task[field] = str(value);
    }
  }
  return '';
}

/**
 * 卡里不许写人称和来历：主会话、派活程序这些 AI 发布、改卡都查标题、目标、步骤、补充、验收。
 * 用户自己发的卡（界面、随手记，actor.role 为 user）不查：那是用户本人的话，「我想…」「你看看…」本来就是正常中文，
 * 这类卡写得粗会标「待主助手拆」，主助手改卡（只许 scheduler）时改到的字段照样过这道校验。
 * 只拦两类：第一二人称（你、您、我、咱）和第三人称（他、她）；引述用户原话的来历句式（用户说、用户要、用户定、用户原话、原话：、用户 2026- 这类）。产品里把用户当使用者的写法（「用户点开浮层」）放行。反引号包的代码、路径里的字不算；「自我」「其他」「其它」「他人」「吉他」「原话出处」里的字也不算。
 */
const VOICE_FIELDS = [
  ['title', '标题'],
  ['goal', '目标'],
  ['steps', '步骤'],
  ['notes', '补充'],
  ['verify', '验收'],
];
/** 去掉反引号里的代码和路径，剩下的才查人称和来历。 */
function withoutCodeAndPaths(text) {
  return String(text)
    .replace(/`+[\s\S]*?`+/gu, '')
    .replace(/[^\s，。；：、（）「」]*[/\\][^\s，。；：、（）「」]*/gu, '')
    .replace(/\b[\w-]+\.[A-Za-z0-9]{1,8}\b/gu, '');
}
/** 人称：第一二人称代词和第三人称的字。 */
const PERSON_WORDS = ['您', '你', '咱', '我', '他', '她'];
/** 来历：把用户当外人引述的句式，和带日期的「用户 2026-」。单写「用户」是产品里的人，不算。 */
const SOURCE_PATTERNS = [
  [/用户\s*原话/u, '用户原话'],
  [/用户\s*说/u, '用户说'],
  [/用户\s*要/u, '用户要'],
  [/用户\s*定/u, '用户定'],
  [/原话\s*[：:「]/u, '原话：'],
  [/[（(]\s*用户\s*20/u, '（用户 20'],
  [/用户\s*20\d{2}/u, '用户 20xx'],
];
/** 这段文字里命中的人称/来历的词；先剥掉词里带这些字、整词不算的那些，再查。 */
function voiceWords(text) {
  const clean = withoutCodeAndPaths(text)
    .replaceAll('自我', '')
    .replaceAll('其他', '')
    .replaceAll('其它', '')
    .replaceAll('他人', '')
    .replaceAll('吉他', '')
    .replaceAll('原话出处', '');
  const hits = new Set();
  for (const word of PERSON_WORDS) if (clean.includes(word)) hits.add(word);
  for (const [pattern, label] of SOURCE_PATTERNS) if (pattern.test(clean)) hits.add(label);
  return [...hits];
}
/** 用户本人发的卡：口吻校验不查它。 */
function isUserActor(actor) {
  return str(actor?.role) === 'user';
}

/**
 * 口吻校验：返回报错串，干净就返回空串。onlyFields 给了就只查这些字段（改卡只查这次改的），
 * 不给就五个都查（发布）。报错写明哪个字段、命中哪几个字，调用方照着改。
 */
function checkCardVoice(task, onlyFields) {
  const problems = [];
  for (const [field, label] of VOICE_FIELDS) {
    if (onlyFields && !onlyFields.includes(field)) continue;
    const value = task[field];
    const parts = Array.isArray(value) ? value : [value];
    const hits = new Set();
    for (const part of parts) for (const word of voiceWords(part)) hits.add(word);
    if (hits.size > 0) problems.push(`${label}里写了「${[...hits].join('」「')}」`);
  }
  return problems.length === 0 ? '' : `任务卡不许有人称和来历：${problems.join('；')}`;
}

/**
 * 本机测试更新轻量增量拦截：打包/关口/测试/验收类任务，或标题/目标/步骤/验收涉及「测试版」「换版」「本机测试」
 * 且不是正式版/对外发布/推送时，拦下全量单测、全量端到端、全仓检查、从零重装依赖、另建副本重装
 * 以及不带目标文件的全量 vitest run / playwright test（避开「不跑…」「禁止…」这类正确禁令）。
 */
const LOCAL_TEST_INCREMENTAL_ERROR =
  '本机测试更新禁止写全量检查或重装依赖，请先看项目 AGENTS.md 与测试规范『什么时候测、什么时候打包』，改用轻量增量检查与 npx pnpm 出测试版';
const LOCAL_TEST_TASK_TYPE = /打包|关口|测试|验收/u;
const LOCAL_TEST_TEXT_HINT = /测试版|换版|本机测试/u;
const FORMAL_RELEASE_BAN =
  /(?:禁止|严禁|不许|不得|不能|不要|不用|不必|无需|切勿|勿|别|非|不是|不)[^。；，,\n]{0,8}(?:正式版|对外发布|推送)/gu;
const FORMAL_RELEASE_HINT = /正式版|对外发布|推送/u;
const LOCAL_TEST_PHRASES = [
  [/全量单(?:元)?测/gu, '全量单测'],
  [/全量端到端/gu, '全量端到端'],
  [/全仓检查/gu, '全仓检查'],
  [/从零重装依赖/gu, '从零重装依赖'],
  [/另建副本重装/gu, '另建副本重装'],
];
const FULL_CMD_PATTERN = /(?<![A-Za-z0-9_.-])(vitest\s+run|playwright\s+test)(?![A-Za-z0-9_.-])/giu;
const CLAUSE_BREAK = /[\n。；，,！!？?;]/u;
const DOUBLE_NEG_FORCE =
  /(?:禁止|严禁|不许|不得|不能|不可|不要|不用|别|切勿|勿|不)\s*(?:跳过|省去|省略|免去|免|漏掉?|忘记?|缺|少跑?)/u;
const NEG_WORD_PATTERN =
  /(?:禁止|严禁|不许|不得|不能|不可|不要|不用|不必|无需|切勿|杜绝|避免|而非|而不是|不是|免去|跳过|省去|勿|别|免|不)/gu;
const NEG_BREAK_AFTER =
  /(?:漏|忘|省略?|缺|少跑|但|不过|而是|仍需|仍要|还要|必须|务必|改跑|改为|并跑|并且|然后|接着|再跑|先跑)/u;
const SINGLE_NEG_WORDS = new Set(['不', '别', '勿', '免']);
const SINGLE_NEG_FOLLOW =
  /^(?:[\s「『“"'`([【（]*)(?:再|要|得|能|可|会|去|许|用|必|应|需要|适合|建议|允许|跑|执行|运行|做|写|走|带|装|重装|测|查|检|在|于|对|本机|任何|整套|全量|全仓|从零|另建|不带|npx|pnpm|vitest|playwright)/iu;
const VITEST_VALUE_FLAGS = new Set([
  '-c',
  '--config',
  '-r',
  '--root',
  '--dir',
  '--mode',
  '--reporter',
  '--reporters',
  '--outputfile',
  '--environment',
  '--pool',
  '--maxworkers',
  '--minworkers',
  '--maxthreads',
  '--minthreads',
  '--testtimeout',
  '--hooktimeout',
  '--teardowntimeout',
  '--bail',
  '--retry',
  '--sequence',
  '--shard',
  '--project',
  '--coverage.provider',
  '--exclude',
  '--include',
  '-t',
  '--testnamepattern',
]);
const PLAYWRIGHT_VALUE_FLAGS = new Set([
  '-c',
  '--config',
  '--reporter',
  '--output',
  '--workers',
  '-j',
  '--retries',
  '--repeat-each',
  '--timeout',
  '--global-timeout',
  '--max-failures',
  '-x',
  '--shard',
  '--project',
  '--tsconfig',
  '--trace',
  '-g',
  '--grep',
  '-gv',
  '--grep-invert',
]);
const VITEST_FILTER_FLAGS = new Set(['-t', '--testnamepattern']);
const PLAYWRIGHT_FILTER_FLAGS = new Set(['-g', '--grep']);
const INCREMENTAL_WATCH_FIELDS = new Set(['taskType', 'title', 'goal', 'steps', 'notes', 'verify']);

/** 判断命中位置在同一小句内是否处于「不跑 / 禁止 / 严禁」这类正确禁令语境里。 */
function isNegatedAt(text, index) {
  let start = index;
  while (start > 0 && !CLAUSE_BREAK.test(text[start - 1])) start -= 1;
  const prefix = text.slice(start, index);
  const matches = [...prefix.matchAll(NEG_WORD_PATTERN)];
  if (matches.length === 0) return false;
  const last = matches.at(-1);
  const word = last[0];
  const beforeLast = prefix.slice(0, last.index);
  // 「不能跳过」「不要省去」这类双重否定是在要求执行，不算禁令。
  if (
    (word === '跳过' || word === '省去' || word === '免去' || word === '免') &&
    /(?:禁止|严禁|不许|不得|不能|不可|不要|不用|别|切勿|勿|不)\s*$/u.test(beforeLast)
  ) {
    return false;
  }
  const afterNeg = prefix.slice(last.index + word.length);
  if (afterNeg.length > 36) return false;
  if (NEG_BREAK_AFTER.test(afterNeg)) return false;
  if (DOUBLE_NEG_FORCE.test(prefix.slice(last.index))) return false;
  if (SINGLE_NEG_WORDS.has(word) && afterNeg !== '' && !SINGLE_NEG_FOLLOW.test(afterNeg)) {
    return false;
  }
  return true;
}

/** 切分命令行参数，保留带引号的完整参数并在中文标点或命令分隔符处截断。 */
function commandTokensAfter(tail) {
  const stopMatch = /[\r\n`。；，,！!？?）)」】>|;]|&&|\|\|/u.exec(tail);
  const segment = stopMatch === null ? tail : tail.slice(0, stopMatch.index);
  const tokens = [];
  const tokenPattern = /"([^"]*)"|'([^']*)'|(\S+)/gu;
  for (const match of segment.matchAll(tokenPattern)) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? '').replace(/^['"`]+|['"`]+$/gu, '');
    if (raw !== '') tokens.push(raw);
  }
  return tokens;
}

/** 判断 vitest run / playwright test 后面是否带了目标文件或定向过滤参数。 */
function hasCommandTarget(kind, tail) {
  const valueFlags = kind === 'vitest' ? VITEST_VALUE_FLAGS : PLAYWRIGHT_VALUE_FLAGS;
  const filterFlags = kind === 'vitest' ? VITEST_FILTER_FLAGS : PLAYWRIGHT_FILTER_FLAGS;
  const tokens = commandTokensAfter(tail);
  let afterDoubleDash = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!afterDoubleDash && token === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && token.startsWith('-')) {
      const eq = token.indexOf('=');
      const flag = (eq >= 0 ? token.slice(0, eq) : token).toLowerCase();
      if (filterFlags.has(flag)) return true;
      if (eq < 0 && valueFlags.has(flag)) i += 1;
      continue;
    }
    // 纯中文解释语（不含路径分隔符和扩展名点）说明命令参数已经结束。
    if (!/[/.\\]/u.test(token) && /[\u4e00-\u9fff]/u.test(token)) break;
    return true;
  }
  return false;
}

/** 提取单段文字里违反本机轻量增量规范的写法（跳过否定禁令语境）。 */
function localTestViolations(text) {
  const source = String(text ?? '');
  const hits = new Set();
  for (const [pattern, label] of LOCAL_TEST_PHRASES) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      if (!isNegatedAt(source, match.index)) {
        hits.add(label);
        break;
      }
    }
  }
  FULL_CMD_PATTERN.lastIndex = 0;
  for (const match of source.matchAll(FULL_CMD_PATTERN)) {
    if (isNegatedAt(source, match.index)) continue;
    const isVitest = match[1].toLowerCase().startsWith('vitest');
    const tail = source.slice(match.index + match[0].length);
    if (!hasCommandTarget(isVitest ? 'vitest' : 'playwright', tail)) {
      hits.add(isVitest ? '全量 vitest run' : '全量 playwright test');
    }
  }
  return [...hits];
}

/** 判断这件任务是否属于本机测试更新轻量增量拦截范围（且不是正式版/对外发布/推送）。 */
function isLocalTestIncrementalScope(task) {
  const scopeParts = [
    str(task.title),
    str(task.goal),
    ...(Array.isArray(task.steps) ? task.steps.map(str) : []),
    str(task.verify),
  ];
  const allText = [str(task.taskType), ...scopeParts, str(task.notes)].join('\n');
  if (FORMAL_RELEASE_HINT.test(allText.replace(FORMAL_RELEASE_BAN, ''))) return false;
  if (LOCAL_TEST_TASK_TYPE.test(str(task.taskType))) return true;
  // 发卡人明确标了 heavy: false（不是重活，卡里谈到的测试/出测试版只是顺带提到，如整理文档）不拦。
  if (task.heavy === false) return false;
  return LOCAL_TEST_TEXT_HINT.test(scopeParts.join('\n'));
}

/** 本机测试更新轻量增量校验：干净返回空串，违规返回带 AGENTS.md 指路的报错串。 */
function checkLocalTestIncremental(task, onlyFields) {
  if (!isLocalTestIncrementalScope(task)) return '';
  const problems = [];
  for (const [field, label] of VOICE_FIELDS) {
    if (onlyFields && !onlyFields.includes(field)) continue;
    const value = task[field];
    const parts = Array.isArray(value) ? value : [value];
    const hits = new Set();
    for (const part of parts) for (const hit of localTestViolations(part)) hits.add(hit);
    if (hits.size > 0) problems.push(`${label}里写了「${[...hits].join('」「')}」`);
  }
  return problems.length === 0 ? '' : `${LOCAL_TEST_INCREMENTAL_ERROR}（${problems.join('；')}）`;
}

/**
 * 缺目标、步骤、怎么验，或改代码却没写范围，就不让发布：需求含糊先问清楚再派
 * 确保任务卡足够具体，推理能力较弱的执行模型也能按卡准确完成。
 */
function missingFields(task) {
  const missing = [];
  if (task.title === '') missing.push('标题');
  if (task.goal === '') missing.push('要做成什么');
  if (task.steps.length === 0) missing.push('步骤');
  if (task.verify === '') missing.push('怎么验');
  if (!task.readOnly && task.writeScope.length === 0)
    missing.push('改哪些文件（只读的活写 readOnly）');
  return missing;
}

/** 新发的件和板上没结束、也没用 dependsOn 排过先后的件，写范围撞在哪几件。 */
function overlappingUnrelated(center, task) {
  if (task.container || task.readOnly) return [];
  const overlaps = [];
  for (const other of center.tasks.values()) {
    if (other.id === task.id || FINAL.has(other.status)) continue;
    if (!scopesOverlap(task, other)) continue;
    if (dependsReaches(center, task.id, other.id) || dependsReaches(center, other.id, task.id)) {
      continue;
    }
    overlaps.push({ id: other.id, title: other.title, status: other.status });
  }
  return overlaps;
}

function checkDependsOn(center, task) {
  for (const id of task.dependsOn) {
    if (id === task.id) return '不能依赖自己';
    if (!center.tasks.has(id)) return `依赖的任务 ${id} 不存在`;
  }
  if (makesCycle(center, task.id, task.dependsOn)) return '依赖成了环：顺着依赖走会走回这件';
  return '';
}

/** publish 和 propose 共用：组装并登记一件任务，差别只在谁能调、要不要挂 proposal。 */
function publishAs(center, actor, input, now, allowed, proposal) {
  const denied = checkRole(center, actor, allowed);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  // 派活程序双写记的几笔（input 带 fromDispatch）不代表主脑在场：
  // 主会话其实不在，别把 schedulerSeenAt 刷新，界面才照实显示「主脑不在」。
  if (record.fromDispatch !== true) touchScheduler(center, actor, now);
  const parentId = str(record.parentId);
  const parent = parentId === '' ? null : (center.tasks.get(parentId) ?? null);
  if (parentId !== '' && parent === null) return fail(`上级任务 ${parentId} 不存在`);
  if (parent !== null && FINAL.has(parent.status)) {
    return fail(`上级任务已经${STATUS_LABELS[parent.status]}，不能往下拆`);
  }
  if (parent !== null && HOLDING.has(parent.status)) {
    return fail('上级任务正有人在做，先取消它或等交回，再往下拆');
  }
  // 交代这件活的那段群对话：派活方没带就随上级；不是对话里登记的空串。
  const sourceConversationId =
    str(record.requesterConversationId) ||
    (parent === null ? '' : str(parent.sourceConversationId));
  // 校验全过了才推序号，发布失败的别把号吃掉；显式给的编号照用，mcp-… 这种非 tN 的也收。
  const nextSeq = center.seq + 1;
  const task = {
    id: str(record.id) || `t${nextSeq}`,
    parentId,
    title: '',
    goal: '',
    repoPath: parent?.repoPath ?? '',
    writeScope: [],
    readOnly: false,
    steps: [],
    verify: '',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: nextSeq,
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '未分类',
    moreRounds: false,
    heavy: null,
    held: false,
    // 发布只排队：主会话发布时明说「现在就派」（dispatchNow）才记上派出，否则等主会话或用户点名派。
    dispatchRequested: !proposal && record.dispatchNow === true,
    interrupted: null,
    resumeWorkspace: false,
    status: STATUS.open,
    version: 1,
    versionNote: '',
    attempt: 0,
    failures: [],
    claim: null,
    progress: null,
    workspace: null,
    merge: null,
    lastMemberId: '',
    lastSessionId: '',
    sourceConversationId,
    lastClaim: null,
    submission: null,
    review: null,
    reviewNudgedAt: null,
    stuckReason: '',
    cancelReason: '',
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    segmentStartedAt: null,
    activeMs: 0,
    usage: {
      input: 0,
      contextSize: 0,
      cost: 0,
      currency: '',
      tokenReported: false,
      costReported: false,
      estimated: false,
    },
  };
  if (center.tasks.has(task.id) || center.reservedIds?.has(task.id)) {
    return fail(`任务编号 ${task.id} 已经有了`);
  }
  const badField = applyFields(task, record);
  if (badField !== '') return fail(badField);
  withNeedsUserTitle(task);
  // 标题超长单独报错，别塞进 missingFields 拼成「缺标题太长」；界面和状态机用同一个上限。
  if ([...task.title].length > TITLE_MAX) {
    return fail(`标题最多 ${TITLE_MAX} 个字，多的写进补充说明`);
  }
  const container = record.container === true;
  if (!container && !task.readOnly && record.fromDispatch !== true) {
    const broad = sharedScopeHit(task.writeScope, task.repoPath);
    if (broad !== null) return fail(`写范围要写到具体文件，不能写整个共享目录「${broad}」`);
  }
  const voiceBad = isUserActor(actor) ? '' : checkCardVoice(task);
  if (voiceBad !== '') return fail(voiceBad);
  const incrementalBad = checkLocalTestIncremental(task);
  if (incrementalBad !== '') return fail(incrementalBad);
  const missing = missingFields(task);
  // 界面（用户身份）发来的只要求写标题：目标、步骤、怎么验、写范围写得粗的先进待主助手拆，
  // 标 needsSplit、状态照常待领，但派活程序不自动派它，等主助手补全。
  const rough = str(actor?.role) === 'user' && !container && task.title !== '';
  // 有下级的上级任务只是个分组，不领不做，不要求步骤和怎么验；最小的那层才要写全。
  if (!container && missing.length > 0 && !rough) {
    return fail(`任务写得不够清楚，不能发布：缺${missing.join('、')}；补齐这些再发布`);
  }
  task.container = container;
  task.needsSplit = rough && missing.length > 0;
  if (proposal) task.proposal = { by: str(actor?.memberId), at: now };
  const cycle = checkDependsOn(center, task);
  if (cycle !== '') return fail(cycle);
  center.tasks.set(task.id, task);
  // 同一批文件上已经排着别的活、又没用 dependsOn 排先后：发布照常成功，只把撞的那几件带回去提醒。
  const overlaps = overlappingUnrelated(center, task);
  // 显式 tN 的编号把序号推到它后面：以后自动编号不会撞上去，撞一次就报错停一次的老毛病没了（Z10）。
  center.seq = Math.max(nextSeq, seqOfId(task.id));
  const events = [
    event(
      task.id,
      actor,
      proposal ? 'proposed' : 'published',
      `${proposal ? '提出' : '发布'}「${task.title}」`,
      now,
    ),
  ];
  if (parent !== null && parent.status === STATUS.open && !parent.container) {
    parent.container = true;
    parent.updatedAt = now;
    events.push(event(parent.id, actor, 'split', `拆出下级「${task.title}」`, now));
    return { ...done(task, events, [task, parent]), overlaps };
  }
  return { ...done(task, events), overlaps };
}

export function publish(center, actor, input, now) {
  // 界面也发任务：界面发来的命令按用户身份走，写得粗的标 needsSplit 等主助手拆。
  return publishAs(center, actor, input, now, ['scheduler', 'user'], false);
}

/** 成员（和主脑）递方案：登记成任务但挂着 proposal，主脑 approveProposal 点头前领不了。 */
export function propose(center, actor, input, now) {
  return publishAs(center, actor, input, now, ['member', 'scheduler'], true);
}

export function approveProposal(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const task = center.tasks.get(str(input?.taskId));
  if (task === undefined) return fail('任务不存在');
  if (!task.proposal) return fail('这件不是待点头的方案');
  delete task.proposal;
  task.updatedAt = now;
  return done(task, [
    event(task.id, actor, 'proposal-approved', `主助手同意「${task.title}」`, now),
  ]);
}

/** 收口改动只带 moreRounds：别的字段要么没写、要么写成 undefined（JSON 里本来就丢掉的）。 */
function onlyMoreRoundsChange(changes) {
  return Object.keys(changes).every((key) => key === 'moreRounds' || changes[key] === undefined);
}

export function edit(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  // 「还有下一轮」的分组可能被旧版本在内存里误标成通过、却没落库；库里仍是 open。
  // 只在下级真都结了、改动也并回了时放它把 moreRounds 改回 false：改完由 settleFrom 按真状态重判，
  // 库内存一起收口。放行收得很窄：只认已通过的分组，changes 里除 moreRounds 外不许顺带改别的字段；
  // 已作废的分组一律不放（作废是终态，收口不能把它翻回来）。
  const strandedMoreRounds =
    task.status === STATUS.accepted &&
    task.moreRounds === true &&
    isRecord(record.changes) &&
    record.changes.moreRounds === false &&
    onlyMoreRoundsChange(record.changes) &&
    !childrenOf(center, task.id).some(
      (child) => child.status !== STATUS.cancelled && !settled(center, child),
    );
  if (FINAL.has(task.status) && !strandedMoreRounds)
    return fail(`这件已经${STATUS_LABELS[task.status]}，不能再改`);
  // 待验收却没领取记录：退回那一步会拼出缺 memberId 的残缺 claim，先拦住让调度放回队里。
  if (task.status === STATUS.submitted && task.claim == null) {
    return fail('这件待验收但没有领取记录，先放回队里再改');
  }
  const note = str(record.note);
  if (note === '') return fail('改任务要写一句改了什么，交回时要拿它告诉辅助蜂群');
  if (!isRecord(record.changes) || !EDITABLE_FIELDS.some((field) => field in record.changes)) {
    return fail('没写要改什么：改的字段放进 changes');
  }
  const changes = record.changes;
  // 已经开工（进行中、待验收）的件只加依赖就拒：依赖是开工前排先后的条件，做完再补也没用，
  // 加了还要升版本把人退回重做，白退一次。
  if (HOLDING.has(task.status) && Object.keys(changes).length === 1 && 'dependsOn' in changes) {
    return fail('这件已经开工，依赖是开工前的条件，加了也没用');
  }
  const next = clone(task);
  const wasHeld = task.held === true;
  const holdChanged = 'held' in changes && changes.held !== undefined;
  const badField = applyFields(next, changes);
  if (badField !== '') return fail(badField);
  withNeedsUserTitle(next);
  // 只在真改了标题时查长度：老存档里的超长标题不动它就不锁死。
  if ('title' in changes && [...next.title].length > TITLE_MAX) {
    return fail(`标题最多 ${TITLE_MAX} 个字，多的写进补充说明`);
  }
  // 只在真改了写范围时拦共享目录：老存档里的 ['docs']/['*'] 不动它就不锁死。
  if (
    'writeScope' in changes &&
    !next.container &&
    !next.readOnly &&
    record.fromDispatch !== true
  ) {
    const broad = sharedScopeHit(next.writeScope, next.repoPath);
    if (broad !== null) return fail(`写范围要写到具体文件，不能写整个共享目录「${broad}」`);
  }
  const changedKeys = Object.keys(changes);
  const voiceBad = checkCardVoice(next, changedKeys);
  if (voiceBad !== '') return fail(voiceBad);
  if (changedKeys.some((key) => INCREMENTAL_WATCH_FIELDS.has(key))) {
    const enteredScope =
      'taskType' in changes ||
      (!isLocalTestIncrementalScope(task) && isLocalTestIncrementalScope(next));
    const incrementalBad = checkLocalTestIncremental(next, enteredScope ? undefined : changedKeys);
    if (incrementalBad !== '') return fail(incrementalBad);
  }
  const missing = next.container ? [] : missingFields(next);
  if (missing.length > 0) return fail(`改完还缺${missing.join('、')}，不能这样改`);
  const cycle = checkDependsOn(center, next);
  if (cycle !== '') return fail(cycle);
  if (HOLDING.has(task.status) && next.claim !== null) {
    // 别人正在做：新范围撞上别的进行中的活就不让改，免得两个人改同一批文件。
    const clash = [...center.tasks.values()].find(
      (other) => other.id !== task.id && HOLDING.has(other.status) && scopesOverlap(next, other),
    );
    if (clash !== undefined) return fail(`改后的写范围在进行中的「${clash.title}」撞了`);
  }
  Object.assign(task, next, {
    version: task.version + 1,
    versionNote: note,
    updatedAt: now,
    // 主助手补全了步骤、怎么验、写范围：不再待拆，派活程序可以自动派了。
    needsSplit: false,
    // 改过的件不再默认「停下等人接着派」：没明说要继续停就清掉，照常排队。
    held: holdChanged ? next.held : false,
  });
  const events = [event(task.id, actor, 'edited', `改成第 ${task.version} 版：${note}`, now)];
  if (holdChanged && wasHeld && task.held === false) {
    events.push(event(task.id, actor, 'released', '派出：清掉停住，照常排队', now));
  }
  if (
    task.status === STATUS.stuck ||
    task.status === STATUS.replan ||
    task.status === STATUS.lost
  ) {
    // 调度改写完（拆细、补位置），放回队里等人领。
    task.status = STATUS.open;
    task.claim = null;
    events.push(event(task.id, actor, 'requeued', '改写后放回队里', now));
  } else if (task.status === STATUS.submitted) {
    // 交上来的是旧版本：退回原人原会话，照新版本补做。
    task.status = STATUS.claimed;
    // 退回照新版补做：内容指纹跟着换成新版，成员交回新版时不会再按旧指纹判一次。
    task.claim = {
      ...task.claim,
      version: task.version,
      fingerprint: contentFingerprint(task),
      leaseUntil: now + LEASE_MS,
    };
    events.push(
      event(
        task.id,
        actor,
        'returned_stale',
        `需求改了，退回照第 ${task.version} 版补做：${note}`,
        now,
      ),
    );
  }
  // 主会话最后一轮做完时把「还有下一轮」改回 false：下级已经全通过，就当场按同样的规则收掉。
  if (task.moreRounds !== true) {
    const settled = settleFrom(center, task, actor, now);
    events.push(...settled.events);
    return done(task, events, [task, ...settled.changed]);
  }
  return done(task, events);
}

export function cancel(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler', 'user']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  // 派活程序双写记的几笔（input 带 fromDispatch）不代表主脑在场。
  if (record.fromDispatch !== true) touchScheduler(center, actor, now);
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  const reason = str(record.reason);
  if (reason === '') return fail('取消要写原因');
  if (task.status === STATUS.accepted) return fail('已经验收通过的不能取消');
  const isUser = str(actor?.role) === 'user';
  if (isUser) {
    // 界面右栏只给排队中和卡住的件取消；进行中、待验收的不从这里取消。
    if (![STATUS.open, STATUS.stuck, STATUS.replan, STATUS.lost].includes(task.status)) {
      return fail('进行中和待验收的件不能在这里取消');
    }
    // 有下级的是分组，界面不许整组取消，去对话里让主助手做。
    if (childrenOf(center, task.id).length > 0) {
      return fail('有下级，去对话里让主助手取消');
    }
  }
  const changed = [];
  const events = [];
  const stack = [task];
  while (stack.length > 0) {
    const item = stack.pop();
    stack.push(...childrenOf(center, item.id));
    if (FINAL.has(item.status)) continue;
    closeSegment(item, now);
    item.status = STATUS.cancelled;
    item.finishedAt = now;
    item.cancelReason = reason;
    // 中断了的件取消就是「丢掉」：副本由派活按作废件当场删掉（目录连分支）。
    item.interrupted = null;
    item.resumeWorkspace = false;
    item.claim = null;
    item.updatedAt = now;
    changed.push(item);
    events.push(
      event(
        item.id,
        actor,
        'cancelled',
        item === task ? `取消：${reason}` : `上级取消，跟着取消`,
        now,
      ),
    );
  }
  return done(task, events, changed);
}

/** 主脑露面：只有调度角色算。只查不写的动作（列板、翻已结束的页、按编号查）也走这里，界面才不误标「主脑不在」。 */
export function touchScheduler(center, actor, now) {
  if (str(actor?.role) === 'scheduler') center.schedulerSeenAt = now;
}
