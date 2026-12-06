/** 交回和机器校验：核交回里写的提交号、收交付产物和差异、判能不能机器自动通过、转待验收。 */

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

import { diffText, safeRelativePath } from '@feng/contracts';

import { STATUS, LEASE_MS } from './constants.mjs';
import { normalizeScopePath, outOfScope, within } from './scope.mjs';
import { isRecord, str, strings } from './core.mjs';
import {
  checkRole,
  claimedBy,
  closeSegment,
  done,
  event,
  fail,
  markRealActivity,
} from '../center.mjs';

/**
 * 交付产物和差异只收派活程序从工作目录核过的；状态机再核一遍相对路径、写范围和实际位置。
 * 老存档／老调用没有这两个字段时按空清单走，验收过的旧任务照样能看。
 */
function deliveryOf(task, record, changedFiles) {
  const root = task.workspace?.path || task.repoPath || '';
  const changed = new Set(changedFiles.map(normalizeScopePath));
  const seen = new Set();
  const artifacts = [];
  for (const item of Array.isArray(record.artifacts) ? record.artifacts : []) {
    if (!isRecord(item)) return { error: '产物清单格式不对' };
    const path = safeRelativePath(str(item.path));
    if (path === '') return { error: '产物路径必须是工作目录内的相对路径' };
    if (seen.has(normalizeScopePath(path))) return { error: `产物重复：${path}` };
    seen.add(normalizeScopePath(path));
    if (!changed.has(normalizeScopePath(path))) return { error: `产物不在改动清单里：${path}` };
    const outside = task.readOnly ? [path] : outOfScope(task, [path]);
    if (outside.length > 0) return { error: `产物不在写范围内：${path}` };
    const expected = resolve(root, ...path.split('/'));
    const absolutePath = str(item.absolutePath);
    if (root === '' || absolutePath === '' || resolve(absolutePath) !== expected) {
      return { error: `产物位置和工作目录不一致：${path}` };
    }
    artifacts.push({
      path,
      absolutePath,
      type: str(item.type) || '文件',
      description: str(item.description) || '程序从工作目录收集的新产物',
    });
  }
  const diffs = {};
  let remaining = 256_000;
  for (const [file, value] of Object.entries(isRecord(record.diffs) ? record.diffs : {})) {
    const path = safeRelativePath(file);
    if (path === '' || !changed.has(normalizeScopePath(path))) {
      return { error: `差异不在改动清单里：${file}` };
    }
    if (typeof value !== 'string') return { error: `差异格式不对：${path}` };
    const limited = diffText(value, remaining);
    diffs[path] = limited.text;
    remaining -= limited.text.length;
  }
  return { artifacts, diffs };
}

/**
 * 被判失联的件还能不能补交：只认同一个会话、同一个代际号。
 * 看门狗判失联时把领取记录清掉了，会话号和代际号留在件上（lastSessionId、claimEpoch），
 * 凭这两项认出「还是那一段做出来的改动」。代际号对不上说明这件已经换人做过，
 * 旧会话迟到的交回照旧不算数。
 */
function lateDeliveryOf(center, actor, input) {
  const record = isRecord(input) ? input : {};
  const sessionId = str(actor?.sessionId);
  if (sessionId === '') return null;
  const wanted = str(record.taskId);
  const task =
    wanted !== ''
      ? center.tasks.get(wanted)
      : [...center.tasks.values()].find(
          (item) => item.status === STATUS.lost && item.lastSessionId === sessionId,
        );
  if (task === undefined || task.status !== STATUS.lost) return null;
  if (str(task.lastSessionId) !== sessionId) return null;
  const epoch = Number(record.claimEpoch);
  const current = Number.isFinite(task.claimEpoch) ? task.claimEpoch : 0;
  if (Number.isFinite(epoch) && epoch !== current) return null;
  return { task, record };
}

/** 方案并行稿的原稿最多留几份、每份多长：整合的方案在 summary 里，这几份留着让人并排看各自好在哪。 */
const DRAFT_COUNT_LIMIT = 8;
const DRAFT_TEXT_LIMIT = 12_000;

function draftsOf(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isRecord)
    .map((item) => ({
      memberId: str(item.memberId),
      ok: item.ok === true,
      text: str(item.text).slice(0, DRAFT_TEXT_LIMIT),
    }))
    .filter((item) => item.memberId !== '')
    .slice(0, DRAFT_COUNT_LIMIT);
}

/** 核提交号的 git 命令最多等这么久；超时和起不来一样，算核不了。 */
const GIT_CHECK_TIMEOUT_MS = 20_000;

/**
 * 交回里出现的提交号：7 位以上十六进制，前后不粘别的字母数字和路径符号，
 * 免得把 src/a1234567.ts 这种文件名当成提交号。
 */
const COMMIT_IN_TEXT = /(?:^|[^0-9a-z._/-])([0-9a-f]{7,40})(?![0-9a-z._/-])/giu;

/** 从几段文字里挑出提交号，重复的只留一个（大小写算同一个）；验收失联件时也用这一套认 note。 */
export function commitsIn(...texts) {
  const found = new Set();
  for (const text of texts) {
    if (typeof text !== 'string' || text === '') continue;
    for (const hit of text.matchAll(COMMIT_IN_TEXT)) {
      const hash = hit[1] === undefined ? '' : hit[1];
      if (hash !== '') found.add(hash.toLowerCase());
    }
  }
  return [...found];
}

/**
 * 在目录里跑一条只读 git 命令：带 windowsHide，别在用户桌面上闪黑框。
 * git 起不来（没装、超时）返回 null，调用方按核不了处理，不当成提交号不存在。
 */
function gitIn(dir, args) {
  const result = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: GIT_CHECK_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error !== undefined || typeof result.status !== 'number') return null;
  return { ok: result.status === 0, out: String(result.stdout ?? '').trim() };
}

/**
 * 交回核真：提交号得在任务仓库里真实存在，提交改的文件也得在这件的写范围里
 * （12-06 t1180 交回贴了个不存在的 a3f9c21、目录也不存在，任务中心照收成待验收）。
 * 返回 { reason, verified, files }：reason 是退回原因，verified 表示确实核过，files 是提交改动文件及 A/M/D 状态。
 * 核不了时 reason 空、verified 假，照旧放行（仓库位置不是能读的工作副本时）。
 */
function commitCheck(task, hashes, summary) {
  const result = { reason: '', verified: false, files: [] };
  const dir = str(task.workspace?.path) || str(task.repoPath);
  if (dir === '') return result;
  // 顺便问出仓库根到这层目录的前缀：git show 报的是仓库根相对的路径。
  // 问不出来（没克隆、路径瞎写、git 起不来）就是核不了：照旧放行，不自作主张拦。
  const probe = gitIn(dir, ['rev-parse', '--show-prefix']);
  if (probe === null || !probe.ok) return result;
  result.verified = true;
  if (hashes.length === 0) {
    // 要改文件的件在能核的仓库里写着做完，却一个提交号都没贴：没编号无从核改动，退回重交。
    if (!task.readOnly && summary.includes('做完')) {
      result.reason = '交回写了做完，却没写提交号：贴 git log -1 原文重交';
    }
    return result;
  }
  const prefix = probe.out === '' ? '' : `${probe.out.replace(/\/+$/u, '')}/`;
  const outside = [];
  for (const hash of hashes) {
    const typed = gitIn(dir, ['cat-file', '-t', hash]);
    if (typed === null) {
      result.verified = false;
      return result;
    }
    if (!typed.ok || typed.out === '') {
      result.reason = `提交号 ${hash} 在仓库里不存在，贴 git log -1 原文重交`;
      return result;
    }
    // 只读件不改文件，核到存在就够了；要改文件的件还得看改动在不在写范围里。
    if (task.readOnly) continue;
    const shown = gitIn(dir, ['show', '--name-status', '--pretty=format:', hash]);
    if (shown === null) {
      result.verified = false;
      return result;
    }
    if (!shown.ok) {
      result.reason = `提交号 ${hash} 改了哪些文件读不出来，贴 git log -1 原文重交`;
      return result;
    }
    const files = shown.out
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .map((line) => {
        const [status, ...rest] = line.split('\t');
        const raw = rest[rest.length - 1] ?? '';
        const path = prefix !== '' && raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
        return { status: str(status).trim(), path };
      })
      .filter((file) => file.path !== '');
    result.files.push(...files);
    outside.push(
      ...outOfScope(
        task,
        files.map((file) => file.path),
      ).map((file) => `${hash} 改了 ${file}`),
    );
  }
  if (outside.length > 0) {
    result.reason = `提交号改的文件在写范围以外：${outside.join('、')}。改回去再交，确实要改就报卡住让调度改范围`;
  }
  return result;
}

/**
 * 交回能不能机器自动通过（纯判定，先不接入）：核真确实核过且通过、
 * 写范围和提交改动文件都不碰 apps/ui/ 和记忆仓库、提交里没有删除的文件，才返回 ok。
 * 记忆仓库路径从 task.memoryRepoPath 注入，不写死在这。
 */
export function machineEligible(task, submission, check) {
  const no = (reason) => ({ ok: false, reason });
  if (!isRecord(check) || check.verified !== true) return no('核不了，不自动通过');
  if (str(check.reason) !== '') return no('核真没过，不自动通过');

  const memoryRepo = normalizeScopePath(str(task?.memoryRepoPath));
  const forbidden = ['apps/ui', ...(memoryRepo === '' ? [] : [memoryRepo])];
  const touches = (path) => {
    const normalized = normalizeScopePath(path);
    return forbidden.some(
      (item) => item !== '' && (within(normalized, item) || within(item, normalized)),
    );
  };
  for (const scope of (task?.writeScope ?? []).map(normalizeScopePath)) {
    if (touches(scope)) return no(`写范围碰了不该碰的地方：${scope}`);
  }
  const files = Array.isArray(check.files) ? check.files : [];
  for (const file of [
    ...files.map((item) => str(item?.path)),
    ...strings(submission?.changedFiles),
  ]) {
    if (touches(file)) return no(`改动文件碰了不该碰的地方：${file}`);
  }
  if (files.some((item) => str(item?.status).toUpperCase() === 'D')) {
    return no('提交里有删除的文件，不自动通过');
  }
  return { ok: true, reason: '' };
}

/**
 * 交：按旧版本交的、改了写范围以外文件的都当场退回，原人原会话接着改。
 * 退回时 ok 为 false、returned 为 true，error 里是给辅助蜂群看的退回原因。
 * 已经被看门狗判失联的件：同一个会话、同一个代际号的补交照样收，转待验收（lateDeliveryOf）。
 */
export function submit(center, actor, input, now) {
  // 只由派活交：改了哪些文件由程序从工作目录收，不信模型自己报的。
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  // 判过失联的件不在做，claimedBy 会拒；同一个会话、同一代际号的补交还认，
  // 不然成员做完了也交不上，改动只留在会话记录里（12-06 t1149、t1148）。
  const late = found.error ? lateDeliveryOf(center, actor, input) : null;
  if (found.error && late === null) return fail(found.error);
  const task = late === null ? found.task : late.task;
  const record = late === null ? found.record : late.record;
  // 派活带会话来交，只认领这件那个会话；没带会话的是主助手或命令行自己标的在做，照旧放行。
  // 失联后的补交只认同一个会话领过它的那个会话，否则认不出改动是谁做的。
  const sessionId = str(actor?.sessionId);
  const claimSessionId = late === null ? str(task.claim?.sessionId) : str(task.lastSessionId);
  if (late !== null && sessionId === '') return fail('补交要带做这件那个会话');
  if (sessionId !== '' && claimSessionId !== sessionId) {
    return fail('这件不是这个会话领的');
  }
  closeSegment(task, now);
  const summary = str(record.summary);
  // 核真：提交号得真存在、改的文件得在写范围里；正文里写的提交号一样核（交回或正文里出现的都算）。
  const check = commitCheck(
    task,
    commitsIn(
      str(record.commit),
      summary,
      ...Object.values(record).filter((value) => typeof value === 'string'),
    ),
    summary,
  );
  if (check.reason !== '') {
    task.updatedAt = now;
    return {
      ...done(task, [event(task.id, actor, 'returned_commit', check.reason, now)]),
      ok: false,
      returned: true,
      error: check.reason,
    };
  }
  // 只读件不拿整仓的未提交改动判越界：共享工作区里别的进程写的文件也会出现在 git status 里（t1159）。
  // 只认交回明确报上来的本会话写过的文件；既没报会话清单、又没有提交号能证明是这件单独做的，就当没改文件。
  const reportedFiles = strings(record.changedFiles);
  const hasSessionList = Array.isArray(record.sessionFiles);
  // 两份清单可能一边写反斜杠、一边写正斜杠：按同一套规则归一后再比。
  const sessionFiles = new Set(
    (hasSessionList ? strings(record.sessionFiles) : []).map(normalizeScopePath),
  );
  const changedFiles = [
    ...new Set(
      !task.readOnly
        ? reportedFiles
        : hasSessionList
          ? reportedFiles.filter((file) => sessionFiles.has(normalizeScopePath(file)))
          : str(record.commit) !== ''
            ? reportedFiles
            : [],
    ),
  ];
  // 差异和产物也跟着收窄，避免别人改的文件的差异把只读件卡住。
  const deliveryRecord = task.readOnly
    ? {
        ...record,
        artifacts: (Array.isArray(record.artifacts) ? record.artifacts : []).filter(
          (item) =>
            isRecord(item) &&
            changedFiles.some(
              (file) => normalizeScopePath(file) === normalizeScopePath(str(item.path)),
            ),
        ),
        diffs: Object.fromEntries(
          Object.entries(isRecord(record.diffs) ? record.diffs : {}).filter(([path]) =>
            changedFiles.some((file) => normalizeScopePath(file) === normalizeScopePath(path)),
          ),
        ),
      }
    : record;
  // 失联后没有领取记录了，续租和真动静都没处写；件马上转待验收，也不用再看门狗盯着。
  if (late === null) {
    task.claim.leaseUntil = now + LEASE_MS;
    // 交回是最实在的真动静：看门狗从这里重新算，别拿交回前的那一刻判它失联。
    markRealActivity(task.claim, now);
  }
  // 失联后领取记录已经清掉，看不出当时交的是第几版：不拦，照当前卡收下等人验。
  if (late === null && task.claim.version !== task.version) {
    const reason = `需求改过了（第 ${task.version} 版）：${task.versionNote}。照新版本补做再交`;
    task.claim.version = task.version;
    task.updatedAt = now;
    return {
      ...done(task, [event(task.id, actor, 'returned_stale', reason, now)]),
      ok: false,
      returned: true,
      error: reason,
    };
  }
  const delivery = deliveryOf(task, deliveryRecord, changedFiles);
  const outside = delivery.error
    ? []
    : task.readOnly
      ? changedFiles
      : outOfScope(task, changedFiles);
  if (delivery.error !== undefined || outside.length > 0) {
    const reason =
      delivery.error ??
      (task.readOnly
        ? `这件只读，却改了 ${outside.join('、')}。改回去再交`
        : `改了写范围以外的文件：${outside.join('、')}。改回去再交，确实要改就报卡住让调度改范围`);
    task.updatedAt = now;
    return {
      ...done(task, [event(task.id, actor, 'returned_scope', reason, now)]),
      ok: false,
      returned: true,
      error: reason,
    };
  }
  task.status = STATUS.submitted;
  // 新的一版交回，催验窗口重开。
  task.reviewNudgedAt = null;
  // 走成员交回这条路的，不是主会话自做。
  task.doneBySelf = false;
  const drafts = draftsOf(record.drafts);
  task.submission = {
    // 核真结果一并存下：sweep 挑自动通过时照这份复判，不再重跑 git 核真。
    check,
    at: now,
    version: task.version,
    summary,
    changedFiles,
    // 交回带提交号和分支：验收时照着看改了哪些提交（117 件交回查不出改了什么，就是这两项一直空着）。
    commit: str(record.commit),
    branch: str(record.branch),
    artifacts: delivery.artifacts,
    diffs: delivery.diffs,
    memberId: late === null ? task.claim.memberId : str(task.lastMemberId),
    ...(drafts.length > 0 ? { drafts } : {}),
  };
  task.updatedAt = now;
  const what = summary === '' ? '交了' : `交了：${summary}`;
  return done(task, [
    event(task.id, actor, 'submitted', late === null ? what : `失联后补交：${what}`, now),
  ]);
}
