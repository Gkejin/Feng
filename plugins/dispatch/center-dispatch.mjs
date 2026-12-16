import { normalizeEffort } from '@feng/contracts';
import { cacheExpired } from './cache-ttl.mjs';
import { heavyModeOf, inFengRepo } from './heavy.mjs';
import { taskIdOfSession } from './session-registry.mjs';

/**
 * 任务中心派活：有能领的活、有空位的成员，就替成员领一件、给它备好工作目录、起会话；
 * 会话说完就把改动交上去等调度验收，出错就按原因记失败、下回换人换模型；通过了就并回去，再看后面那件能不能接着在同一个会话里做。
 * 命中方案规则的活（方案并行稿）：先由几家各出一份方案（只出方案不动手），稿齐了交给整合的那家合成一份，原稿跟着交付留着。
 * 只经任务清单的「任务中心」服务读写任务，不碰它的内部数据；起会话、建工作副本、跑 git 都由插件注入。
 */

/** 成员会话出错的几类：起不来、没登录、额度用完、被人叫停、中途崩。照原因文字认，认不出的算中途崩。 */
const FAILURE_PATTERNS = [
  ['paused', /已暂停|已停下|请求停止|cancelled by user|用户取消/iu],
  [
    'not_logged_in',
    /未登录|没登录|登录过期|重新登录|not logged in|unauthori[sz]ed|\b401\b|authentication|log ?in required/iu,
  ],
  [
    'quota',
    /额度|用量上限|限额|quota|rate.?limit|\b429\b|usage limit|credit|insufficient.?balance|余额不足/iu,
  ],
  [
    'cannot_start',
    /ENOENT|not found|找不到命令|启动失败|起不来|spawn|无法启动|不是内部或外部命令|cannot find|工作目录/iu,
  ],
];

export function classifyFailure(title, body) {
  const text = `${title ?? ''}\n${body ?? ''}`;
  for (const [kind, pattern] of FAILURE_PATTERNS) {
    if (pattern.test(text)) return kind;
  }
  return 'crashed';
}

/**
 * 回复里单独一行写「卡住：原因」就当报卡住。弱模型常在前面加列表、引用、加粗记号，或写成「卡住了：」，都认；
 * 写「卡住：无」「卡住：没有」的是说没卡住。
 */
export function stuckReasonOf(reply) {
  for (const raw of String(reply ?? '').split(/\r?\n/u)) {
    const line = raw.trim().replace(/^(?:[>#\-+•*\s]|\[[ xX]?\]|\d+[.、)）])+/u, '');
    const match = /^\**卡住了?\**\s*[:：]\s*(.*)$/u.exec(line);
    if (match === null) continue;
    const reason = (match[1] ?? '').replace(/\**\s*$/u, '').trim();
    if (/^(无|没有|否|none|n\/?a)[。.]?$/iu.test(reason)) return '';
    return reason === '' ? '没写原因' : reason;
  }
  return '';
}

/**
 * 空交回怎么处理（和派满风 emptyReturnPlan 一个规矩）：回复去掉空白是空的、也没有改动文件才算空交回；
 * 只读件没改动文件是常态，按回复是不是空的判；回复不空、只缺「状态：」行不算空交回。
 * 同一版本已经放回过一次就记卡住，否则放回重派一次（version 供调度器记「这版放回过」的记号）。
 */
export function emptyReturnDecision(reply, changedFiles, retriedVersion, taskVersion) {
  const empty = String(reply ?? '').trim() === '';
  const noFile = !Array.isArray(changedFiles) || changedFiles.length === 0;
  if (!empty || !noFile) return { action: '交回' };
  const version = Number(taskVersion ?? 0);
  if (Number.isFinite(version) && Number(retriedVersion) === version) {
    return { action: '卡住', reason: '同一版本两次交回都是空的' };
  }
  return { action: '放回', reason: '没交回也没改动，放回重派一次', version };
}

const RULES = [
  '规矩：',
  '1. 只改上面写的文件或目录，路径都相对仓库根；不在范围外新建文件，不切到别的目录或仓库去改，不装依赖，测试和临时文件写到系统临时目录。',
  '2. 改动留在当前目录：不要推送、不要切分支、不要提交。',
  '3. 做不下去（缺信息、非得改范围外的文件、步骤和实际对不上）：单独写一行「卡住：原因」，不加粗、不放进列表，然后停下。',
  '4. 照上面「怎么验」验过再停，最后一句写「已完成：做了什么、怎么验的」。系统会把这一轮的回复自动交上去等验收。',
  '5. 记不清任务卡写了什么，就调 task_card 工具再看一遍；每做完一步、或要跑很久时，调 task_renew 并在 note 用大白话写一句做到哪，带上第几步、一共几步（例如「已完成第 2/4 步，正在检查结果」），不写单测、构建这类技术词，任务中心上看得到进展，也不会被当成失联。',
  '6. 想知道用户定过什么规矩、有没有现成做法和踩过的坑，调 knowledge_search 搜用户的笔记，要看全文再照返回的 file 调 knowledge_read。',
];

/**
 * 交给成员的整段话：任务卡加上规矩。思考能力弱的模型照着也能做。
 * continued：上一件通过了、这件接着在同一个会话里做，开头先说清上一件已经结束。
 */
export function executorPrompt(card, continued = false) {
  return [
    continued
      ? '【任务中心】上一件验收通过、已经并回去了，别再动它。下面这件接着在这个会话里做，做完就停下。'
      : '【任务中心】下面这件活派给你，做完就停下。',
    '',
    card,
    '',
    ...RULES,
  ].join('\n');
}

const DRAFT_RULES = [
  '规矩：',
  '1. 只出方案，不改任何文件，不跑会改东西的命令；要看代码、查资料照常看。',
  '2. 方案写清：改什么、怎么改、为什么这么改、风险和代价、怎么验。',
  '3. 做不下去（缺信息、看不到要看的东西）：单独写一行「卡住：原因」，然后停下。',
  '4. 写完就停下。系统会把这一轮的回复收走，和别家的方案放在一起交给整合的那家。',
];

/** 交给出稿成员的话：几家各出一份，只出方案不动手。 */
export function draftPrompt(card) {
  return [
    '【任务中心】这件活先由几家各出一份方案，你是其中一家：只出方案，不动手改。',
    '',
    card,
    '',
    ...DRAFT_RULES,
  ].join('\n');
}

/**
 * 交给整合成员的话：几家的方案原样附上，先并排比各自的好处和代价，再取长补短合成一份。
 * drafts：[{ label, ok, text }]，没出成的那家写明原因，整合时知道少了谁。
 */
export function integratePrompt(card, drafts) {
  const parts = drafts.flatMap((draft) => [
    draft.ok ? `### ${draft.label} 的方案` : `### ${draft.label} 没能出方案`,
    '',
    draft.text,
    '',
  ]);
  return [
    '【任务中心】这件活由几家各出了一份方案，原样附在任务卡后面。你来整合：',
    '1. 先把几份并排比一比：各自好在哪、代价是什么、谁漏了什么，列成一张表。',
    '2. 再取长补短合成一份完整的方案；任务卡要你动手的，照合成的方案做完。',
    '',
    card,
    '',
    ...parts,
    ...RULES,
  ].join('\n');
}

/** 并回撞冲突退回原人的说明：写清在副本里怎么对齐，冲突文件逐个列出。 */
export function mergeConflictReturnReason(conflictFiles) {
  const files = Array.isArray(conflictFiles)
    ? conflictFiles.filter((item) => typeof item === 'string' && item !== '')
    : [];
  return `并回撞冲突：在副本里合进原项目最新提交、解冲突、重跑验收${files.length === 0 ? '' : `；冲突文件：${files.join('、')}`}`;
}

/** 退回时连任务卡再给一遍：上下文压缩过的也知道原本要改什么。 */
export function returnPrompt(reason, card = '') {
  return [
    `【任务中心】上次交的被退回：${reason}`,
    '照这个改好、再按「怎么验」验一遍，然后停下说做了什么。',
    ...(card === '' ? [] : ['', '任务卡（再给一遍）：', card]),
  ].join('\n');
}

function crashesOf(task, memberId) {
  return task.failures.filter(
    (failure) => failure.memberId === memberId && failure.kind === 'crashed',
  ).length;
}

/** 同一件活同一个成员崩过几次，就换它的第几个备用模型；备用用完了就交给规则换人。 */
function modelFor(task, plan) {
  const crashes = crashesOf(task, plan.memberId);
  if (crashes === 0) return plan.model ?? '';
  return plan.fallbacks?.[crashes - 1] ?? '';
}

/** 任务带的目标仓库：有就交给起会话那一层查项目规矩，空着不带。 */
function repoPathOf(task) {
  const repoPath = typeof task?.repoPath === 'string' ? task.repoPath : '';
  return repoPath === '' ? {} : { repoPath };
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

const DISPATCHER = Object.freeze({ role: 'dispatcher' });
const RENEW_EVERY_MS = 60_000;
/**
 * 起会话最多等这么久：过了还没起来就按起不来放回队里重派，
 * 不干等任务中心 30 分钟租约。
 */
const START_TIMEOUT_MS = 120_000;
/**
 * 被叫停的会话最多替它续租这么久：叫停超过 30 分钟，会话多半早就不在了，
 * 再续下去这件永远显示在做、谁也不能接，所以不再续，记一笔失联放回队里。
 */
const PAUSED_LEASE_MS = 30 * 60_000;
/** 独占件排队超过这么久还起不来，就不再让新轻活插队，先把它起起来，免得一直饿着。 */
const HEAVY_STARVE_MS = 30 * 60_000;
/**
 * 等批准、等回答最多等这么久：这么久没人答，多半是不会再答了，
 * 再等下去这件永远显示在做、占着名额，所以放回队里。
 */
const WAITING_LIMIT_MS = 2 * 60 * 60_000;
/** 等批准、等回答超过 WAITING_LIMIT_MS 时的预警原因（只报上级，不放回队里）。 */
const WAITING_REASON = '等批准或回答超过 2 小时';
const SUMMARY_LIMIT = 2000;
/** 整合出的方案本身就是交付，比普通交付的摘要放得长。 */
const PROPOSAL_SUMMARY_LIMIT = 20_000;
/** 一份方案稿最多收这么长：几家放在一起交给整合的那家，太长会挤爆它的上下文。 */
const DRAFT_LIMIT = 12_000;
/** 挑成员时最多排除几轮：挑出的崩得太多就排除再挑。 */
const MAX_PLAN_ROUNDS = 6;
/** 离手的任务状态：会话放掉、名额让出来。 */
const RELEASED = new Set(['cancelled', 'stuck', 'replan', 'lost', 'open']);
/** 并回撞上瞬时错（仓库锁、文件被占用）退避重试的上限；超过就记成没并回，等人处理。 */
const MERGE_RETRY_LIMIT = 3;
/** 同一件并回撞冲突，退回原人原会话对齐的次数上限；退满照旧转主会话等人工出口。 */
const MAX_MERGE_CONFLICT_RETURNS = 2;
/** 重试间隔逐次加长：5 秒、30 秒、2 分钟。 */
const MERGE_RETRY_BACKOFF_MS = [5_000, 30_000, 120_000];
/** 作废件的工作副本删不掉：进重试队列，派活每一拍再试一次；连续失败这么多次就停试、报原因等人清。 */
const CLEANUP_RETRY_LIMIT = 5;
/**
 * 派不成的件退避冷却：连着没派成 10 秒 → 30 秒 → 60 秒 → 300 秒，再往后都按 5 分钟。
 * 盯的是自激：起不来或预检没过的件每一拍都再领一次、再失败一次，状态事件又把派活叫起来，
 * 200ms 一轮地 claim→fail→requeue，内存从几百兆涨到几个 G，把基座的事件循环一起堵死（实机踩过）。
 */
const START_BACKOFF_MS = [10_000, 30_000, 60_000, 300_000];
/** 同一件同一个原因这么久只写一行日志：失败连着来时刷屏比失败本身更糟。 */
const START_FAIL_LOG_WINDOW_MS = 10 * 60_000;
/** 一轮派活最多走几圈：兜住任何自激（正常派完一圈就没有下一圈）。 */
const MAX_TICK_ROUNDS = 5;
/** 跳过原因：代码 → 大白话，日志和状态表里都按这套叫，免得排查时各说各的。 */
const SKIP_REASONS = Object.freeze({
  slot_full: '名额满',
  scope_clash: '写范围撞',
  pinned_missing: '指定成员不在',
  no_member: '没成员能接',
  memory_low: '内存不够',
  magpie_down: 'Magpie 连不上',
  start_failed: '派不下去，冷却后重试',
});

/**
 * 两次起会话之间要隔开的时间：同时起几个会话会一起开任务库，错开起（和派满风的 STAGGER_MS 一致）。
 * deps.staggerMs 传进来就照它，没传默认 20 秒；传 0 或小值就是单测里「不挡」的用法。
 */
const START_STAGGER_MS = 20_000;
/** 错开起会话时记的跳过原因：只是还没到点，不是派不出去，不算停摆原因。 */
const START_STAGGER_SKIP = '错开起会话';

/** 主脑自己领的叫法：自动派不替它们认领、不起会话，免得起出假成员。 */
const MAIN_BRAIN_PINS = new Set([
  '主助手',
  'claude 主助手',
  'claude主助手',
  'main-brain',
  'main_brain',
  'main brain',
  'scheduler',
]);

function isMainBrainPin(memberId) {
  return MAIN_BRAIN_PINS.has(
    String(memberId ?? '')
      .trim()
      .toLowerCase(),
  );
}

/** 点名风的件默认交给派满风，自动派不碰；设置里让内置派活接管时照普通件派。 */
function isFengPin(memberId) {
  const id = String(memberId ?? '')
    .trim()
    .toLowerCase();
  return id === 'feng' || id === '风';
}

/**
 * 开关关着时，点名风的件记的那一句。这类件有人管（交给派满风），不是没人能接：
 * 停摆判定不算它，日志也只记一句，不按 10 分钟窗口反复刷（t1153、t1161、t1162 那样）。
 * 开关开着时不再走这里，按普通件算名额、写范围和重活。
 */
const FENG_PIN_SKIP = '交给派满风';

/**
 * 点名里自动派该跳过的：返回写明原因的跳过理由，空串表示照常派。
 * takesFengPins 为真（设置里让内置派活接管点名风的件）时，点名风的件不再记「交给派满风」，
 * 照普通件往下走名额、写范围和重活规矩；主助手自领的叫法照旧跳过。
 */
function pinnedSkipReason(task, takesFengPins = false) {
  const pinned = String(task?.pinnedMember ?? '').trim();
  if (isMainBrainPin(pinned)) return '点名主助手这类自己领的件，派活程序不接';
  if (isFengPin(pinned)) return takesFengPins ? '' : FENG_PIN_SKIP;
  return '';
}

/** 同任务同原因这么久只记一次日志，免得每轮都刷同一句。 */
const SKIP_LOG_WINDOW_MS = 10 * 60_000;
/** 跳过表最多留这么多条，新的在前。 */
const SKIP_KEEP = 50;

/** 跳过原因说成大白话：认不出的原样给，不吞掉。 */
function skipReasonText(reason) {
  return SKIP_REASONS[reason] ?? String(reason ?? '');
}

/**
 * 撞车跳过时带上占着的那件和撞的文件，说法照派满风的 logSkipped、hitOf（撞 tMMM 的 某路径）：
 * 占着的那件从任务中心给这件的 blockedRefs 里取（blocked 那句只写标题），文件按两份写范围重核一遍。
 */
function scopeClashOf(view, task) {
  const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
  // 这件的行也从同一个视图里取：调用处手上的 task 可能是上一圈的旧视图，里面的 blockedRefs 还空着。
  const own = tasks.find((item) => item.id === task?.id) ?? task;
  const refs = Array.isArray(own?.blockedRefs) ? own.blockedRefs : [];
  const holderId = String(refs[0]?.id ?? '');
  if (holderId === '') return null;
  const holder = tasks.find((item) => item.id === holderId);
  return { taskId: holderId, path: clashPathOf(own?.writeScope, holder?.writeScope) };
}

/** 测过账本这两份按套件分条写，几件卡同时列它们不会互相盖掉：两边都是账本本身时跳过，和任务中心判撞一个规矩。 */
const LEDGER_FILES = new Set(['docs/测试状态/账本.json', 'docs/测试状态/测试状态.md']);

/**
 * 两份写范围里撞上的那条路径：整条相同或一头是另一头的上级都算，取占着那件写的那条原文。
 * 测过账本那两份不算撞（和任务中心 scopesOverlap 一个规矩），报出来的撞车文件不会是账本。
 */
export function clashPathOf(own, other) {
  const norm = (entry) =>
    String(entry)
      .replaceAll('\\', '/')
      .replace(/^\.\/+/, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  const mine = (Array.isArray(own) ? own : []).map(norm);
  const held = Array.isArray(other) ? other.map((entry) => String(entry)) : [];
  for (const entry of held) {
    const path = norm(entry);
    for (const one of mine) {
      // 两边写的都是账本那两份本身：不算撞，报出来也不是账本。
      if (LEDGER_FILES.has(path) && LEDGER_FILES.has(one)) continue;
      if (path === one || path.startsWith(`${one}/`) || one.startsWith(`${path}/`)) return entry;
    }
  }
  return held.find((entry) => !LEDGER_FILES.has(norm(entry))) ?? '';
}

/** 跳过原因后面那截「（撞 tMMM 的 某路径）」：没带细节就空着。 */
function clashTextOf(entry) {
  const holder = String(entry?.collideTask ?? '');
  if (holder === '') return '';
  const path = String(entry?.collidePath ?? '');
  return path === '' ? `（撞 ${holder}）` : `（撞 ${holder} 的 ${path}）`;
}

/**
 * 提交钩子用的文件：写范围碰到这些路径的件按独占派。
 * 它们是提交钩子（lint-staged、eslint、prettier、私密路径检查、密钥扫描）读着的文件，
 * 改到一半会把在跑几件的提交一起拦了（2026-12-05 踩过：一件改 config/lint-staged.config.mjs 到一半，
 * 同时在跑的三件提交全被钩子拦住），所以和重活一条规矩：在跑的都交回再起它，它在跑时不派新件。
 * 只认根下的 package.json：清单里写的就是根目录那一份，plugins/task-board/package.json 这类不命中。
 */
export const COMMIT_HOOK_FILES = Object.freeze([
  'config/lint-staged.config.mjs',
  'config/eslint.config.js',
  'config/.prettierrc',
  'config/.prettierignore',
  'scripts/check-private-paths.mjs',
  'scripts/scan-secrets.mjs',
  'package.json',
  '.gitattributes',
]);

/** 任务写范围里有没有提交钩子用的文件：writeScope 逐项和清单比对（反斜杠先转正）。 */
export function touchesHookFile(task) {
  const scope = Array.isArray(task?.writeScope) ? task.writeScope : [];
  return scope.some((path) => COMMIT_HOOK_FILES.includes(String(path).replace(/\\/g, '/')));
}

/** 互斥上这件算哪个档：heavy:false 一律普通件（写范围碰到提交钩子文件也不独占），排在钩子那条前面；其余写范围碰到提交钩子文件的算独占，再照 heavy.mjs 的重活规则认。 */
function exclusiveModeOf(task) {
  if (task?.heavy === false) return null;
  return touchesHookFile(task) ? '独占' : heavyModeOf(task);
}

/**
 * 派活这一件前先看重活互斥：独占件在跑时一件都不起；轮到独占件而还有会话在跑就跳过、也不插队起后面的件；
 * 写范围碰到提交钩子文件的件也算独占（见 COMMIT_HOOK_FILES），同样的规矩；
 * 重活（独占、副本和副本写）同一时间只跑一件；副本写不独占，不用等在跑的都交回、也不挡轻活。
 * reason 空串表示能派，stop 表示连后面的件一起停下。
 * runningModes：在跑的会话各自的重活模式（'独占'|'副本'|null）。
 */
/**
 * @param {*} task
 * @param {*} runningModes
 * @returns {{reason: string, stop: boolean}}
 */
export function pick(task, runningModes) {
  const mode = exclusiveModeOf(task);
  const modes = Array.isArray(runningModes) ? runningModes : [];
  if (modes.includes('独占')) return { reason: '独占件在跑', stop: true };
  if (mode === '独占' && modes.length > 0) return { reason: '等在跑的交回再跑', stop: true };
  if (
    mode !== null &&
    modes.some((item) => item === '独占' || item === '副本' || item === '副本写')
  ) {
    return { reason: '重活一次一件', stop: false };
  }
  return { reason: '', stop: false };
}

/**
 * 独占件回到队里到现在的等待毫秒数：按 updatedAt（最近一次回到队里的时刻）算，没写才退回 createdAt。
 * 时间缺失或不可信返回 0，不触发防饿死，免得误伤。
 */
export function waitMsSinceQueued(task, now) {
  const at = Number(task?.updatedAt) || Number(task?.createdAt);
  if (!Number.isFinite(at) || at <= 0 || at > now) return 0;
  return now - at;
}

/**
 * 这件活会不会和独占件抢：只读件、副本/副本写件（在副本里改）、不在 Feng 仓库里的件都不抢，
 * 和派满风的 isSafe 同一套判法；其余（在 Feng 里改源码的轻活）会抢。
 */
export function isSafeTask(task) {
  const mode = exclusiveModeOf(task);
  return task?.readOnly === true || mode === '副本' || mode === '副本写' || !inFengRepo(task);
}

const EXCL_DRAIN_MAX_MS = 15 * 60_000;
const EXCL_DRAIN_REST_MS = 30 * 60_000;

/**
 * 这一轮要不要为独占件停派轻活，纯函数（改 drain 进度）：等满 30 分钟才停；同一件连着停满 15 分钟还没起来，
 * 就歇 30 分钟照常派，歇完再停；换一件从头算。返回 { due, rest }：due 为真这一轮停派，rest 为真表示刚开始歇。
 */
export function drainDecision(drain, exclId, wantDrain, now) {
  if (!wantDrain || !exclId) {
    drain.id = null;
    drain.since = 0;
    drain.restUntil = 0;
    return { due: false, rest: false };
  }
  if (drain.id !== exclId) {
    drain.id = exclId;
    drain.since = now;
    drain.restUntil = 0;
  }
  if (drain.restUntil !== 0) {
    if (now < drain.restUntil) return { due: false, rest: false };
    drain.since = now; // 歇完了，重新停派
    drain.restUntil = 0;
  }
  if (now - drain.since >= EXCL_DRAIN_MAX_MS) {
    drain.restUntil = now + EXCL_DRAIN_REST_MS;
    return { due: false, rest: true };
  }
  return { due: true, rest: false };
}

export function createCenterDispatcher(deps) {
  /** 内置派活接不接管点名风的件：设置每拍现读，没接线、读失败都按关（仍交给派满风）。 */
  function takesFengPins() {
    if (typeof deps.takeFengPins !== 'function') return false;
    try {
      return deps.takeFengPins() === true;
    } catch {
      return false;
    }
  }

  /** 轮扫描用的点名跳过判法：开关开着时点名风不跳过，和普通件走同一条路。 */
  function pinSkipReason(task) {
    return pinnedSkipReason(task, takesFengPins());
  }

  /** 会话编号 → 这个会话在做的任务、谁、这一轮的回复、已经提醒过的版本和退回。 */
  const sessions = new Map();
  /**
   * 直派会话（dispatch_task 起的 m9-<任务号>）的续租登记：会话编号 → 任务号、上次续租时刻。
   * 这类会话走 publish/startBySelf 时没进 sessions，只在这里记，续租和失联预警才认得出它。
   */
  const externalSessions = new Map();
  /** 防饿死停派轻活的进度：为哪件停、从什么时候停、歇到什么时候（drainDecision 改）。 */
  const exclDrain = { id: null, since: 0, restUntil: 0 };
  /** 领了、还在备工作目录和起会话的任务：这时还没进 sessions，别当成丢了会话的。 */
  const starting = new Set();
  /** 正在并回去的任务。 */
  const merging = new Set();
  /** 离了手、再派时要换新工作副本的任务（重派/换人，M12）：上一任的半成品不让下一任继承。 */
  const dirtyWorktrees = new Set();
  /** 并回瞬时错的重试进度：任务号 → { count, nextRetryAt }，还没到点先不并。 */
  const mergeAttempts = new Map();
  /** 同一件并回撞冲突退回原人的次数：任务号 → 已退次数；满两次转主会话。 */
  const mergeConflictReturns = new Map();
  /** 作废件的工作副本没删掉：任务号 → { count }，派活每一拍再试一次，删掉就出队。 */
  const cleanupRetries = new Map();
  /** 连续试满次数还删不掉的：任务号 → 报出去的原因，不再试，等人到数据目录里手动清。 */
  const cleanupGaveUp = new Map();
  /** 预检没过已经记过的那句（任务号 → 卡片版本加原因）。 */
  const preflightNoted = new Map();
  /** 没成员能接时已经记过一笔的任务（编号 → 记的时候失败几次），同样的情况不重复记。 */
  const noMemberNoted = new Map();
  /** 点名给名单外名字的件：任务号 → 记说明时的版本号；同一版本只记一次，卡片改过再重新判。 */
  const pinnedMissingNoted = new Map();
  /**
   * 方案并行稿：任务编号 → 整合的那家和它的会话编号、任务卡、备好的工作目录、还在出稿的会话、交上来的稿。
   * 整合会话起来之前这件也算在做，不当成丢了会话。
   */
  const proposals = new Map();
  /** 出稿会话：会话编号 → 哪件任务、哪家、这一轮攒着的回复。也占名额，说完的话不当交付。 */
  const drafts = new Map();
  /** 没派成的件和原因：[{ taskId, reason, at }]，新的在前；同任务同原因 10 分钟内只留一条。 */
  const skipped = [];
  /** `任务|原因` → 上次记的时间，用来做 10 分钟去重。 */
  const skipLoggedAt = new Map();
  /** 已经记过「交给派满风」的件：同一件只记一句，不按窗口反复刷。 */
  const fengPinLogged = new Set();
  /** 这一轮攒下的跳过原因，tick 每轮末尾统一入表、记日志。 */
  let pendingSkips = [];
  /** 停摆窗口：最多留最近 3 个「有件却没派成」的轮；派出一件或排队空了就清空。 */
  const stallWindow = [];
  /** 当前停摆：{ since, reason }，reason 是停摆这几轮跳过原因里最多的那条（大白话）；派出一件就清掉。 */
  let stall = null;
  /** 当前轮统计：{ hasWork, dispatched, counts, staggered }；noteSkip 往 counts 记，每轮开头重置。 */
  let round = null;
  /**
   * 队列见底提醒的去重：同样的「空位数 + 卡因」这么久只发一次，派出一件或情况变了就允许再发。
   * 做法照派满风的 lowWaterDue（10 分钟一段）。
   */
  const QUEUE_LOW_WINDOW_MS = 10 * 60_000;
  const queueLowNotified = { text: '', at: 0 };
  let ticking = false;
  let again = false;
  /** 重入次数：起会话跨 await 期间外部叫过 tick（暂停、改卡、退回）就加一，用来判 await 后的旧快照。 */
  let reentries = 0;
  /** 上一次成功起会话的时刻（deps.now() 值）：没到错开间隔，这一拍先不起后面的件。 */
  let lastStartAt = 0;
  /** 错开间隔到点那一拍的单次定时器：一次只挂一个，关停时清掉。 */
  let staggerTimer = null;
  /** 派不成的件：任务号 → { count, until, version, pinned, failures, reason, precheck }，冷却窗口内不再派。 */
  const startCooldowns = new Map();
  /** `任务|原因` → 上次写日志的时间：同一个原因连着来时只写第一行。 */
  const startFailLogged = new Map();
  /** 空交回已经自动放回过一次的件：任务号 → 当时版本号；同一版本再空就记卡住，通过/作废/改版时清掉。 */
  const emptyReturnRetried = new Map();

  function service() {
    const center = deps.center();
    return center !== null && typeof center?.view === 'function' ? center : null;
  }

  /**
   * 这个成员还能再开几个会话。运行计数要等会话起来才报上来，刚起的先自己数上；
   * 等验收的会话也占名额，主脑不在时会话不会越积越多。
   * ACP 已经按会话号报了在跑的那几条，运行计数里已经算过它一次，这里不再按「没见到在跑」扣第二遍。
   */
  function freeSlots(memberId) {
    const own = [
      ...[...sessions].map(([sessionId, entry]) => ({ sessionId, entry })),
      ...[...drafts].map(([sessionId, entry]) => ({ sessionId, entry })),
    ].filter((item) => item.entry.memberId === memberId);
    const reported = typeof deps.runningSessionIds === 'function' ? deps.runningSessionIds() : null;
    const unseen = own.filter(
      (item) => !item.entry.seenRunning && reported?.has?.(item.sessionId) !== true,
    ).length;
    const byLimit =
      typeof deps.limitOf === 'function' ? Number(deps.limitOf(memberId)) - own.length : Infinity;
    const free = Math.min(Number(deps.freeSlots(memberId)) - unseen, byLimit);
    // 上限读不出数（成员刚加、设置没读到）就当没名额，不放成无限派。
    return Number.isNaN(free) ? 0 : free;
  }

  /** 挑成员：没登录、额度用完、起不来的不派；崩的次数超过它的备用模型数的排除再挑。 */
  function pickMember(card, task) {
    const duty = {};
    for (const failure of task.failures) {
      if (failure.final || failure.kind === 'cannot_start') duty[failure.memberId] = false;
    }
    for (let round = 0; round < MAX_PLAN_ROUNDS; round += 1) {
      const plan = deps.plan(card, { memberId: task.pinnedMember, duty: { ...duty }, task });
      if (!plan?.memberId || duty[plan.memberId] === false) break;
      if (isMainBrainPin(plan.memberId)) {
        // 主脑自领的叫法不是可派成员：不认领、不起会话，换下一轮挑人。
        duty[plan.memberId] = false;
        continue;
      }
      if (crashesOf(task, plan.memberId) > (plan.fallbacks?.length ?? 0)) {
        duty[plan.memberId] = false;
        continue;
      }
      return { plan, excluded: Object.keys(duty) };
    }
    return { plan: null, excluded: Object.keys(duty) };
  }

  /**
   * 这一轮记一件没派成：同任务同原因本轮只算一次，等 tick 末尾再入表和记日志。
   * collide 是撞车时才有的细节（占着的那件、撞的文件），只写进说明，停摆计数照旧按原因代码算。
   */
  function noteSkip(taskId, reason, collide = null) {
    if (typeof taskId !== 'string' || taskId === '' || reason === '') return;
    const collideTask = String(collide?.taskId ?? '');
    const collidePath = collideTask === '' ? '' : String(collide?.path ?? '');
    const seen = pendingSkips.find((item) => item.taskId === taskId && item.reason === reason);
    if (seen !== undefined) {
      // 同一轮里后来又看清撞的是谁、撞哪个文件：补上，日志和状态表里才写得清。
      if (collideTask !== '' && seen.collideTask === '') {
        seen.collideTask = collideTask;
        seen.collidePath = collidePath;
      }
      return;
    }
    pendingSkips.push({ taskId, reason, collideTask, collidePath });
    // 停摆判定按这轮记下的原因数：同任务同原因这轮只算一次。
    // 点名风交给派满风的件不算：这类有人管，混进去会把停摆讲成「没人能接」。
    // 错开起会话也不算：只是还没到点，不是派不出去，别算进停摆计数。
    if (reason === FENG_PIN_SKIP || reason === START_STAGGER_SKIP) return;
    if (round !== null) {
      round.counts.set(reason, (round.counts.get(reason) ?? 0) + 1);
    }
  }

  /** 名额不够是内存卡的还是名额满：可用内存读出 0 就记内存不够，否则记名额满。 */
  function slotSkipReason() {
    const left = typeof deps.memorySlots === 'function' ? Number(deps.memorySlots()) : NaN;
    return Number.isFinite(left) && left <= 0 ? 'memory_low' : 'slot_full';
  }

  /** 同一件同一个原因这么久只写一行日志：失败连着来时刷屏会把日志和事件循环一起占住。 */
  function logStartFailure(key, text) {
    const at = deps.now();
    for (const [old, time] of startFailLogged) {
      if (at - time >= START_FAIL_LOG_WINDOW_MS) startFailLogged.delete(old);
    }
    if (startFailLogged.has(key)) return;
    startFailLogged.set(key, at);
    deps.log?.(text);
  }

  /**
   * 这件没派成（起不来、预检没过）：记一笔冷却，冷却窗口内不再去领、不再起会话。
   * 连着没派成按 10 秒 → 30 秒 → 60 秒 → 300 秒加长，最多 5 分钟：放回队里的件要是下一拍又被领走、
   * 又失败，状态事件会自己把自己叫起来，200ms 一轮把内存和事件循环一起拖垮。
   * 返回这一回要等多久。
   */
  function noteStartFailure(task, reason, precheck = false) {
    const previous = startCooldowns.get(task.id);
    const count = (previous?.count ?? 0) + 1;
    const wait = START_BACKOFF_MS[Math.min(count - 1, START_BACKOFF_MS.length - 1)];
    startCooldowns.set(task.id, {
      count,
      until: deps.now() + wait,
      version: Number(task.version ?? 0),
      pinned: String(task.pinnedMember ?? ''),
      failures: Array.isArray(task.failures) ? task.failures.length : 0,
      reason,
      precheck,
    });
    logStartFailure(
      `${task.id}|${reason}`,
      `任务中心：${task.id} ${skipReasonText(reason)}（第 ${count} 次，${Math.round(wait / 1000)} 秒后再试）`,
    );
    return wait;
  }

  /**
   * 这件还在冷却里没有：冷却窗口内不派。任务改过就当场解冻——换了版本、点名换了人、主脑把失败清掉了，
   * 都说明有人重新安排过，不该还按上一回的失败干等。预检没过的再预检一次：有人能接了（成员上线、
   * 名额空出来）就照常派，不干等冷却过去。
   */
  function coolingDown(center, task) {
    const entry = startCooldowns.get(task.id);
    if (entry === undefined) return false;
    const failures = Array.isArray(task.failures) ? task.failures.length : 0;
    if (
      Number(task.version ?? 0) > entry.version ||
      String(task.pinnedMember ?? '') !== entry.pinned ||
      failures < entry.failures
    ) {
      startCooldowns.delete(task.id);
      return false;
    }
    if (deps.now() >= entry.until) return false;
    if (entry.precheck === true && typeof center?.card === 'function') {
      const { plan } = pickMember(center.card(task.id), task);
      if (plan !== null) {
        startCooldowns.delete(task.id);
        return false;
      }
    }
    return true;
  }

  /**
   * 这一轮攒的跳过原因入表：同一件同一原因表里只留一行，每轮都刷新时刻和撞车细节（换人占着也跟得上）；
   * 日志同一件同一原因 10 分钟只写一行（写法照 logStartFailure），过了窗口还卡着才再记一行。
   */
  function flushSkips() {
    if (pendingSkips.length === 0) return;
    const at = deps.now();
    for (const [key, time] of skipLoggedAt) {
      if (at - time >= SKIP_LOG_WINDOW_MS) skipLoggedAt.delete(key);
    }
    for (const item of pendingSkips) {
      const key = `${item.taskId}|${item.reason}`;
      const entry = {
        taskId: item.taskId,
        reason: item.reason,
        at,
        ...(item.collideTask === ''
          ? {}
          : { collideTask: item.collideTask, collidePath: item.collidePath }),
      };
      // 状态表照常每轮更新：同一件同一原因只留一行，不堆成一串。
      const old = skipped.findIndex(
        (row) => row.taskId === item.taskId && row.reason === item.reason,
      );
      if (old >= 0) skipped.splice(old, 1);
      skipped.unshift(entry);
      if (skipped.length > SKIP_KEEP) skipped.length = SKIP_KEEP;
      if (item.reason === FENG_PIN_SKIP) {
        // 交给派满风：同一件只记一句，不跟着 10 分钟窗口反复刷日志。
        if (fengPinLogged.has(item.taskId)) continue;
        fengPinLogged.add(item.taskId);
      } else {
        // 挡住的只是这一行日志，表已经照这一轮更新过了。
        if (skipLoggedAt.has(key)) continue;
        skipLoggedAt.set(key, at);
      }
      deps.log?.(
        item.reason === FENG_PIN_SKIP
          ? `任务中心：${item.taskId} 交给派满风`
          : `任务中心：${item.taskId} 没派，${skipReasonText(item.reason)}${clashTextOf(entry)}`,
      );
      // 报给派活状态的那份照旧只有三样：撞车细节派活状态按 skipped() 这张表发，另行记。
      deps.recordSkipped?.({ taskId: item.taskId, reason: item.reason, at });
    }
    pendingSkips = [];
  }

  /**
   * 队列见底：这一轮有空位、却一件也派不出去，按没派的原因汇总后叫醒派活方补卡。
   * 空位数经 deps.queueFreeSlots() 取（接线处用 freeSlotsOf 那套算），文案和派满风的 lowWaterLine 一致；
   * 同一句 10 分钟内只发一次，派出一件或空位数、卡因变了再发。
   */
  function noteQueueLow(current) {
    if (typeof deps.notifyQueueLow !== 'function') return;
    if (current.dispatched > 0) {
      queueLowNotified.text = '';
      queueLowNotified.at = 0;
      return;
    }
    const free = typeof deps.queueFreeSlots === 'function' ? Number(deps.queueFreeSlots()) : 0;
    if (!Number.isFinite(free) || free <= 0) {
      queueLowNotified.text = '';
      queueLowNotified.at = 0;
      return;
    }
    const buckets = { 等前一件: 0, 写范围撞车: 0, 独占件留空: 0, 其他: 0 };
    for (const [reason, count] of current.counts) {
      const r = String(reason);
      if (/依赖|等前一件/u.test(r)) buckets.等前一件 += count;
      else if (r === 'scope_clash' || /写范围|占着/u.test(r)) buckets.写范围撞车 += count;
      else if (/独占/u.test(r)) buckets.独占件留空 += count;
      else buckets.其他 += count;
    }
    const causes =
      Object.entries(buckets)
        .filter(([, n]) => n > 0)
        .map(([k, n]) => `${k} ${n}`)
        .join('、') || '没有排着的活';
    const text = `队列见底：空 ${free} 个位，能派 0 件，卡在：${causes}`;
    const now = deps.now();
    if (queueLowNotified.text === text && now - queueLowNotified.at < QUEUE_LOW_WINDOW_MS) return;
    queueLowNotified.text = text;
    queueLowNotified.at = now;
    deps.notifyQueueLow(text);
  }

  /**
   * 这一轮收尾：按「有没有能派的件、派出几件、跳过原因」更新停摆窗口和停摆状态。
   * 连着三轮有件却 0 派出就停摆，reason 取这几轮跳过原因里最多的那条；派出一件就解除。
   */
  function endRound() {
    if (round === null) return;
    const current = round;
    round = null;
    // 这一拍只是还没到错开起会话的间隔、一件也没起：不算停摆轮、也不报队列见底（到点自己会再跑一拍）。
    if (current.staggered === true && current.dispatched === 0) return;
    noteQueueLow(current);
    if (current.dispatched > 0) {
      // 派出一件就清掉：窗口和停摆都解除。
      stallWindow.length = 0;
      if (stall !== null) {
        stall = null;
        deps.log?.('停摆解除');
      }
      return;
    }
    if (!current.hasWork) {
      // 排队里没有能派的件：不算停摆轮，窗口清掉，等再有件重新数。
      stallWindow.length = 0;
      return;
    }
    stallWindow.push(current);
    if (stallWindow.length > 3) stallWindow.splice(0, stallWindow.length - 3);
    if (stallWindow.length >= 3 && stall === null) {
      const totals = new Map();
      for (const item of stallWindow) {
        for (const [reason, count] of item.counts) {
          totals.set(reason, (totals.get(reason) ?? 0) + count);
        }
      }
      let top = '';
      let topCount = 0;
      for (const [reason, count] of totals) {
        if (count > topCount) {
          top = reason;
          topCount = count;
        }
      }
      // 有件却 0 派出却一条原因都没记（不该发生）就按没成员能接兜底，别留下空原因。
      const base = top === '' ? 'no_member' : top;
      const reason = skipReasonText(base);
      stall = { since: deps.now(), reason };
      deps.log?.('停摆：' + reason);
    }
  }

  /** 失败过、现在谁都接不了的：在任务里记一笔原因，让主脑看得到，不每轮重复记。 */
  function noteNoMember(center, task, excluded) {
    if (task.failures.length === 0 || noMemberNoted.get(task.id) === task.failures.length) return;
    noMemberNoted.set(task.id, task.failures.length);
    center.note(DISPATCHER, {
      taskId: task.id,
      kind: 'no_member',
      text: `没有成员能接：${excluded.join('、') || '能接的'}在这件上失败过，等主助手换人或拆细`,
    });
  }

  /** 预检没过（卡片太长、步骤太多这类）：把原因写进任务里，同一版卡同一句只记一次。 */
  function notePreflight(center, task) {
    const why = String(deps.preflightReason?.(task.id) ?? '');
    const key = `${Number(task.version ?? 0)}|${why}`;
    if (why === '' || preflightNoted.get(task.id) === key) return;
    preflightNoted.set(task.id, key);
    center.note(DISPATCHER, {
      taskId: task.id,
      kind: 'preflight_blocked',
      text: `派不出去：${why}`,
    });
  }

  /** 点名给了名单外的名字、已记过说明且卡片没改过：不再进起会话的候选；版本变了就重新判。 */
  function waitingPinnedMissing(task) {
    return (
      pinnedMissingNoted.has(task.id) &&
      pinnedMissingNoted.get(task.id) === Number(task.version ?? 0)
    );
  }

  function labelOf(memberId) {
    return typeof deps.labelOf === 'function' ? deps.labelOf(memberId) : memberId;
  }

  /** 任务库这会儿忙（别处刚改过这件、写盘没存进）不是真领不到：等半拍再发一次同一件事。 */
  const TRANSIENT_CLAIM_ERROR = /别处刚改过这件|任务没存进任务库/u;
  const CLAIM_ATTEMPTS = 3;
  const CLAIM_RETRY_MS = 400;
  /**
   * 领一件：任务库被别处写了一下就立刻回快照重试，别当成「派不出去」记冷却。
   * 记成派不出去会让这件一直排在队里、界面又看不到是谁领的（回执也是被这一下撞掉的）。
   */
  async function claimWithRetry(center, input) {
    let claimed = center.claim(DISPATCHER, input);
    for (
      let attempt = 1;
      attempt < CLAIM_ATTEMPTS &&
      !claimed.ok &&
      TRANSIENT_CLAIM_ERROR.test(String(claimed.error ?? ''));
      attempt += 1
    ) {
      await new Promise((resolve) => {
        const timer = globalThis.setTimeout(resolve, CLAIM_RETRY_MS * attempt);
        timer.unref?.();
      });
      claimed = center.claim(DISPATCHER, input);
    }
    return claimed;
  }

  async function startOne(center, task) {
    const card = center.card(task.id);
    const heavy = heavyModeOf(task);
    const { plan, excluded } = pickMember(card, task);
    if (plan === null) {
      // 点名的成员选不出来（不在成员表里）和谁都接不了分开记：排查时一眼看出是等人还是没人。
      const pinned = task.pinnedMember ?? '';
      const reason = pinned !== '' && !excluded.includes(pinned) ? 'pinned_missing' : 'no_member';
      if (reason === 'pinned_missing') {
        // 点名给了名单外的名字：不是没人要，是等那个成员自己领。只记一次说明，按件号加版本记住；
        // 往后不再每拍预检、不再冷却重试刷日志，卡片改过（版本变了）再重新判。
        if (pinnedMissingNoted.get(task.id) !== Number(task.version ?? 0)) {
          pinnedMissingNoted.set(task.id, Number(task.version ?? 0));
          center.note(DISPATCHER, {
            taskId: task.id,
            kind: 'pinned_missing',
            text: `点名给了${pinned}，派活名单里没有，等对方自己领`,
          });
        }
        return false;
      }
      noteSkip(task.id, reason);
      noteNoMember(center, task, excluded);
      notePreflight(center, task);
      // 预检没过先冷着：别每一拍都重新预检一遍、也不要 claim 了再放回来刷状态事件。
      noteStartFailure(task, reason, true);
      return false;
    }
    if (plan.mode === 'proposal' && Array.isArray(plan.drafters) && plan.drafters.length >= 2) {
      return startProposal(center, task, card, plan);
    }
    if (freeSlots(plan.memberId) <= 0) {
      noteSkip(task.id, slotSkipReason());
      return false;
    }
    const model = modelFor(task, plan);
    const sessionId = deps.newSessionId(plan.memberId, task.id);
    const claimed = await claimWithRetry(center, {
      memberId: plan.memberId,
      sessionId,
      taskId: task.id,
      model,
    });
    if (!claimed.ok) {
      // 领不到多半是写范围被占：照实记原因，带上占着的那件和撞的文件；其它（手上还有活）不算没派原因。
      if (/占着|写范围/u.test(String(claimed.error ?? ''))) {
        noteSkip(task.id, 'scope_clash', scopeClashOf(center.view(), task));
      }
      return false;
    }
    starting.add(task.id);
    try {
      // 中断后选了接着做：原工作副本接着用，哪怕之前被标过脏也不删。
      if (task.resumeWorkspace === true) dirtyWorktrees.delete(task.id);
      if (dirtyWorktrees.has(task.id)) {
        // 重派（会话没了放回队里、退回重做）：先删掉上一任的工作副本，再建新的。
        const removed = await deps.removeWorktree?.(claimed.task);
        if (removed?.ok !== true) {
          noteStartFailure(task, 'start_failed');
          center.sessionFailed(DISPATCHER, {
            taskId: task.id,
            kind: 'cannot_start',
            message: `重派前没删掉旧工作副本：${removed?.error ?? '删不掉'}`,
          });
          return false;
        }
        dirtyWorktrees.delete(task.id);
      }
      const workspace = await deps.prepareWorkspace(task.id, plan.memberId);
      if (workspace.error) {
        noteStartFailure(task, 'start_failed');
        center.sessionFailed(DISPATCHER, {
          taskId: task.id,
          kind: 'cannot_start',
          message: `工作目录没备好：${workspace.error}`,
        });
        return false;
      }
      if (workspace.worktreePath) {
        if (workspace.baseCommit === '' || workspace.baseCommit == null) {
          // 没记下起点提交不敢开工：收改动算不清哪些是这件改的，
          // 更怕后面并回时把上一任的改动也带进去。
          noteStartFailure(task, 'start_failed');
          center.sessionFailed(DISPATCHER, {
            taskId: task.id,
            kind: 'cannot_start',
            message: '工作副本没记下起点提交，不敢开工',
          });
          return false;
        }
        center.attachWorktree(DISPATCHER, {
          taskId: task.id,
          worktreePath: workspace.worktreePath,
          baseCommit: workspace.baseCommit,
          targetBranch: workspace.targetBranch ?? '',
        });
      }
      sessions.set(sessionId, {
        taskId: task.id,
        heavy,
        memberId: plan.memberId,
        model,
        worktreePath: workspace.worktreePath ?? '',
        targetBranch: workspace.targetBranch ?? '',
        baseline: workspace.baseline ?? null,
        reply: '',
        round: null,
        version: claimed.task.version,
        reviewAt: claimed.task.review?.at ?? 0,
        renewedAt: deps.now(),
        pausedAt: 0,
        waitingAt: 0,
        busy: true,
        seenRunning: false,
        settling: false,
      });
      deps.log?.(`任务中心：${task.id} 派给 ${plan.memberId}${model === '' ? '' : `（${model}）`}`);
      // 起会话可能是异步的：等它落地，出错照下面那套记成起不来，不让名额白占着。
      // 超过 START_TIMEOUT_MS 还没起来就当场记失败放回队里；迟到的结果按领取代际号丢弃。
      const claimEpoch = claimed.task.claimEpoch;
      const startResult = deps.start(
        {
          memberId: plan.memberId,
          sessionId,
          cwd: workspace.cwd,
          model: model === '' ? undefined : model,
          effort: normalizeEffort(plan.effort) || undefined,
          title: task.title,
          mcpRole: 'executor',
          // 目标仓库带给起会话那一层：项目工作台登记过的，卡首按开源 / 私人附规矩（G9）。
          ...repoPathOf(task),
        },
        executorPrompt(card),
      );
      let timeoutHandle = null;
      const timeoutPromise = new Promise((resolve) => {
        const arm = () => resolve('timeout');
        if (typeof deps.setTimeout === 'function')
          timeoutHandle = deps.setTimeout(arm, START_TIMEOUT_MS);
        else timeoutHandle = globalThis.setTimeout(arm, START_TIMEOUT_MS);
      });
      const outcome = await Promise.race([
        Promise.resolve(startResult).then(
          () => 'started',
          (error) => ({ error }),
        ),
        timeoutPromise,
      ]);
      if (outcome === 'timeout') {
        if (sessions.delete(sessionId)) deps.close({ memberId: plan.memberId, sessionId });
        center.sessionFailed(DISPATCHER, {
          taskId: task.id,
          kind: 'cannot_start',
          message: `起会话超时：${task.id} 成员 ${plan.memberId}`,
        });
        noteStartFailure(task, 'start_failed');
        logStartFailure(`${task.id}|起会话超时`, `起会话超时：${task.id} 成员 ${plan.memberId}`);
        // 迟到的起会话结果：只有还领着、代际号和会话都对得上才算数；
        // 超时已经把这件放回队里（claim 清空），所以对不上的一律关掉、不动任务状态。
        void Promise.resolve(startResult).then(
          () => {
            const current = center.view().tasks.find((item) => item.id === task.id);
            if (
              current?.status === 'claimed' &&
              current.claim?.claimEpoch === claimEpoch &&
              current.claim?.sessionId === sessionId
            ) {
              return;
            }
            deps.close({ memberId: plan.memberId, sessionId });
          },
          () => undefined,
        );
        return false;
      }
      if (timeoutHandle !== null && typeof deps.clearTimeout === 'function')
        deps.clearTimeout(timeoutHandle);
      else if (timeoutHandle !== null) globalThis.clearTimeout(timeoutHandle);
      if (typeof outcome === 'object') throw outcome.error;
      return true;
    } catch (error) {
      // 起会话半路出错：放掉会话、记成起不来，这件不再卡在「在做」里占着文件。
      if (sessions.delete(sessionId)) deps.close({ memberId: plan.memberId, sessionId });
      noteStartFailure(task, 'start_failed');
      center.sessionFailed(DISPATCHER, {
        taskId: task.id,
        kind: 'cannot_start',
        message: `起会话出错：${messageOf(error)}`,
      });
      return false;
    } finally {
      starting.delete(task.id);
    }
  }

  /**
   * 方案并行稿开头：几家出稿的都有空位才开（整合的那家等稿齐了才起，到时再占位置）；
   * 这件先记在整合的那家名下，工作目录照常备好，出稿的都在里面只看不改。
   */
  async function startProposal(center, task, card, plan) {
    const drafters = [...new Set(plan.drafters)];
    const integrator =
      typeof plan.integrator === 'string' && plan.integrator !== ''
        ? plan.integrator
        : plan.memberId;
    if (drafters.some((memberId) => freeSlots(memberId) <= 0)) {
      noteSkip(task.id, slotSkipReason());
      return false;
    }
    const sessionId = deps.newSessionId(integrator, task.id);
    const claimed = center.claim(DISPATCHER, {
      memberId: integrator,
      sessionId,
      taskId: task.id,
      model: '',
    });
    if (!claimed.ok) return false;
    starting.add(task.id);
    try {
      // 中断后选了接着做：原工作副本接着用，哪怕之前被标过脏也不删。
      if (task.resumeWorkspace === true) dirtyWorktrees.delete(task.id);
      if (dirtyWorktrees.has(task.id)) {
        // 重派（方案稿散伙、退回重做）：先删掉上一任的工作副本，再建新的。
        const removed = await deps.removeWorktree?.(claimed.task);
        if (removed?.ok !== true) {
          noteStartFailure(task, 'start_failed');
          center.sessionFailed(DISPATCHER, {
            taskId: task.id,
            kind: 'cannot_start',
            message: `重派前没删掉旧工作副本：${removed?.error ?? '删不掉'}`,
          });
          return false;
        }
        dirtyWorktrees.delete(task.id);
      }
      const workspace = await deps.prepareWorkspace(task.id, integrator);
      if (workspace.error) {
        noteStartFailure(task, 'start_failed');
        center.sessionFailed(DISPATCHER, {
          taskId: task.id,
          kind: 'cannot_start',
          message: `工作目录没备好：${workspace.error}`,
        });
        return false;
      }
      if (workspace.worktreePath) {
        if (workspace.baseCommit === '' || workspace.baseCommit == null) {
          noteStartFailure(task, 'start_failed');
          center.sessionFailed(DISPATCHER, {
            taskId: task.id,
            kind: 'cannot_start',
            message: '工作副本没记下起点提交，不敢开工',
          });
          return false;
        }
        center.attachWorktree(DISPATCHER, {
          taskId: task.id,
          worktreePath: workspace.worktreePath,
          baseCommit: workspace.baseCommit,
          targetBranch: workspace.targetBranch ?? '',
        });
      }
      const proposal = {
        taskId: task.id,
        title: task.title,
        integrator,
        sessionId,
        workspace,
        pending: new Set(),
        results: new Map(),
      };
      proposals.set(task.id, proposal);
      deps.log?.(
        `任务中心：${task.id} 先由 ${drafters.join('、')} 各出一份方案，${integrator} 整合`,
      );
      center.note(DISPATCHER, {
        taskId: task.id,
        kind: 'drafting',
        text: `先由 ${drafters.map(labelOf).join('、')} 各出一份方案，稿齐了交给 ${labelOf(integrator)} 整合`,
      });
      for (const memberId of drafters) {
        const draftSessionId = deps.newSessionId(memberId, `${task.id}-draft`);
        drafts.set(draftSessionId, {
          taskId: task.id,
          memberId,
          reply: '',
          round: null,
          renewedAt: deps.now(),
          seenRunning: false,
          paused: false,
        });
        proposal.pending.add(draftSessionId);
      }
      for (const [draftSessionId, entry] of [...drafts].filter(
        ([, item]) => item.taskId === task.id,
      )) {
        try {
          await deps.start(
            {
              memberId: entry.memberId,
              sessionId: draftSessionId,
              cwd: workspace.cwd,
              title: `${task.title}（${labelOf(entry.memberId)}出方案）`,
              mcpRole: 'executor',
              // 目标仓库带给起会话那一层：项目工作台登记过的，卡首按开源 / 私人附规矩（G9）。
              ...repoPathOf(task),
              draft: true,
            },
            draftPrompt(card),
          );
        } catch (error) {
          await finishDraft(center, draftSessionId, {
            ok: false,
            text: `起会话出错：${messageOf(error)}`,
          });
        }
      }
      return true;
    } catch (error) {
      dropProposal(task.id);
      noteStartFailure(task, 'start_failed');
      center.sessionFailed(DISPATCHER, {
        taskId: task.id,
        kind: 'cannot_start',
        message: `起出稿会话出错：${messageOf(error)}`,
      });
      return false;
    } finally {
      starting.delete(task.id);
    }
  }

  /** 方案并行稿不往下走了（作废、换人、改派、出错）：关掉还在出稿的会话，丢掉这件的进度。 */
  function dropProposal(taskId) {
    proposals.delete(taskId);
    for (const [sessionId, entry] of [...drafts]) {
      if (entry.taskId !== taskId) continue;
      drafts.delete(sessionId);
      deps.close({ memberId: entry.memberId, sessionId });
    }
  }

  /**
   * 一家的稿交上来了（或没出成）：记进这件、关掉它的会话；几家都交齐了就起整合会话。
   * 原稿记一笔进事件只写谁交了多少字，全文跟着交付留着，任务详情里并排看。
   */
  async function finishDraft(center, sessionId, result) {
    const entry = drafts.get(sessionId);
    if (entry === undefined) return;
    drafts.delete(sessionId);
    deps.close({ memberId: entry.memberId, sessionId });
    const proposal = proposals.get(entry.taskId);
    if (proposal === undefined) return;
    proposal.pending.delete(sessionId);
    const draftText = String(result.text ?? '')
      .trim()
      .slice(0, DRAFT_LIMIT);
    proposal.results.set(entry.memberId, {
      memberId: entry.memberId,
      ok: result.ok === true && draftText !== '',
      text: draftText === '' ? '没写内容' : draftText,
    });
    center.note(DISPATCHER, {
      taskId: entry.taskId,
      kind: 'draft',
      text:
        result.ok === true && draftText !== ''
          ? `${labelOf(entry.memberId)} 交了方案（${draftText.length} 字）`
          : `${labelOf(entry.memberId)} 没能出方案：${draftText || '没写内容'}`,
    });
    if (proposal.pending.size > 0) return;
    await startIntegration(center, proposal);
  }

  /** 稿齐了：一份都没出成就记失败交回调度；有出成的就起整合会话，往后照普通会话收尾、交付。 */
  async function startIntegration(center, proposal) {
    proposals.delete(proposal.taskId);
    const task = center.view().tasks.find((item) => item.id === proposal.taskId);
    // 等稿的时候这件被作废、换人或改派了：不再整合。
    if (
      task === undefined ||
      task.status !== 'claimed' ||
      task.claim?.sessionId !== proposal.sessionId
    ) {
      return;
    }
    const results = [...proposal.results.values()];
    if (!results.some((item) => item.ok)) {
      center.sessionFailed(DISPATCHER, {
        taskId: proposal.taskId,
        kind: 'crashed',
        message: `几家都没能出方案：${results
          .map((item) => `${labelOf(item.memberId)}：${item.text}`)
          .join('；')}`,
      });
      return;
    }
    const { workspace } = proposal;
    sessions.set(proposal.sessionId, {
      taskId: proposal.taskId,
      memberId: proposal.integrator,
      model: '',
      worktreePath: workspace.worktreePath ?? '',
      targetBranch: workspace.targetBranch ?? '',
      baseline: workspace.baseline ?? null,
      reply: '',
      round: null,
      version: task.version,
      reviewAt: task.review?.at ?? 0,
      renewedAt: deps.now(),
      busy: true,
      seenRunning: false,
      settling: false,
      waitingAt: 0,
      drafts: results,
    });
    try {
      await deps.start(
        {
          memberId: proposal.integrator,
          sessionId: proposal.sessionId,
          cwd: workspace.cwd,
          title: proposal.title,
          mcpRole: 'executor',
          // 目标仓库带给起会话那一层：项目工作台登记过的，卡首按开源 / 私人附规矩（G9）。
          ...repoPathOf(task),
        },
        integratePrompt(
          center.card(proposal.taskId),
          results.map((item) => ({ label: labelOf(item.memberId), ok: item.ok, text: item.text })),
        ),
      );
    } catch (error) {
      if (sessions.delete(proposal.sessionId)) {
        deps.close({ memberId: proposal.integrator, sessionId: proposal.sessionId });
      }
      center.sessionFailed(DISPATCHER, {
        taskId: proposal.taskId,
        kind: 'cannot_start',
        message: `起整合会话出错：${messageOf(error)}`,
      });
    }
  }

  /** 出稿会话的动静：续这件的租、攒这一轮的回复。 */
  function onDraftUpdate(sessionId, entry, payload) {
    entry.paused = false;
    renewDraftIfDue(entry);
    if (payload?.kind !== 'message') return;
    if (typeof payload.round === 'number' && payload.round !== entry.round) {
      entry.round = payload.round;
      entry.reply = '';
    }
    entry.reply += String(payload.text ?? '');
    void sessionId;
  }

  function renewDraftIfDue(entry) {
    const now = deps.now();
    if (now - entry.renewedAt < RENEW_EVERY_MS) return;
    entry.renewedAt = now;
    service()?.renew(DISPATCHER, { taskId: entry.taskId });
  }

  /** 出稿会话说完一轮：报卡住的算没出成；被叫停的停在原地等；别的出错也算没出成。 */
  async function onDraftAttention(center, sessionId, entry, payload) {
    const reason = payload?.reason;
    if (reason === 'waiting_approval' || reason === 'waiting_answer') {
      entry.seenRunning = true;
      renewDraftIfDue(entry);
      return;
    }
    if (reason === 'aborted') {
      const kind = classifyFailure(payload?.title, payload?.body);
      if (kind === 'paused') {
        entry.paused = true;
        return;
      }
      await finishDraft(center, sessionId, {
        ok: false,
        text: [payload?.title, payload?.body].filter(Boolean).join('：') || '会话出错',
      });
      await tick();
      return;
    }
    if (reason !== 'completed') return;
    const stuckReason = stuckReasonOf(entry.reply);
    await finishDraft(
      center,
      sessionId,
      stuckReason === ''
        ? { ok: true, text: entry.reply }
        : { ok: false, text: `卡住：${stuckReason}` },
    );
    await tick();
  }

  /** 在做却没有会话跟着的（应用重启过、会话被关掉），放回队里重派，不算谁失败。 */
  /** 放回真改了状态才让调用方重取视图：返回这一趟有没有动过任务。 */
  function requeueOrphans(center, view) {
    let changed = false;
    for (const task of view.tasks) {
      if (task.status !== 'claimed' || starting.has(task.id) || proposals.has(task.id)) continue;
      // 主会话自己接的没有成员会话，不算孤儿。
      if (
        task.claim?.bySelf === true ||
        sessions.has(task.claim?.sessionId ?? '') ||
        externalSessions.has(task.claim?.sessionId ?? '')
      )
        continue;
      // 会话没了（风或电脑中途关掉、会话被关）：放回队里记成「中断了」，不自动重派，
      // 等用户或主会话选接着做（原工作副本接着用）还是丢掉（按作废件删副本）。副本这里不标脏。
      const reason = '会话不在了（风或电脑中途关掉过、会话被关掉），中断了，等你选接着做还是丢掉';
      center.requeue(DISPATCHER, { taskId: task.id, reason, interrupted: true });
      center.note?.(DISPATCHER, { taskId: task.id, kind: 'requeued_no_session', text: reason });
      deps.log?.(`任务中心：${task.id} ${reason}`);
      changed = true;
    }
    return changed;
  }

  /** 叫停超过 PAUSED_LEASE_MS 的会话不再当它在做：这么久没人接手，当它失联。 */
  function pausedTooLong(entry, now) {
    return entry.pausedAt > 0 && now - entry.pausedAt >= PAUSED_LEASE_MS;
  }

  /** 等批准、等回答超过 WAITING_LIMIT_MS 的会话不再当它在做：这么久没人答，放回队里。 */
  function waitingTooLong(entry, now) {
    return entry.waitingAt > 0 && now - entry.waitingAt >= WAITING_LIMIT_MS;
  }

  /**
   * 被叫停的、在等批准或回答的会话停在原地：替它续租，免得干等着被当成失联、文件被放开给别人改。
   * 叫停超过 PAUSED_LEASE_MS、等超过 WAITING_LIMIT_MS 就不续了，由 reclaimLost 记一笔放回队里。
   */
  function renewPaused(center) {
    const now = deps.now();
    for (const [sessionId, entry] of sessions) {
      if (pausedTooLong(entry, now) || waitingTooLong(entry, now)) continue;
      if (entry.paused || entry.waitingAt > 0 || deps.paused()) renewIfDue(sessionId, entry);
    }
    for (const entry of drafts.values()) {
      if (entry.paused || deps.paused()) renewDraftIfDue(entry);
    }
    void center;
  }

  /**
   * 叫停超期、等批准/回答超 2 小时、租约到期：只报 watchAlert 请上级定夺，
   * 不关会话、不放回队里、不标失败、不把工作副本加进脏表——现场原样保留。
   */
  /** 报了失联预警才算动过：返回这一趟有没有真改状态，供调用方决定是否重取视图。 */
  function reclaimLost(center, view) {
    const now = deps.now();
    let changed = false;
    // 直派会话的续租登记只用来判租约：任务离手、换了会话就清掉，别一直留着。
    for (const [sessionId, entry] of [...externalSessions]) {
      const task = view.tasks.find((item) => item.id === entry.taskId);
      if (
        task === undefined ||
        task.status !== 'claimed' ||
        String(task.claim?.sessionId ?? '') !== sessionId
      ) {
        externalSessions.delete(sessionId);
      }
    }
    for (const [sessionId, entry] of new Map([...sessions, ...externalSessions])) {
      if (starting.has(entry.taskId) || proposals.has(entry.taskId)) continue;
      const task = view.tasks.find((item) => item.id === entry.taskId);
      if (task === undefined || task.status !== 'claimed') continue;
      const waiting = waitingTooLong(entry, now);
      const stopped = pausedTooLong(entry, now);
      const expired =
        stopped ||
        waiting ||
        (task.claim?.sessionId === sessionId && Number(task.leaseLeftMs ?? 1) <= 0);
      if (!expired) continue;
      // 叫法和任务中心看门狗（sweep.mjs）一致：租约到期两边都叫 lease_expired，叫停超期单列 paused_timeout。
      // 两边叫法不一样时，同一件事会被当成两条预警来回覆写写盘，还会把上级刚下的「接着等」冲掉。
      const reason = waiting ? 'waiting_timeout' : stopped ? 'paused_timeout' : 'lease_expired';
      const previous = task.claim?.watchAlert;
      // 同一条预警在静默期里不重报：别的路（任务中心看门狗）先报过、或者上级刚下了「接着等」顺延，
      // 都不覆写——上面把叫法统一成一个，才认得出是同一件事。这一拍没真改状态，调用方不必重取整份视图。
      const reported =
        String(previous?.kind ?? '') === reason &&
        String(previous?.reason ?? '') === reason &&
        Number(previous?.snoozeUntil) > now;
      if (reported) continue;
      // 原文按这一拍真实原因分开写（记进领取记录和任务事件，供后台排查）；给人看的两行话由
      // server/watch-alert-text.mjs 按种类另拼，不把「租约」这类程序用语推给人。
      const detail = waiting
        ? `${WAITING_REASON}，已报上级定夺，会话和工作副本都留着`
        : stopped
          ? '会话叫停超过时限还没恢复，已报上级定夺，会话和工作副本都留着'
          : '成员好一阵没续上在做的这件，已报上级定夺，会话和工作副本都留着';
      if (typeof center.watchAlert === 'function') {
        const result = center.watchAlert(DISPATCHER, {
          taskId: entry.taskId,
          kind: reason,
          reason,
          detail,
          since: now,
        });
        // 只有真报出去才算动过；别的路（任务中心自己的看门狗）先报了也别重复算。
        if (result?.ok === true && Array.isArray(result.events) && result.events.length > 0) {
          changed = true;
        }
      }
      void sessionId;
    }
    return changed;
  }

  /** 有能领的、成员有空位就派；派的过程中状态变了就再来一轮。 */
  /** 离错开间隔到点还差多久：没起过会话、间隔是 0 都返回 0，照常起、不挡。 */
  function staggerLeftMs() {
    const gap = Number(deps.staggerMs);
    const ms = Number.isFinite(gap) && gap >= 0 ? gap : START_STAGGER_MS;
    if (ms <= 0 || lastStartAt === 0) return 0;
    const left = lastStartAt + ms - deps.now();
    return left > 0 ? left : 0;
  }

  /** 错开间隔到点再跑一拍接着起：挂一个单次定时器，不阻塞事件循环；已经有定时器就不再挂。 */
  function armStagger() {
    if (staggerTimer !== null) return;
    const left = staggerLeftMs();
    if (left <= 0) return;
    staggerTimer = globalThis.setTimeout(() => {
      staggerTimer = null;
      void tick();
    }, left);
    staggerTimer.unref?.();
  }

  /** 关停：清掉错开起会话挂的那个定时器，热卸载时不留占用。 */
  function stop() {
    externalSessions.clear();
    if (staggerTimer === null) return;
    globalThis.clearTimeout(staggerTimer);
    staggerTimer = null;
  }

  async function tick() {
    if (ticking) {
      again = true;
      reentries += 1;
      return;
    }
    ticking = true;
    // 上一轮没走到末尾就退出（暂停、中心不在）：攒着的跳过原因不带进这一轮。
    pendingSkips = [];
    // 一拍只整份取一次视图、状态真变了才重取：几千件时反复深拷贝会把事件循环占满，派活管道跟着超时。
    // 暂停时只做不依赖整份表的那几步（失联预警），不深拷贝；冷却表和孤儿放回等恢复后下一拍再做。
    let view = null;
    let viewDirty = true;
    try {
      // 作废件的工作副本删不掉：每一拍再试一次，删掉的出队；删副本不等派活，暂停时也试。
      const retryCenter = service();
      if (retryCenter !== null) await retryCancelledCleanup(retryCenter);
      let rounds = 0;
      do {
        // 上一轮又被重入 tick 叫起来过（暂停、改卡、退回都可能）：整份视图可能已经过期，重跑前先置脏。
        const rerunning = again;
        again = false;
        rounds += 1;
        if (rerunning) viewDirty = true;
        const center = service();
        if (center === null) return;
        if (deps.paused()) {
          // 暂停时不取整份视图：只续租、只按编号/状态报失联预警（会话和现场都留着，只报上级）。
          // 孤儿放回需要带会话信息的完整视图，暂停时不做，恢复后下一拍照常做。
          const lean = typeof center.lightView === 'function' ? center.lightView() : null;
          const scan = lean === null ? center.view() : { tasks: lean };
          renewPaused(center);
          reclaimLost(center, scan);
          return;
        }
        if (view === null || viewDirty) {
          view = center.view();
          viewDirty = false;
        }
        // 冷却表的清理：任务没了（做完、作废、并回）就不必再记着它。编号从这一份视图里取，不另取。
        const liveIds = new Set(view.tasks.map((task) => task.id));
        for (const taskId of [...startCooldowns.keys()]) {
          if (!liveIds.has(taskId)) startCooldowns.delete(taskId);
        }
        for (const taskId of [...fengPinLogged]) {
          if (!liveIds.has(taskId)) fengPinLogged.delete(taskId);
        }
        // 空交回的记号：件没了（通过、作废、并回）或改了版就清掉，改版后重新从第一次算。
        for (const [taskId, seenVersion] of [...emptyReturnRetried]) {
          const live = view.tasks.find((task) => task.id === taskId);
          if (live === undefined || Number(live.version ?? 0) !== seenVersion) {
            emptyReturnRetried.delete(taskId);
          }
        }
        renewPaused(center);
        // 这两步只在真改了状态时重取视图：多数轮次一件都不动，视图跨轮复用。
        if (reclaimLost(center, view)) view = center.view();
        if (deps.paused()) return;
        if (requeueOrphans(center, view)) view = center.view();
        // 这一轮从这开始算：有能派的件（排队里有人点名派过的，不含要拆分的）；全部暂停在前面直接退了，不进窗口。
        round = { hasWork: false, dispatched: 0, counts: new Map(), staggered: false };
        // 点名风交给派满风的件不算「有件却没派出」：这类有人管，不能把它算成停摆原因。
        // 没人点名派的件（等主会话或你派）也不算：任务中心不自动派，它们本来就该停在队里。
        round.hasWork = view.tasks.some(
          (task) =>
            task.status === 'open' &&
            task.dispatchRequested === true &&
            task.needsSplit !== true &&
            pinSkipReason(task) !== FENG_PIN_SKIP &&
            !waitingPinnedMissing(task),
        );
        if (typeof deps.magpieReachable === 'function' && deps.magpieReachable() === false) {
          // Magpie 连不上：这一轮一件也起不了，照实把没派的件和原因记下来。
          for (const task of view.tasks) {
            if (task.status !== 'open' || task.needsSplit === true) continue;
            if (task.dispatchRequested !== true) continue;
            noteSkip(task.id, 'magpie_down');
          }
          flushSkips();
          endRound();
          continue;
        }
        // 重活互斥：在跑的会话里有独占件就谁都别起；轮到独占件等交回、不插队；重活一次一件。
        const runningTasks = [...sessions.values(), ...drafts.values()].map((entry) =>
          view.tasks.find((item) => item.id === entry.taskId),
        );
        const runningModes = runningTasks.map((task) =>
          task === undefined ? null : exclusiveModeOf(task),
        );
        // 防饿死：最早那件「自动派能派」的独占件回到队里超过 30 分钟还没起，就从这一拍起不再派会和它抢的轻活，
        // 等在跑的会和它抢的件交回再起它；只读件、副本件、别的仓库的件照派。依赖没过、写范围被占、
        // 以及上一步跳过的（主脑自领、点名风）都不算在等，别挡别的件。
        const now = deps.now();
        let starving = null;
        let starvingMs = 0;
        for (const task of view.tasks) {
          if (task.status !== 'open' || task.needsSplit === true) continue;
          if (task.dispatchRequested !== true) continue;
          if (task.blocked !== '') continue;
          if (pinSkipReason(task) !== '') continue;
          if (runningModes.includes('独占')) continue;
          if (exclusiveModeOf(task) !== '独占') continue;
          const waited = waitMsSinceQueued(task, now);
          if (waited >= HEAVY_STARVE_MS && (starving === null || waited > starvingMs)) {
            starving = task;
            starvingMs = waited;
          }
        }
        // 停派也有上限：为同一件连着停满 15 分钟就歇 30 分钟照常派，歇完再停；换一件从头算（见 drainDecision）。
        // 端到端件在跑时独占件本来起不来，这一轮不算在等，停派进度也清掉。
        const e2eBusy = runningModes.some((mode) => mode !== null && mode !== undefined);
        const drainNow = drainDecision(
          exclDrain,
          starving?.id ?? null,
          starving !== null && !e2eBusy,
          now,
        );
        const draining = starving !== null && drainNow.due;
        // 在跑的件里没有会抢的就起独占件；查不到任务的按会抢算。
        const blockingRunning = runningTasks.filter(
          (task) => task === undefined || !isSafeTask(task),
        );
        for (const task of view.tasks) {
          if (task.status !== 'open') continue;
          if (task.needsSplit === true) continue;
          // 任务中心不自动派：只挑有人点名派过的（主会话 dispatch_task / task_reassign / 发布时 dispatchNow，
          // 或用户点「派出」）。没派过的停在队里等主会话或用户，不记跳过原因、不算停摆。
          if (task.dispatchRequested !== true) continue;
          // 点名给了名单外的名字，已记过说明、没改过卡：不再进候选，不每拍预检、不刷日志。
          if (waitingPinnedMissing(task)) continue;
          // 冷却窗口内不碰：不领、不起会话，只把原因记一笔（同一件同一原因 10 分钟才写一行日志）。
          if (coolingDown(center, task)) {
            noteSkip(task.id, startCooldowns.get(task.id)?.reason ?? 'start_failed');
            continue;
          }
          if (task.blocked !== '') {
            // 写范围被别的件占着：中心不让领，记下来，别人问「这件怎么没动」有据可查；
            // 跳过原因带上占着的那件和撞的文件，不用再翻任务中心。
            if (/文件被|写范围/u.test(String(task.blocked))) {
              noteSkip(task.id, 'scope_clash', scopeClashOf(view, task));
            }
            continue;
          }
          // 点名主脑自领的件、开关关着时点名风的件：自动派不替它们认领、不起会话，写明原因后看下一件。
          // 开关关着时点名风的件只记一句「交给派满风」：不进停摆判定，日志也不反复刷（见 FENG_PIN_SKIP）；
          // 开关开着时这里不跳过，往下照普通件算名额、写范围和重活。
          const pinnedReason = pinSkipReason(task);
          if (pinnedReason !== '') {
            noteSkip(task.id, pinnedReason);
            continue;
          }
          // 防饿死：独占件等满 30 分钟，这一轮只挡会和它抢的件（在 Feng 里改源码的轻活），
          // 以及会占住端到端锁的副本/副本写件；只读件、别的仓库的件照派。原因写明在等谁、等了多久。
          if (draining && task.id !== starving.id) {
            if (exclusiveModeOf(task) !== null || !isSafeTask(task)) {
              const minutes = Math.floor(starvingMs / 60_000);
              noteSkip(task.id, `等独占件：${starving.id} 已等 ${minutes} 分钟`);
              continue;
            }
          }
          // 等满 30 分钟的独占件自己不截断整轮：在跑的没有会抢的就起它（在跑的只读件、副本件不挡），
          // 否则记一笔跳过、继续扫后面的只读件和别的仓库的件；歇着的时候照这个规矩等。
          let decision = pick(task, runningModes);
          if (starving !== null && task.id === starving.id) {
            const mayStart =
              blockingRunning.length === 0 && (draining || runningTasks.length === 0);
            decision = mayStart
              ? { reason: '', stop: false }
              : { reason: '独占件排最后：等在跑的交回再起', stop: false };
          }
          if (decision.reason !== '') {
            noteSkip(task.id, decision.reason);
            if (decision.stop) break;
            continue;
          }
          // 错开起会话：刚起过一件、还没到错开间隔，这一拍后面的件先不起，记一句跳过原因就停住，
          // 到点由 armStagger 挂的那个定时器再跑一拍接着起（跳过原因不算停摆）。
          const left = staggerLeftMs();
          if (left > 0) {
            noteSkip(task.id, START_STAGGER_SKIP);
            round.staggered = true;
            armStagger();
            break;
          }
          // 起会话跨了异步等待（最长 START_TIMEOUT_MS）：这期间外部可能暂停、改卡、退回，
          // 成败都置脏，本轮后面和下一轮都不再拿 await 前的旧快照接着派。
          const reentriesBefore = reentries;
          const started = await startOne(center, task);
          viewDirty = true;
          if (started) {
            // 起会话确实成功了：先记这次的账，再判重入/暂停/错开要不要收住这一轮。
            // 重入只说明 await 前的视图旧了，不说明这次没派出去；记账漏掉会让错开间隔失效、
            // 下一件 0 毫秒紧跟着冷启动，还把派了活的一轮记成 0 派出攒出误报停摆。
            // 记下这次起会话的时刻：这一拍后面还能不能起，按它算。
            lastStartAt = deps.now();
            // 真起来了：这件上一回的失败不再算，往后再失败从头退避。
            startCooldowns.delete(task.id);
            again = true;
            round.dispatched += 1;
            // 刚起的这件也算在跑：后面还有重活就不再起，两件重活不会在同一轮一起上。
            runningModes.push(exclusiveModeOf(task));
            // 独占件起来了：防饿死窗口结束，后面的件照正常互斥判。
            if (starving !== null && task.id === starving.id) starving = null;
          }
          // 等待期间外部叫过 tick（暂停、改卡、退回）：旧快照已经不新鲜，起没起来都收住这一轮，
          // 交给 do…while 下一轮（viewDirty 已置脏）先查暂停、再用新取的那份视图重扫。
          if (reentries !== reentriesBefore) break;
          if (started) {
            // 起会话期间总开关可能已经暂停，刚起过一件后错开间隔也多半没到：同样收住这一轮。
            if (deps.paused()) break;
            if (staggerLeftMs() > 0) {
              round.staggered = true;
              armStagger();
              break;
            }
          }
          // 没有重入、起不来的（没空位、预检没过）是常态：只置脏交给下一轮/跟退回前那次重取，
          // 不能每失败一件就整份拷贝一次，把 1354c9f 省下的那点开销又赔进去。
        }
        flushSkips();
        endRound();
        // 退回、改版可能发生在 await 期间：跟退回前先拿最新视图，别把旧快照当现状。
        if (viewDirty) {
          view = center.view();
          viewDirty = false;
        }
        // 这一轮起会话期间外部暂停了：不叫醒会话接着做，收住这一拍，恢复后再来。
        if (deps.paused()) return;
        followReturns(center, view);
      } while (again && rounds < MAX_TICK_ROUNDS);
    } finally {
      ticking = false;
    }
  }

  /** 退回原人原会话：需求改了或验收没过，就在同一个会话里接着说，连任务卡再给一遍。 */
  function followReturns(center, view) {
    for (const [sessionId, entry] of sessions) {
      const task = view.tasks.find((item) => item.id === entry.taskId);
      if (task === undefined || task.status !== 'claimed' || task.claim?.sessionId !== sessionId) {
        continue;
      }
      // 被叫停的不催：改了需求也等它接着做时再说，不替人把停下的会话叫起来。
      if (entry.busy || entry.paused) continue;
      let reason = '';
      if (task.version > entry.version) {
        reason = `需求改了（第 ${task.version} 版）：${task.versionNote}`;
      } else if (task.review?.verdict === 'rejected' && task.review.at > entry.reviewAt) {
        reason =
          task.review.output === ''
            ? task.review.note
            : `${task.review.note}\n${task.review.output}`;
      }
      if (reason === '') continue;
      entry.version = task.version;
      entry.reviewAt = task.review?.at ?? entry.reviewAt;
      entry.busy = true;
      entry.reply = '';
      deps.prompt({
        memberId: entry.memberId,
        sessionId,
        taskId: entry.taskId,
        worktreePath: entry.worktreePath,
        text: returnPrompt(reason, center.card(task.id)),
      });
      center.renew(DISPATCHER, { taskId: task.id });
    }
  }

  /** 这件活离手了（过了、作废、卡住、失败）：不再跟这个会话，关掉它把成员的位置让出来。 */
  function release(sessionId, entry) {
    mergeConflictReturns.delete(entry.taskId);
    sessions.delete(sessionId);
    deps.close({ memberId: entry.memberId, sessionId });
  }

  /**
   * 续租：直派会话（m9-<任务号>）用心跳续，只推租约、刷真动静，不清掉刚报的预警；
   * 别的会话照旧用 renew（真进展清预警）。tracked 表示这一帧是说话、调工具、想事情。
   */
  function renewEntry(sessionId, entry, tracked) {
    const now = deps.now();
    if (now - entry.renewedAt < RENEW_EVERY_MS) return;
    entry.renewedAt = now;
    const center = service();
    if (center === null) return;
    if (String(sessionId).startsWith('m9-')) {
      center.heartbeat(DISPATCHER, {
        taskId: entry.taskId,
        sessionId,
        ...(tracked === true ? { sessionTracked: true } : {}),
      });
      return;
    }
    center.renew(DISPATCHER, { taskId: entry.taskId });
  }

  function renewIfDue(sessionId, entry) {
    renewEntry(sessionId, entry, false);
  }

  /**
   * 直派会话不一定在 sessions 里（dispatch_task 走 publish/startBySelf 时没登记）：
   * 按会话号反推任务号，从轻量视图确认这件确实被这条会话领着，才建一条只用来续租的登记。
   * 找不到、不在做、或领它的不是这条会话都回 undefined——会话真没了就照原样报。
   */
  function externalEntryOf(sessionId) {
    const existing = externalSessions.get(sessionId);
    if (existing !== undefined) return existing;
    const taskId = taskIdOfSession(sessionId);
    if (taskId === '') return undefined;
    const center = service();
    if (center === null) return undefined;
    const tasks = typeof center.lightView === 'function' ? center.lightView() : null;
    const task = Array.isArray(tasks) ? tasks.find((item) => item?.id === taskId) : undefined;
    if (task === undefined || task.status !== 'claimed' || task.claim == null) return undefined;
    if (String(task.claim.sessionId ?? '') !== sessionId) return undefined;
    const entry = {
      taskId,
      memberId: String(task.claim.memberId ?? ''),
      sessionId,
      renewedAt: 0,
      pausedAt: 0,
      waitingAt: 0,
      busy: true,
      seenRunning: false,
      settling: false,
      external: true,
    };
    externalSessions.set(sessionId, entry);
    return entry;
  }

  /**
   * 成员有动静（说话、调工具、想事情）就续租，免得埋头干活被当成失联；
   * 说的话攒起来，交的时候当做了什么。新一轮开始时重新攒。
   */
  function onUpdate(payload) {
    const draft = drafts.get(payload?.sessionId);
    if (draft !== undefined) {
      onDraftUpdate(payload.sessionId, draft, payload);
      return;
    }
    const entry = sessions.get(payload?.sessionId);
    if (entry === undefined) {
      // 直派会话的动静照样续租：对不上 sessions 登记时按 m9-<任务号> 反推。
      const external = externalEntryOf(payload?.sessionId);
      if (external === undefined) return;
      renewEntry(payload.sessionId, external, true);
      return;
    }
    entry.paused = false;
    entry.pausedAt = 0;
    // 有动静了（说话、调工具、想事情）：不再是干等着，等待计时清零。
    entry.waitingAt = 0;
    renewEntry(payload.sessionId, entry, true);
    if (payload?.kind !== 'message') return;
    if (typeof payload.round === 'number' && payload.round !== entry.round) {
      entry.round = payload.round;
      entry.reply = '';
    }
    entry.reply += String(payload.text ?? '');
  }

  /** 会话还在跑（含等用户批准、等回答）就续租；第一次报上来时它才算进运行计数。 */
  function onAlive(sessionId) {
    const draft = drafts.get(sessionId);
    if (draft !== undefined) {
      draft.seenRunning = true;
      renewDraftIfDue(draft);
      return;
    }
    const entry = sessions.get(sessionId);
    if (entry === undefined) {
      // 直派会话还活着（acp/state running）也照样续租。
      const external = externalEntryOf(sessionId);
      if (external === undefined) return;
      renewEntry(sessionId, external, false);
      return;
    }
    entry.seenRunning = true;
    renewEntry(sessionId, entry, false);
  }

  async function onAttention(payload) {
    const sessionId = payload?.sessionId;
    const draft = drafts.get(sessionId);
    if (draft !== undefined) {
      const center = service();
      if (center !== null) await onDraftAttention(center, sessionId, draft, payload);
      return;
    }
    const entry = sessions.get(sessionId);
    if (entry === undefined) {
      // 直派会话交回或叫停：这条续租登记用完就收，别留着给下一轮。
      if (
        externalSessions.has(sessionId) &&
        (payload?.reason === 'completed' || payload?.reason === 'aborted')
      ) {
        externalSessions.delete(sessionId);
      }
      return;
    }
    const center = service();
    if (center === null) return;
    const reason = payload?.reason;
    if (reason === 'waiting_approval' || reason === 'waiting_answer') {
      // 等批准、等回答：记下什么时候开始等；超过 WAITING_LIMIT_MS 还没动静，由 reclaimLost 放回队里。
      if (entry.waitingAt === 0) entry.waitingAt = deps.now();
      onAlive(sessionId);
      return;
    }
    if (reason === 'aborted') {
      // 派活照中心里已有的编号领下来的会话：失败已经由派活那一侧写回中心（作废带原因），这里不重复记。
      if (entry.external === true) {
        sessions.delete(sessionId);
        return;
      }
      const kind = classifyFailure(payload?.title, payload?.body);
      entry.busy = false;
      if (kind === 'paused') {
        // 被人叫停：停在原地等接着做，派活替它续着租，不算失联；有了动静就当接着做了。
        // 叫停超过 PAUSED_LEASE_MS 就不再续租，记一笔失联把任务放回队里，别让它永远显示在做。
        entry.paused = true;
        entry.pausedAt = deps.now();
        center.note(DISPATCHER, {
          taskId: entry.taskId,
          kind: 'paused',
          text: '会话被叫停，停在原地等接着做',
        });
        return;
      }
      center.sessionFailed(DISPATCHER, {
        taskId: entry.taskId,
        kind,
        message: [payload?.title, payload?.body].filter(Boolean).join('：'),
      });
      release(sessionId, entry);
      await tick();
      return;
    }
    if (reason !== 'completed') return;
    entry.busy = false;
    entry.paused = false;
    try {
      await settleTurn(center, sessionId, entry);
    } catch (error) {
      // 收尾这一段出错（存档写不进、git 卡住）：记成崩了、放掉会话，不让这件挂在「在做」里。
      try {
        center.sessionFailed(DISPATCHER, {
          taskId: entry.taskId,
          kind: 'crashed',
          message: `交的时候出错：${messageOf(error)}`,
        });
      } finally {
        release(sessionId, entry);
      }
    }
    await tick();
  }

  /** 成员说完一轮：报了卡住就交回调度；否则收改动交上去，退回的在原会话接着说。 */
  async function settleTurn(center, sessionId, entry) {
    const task = center.view().tasks.find((item) => item.id === entry.taskId);
    // 并回撞冲突退回后这一轮：成员已在副本里解完冲突、按卡重跑验收，件还是「已完成」，
    // 不重新交回验收，直接再并一次；再撞冲突由 mergeTask 决定接着退还是转主会话。
    if (task !== undefined && task.status === 'accepted' && entry.mergeConflict === true) {
      entry.mergeConflict = false;
      // 成员这一轮已经说完（onAttention 把 busy 放开了）：这里别再占上 busy，
      // 不然 mergeTask 里判断「有没有会话可退」会误以为原人还在忙、当场转主会话。
      entry.busy = false;
      await mergeTask(center, task);
      return;
    }
    if (task === undefined || task.status !== 'claimed') {
      // 这件已经不在做：派活照中心里已有的编号领下来的会话，交回由派活那一侧写回中心，
      // 这里只放掉会话登记，不再替它收改动；会话本身归派活管，不关它。
      sessions.delete(sessionId);
      return;
    }
    const stuckReason = stuckReasonOf(entry.reply);
    if (stuckReason !== '') {
      center.stuck(DISPATCHER, { taskId: entry.taskId, reason: stuckReason });
      release(sessionId, entry);
      return;
    }
    const changes = await deps.collectChanges(task, entry.baseline, entry.reply);
    if (changes.error) {
      // 只读的活往仓库里提交了：重派也回退不了，交回调度让人处理。
      if (changes.stuck === true) {
        center.stuck(DISPATCHER, { taskId: entry.taskId, reason: changes.error });
      } else {
        center.sessionFailed(DISPATCHER, {
          taskId: entry.taskId,
          kind: 'crashed',
          message: `收改动没成：${changes.error}`,
        });
      }
      release(sessionId, entry);
      return;
    }
    // 空交回：成员说了一轮，回复去掉空白是空的、也没改动文件——同一版本第一次放回重派、
    // 第二次记卡住（和派满风 emptyReturnPlan 一个规矩）。只读件没改动是常态，按回复空不空判；
    // 回复不空、只缺「状态：」行的不算空交回，照旧交。放回和记卡住都放掉会话。
    const decision = emptyReturnDecision(
      entry.reply,
      changes.changedFiles,
      emptyReturnRetried.get(entry.taskId),
      task.version,
    );
    if (decision.action !== '交回') {
      if (decision.action === '卡住') {
        center.stuck(DISPATCHER, { taskId: entry.taskId, reason: decision.reason });
      } else {
        center.requeue(DISPATCHER, { taskId: entry.taskId, reason: decision.reason });
        emptyReturnRetried.set(entry.taskId, decision.version);
      }
      release(sessionId, entry);
      return;
    }
    // 方案并行稿：整合出的方案就是交付，放得长些；几家的原稿跟着交上去，任务详情里并排看。
    const proposal = Array.isArray(entry.drafts);
    const summary =
      typeof changes.summary === 'string'
        ? changes.summary
        : entry.reply.trim().slice(0, proposal ? PROPOSAL_SUMMARY_LIMIT : SUMMARY_LIMIT);
    const result = center.submit(DISPATCHER, {
      taskId: entry.taskId,
      summary,
      changedFiles: changes.changedFiles,
      artifacts: changes.artifacts,
      diffs: changes.diffs,
      ...(proposal ? { drafts: entry.drafts } : {}),
    });
    // 这轮照常交上去了：之前的「这版放回过」记号作废，下一轮要是真空交回从头算。
    emptyReturnRetried.delete(entry.taskId);
    if (result.returned) {
      entry.version = result.task?.version ?? entry.version;
      entry.busy = true;
      entry.reply = '';
      deps.prompt({
        memberId: entry.memberId,
        sessionId,
        taskId: entry.taskId,
        worktreePath: entry.worktreePath,
        text: returnPrompt(result.error, center.card(entry.taskId)),
      });
    }
  }

  /**
   * 通过了的会话接着做排在后面的那件：哪件接、接不接由任务中心按调度定的会话策略判（followUp）。
   * 接着做的用同一份工作目录：工作副本从现在的提交算改动，在仓库里只读的重新记一份起点。接不上返回 false，由调用方关会话。
   */
  async function continueWith(center, finished, sessionId, entry) {
    if (deps.paused()) return false;
    // 交回后静置太久（等验收隔了几个小时）模型那边的缓存已经过期，续用只是背着更长的上下文，不如开新会话。
    if (cacheExpired(entry.memberId, finished.submission?.at, deps.now())) {
      deps.log?.(`任务中心：${entry.memberId} 的会话交回后静置超过缓存时长，后面那件开新会话做`);
      return false;
    }
    const nextId = center.followUp(finished.id, entry.memberId);
    const next = center.view().tasks.find((item) => item.id === nextId);
    if (next === undefined || (!next.readOnly && entry.worktreePath === '')) return false;
    // 领和前面的判断之间不让出执行权：后面那件这一刻刚变成能领，不能被新会话抢走。
    const claimed = center.claim(DISPATCHER, {
      memberId: entry.memberId,
      sessionId,
      taskId: next.id,
      model: entry.model,
    });
    if (!claimed.ok) return false;
    const previousTaskId = entry.taskId;
    try {
      entry.taskId = next.id;
      if (entry.worktreePath !== '') {
        // 读不到现在的提交就不接：从副本建时算会把上一件的改动也算进这一件。
        const baseCommit = await deps.headOf(entry.worktreePath);
        if (baseCommit === '') throw new Error('读不到工作副本现在的提交');
        center.attachWorktree(DISPATCHER, {
          taskId: next.id,
          worktreePath: entry.worktreePath,
          baseCommit,
          targetBranch: entry.targetBranch ?? '',
        });
      } else {
        entry.baseline = next.repoPath === '' ? null : await deps.snapshot(next.repoPath);
      }
      Object.assign(entry, {
        reply: '',
        round: null,
        version: claimed.task.version,
        reviewAt: claimed.task.review?.at ?? 0,
        renewedAt: deps.now(),
        paused: false,
        pausedAt: 0,
        waitingAt: 0,
        busy: true,
      });
      deps.log?.(`任务中心：${next.id} 接着在 ${entry.memberId} 的会话里做`);
      deps.prompt({
        memberId: entry.memberId,
        sessionId,
        taskId: entry.taskId,
        worktreePath: entry.worktreePath,
        text: executorPrompt(center.card(next.id), true),
      });
      return true;
    } catch (error) {
      entry.taskId = previousTaskId;
      center.requeue(DISPATCHER, { taskId: next.id, reason: `接着做没接上：${messageOf(error)}` });
      return false;
    }
  }

  /** 通过了、并完了（或不用并）的会话：接着做后面那件，接不上就关掉。并没成的也关掉。 */
  async function settleSession(center, task, sessionId, entry) {
    if (entry.settling) return;
    entry.settling = true;
    try {
      // 正退回原人在副本里对齐冲突：留着这个会话等它这一轮的回复，别当成没并成就关掉。
      const continued =
        entry.mergeConflict === true ||
        (task.merge?.status !== 'blocked' && (await continueWith(center, task, sessionId, entry)));
      if (!continued) release(sessionId, entry);
    } catch {
      release(sessionId, entry);
    } finally {
      entry.settling = false;
    }
  }

  /** 这件是不是正退回原人在副本里对齐冲突——是就别再并了，等它改完这一轮再并。 */
  function awaitingMergeConflict(taskId) {
    for (const [, entry] of sessions) {
      if (entry.taskId === taskId && entry.mergeConflict === true) return true;
    }
    return false;
  }

  /**
   * 并回撞冲突：退回原成员原会话，在副本里合进目标分支最新提交、解冲突、重跑验收。
   * 同一件退满两次就照旧转主会话——记成没并回、停在已完成等人工出口（和原来一样）。
   */
  async function returnOnMergeConflict(center, task, result) {
    const files = Array.isArray(result.conflictFiles)
      ? result.conflictFiles.filter((item) => typeof item === 'string')
      : [];
    const reason = mergeConflictReturnReason(files);
    const count = mergeConflictReturns.get(task.id) ?? 0;
    let sessionId = '';
    let entry = null;
    for (const [sid, item] of sessions) {
      if (item.taskId === task.id) {
        sessionId = sid;
        entry = item;
        break;
      }
    }
    if (count >= MAX_MERGE_CONFLICT_RETURNS || entry === null || entry.busy) {
      // 没人可退（会话没了/退满了）：照旧记没并回，让件停在主会话等人工出口。
      mergeConflictReturns.delete(task.id);
      const recorded = center.mergeDone(DISPATCHER, {
        taskId: task.id,
        ok: false,
        error: reason,
      });
      const settled = recorded?.task ?? task;
      for (const [sid, item] of sessions) {
        if (item.taskId === task.id) await settleSession(center, settled, sid, item);
      }
      return;
    }
    mergeConflictReturns.set(task.id, count + 1);
    center.note(DISPATCHER, {
      taskId: task.id,
      kind: 'merge_conflict_return',
      text: `第 ${count + 1}/${MAX_MERGE_CONFLICT_RETURNS} 次退回原人对齐并回冲突：${reason}`,
    });
    entry.busy = true;
    entry.reply = '';
    entry.mergeConflict = true;
    deps.prompt({
      memberId: entry.memberId,
      sessionId,
      taskId: task.id,
      worktreePath: entry.worktreePath,
      text: returnPrompt(reason, center.card(task.id)),
    });
    center.renew(DISPATCHER, { taskId: task.id });
  }

  /** 并回去，记下结果；并完当场看原会话接不接后面那件，免得后面那件被新会话抢走。 */
  async function mergeTask(center, task) {
    // 正退回原人在副本里对齐：不改状态、不再并，等它改完这一轮由 settleTurn 再叫一次。
    if (awaitingMergeConflict(task.id)) return;
    merging.add(task.id);
    try {
      // 瞬时错（仓库锁、文件被占用）还没到重试点：保持「待并回」，下一拍再试。
      const attempt = mergeAttempts.get(task.id) ?? { count: 0, nextRetryAt: 0 };
      if (attempt.nextRetryAt > deps.now()) return;
      let result;
      try {
        result = await deps.merge(task);
      } catch (error) {
        result = { ok: false, error: messageOf(error), retryable: true };
      }
      // 撞冲突：退回原人原会话在副本里对齐，不走记没并回那一路。
      if (result?.conflict === true) {
        await returnOnMergeConflict(center, task, result);
        return;
      }
      if (result.ok !== true && result.retryable === true && attempt.count < MERGE_RETRY_LIMIT) {
        // 瞬时错：退避重试，不记成没并回（保持待并回，重试成功后下游才放行）。
        const count = attempt.count + 1;
        const backoff =
          MERGE_RETRY_BACKOFF_MS[count - 1] ??
          MERGE_RETRY_BACKOFF_MS[MERGE_RETRY_BACKOFF_MS.length - 1];
        mergeAttempts.set(task.id, { count, nextRetryAt: deps.now() + backoff });
        center.note(DISPATCHER, {
          taskId: task.id,
          kind: 'merge_retry',
          text: `并回撞上瞬时错（${result.error}），${Math.ceil(backoff / 1000)} 秒后再试（第 ${count}/${MERGE_RETRY_LIMIT} 次）`,
        });
        return;
      }
      mergeAttempts.delete(task.id);
      mergeConflictReturns.delete(task.id);
      // 并回由工作副本插件干：成了的那边把登记标成 merged（带 mergedAt），撤销期一过由它自动删掉副本；
      // 这里只记结果，不自己删目录；没并成、被挡的那边不动，副本原样留着等人定。
      const recorded = center.mergeDone(DISPATCHER, {
        taskId: task.id,
        ok: result.ok === true,
        error: result.error ?? '',
      });
      const settledTask = recorded.task ?? task;
      for (const [sessionId, entry] of sessions) {
        if (entry.taskId === task.id) await settleSession(center, settledTask, sessionId, entry);
      }
    } finally {
      merging.delete(task.id);
    }
  }

  /**
   * 作废件的工作副本删掉（Z9）：删不掉就进重试队列，派活每一拍再试一次；同一件连续失败
   * CLEANUP_RETRY_LIMIT 次就停试，在派活状态里报一句原因，等人到数据目录里手动清。
   */
  async function cleanupCancelledWorktree(center, task) {
    if (typeof deps.removeWorktree !== 'function') return;
    // 停过试的不再碰：原因已经报出去了，别每一拍再空转一遍。
    if (cleanupGaveUp.has(task.id)) return;
    const removed = await deps.removeWorktree(task);
    if (removed?.ok === true) {
      // 删掉了：出队，不再试。
      cleanupRetries.delete(task.id);
      return;
    }
    const error = removed?.error ?? '删不掉';
    const count = (cleanupRetries.get(task.id)?.count ?? 0) + 1;
    if (count < CLEANUP_RETRY_LIMIT) {
      cleanupRetries.set(task.id, { count });
      deps.log?.(
        '任务中心：' +
          task.id +
          ' 的工作副本没删掉（' +
          error +
          '），下一拍再试（第 ' +
          count +
          '/' +
          CLEANUP_RETRY_LIMIT +
          ' 次）',
      );
      return;
    }
    cleanupRetries.delete(task.id);
    const reason =
      '工作副本连续 ' + CLEANUP_RETRY_LIMIT + ' 次没删掉：' + error + '，到数据目录里手动清';
    cleanupGaveUp.set(task.id, reason);
    center.note(DISPATCHER, { taskId: task.id, kind: 'cleanup', text: reason });
    // 派活状态里也报一句：排查这件为什么还占着盘，不用翻日志。
    const entry = { taskId: task.id, reason, at: deps.now() };
    skipped.unshift(entry);
    if (skipped.length > SKIP_KEEP) skipped.length = SKIP_KEEP;
    deps.recordSkipped?.(entry);
    deps.log?.('任务中心：' + task.id + ' 停试删工作副本，' + reason);
  }

  /** 每一拍把重试队列里的作废件副本再删一次：删掉的出队，停试的不碰，已经不是作废件的也出队。 */
  async function retryCancelledCleanup(center) {
    if (cleanupRetries.size === 0) return;
    const tasks = new Map(center.view().tasks.map((task) => [task.id, task]));
    for (const taskId of [...cleanupRetries.keys()]) {
      const task = tasks.get(taskId);
      if (task === undefined || task.status !== 'cancelled') {
        cleanupRetries.delete(taskId);
        continue;
      }
      await cleanupCancelledWorktree(center, task);
    }
  }

  /** 任务中心一变：通过了还没并回去的并掉（重启后也接着并）；离手的放掉会话；再看看有没有能派的。 */
  async function onCenterChanged() {
    const center = service();
    if (center === null) return;
    for (const task of center.view().tasks) {
      if (task.status === 'accepted' && task.merge?.status === 'pending' && !merging.has(task.id)) {
        await mergeTask(center, task);
      }
    }
    const view = center.view();
    // 离了手还带着工作副本的：作废是终态、当场清掉副本（Z9）；别的（放回队里、卡住、退回、失联）
    // 等再派时换新的，不让下一任继承上一任的半成品（M12）。接着同一会话做的不经过这里，副本照留。
    for (const task of view.tasks) {
      const path = task.workspace?.path ?? '';
      if (path === '' || !RELEASED.has(task.status)) continue;
      // 中断了等人选、或选了接着做的：副本留着接着用，不标脏。
      if (task.interrupted != null || task.resumeWorkspace === true) continue;
      if (task.status === 'cancelled') {
        // 删不掉就进重试队列，由派活每一拍再试（次数和停试由 cleanupCancelledWorktree 管）。
        if (!cleanupRetries.has(task.id)) await cleanupCancelledWorktree(center, task);
      } else {
        dirtyWorktrees.add(task.id);
      }
    }
    // 出稿中的那几件：作废了、卡住了、被改派给别的会话了，就关掉出稿会话不再整合。
    for (const [taskId, proposal] of [...proposals]) {
      const task = view.tasks.find((item) => item.id === taskId);
      if (
        task === undefined ||
        task.status !== 'claimed' ||
        task.claim?.sessionId !== proposal.sessionId
      ) {
        dropProposal(taskId);
      }
    }
    for (const [sessionId, entry] of sessions) {
      const task = view.tasks.find((item) => item.id === entry.taskId);
      if (task === undefined || entry.settling) continue;
      if (task.status === 'accepted') {
        if (task.merge?.status === 'pending') continue;
        await settleSession(center, task, sessionId, entry);
      } else if (
        RELEASED.has(task.status) ||
        (task.status === 'claimed' && task.claim?.sessionId !== sessionId)
      ) {
        release(sessionId, entry);
      }
    }
    await tick();
  }

  return {
    tick,
    onUpdate,
    onAlive,
    onAttention,
    onCenterChanged,
    /** 关停：清掉错开起会话挂的定时器，不留占用。 */
    stop,
    sessions,
    drafts,
    /** 上级明确下令 discardWorktree 时才把工作副本标脏：默认保留现场。 */
    markDirty: (taskId) => {
      if (typeof taskId === 'string' && taskId !== '') dirtyWorktrees.add(taskId);
    },
    /** 没派成的件和原因（新的在前，最多 50 条）：界面排查「为什么没派」时看这张表。 */
    skipped: () => skipped.map((item) => ({ ...item })),
    /** 停摆：连着三轮有件却 0 派出；派出一件就清掉。 */
    stall: () => (stall === null ? null : { ...stall }),
  };
}
