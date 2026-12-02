/**
 * 风启动前把「设置/任务中心待写.jsonl」按记下的顺序直写进任务库：风没开的那套直写桥一条条发，
 * 已应用/发成的删行，回包明说没成的挪进「任务中心补不进.jsonl」，库忙抛错的留这行和后面的、停下。
 * dryRun 只算每一步计划，一个文件都不动。
 */
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import process from 'node:process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTaskCenterStore, openStore } from '@feng/store';
import { TASK_CENTER_JOURNAL_FILE } from '@feng/contracts';
import { createDirectBridge } from './direct.mjs';

const require = createRequire(import.meta.url);
// 和 direct.mjs 用同一份迁移目录：node 解析到 dist，vitest 里也照那份走。
const STORE_MIGRATIONS_DIR = join(dirname(require.resolve('@feng/store')), 'migrations');
/** 一直补不进的记录留在这里给人看，和在线补写同一个文件。 */
const STUCK_FILE = '任务中心补不进.jsonl';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

/** 这条待写给人看的样子：动作、哪件任务、什么标题。坏行给空值。 */
function summaryOf(entry) {
  const command = isRecord(entry) ? entry['command'] : null;
  const payload = isRecord(command) ? command['payload'] : null;
  const input = isRecord(payload) ? payload['input'] : null;
  const action = str(payload?.['action']) || (str(payload?.['op']) === 'state' ? 'state' : '');
  return {
    at: isRecord(entry) && typeof entry['at'] === 'number' ? entry['at'] : '',
    action,
    taskId: str(input?.['taskId']),
    title: str(input?.['title']),
  };
}

function requestIdOf(entry) {
  const command = isRecord(entry) ? entry['command'] : null;
  const payload = isRecord(command) ? command['payload'] : null;
  return str(payload?.['requestId']);
}

/** 台账里记过就别再发一遍：上次已经应用成了。 */
function applied(dataDir, requestId) {
  const dbFile = join(dataDir, '设置', 'settings.db');
  if (!existsSync(dbFile)) throw new Error('任务中心存档不存在：' + dbFile);
  const store = openStore(dbFile, STORE_MIGRATIONS_DIR);
  try {
    return createTaskCenterStore(store).isApplied(requestId);
  } finally {
    store.close();
  }
}

/** 照在线补写的写法：先落同目录临时文件再改名，别写一半留个残文件。 */
function writeLines(file, lines) {
  const temp = `${file}.tmp-${process.pid}`;
  try {
    writeFileSync(temp, `${lines.join('\n')}\n`, 'utf8');
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

/** 回包里这一条的结果才算数；插件没起来、状态里没带上 result 都按没成处理。 */
function resultOf(reply) {
  const board =
    isRecord(reply) && isRecord(reply['states']) ? reply['states']['task-board/state'] : null;
  const state = isRecord(board) ? board['state'] : null;
  const center = isRecord(state) ? state['center'] : null;
  const result = isRecord(center) ? center['lastResult'] : null;
  return isRecord(result) ? result : null;
}

/**
 * 按待写文件里的先后补写，返回 { done, failed, left, plan }。
 * done 是删掉的行数（含读不出的坏行），failed 是挪进补不进的行数，left 是留在待写里的行数。
 * dryRun 不算 done/failed/left，只把每行「做什么、会怎样」放进 plan。
 */
export async function replayJournalDirect({ dataDir, dryRun = false } = {}) {
  const settingsDir = join(dataDir, '设置');
  const file = join(settingsDir, TASK_CENTER_JOURNAL_FILE);
  const plan = [];
  if (!existsSync(file)) return { done: 0, failed: 0, left: 0, plan };

  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
  const bridge = createDirectBridge({ dataDir });
  const keep = [];
  const stuck = [];
  let done = 0;
  let failed = 0;
  let stopped = false;

  for (const line of lines) {
    const entry = parseLine(line);
    const summary = summaryOf(entry);
    if (stopped) {
      // 前面有一条抛错：保持记下时的先后，这行和后面的都留着下次再补。
      keep.push(line);
      plan.push({ ...summary, outcome: 'kept-stopped' });
      continue;
    }
    const requestId = requestIdOf(entry);
    if (!isRecord(entry) || !isRecord(entry['command']) || requestId === '') {
      // 读不出或没编号的行补不了，也不留着反复报。
      plan.push({ ...summary, outcome: dryRun ? 'drop-invalid' : 'dropped-invalid' });
      if (!dryRun) done += 1;
      continue;
    }
    if (dryRun) {
      // 只算计划：不查台账、不发命令，一个文件都不写。
      plan.push({ ...summary, outcome: 'would-send' });
      continue;
    }
    let alreadyApplied;
    try {
      alreadyApplied = applied(dataDir, requestId);
    } catch {
      stopped = true;
      keep.push(line);
      plan.push({ ...summary, outcome: 'kept-error' });
      continue;
    }
    if (alreadyApplied) {
      done += 1;
      plan.push({ ...summary, outcome: 'deleted-applied' });
      continue;
    }
    let reply;
    try {
      reply = await bridge.sendCommand({ ...entry['command'], type: 'plugin:event' });
    } catch {
      // 库忙等瞬时问题：这行和后面的原样留着，等下次再补。
      stopped = true;
      keep.push(line);
      plan.push({ ...summary, outcome: 'kept-error' });
      continue;
    }
    const result = resultOf(reply);
    if (result !== null && result['ok'] === true) {
      done += 1;
      plan.push({ ...summary, outcome: 'deleted-ok' });
      continue;
    }
    if (result !== null && result['ok'] === false) {
      failed += 1;
      stuck.push(line);
      plan.push({ ...summary, outcome: 'moved-stuck' });
      continue;
    }
    stopped = true;
    keep.push(line);
    plan.push({ ...summary, outcome: 'kept-error' });
  }

  if (dryRun) return { done: 0, failed: 0, left: 0, plan };

  if (stuck.length > 0) {
    try {
      appendFileSync(join(settingsDir, STUCK_FILE), `${stuck.join('\n')}\n`, 'utf8');
    } catch {
      // 挪不出去就留在待写里，别把用户的改动弄丢。
      keep.push(...stuck);
      failed -= stuck.length;
      for (const item of plan) if (item.outcome === 'moved-stuck') item.outcome = 'kept-error';
    }
  }
  if (keep.length === 0) rmSync(file, { force: true });
  else writeLines(file, keep);
  return { done, failed, left: keep.length, plan };
}

// 命令行：node replay-journal-direct.mjs --data-dir <目录> [--dry-run]
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let dataDir = '';
  let dryRun = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--data-dir') {
      dataDir = args[i + 1] ?? '';
      i += 1;
    } else if (args[i] === '--dry-run') {
      dryRun = true;
    }
  }
  if (dataDir === '') {
    process.stderr.write('用法：node replay-journal-direct.mjs --data-dir <目录> [--dry-run]\n');
    process.exitCode = 1;
  } else {
    replayJournalDirect({ dataDir, dryRun })
      .then((result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`))
      .catch((error) => {
        process.stderr.write(`${String(error)}\n`);
        process.exitCode = 1;
      });
  }
}
