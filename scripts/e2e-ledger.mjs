#!/usr/bin/env node
/**
 * 测过账本：端到端测过什么、在什么代码内容上过没过，记在盘上，换会话、换成员都认。
 *
 * 每套端到端记两份指纹：own = 测试文件本身 + 它第一行「// 覆盖：」登记的各块代码；core = 人人都用的那部分代码
 * （按 affected-checks.mjs 的 e2eUnitOf 归成 all 的文件，含 apps/ui/src/App.tsx）。都取已提交的文件内容哈希，
 * 工作区/暂存区没提交的改动不算进来，免得别人正在改的活把账本冲掉。套件清单也只认 HEAD 里已提交的 spec：
 * 工作区里临时建的排查 spec 跳过并报名字；单份覆盖行不合法只把那份标「登记有误」，不挡其余套件。
 * 副本跑每组先把原始结果留到 .cache/副本跑并回/，并回失败后用「补并 <路径>」事后再并，不用重跑。
 * own 变了、上次没过、从没跑过的才跑；只是 core 变了、冒烟组（affected-checks.mjs 的 SMOKE_E2E）在当前 core
 * 上都过了的，由冒烟组兜底，不列待测；冒烟组没过或没跑就只列冒烟组那几套。「待测 --全」照旧全列。
 *
 * 用法：
 *   node scripts/e2e-ledger.mjs 待测              列出要跑的（指纹变了、没过、没跑过）
 *   node scripts/e2e-ledger.mjs 跑 [--分片 2/5] [文件名…]   只跑待测的那些（给了文件名就只在这几个里挑），跑完记进账本
 *   node scripts/e2e-ledger.mjs 副本跑 [文件名…]          在主仓同级的 Feng-e2e 干净副本里：切到主仓 HEAD、装依赖、整仓编译，
 *                                              按组（每组 11 套）跑待测并记副本账本，每组跑完并回主仓；主仓不动、不编译
 *   node scripts/e2e-ledger.mjs 汇总              按账本重写 docs/测试状态/测试状态.md
 *   node scripts/e2e-ledger.mjs 记手测 <编号> --说明 <测了什么> --覆盖 <文件或目录,…> --结果 过|没过 [--证据 <截图或一句话>]
 *                                              手测按覆盖文件算同一套指纹、进账本，换会话认账
 *   node scripts/e2e-ledger.mjs 查 <关键词>       在端到端文件名和覆盖、手测说明、功能清单里找，列状态
 *   node scripts/e2e-ledger.mjs 并入 <账本路径>   把副本账本里更新的条目（含手测）并进本仓账本、重写汇总
 *   node scripts/e2e-ledger.mjs 补并 <原始结果路径>  并回失败后，把当时留下的那组原始结果补并进本仓，不用重跑
 *   node scripts/e2e-ledger.mjs 云端并入 [--运行 <编号>]  下载 GitHub 全量检查留下的逐条结果，按那次提交算指纹并进账本（并过的跳过）
 *   node scripts/e2e-ledger.mjs 手测单 [--自 <提交>]  列这版要在界面上手测的功能（没有端到端或端到端不作数、手测也不作数的）
 *   node scripts/e2e-ledger.mjs 出卡 [--只列] [--数据 数据文件夹]
 *                                              给没过、又没在途修复卡的端到端发修复卡（--只列 只列不发）；
 *                                              在途按六种状态用 detail: full 翻页查全；
 *                                              连任务中心认 FENG_DATA_DIR 或 --数据，从那里读基座令牌
 *
 * 副本跑用 scripts/build-dir.mjs 的 ensureBuildDir 建/切/重建工作树；编译不过报提交号和错、不记账。
 * 账本放 docs/测试状态/账本.json，跟着仓库走；docs/ 的改动不算进任何指纹，记账不会让别的测试失效。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  KEEP_OUTPUT_SINCE_ENV,
  e2eOutputDir,
  outputDirFromLog,
} from '../tests/e2e/helpers/e2eOutputDir.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SMOKE_E2E, e2eUnitOf } from './affected-checks.mjs';
import { ensureBuildDir, e2eDirOf } from './build-dir.mjs';
import { readAllFeatures } from './check-feature-docs.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LEDGER_DIR = 'docs/测试状态';
const LEDGER_FILE = `${LEDGER_DIR}/账本.json`;
const SUMMARY_FILE = `${LEDGER_DIR}/测试状态.md`;
const LOCK_FILE = '.cache/测过账本.lock';
// 副本跑独占锁：真正的锁放副本自己的 .cache；副本还没建时用主仓 .cache 里的小锁挡住「两边同时建同一座工作树」。
const COPY_LOCK_FILE = '.cache/副本跑.lock';
const COPY_BOOTSTRAP_LOCK = '.cache/副本跑-建副本.lock';
const PENDING_FILE = '.cache/测过账本-待补记.json';
const ALL = '全部';
const RETRY_TIMES = 3;
const RETRY_MS = 200;
const TRANSIENT_CODES = new Set(['UNKNOWN', 'EBUSY', 'EPERM', 'EACCES']);

/** Windows 上杀毒、索引会临时占住文件；写一半的 JSON 解析不过也值得等一下再读。 */
function isTransient(error) {
  return TRANSIENT_CODES.has(error?.code) || error instanceof SyntaxError;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function retrySync(action, shouldRetry = isTransient, backoff = false) {
  let delay = RETRY_MS;
  for (let attempt = 0; ; attempt++) {
    try {
      return action();
    } catch (error) {
      if (attempt >= RETRY_TIMES || !shouldRetry(error)) throw error;
      sleepSync(delay);
      if (backoff) delay *= 2;
    }
  }
}

function retryError(path, action, error) {
  return new Error(
    action +
      ' ' +
      path +
      '（已重试 ' +
      RETRY_TIMES +
      ' 次）：' +
      (error instanceof Error ? error.message : String(error)),
    { cause: error },
  );
}

/** 同目录临时文件写完再换名：换名被占用就退避重试，绝不留下半截账本或汇总页。 */
function atomicWriteFileSync(target, content, encoding) {
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, '.' + basename(target) + '.' + process.pid + '.' + Date.now() + '.tmp');
  try {
    retrySync(() => writeFileSync(temp, content, encoding), isTransient, true);
    retrySync(() => renameSync(temp, target), isTransient, true);
  } catch (error) {
    throw retryError(target, '写不到', error);
  } finally {
    rmSync(temp, { force: true });
  }
}

function pendingPath(root) {
  return join(root, PENDING_FILE);
}

/** 写盘失败那次的结果先留在 .cache；下次记账并进账本、写盘成功后再清掉。 */
function appendPending(root, patch) {
  const path = pendingPath(root);
  let current = { specs: {}, manual: {} };
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        current = { specs: parsed.specs ?? {}, manual: parsed.manual ?? {} };
      }
    } catch {
      // 待补记自己坏了就重写一份，主账本优先
    }
  }
  const { ledger } = mergeLedgerEntries(current, patch);
  atomicWriteFileSync(path, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
}

function applyPending(root, ledger) {
  const path = pendingPath(root);
  if (!existsSync(path)) return;
  let pending;
  try {
    pending = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return;
  }
  if (!pending || typeof pending !== 'object' || Array.isArray(pending)) return;
  const { ledger: merged } = mergeLedgerEntries(ledger, pending);
  ledger.specs = merged.specs;
  ledger.manual = merged.manual;
}

function clearPending(root) {
  rmSync(pendingPath(root), { force: true });
}

function hasPending(root) {
  return existsSync(pendingPath(root));
}

function writeLedgerFile(root, ledger) {
  atomicWriteFileSync(join(root, LEDGER_FILE), JSON.stringify(ledger, null, 2) + '\n', 'utf8');
}

/** 待补记写好了就把原错连同一句说明抛出去，调用方不会误以为这次记上了。 */
function failedWithPending(root, patch, error) {
  try {
    appendPending(root, patch);
  } catch (pendingError) {
    throw new Error(
      error.message +
        '；这次结果也没能写进 ' +
        PENDING_FILE +
        '：' +
        (pendingError instanceof Error ? pendingError.message : String(pendingError)),
      { cause: pendingError },
    );
  }
  throw new Error(error.message + '；这次结果已写进 ' + PENDING_FILE + '，下次记账会并进去', {
    cause: error,
  });
}

/** HEAD 树里每个 blob 的路径 → 内容哈希：工作区/暂存区没提交的改动都不算。 */
function headTree(root, rev = 'HEAD') {
  const out = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-tree', '-r', '-z', rev], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const entries = new Map();
  for (const line of out.split('\0')) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/u.exec(line);
    if (match !== null) entries.set(match[2], match[1]);
  }
  return entries;
}

/** 仓库里每个文件已提交的内容哈希：取 HEAD 的树，工作区/暂存区没提交的改动都不算。 */
export function fileHashes(root = ROOT, rev = 'HEAD') {
  return headTree(root, rev);
}

/**
 * 覆盖登记和套件清单只认 HEAD 里已提交的 spec：覆盖行也从 HEAD 的 blob 读，工作区正在改的那份不算。
 * 工作区里多出来、没提交的排查 spec 列进 skipped；单份登记有误只进 problems，不挡其余套件。
 * @param {string} root
 * @returns {{ declarations: Map<string, string[] | '全部'>, problems: string[], skipped: string[] }}
 */
export function readCommittedDeclarations(root = ROOT, rev = 'HEAD') {
  const tree = headTree(root, rev);
  const e2eDir = 'tests/e2e/';
  const committed = [...tree.keys()]
    .filter(
      (path) =>
        path.startsWith(e2eDir) &&
        path.endsWith('.spec.ts') &&
        !path.slice(e2eDir.length).includes('/'),
    )
    .sort();
  // 别的提交（云端跑的那次）只认那次的树，工作区多出来的 spec 跟它无关。
  const skipped = (rev === 'HEAD' ? readdirSync(join(root, e2eDir)) : [])
    .filter((name) => name.endsWith('.spec.ts'))
    .map((name) => e2eDir + name)
    .filter((spec) => !tree.has(spec))
    .sort();
  const declarations = new Map();
  const problems = [];
  for (const spec of committed) {
    let text;
    try {
      text = execFileSync('git', ['cat-file', 'blob', tree.get(spec)], {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      });
    } catch (error) {
      problems.push(spec + ' 登记有误：读不到 HEAD 里的内容（' + messageOf(error) + '）');
      continue;
    }
    const first = text.split(/\r?\n/u)[0] ?? '';
    const match = /^\/\/ 覆盖：(.+)$/u.exec(first);
    if (match === null) {
      problems.push(
        spec + ' 登记有误：第一行没写「// 覆盖：」（写它测的插件或界面路径，人人都用的写「全部」）',
      );
      continue;
    }
    const value = (match[1] ?? '').trim();
    if (value === '全部') {
      declarations.set(spec, '全部');
      continue;
    }
    const prefixes = value.split(/\s+/u);
    const missing = prefixes.filter(
      (prefix) =>
        prefix === '' ||
        prefix.startsWith('/') ||
        prefix.includes('..') ||
        !existsSync(join(root, prefix)),
    );
    if (missing.length > 0) {
      problems.push(spec + ' 登记有误：登记的 ' + missing.join('、') + ' 不存在');
      continue;
    }
    declarations.set(spec, prefixes);
  }
  return { declarations, problems, skipped };
}

function digest(entries) {
  const hash = createHash('sha256');
  for (const [path, value] of [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    hash.update(`${path}\0${value}\n`);
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * 每套端到端的指纹。
 * @param {Map<string, string>} hashes 文件 → 内容哈希
 * @param {Map<string, string[] | '全部'>} declarations 测试文件 → 登记的覆盖范围
 */
export function fingerprints(hashes, declarations) {
  const units = new Map();
  for (const [file, hash] of hashes) units.set(file, { unit: e2eUnitOf(file), hash });
  const core = digest(
    [...units].filter(([, v]) => v.unit === 'all').map(([file, v]) => [file, v.hash]),
  );
  const everything = digest(
    [...units]
      .filter(([, v]) => v.unit !== 'none' && !v.unit.endsWith('.spec.ts'))
      .map(([file, v]) => [file, v.hash]),
  );
  const result = new Map();
  for (const [spec, covers] of declarations) {
    const own = hashes.get(spec) ?? '';
    if (covers === ALL) {
      result.set(
        spec,
        digest([
          ['spec', own],
          ['全部', everything],
        ]),
      );
      continue;
    }
    const parts = [
      ['spec', own],
      ['core', core],
    ];
    for (const prefix of covers) {
      parts.push([
        prefix,
        digest(
          [...units]
            .filter(([file, v]) => v.unit === prefix || file.startsWith(`${prefix}/`))
            .map(([file, v]) => [file, v.hash]),
        ),
      ]);
    }
    result.set(spec, digest(parts));
  }
  return result;
}

/**
 * 拆成两份指纹：own = 测试文件本身 + 登记的覆盖范围；core = 人人都用的那部分代码（e2eUnitOf 归成 all 的文件）。
 * 都取已提交的内容算，工作区/暂存区没提交的改动不算进来。smoke 记下这次声明里实际出现的冒烟组测试。
 */
export function splitFingerprints(hashes, declarations) {
  const units = new Map();
  for (const [file, hash] of hashes) units.set(file, { unit: e2eUnitOf(file), hash });
  const core = digest(
    [...units].filter(([, v]) => v.unit === 'all').map(([file, v]) => [file, v.hash]),
  );
  const everything = digest(
    [...units]
      .filter(([, v]) => v.unit !== 'none' && !v.unit.endsWith('.spec.ts'))
      .map(([file, v]) => [file, v.hash]),
  );
  const own = new Map();
  for (const [spec, covers] of declarations) {
    const specHash = hashes.get(spec) ?? '';
    if (covers === ALL) {
      own.set(
        spec,
        digest([
          ['spec', specHash],
          [ALL, everything],
        ]),
      );
      continue;
    }
    const parts = [['spec', specHash]];
    for (const prefix of covers) {
      parts.push([
        prefix,
        digest(
          [...units]
            .filter(([file, v]) => v.unit === prefix || file.startsWith(`${prefix}/`))
            .map(([file, v]) => [file, v.hash]),
        ),
      ]);
    }
    own.set(spec, digest(parts));
  }
  const smoke = [...declarations.keys()].filter((spec) => SMOKE_E2E.includes(spec)).sort();
  return { own, core, smoke };
}

/** 冒烟组在当前共用指纹上都过了、且自己那份没变，才算共用代码有兜底。 */
export function smokePassed(split, ledger) {
  return split.smoke.every((spec) => {
    const entry = ledger.specs?.[spec];
    return (
      entry?.result === '过' &&
      entry.ownFingerprint === split.own.get(spec) &&
      entry.coreFingerprint === split.core
    );
  });
}

export function readLedger(root = ROOT) {
  const path = join(root, LEDGER_FILE);
  let parsed;
  try {
    // 读和解析一起重试：读到半截时等一会儿再读，文件可能已经完整。
    parsed = retrySync(() => JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    // 只有文件真的不存在才算空账本；占用、权限、坏 JSON 都抛错，不让接着写盘冲掉历史。
    if (error?.code === 'ENOENT') return { specs: {}, manual: {} };
    throw retryError(path, '读不到账本', error);
  }
  if (!parsed || typeof parsed !== 'object') return { specs: {}, manual: {} };
  const specs =
    parsed.specs && typeof parsed.specs === 'object' && !Array.isArray(parsed.specs)
      ? parsed.specs
      : {};
  const manual =
    parsed.manual && typeof parsed.manual === 'object' && !Array.isArray(parsed.manual)
      ? parsed.manual
      : {};
  return { ...parsed, specs, manual };
}

/** 功能清单：docs/功能/<单元>.json 里的「功能」摊平，每条 {功能, 入口, 端到端:[spec 文件名], 手测:[编号], 单元}。 */
export function readFeatures(root = ROOT) {
  return readAllFeatures(root);
}

/** 手测的指纹跟端到端同一套算法：把编号当测试名、覆盖的文件或目录当登记范围，拆出不混 core 的 own 和共用 core。 */
export function manualFingerprints(hashes, manual) {
  const declarations = new Map();
  for (const [id, entry] of Object.entries(manual ?? {})) {
    declarations.set(id, Array.isArray(entry?.覆盖) ? entry.覆盖 : []);
  }
  return splitFingerprints(hashes, declarations);
}

/** 手测的状态：own 变了要重测；只是 core 变了、冒烟组已过就算有兜底。 */
function manualStateOf(id, entry, prints, smokeOk) {
  if (entry === undefined) return '没测过';
  if (entry.结果 !== '过') return '没过';
  if (typeof entry.ownFingerprint !== 'string' || entry.ownFingerprint !== prints.own.get(id)) {
    return '要重测';
  }
  if (entry.coreFingerprint === prints.core) return '过且代码没变';
  return smokeOk ? '过且代码没变' : '要重测';
}

/** 手测要重测的：没记过、上次没过、自己那份指纹变了；只是共用那份变了由冒烟组兜底。旧条目没分开记 own/core 的照旧重测。 */
export function pendingManual(prints, ledger, options = {}) {
  const { smokePassed: smokeOk = false } = options;
  return Object.keys(ledger.manual ?? {})
    .filter((id) => manualStateOf(id, ledger.manual[id], prints, smokeOk) !== '过且代码没变')
    .sort();
}

/** 记一条手测（别的分片同时在记也不会互相盖掉）。 */
export function recordManual(root, id, entry) {
  withLock(root, () => {
    let ledger;
    try {
      ledger = readLedger(root);
    } catch (error) {
      failedWithPending(root, { manual: { [id]: entry } }, error);
    }
    applyPending(root, ledger);
    ledger.manual[id] = entry;
    try {
      writeLedgerFile(root, ledger);
    } catch (error) {
      failedWithPending(root, { manual: { [id]: entry } }, error);
    }
    clearPending(root);
  });
}

/** 把副本账本里新套或更晚的条目并进本仓账本；不改入参，at 解析不了的按最早算。 */
export function mergeLedgerEntries(mine, other) {
  const specs = {};
  for (const [spec, entry] of Object.entries(mine.specs ?? {})) specs[spec] = { ...entry };
  const manual = {};
  for (const [id, entry] of Object.entries(mine.manual ?? {})) manual[id] = { ...entry };
  const merged = [];
  const atOf = (entry) => {
    const time = Date.parse(entry?.at ?? '');
    return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
  };
  for (const [spec, entry] of Object.entries(other.specs ?? {})) {
    const existing = specs[spec];
    if (existing === undefined || atOf(entry) > atOf(existing)) {
      specs[spec] = { ...entry };
      merged.push(spec);
    }
  }
  for (const [id, entry] of Object.entries(other.manual ?? {})) {
    const existing = manual[id];
    if (existing === undefined || atOf(entry) > atOf(existing)) {
      manual[id] = { ...entry };
      merged.push(`手测：${id}`);
    }
  }
  return { ledger: { ...mine, specs, manual }, merged: merged.sort() };
}

/** 要跑的：没记过、上次没过、自己那份指纹变了；只是共用那份变了由冒烟组兜底，--全 照旧全列。 */
export function pending(split, ledger, options = {}) {
  const { all = false, smokePassed: smokeOk = false } = options;
  const specs = [...split.own.keys()].sort();
  if (all) return specs;
  const smoked = new Set(split.smoke ?? []);
  return specs.filter((spec) => {
    const entry = ledger.specs[spec];
    if (entry === undefined || entry.result !== '过') return true;
    // 旧账本条目没分开记 own/core，当成要重测。
    if (typeof entry.ownFingerprint !== 'string') return true;
    if (entry.ownFingerprint !== split.own.get(spec)) return true;
    if (entry.coreFingerprint === split.core) return false;
    // 只是共用那份变了：冒烟组过了就不列；没过就只列冒烟组那几套。
    if (smoked.has(spec)) return !smokeOk;
    return smokeOk ? false : smoked.size === 0;
  });
}

/** 一条测试的状态：没记过 / 上次没过 / 过但代码变了 / 过且代码没变。 */
export function stateOf(result, fingerprint, current) {
  if (result === undefined) return '没测过';
  if (result !== '过') return '没过';
  return fingerprint === current ? '过且代码没变' : '要重测';
}

/** 端到端条目的状态：own 变了要重测；只是 core 变了、冒烟组已过就算有兜底。 */
function specStateOf(entry, spec, split, smokeOk) {
  if (entry === undefined) return '没测过';
  if (entry.result !== '过') return '没过';
  if (typeof entry.ownFingerprint !== 'string' || entry.ownFingerprint !== split.own.get(spec)) {
    return '要重测';
  }
  if (entry.coreFingerprint === split.core) return '过且代码没变';
  return smokeOk ? '过且代码没变' : '要重测';
}

/** 功能清单里的 spec 文件名补成账本里的完整路径。 */
function specKeyOf(name) {
  return name.includes('/') ? name : `tests/e2e/${name}`;
}

/** 一个功能关联了哪些端到端和手测、它们过没过、要不要重测。 */
export function featureCoverage(feature, prints, manualPrints, ledger, smokeOk = false) {
  const specs = (feature.端到端 ?? []).map(specKeyOf);
  const ids = feature.手测 ?? [];
  const states = [
    ...specs.map((spec) => specStateOf(ledger.specs[spec], spec, prints, smokeOk)),
    ...ids.map((id) => manualStateOf(id, ledger.manual?.[id], manualPrints, smokeOk)),
  ];
  if (states.length === 0) {
    return { 状态: '没测过', 测试情况: '没有任何测试', 要不要重测: '是', 条数: 0 };
  }
  const rank = { 没过: 3, 要重测: 2, 没测过: 1, 过且代码没变: 0 };
  const worst = states.reduce((a, b) => (rank[b] > rank[a] ? b : a), '过且代码没变');
  return {
    状态: worst,
    测试情况: `${states.length} 条：${worst}`,
    要不要重测: worst === '过且代码没变' ? '否' : '是',
    条数: states.length,
  };
}

/**
 * 功能测到哪一档：自动测试只说明「按脚本走一遍没报错」，不等于能用。
 * 没测过或要重测 → 自动过（端到端都过且代码没变）→ 真机过（在真应用里用真实数据手测过且代码没变）→ 你认可（用户用过点头，功能条目写了「认可」日期）。
 * 真机过才算能用；手测单列的就是没到真机过的。
 */
export const FEATURE_TIERS = ['没测过或要重测', '自动过', '真机过', '你认可'];
/** 到这一档（含以上）就算在真机测过了，手测单不再列：按 FEATURE_TIERS 下标比，不另写档名。 */
const REAL_TIER_INDEX = 2;

export function featureTier(feature, prints, manualPrints, ledger, smokeOk = false) {
  const specs = (Array.isArray(feature.端到端) ? feature.端到端 : []).map(specKeyOf);
  const ids = Array.isArray(feature.手测) ? feature.手测 : [];
  const manualOk =
    ids.length > 0 &&
    ids.every(
      (id) => manualStateOf(id, ledger.manual?.[id], manualPrints, smokeOk) === '过且代码没变',
    );
  if (manualOk) {
    return typeof feature.认可 === 'string' && feature.认可.trim() !== ''
      ? FEATURE_TIERS[REAL_TIER_INDEX + 1]
      : FEATURE_TIERS[REAL_TIER_INDEX];
  }
  const specsOk =
    specs.length > 0 &&
    specs.every(
      (spec) => specStateOf(ledger.specs[spec], spec, prints, smokeOk) === '过且代码没变',
    );
  return specsOk ? FEATURE_TIERS[1] : FEATURE_TIERS[0];
}

/** 查关键词：端到端文件名和覆盖、手测说明和覆盖、功能清单的每一项都找，列状态。 */
export function queryLedger({ keyword, prints, manualPrints, ledger, declarations, features }) {
  const kw = keyword.trim().toLowerCase();
  if (kw === '') return [];
  const rows = [];
  for (const [spec, covers] of declarations) {
    const coverText = covers === ALL ? ALL : covers.join(' ');
    if (!`${spec} ${coverText}`.toLowerCase().includes(kw)) continue;
    const entry = ledger.specs[spec];
    rows.push({
      类型: '端到端',
      名称: spec,
      状态: specStateOf(entry, spec, prints, false),
      依据: `覆盖 ${coverText}`,
    });
  }
  for (const [id, entry] of Object.entries(ledger.manual ?? {})) {
    const text = `${id} ${entry?.说明 ?? ''} ${(entry?.覆盖 ?? []).join(' ')}`;
    if (!text.toLowerCase().includes(kw)) continue;
    rows.push({
      类型: '手测',
      名称: id,
      状态: manualStateOf(id, entry, manualPrints, false),
      依据: entry?.说明 ?? '',
    });
  }
  for (const feature of features) {
    const text = [feature.功能, feature.入口, ...(feature.端到端 ?? []), ...(feature.手测 ?? [])]
      .join(' ')
      .toLowerCase();
    if (!text.includes(kw)) continue;
    const cov = featureCoverage(feature, prints, manualPrints, ledger);
    rows.push({
      类型: '功能',
      名称: feature.功能 ?? '',
      状态: cov.状态,
      依据: `入口 ${feature.入口 ?? ''}；${cov.测试情况}，要不要重测 ${cov.要不要重测}`,
    });
  }
  return rows;
}

/**
 * 记账、汇总用的互斥锁：建锁时写进程号和开始时刻。
 * 拿不到锁时读锁里的进程号：持锁进程不在了就当场接管；还活着才等到超时；
 * 读不出进程号的旧格式空锁，等到超时才接管。
 * options 只给单测调时钟和等待用，生产调用不传。
 */
export function withLock(root, fn, options = {}) {
  const lock = join(root, LOCK_FILE);
  mkdirSync(join(root, '.cache'), { recursive: true });
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 60_000;
  const sleep =
    typeof options.sleep === 'function'
      ? options.sleep
      : () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  const deadline = now() + timeoutMs;
  let fd = null;
  while (fd === null) {
    try {
      const nextFd = openSync(lock, 'wx');
      try {
        writeFileSync(
          nextFd,
          JSON.stringify({ pid: process.pid, startedAt: new Date(now()).toISOString() }) + '\n',
        );
      } catch (error) {
        closeSync(nextFd);
        rmSync(lock, { force: true });
        throw error;
      }
      fd = nextFd;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const holder = lockHolder(lock);
      if (holder !== null && pidRunning(holder.pid)) {
        if (now() > deadline) throw new Error(`账本锁 ${LOCK_FILE} 一分钟没放开`, { cause: error });
        sleep(200);
        continue;
      }
      if (holder !== null) {
        // 持锁进程已经不在：删掉旧锁重来，不再白等一分钟。
        rmSync(lock, { force: true });
        continue;
      }
      // 旧格式或写了一半的空锁：分不清持有者，照旧等满一分钟再接管。
      if (now() > deadline) {
        rmSync(lock, { force: true });
        continue;
      }
      sleep(200);
    }
  }
  try {
    return fn();
  } finally {
    closeSync(fd);
    rmSync(lock, { force: true });
  }
}

class CopyBusyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CopyBusyError';
  }
}

/** 每组跑出来的原始账本片段留在这里：并回失败也能照路径补并，不用再跑一遍端到端。 */
export function copyResultDir(root) {
  return join(root, '.cache', '副本跑并回');
}

/** 把一组的结果先按提交、组号、时间留盘；失败日志会打出完整路径。 */
export function stashCopyResult(root, results, head, index, now = Date.now()) {
  const dir = copyResultDir(root);
  mkdirSync(dir, { recursive: true });
  const stamp = String(now);
  const file = join(dir, '组' + (index + 1) + '-' + head.slice(0, 12) + '-' + stamp + '.json');
  const ledger = { specs: results, manual: {} };
  atomicWriteFileSync(file, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
  return file;
}

/** 把留盘的原始结果补并进账本：并回失败时打出的命令走这条。 */
export function restoreCopyResult(root, path, log = () => {}) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(
      '读不到副本跑的原始结果 ' +
        path +
        '：' +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  }
  let other;
  try {
    other = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      '副本跑的原始结果 ' +
        path +
        ' 不是合法 JSON：' +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  }
  return mergeIntoMain(root, other, log);
}

function lockHolder(path) {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function pidRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // 没权限给信号说明进程还在；找不到进程才算死锁。
    return error?.code === 'EPERM';
  }
}

function copyBusyMessage(holder) {
  const raw = typeof holder.startedAt === 'string' ? holder.startedAt : '';
  const date = raw ? new Date(raw) : null;
  const started =
    date && !Number.isNaN(date.getTime())
      ? date.toLocaleString('zh-CN', { hour12: false })
      : raw || '时间不详';
  const specs =
    typeof holder.specsText === 'string' && holder.specsText !== '' ? holder.specsText : '全部待测';
  return `副本正被 pid ${holder.pid ?? '?'} 用着（${started}，跑的哪几套：${specs}），等它跑完再来`;
}

/** 原子建锁：写 pid、开始时间、要跑哪几套；持锁进程死了就接管，活着就明确报 busy。 */
function acquireCopyLock(path, info) {
  mkdirSync(dirname(path), { recursive: true });
  for (;;) {
    try {
      const fd = openSync(path, 'wx');
      try {
        writeFileSync(fd, JSON.stringify(info, null, 2) + '\n');
      } finally {
        closeSync(fd);
      }
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        rmSync(path, { force: true });
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const holder = lockHolder(path);
      if (holder && pidRunning(holder.pid)) throw new CopyBusyError(copyBusyMessage(holder));
      // 死锁（写一半、进程已不在）接管；删掉后重来，别的进程抢先写了就会被下一轮看成活锁。
      rmSync(path, { force: true });
    }
  }
}

/** 把一次跑的结果并进账本（别的分片同时在记也不会互相盖掉）。回真写进去的套名。
 * onlyNewer 为真（云端并入）时和并副本账本同一口径（mergeLedgerEntries）：本机没有、或本机 at 早于这条的才写，
 * 别拿云端旧提交的结果盖掉本机后来跑过的条目（复审 R20）。本机自己跑的照旧直接写。
 */
export function record(root, results, options = {}) {
  const onlyNewer = options.onlyNewer === true;
  let written = [];
  withLock(root, () => {
    let ledger;
    try {
      ledger = readLedger(root);
    } catch (error) {
      failedWithPending(root, { specs: results }, error);
    }
    applyPending(root, ledger);
    if (onlyNewer) {
      const merged = mergeLedgerEntries(ledger, { specs: results });
      ledger.specs = merged.ledger.specs;
      written = merged.merged;
    } else {
      for (const [spec, entry] of Object.entries(results)) ledger.specs[spec] = entry;
      written = Object.keys(results).sort();
    }
    try {
      writeLedgerFile(root, ledger);
    } catch (error) {
      failedWithPending(root, { specs: results }, error);
    }
    clearPending(root);
  });
  return written;
}

/** Playwright JSON reporter 落盘用的环境变量：完整绝对路径要给 OUTPUT_FILE。
 * OUTPUT_DIR / OUTPUT_NAME 只在没给 OUTPUT_FILE 时才按 path.resolve(dir, name) 拼；绝对路径塞进 NAME 在副本那套 spawn 环境里没落到指定位置。
 * OUTPUT_FILE 优先级最高，直接按 cwd 解析、绕过 DIR 和 NAME。见 microsoft/playwright 的 resolveOutputFile。
 * reporter 内部用 path.resolve(cwd, value)，正斜杠的盘符路径在 Windows 上按绝对路径解析；反斜杠会被 shell 吃掉。
 */
export function jsonReportEnv(reportPath) {
  return {
    PLAYWRIGHT_JSON_OUTPUT_FILE: resolve(reportPath).replaceAll('\\', '/'),
    PLAYWRIGHT_JSON_OUTPUT_NAME: '报告.json',
  };
}

/** 台账跑的逐条结果文件：和 JSON 报告同目录同前缀，后缀 .jsonl。 */
export function ledgerJsonlPath(reportPath) {
  const path = resolve(reportPath);
  return path.endsWith('.json') ? `${path.slice(0, -5)}.jsonl` : `${path}.jsonl`;
}

/** 挂逐条 reporter 的环境变量：配置里设了它才加 tests/e2e/helpers/ledger-reporter.mjs。
 * reporter 里 appendFileSync 写盘，正斜杠的盘符路径在 Windows 上照常认。
 */
export function ledgerReporterEnv(reportPath) {
  return { FENG_E2E_LEDGER_JSONL: ledgerJsonlPath(reportPath).replaceAll('\\', '/') };
}

/** 逐条 JSONL 归成和 JSON 报告一样的 { failed, count, incomplete }。
 * plan 行记每套计划用例数；跑完的条数不够就标 incomplete（没跑完，不记过、要重跑）。
 * 收尾报错、工作进程崩了都只丢没跑完的那些，跑完的一条不丢；坏行跳过。
 * 同一用例（同文件、同 testId）重试过的只认 retry 最大的那一次：云端 retries 为 1，
 * 头一次失败、重试过了的整体是绿的，不能记成没过（复审 R19）。没带 testId 的老行各算一条。
 */
export function resultsFromJsonl(text) {
  const byFile = new Map();
  const planned = new Map();
  // 同一用例的最后一次：键是「文件 + testId」，值是 { file, retry, status }。
  const lastTry = new Map();
  let anonymous = 0;
  for (const line of String(text ?? '').split('\n')) {
    if (line.trim() === '') continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const file = String(entry?.file ?? '');
    if (file === '') continue;
    if (
      entry.kind === 'plan' ||
      (typeof entry.planned === 'number' && entry.status === undefined)
    ) {
      planned.set(file, Math.max(0, entry.planned));
      continue;
    }
    const status = String(entry?.status ?? '');
    const testId = String(entry?.testId ?? '');
    const retry = Number(entry?.retry ?? 0) || 0;
    const key = testId === '' ? '\u0000' + String(anonymous++) : file + '\u0000' + testId;
    const prev = lastTry.get(key);
    if (prev === undefined || retry >= prev.retry) lastTry.set(key, { file, retry, status });
  }
  for (const { file, status } of lastTry.values()) {
    const prev = byFile.get(file) ?? { failed: false, count: 0 };
    byFile.set(file, {
      failed: prev.failed || (status !== 'passed' && status !== 'skipped'),
      count: prev.count + 1,
    });
  }
  for (const [file, count] of planned) {
    const got = byFile.get(file);
    if (got === undefined) {
      if (count > 0) byFile.set(file, { failed: false, count: 0, incomplete: true });
    } else if (got.count < count) {
      got.incomplete = true;
    }
  }
  return byFile;
}

/** 逐条结果和 JSON 报告合起来，按保守口径：一边失败就算失败、条数取大、一边没跑完就没跑完。
 * 不能让逐条写盘失败或坏行跳过后，报告里记的失败被整条覆盖成过（2026-12-11 t2141）。
 */
export function mergeResults(jsonl, report) {
  const merged = new Map();
  for (const [file, got] of report ?? []) merged.set(file, { ...got });
  for (const [file, got] of jsonl ?? []) {
    const prev = merged.get(file);
    if (prev === undefined) {
      merged.set(file, { ...got });
      continue;
    }
    merged.set(file, {
      failed: prev.failed === true || got.failed === true,
      count: Math.max(Number(prev.count) || 0, Number(got.count) || 0),
      ...(prev.incomplete === true || got.incomplete === true ? { incomplete: true } : {}),
    });
  }
  return merged;
}

/** 台账起 Playwright 的命令行：reporter 全交给配置，命令行一个 --reporter 都不传——
 * 命令行给了 --reporter 会整片替掉配置里的 reporter 数组，配置里的 json 和 outputFile 就没了。
 */
export function playwrightArgs(specs) {
  return ['npx playwright test --config config/playwright.config.ts', ...specs];
}

/** 这次 Playwright 产物所在目录：配置按进程号给每轮单独一格，台账跑和副本跑都照它打印。 */
export function outputDirOf(dir, pid = process.pid) {
  return e2eOutputDir(dir, pid);
}

/** 报告和逐条结果一起清，免得上一轮的残留被当成本轮。 */
export function clearReports(reportPath) {
  rmSync(reportPath, { force: true });
  rmSync(ledgerJsonlPath(reportPath), { force: true });
}

/** 从 Playwright 的 JSON 报告里按测试文件归出过没过：文件里有一条失败或超时就算没过。
 * 每条用例只看最后一次结果（results 按重试先后排）：重试才过的算过，条数按用例数算（复审 R19）。
 */
export function resultsFromReport(report) {
  const byFile = new Map();
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      const file = `tests/e2e/${String(spec.file ?? suite.file ?? '').replaceAll('\\', '/')}`;
      const statuses = (spec.tests ?? []).flatMap((test) => {
        const results = test.results ?? [];
        return results.length === 0 ? [] : [results[results.length - 1].status];
      });
      const failed = statuses.some((s) => s !== 'passed' && s !== 'skipped');
      const prev = byFile.get(file) ?? { failed: false, count: 0 };
      byFile.set(file, { failed: prev.failed || failed, count: prev.count + statuses.length });
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  return byFile;
}

function commitOf(root) {
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
  } catch {
    return '';
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** 报告读不到时把 Playwright 最后几行带出来，别只剩一个 ENOENT。 */
function lastLines(text, count) {
  const lines = String(text ?? '')
    .replace(/\r/g, '')
    .split('\n')
    .filter((line) => line !== '');
  return lines.slice(-count).join('\n');
}
/** 工作进程初始化失败（0xC0000142）时 Playwright 会把测试每行标成「)」，取这些行上的套名。 */
function crashedSpecs(tail, group) {
  const lines = String(tail ?? '')
    .replace(/\r/g, '')
    .replaceAll('\\', '/')
    .split('\n');
  const crashed = new Set();
  const broken =
    /worker process exited unexpectedly|Process failed to launch|code=3221225794/u.test(tail);
  if (!broken) return [];
  for (const line of lines) {
    if (!line.includes(') [') || !line.includes('tests/e2e/')) continue;
    const match = /\[端到端\] ›\s*(tests\/e2e\/[^:]+)/u.exec(line);
    if (match !== null && group.includes(match[1])) crashed.add(match[1]);
  }
  if (crashed.size === 0 && broken) {
    for (const line of lines) {
      const match = /\[端到端\] ›\s*(tests\/e2e\/[^:]+)/u.exec(line);
      if (match !== null && group.includes(match[1])) crashed.add(match[1]);
    }
  }
  return [...crashed];
}

/** 只有这些变量值能当 worker 数：空字符串等于没设，0/NaN 会让 Playwright 按核数开。 */
function workerEnv(base) {
  const value = String(base?.['FENG_E2E_WORKERS'] ?? '').trim();
  return /^[1-9]\d*$/u.test(value) ? value : '';
}

/** 判定一组要不要兜底重跑：报告缺 suites、有套没结果或没跑完、工作进程崩了，任一命中就单 worker 重跑一次。 */
function needsSingleWorkerRetry({ status, tail, byFile, group }) {
  const crashed = crashedSpecs(tail, group);
  const missingFromReport = group.filter((spec) => {
    const got = byFile.get(spec);
    return got === undefined || got.count === 0 || got.incomplete === true;
  });
  if (crashed.length > 0 || missingFromReport.length > 0) {
    return { retry: true, crashed, missingFromReport };
  }
  if (status !== 0 && byFile.size === 0) return { retry: true, crashed, missingFromReport };
  return { retry: false, crashed, missingFromReport };
}

/**
 * 一组端到端的完整运行：先按原样跑，报告空/缺套/工作进程崩了就用 1 个 worker 再跑一次（主仓与副本同一条路）。
 * 返回首跑与兜底的退出码、输出和报告原文；兜底仍读不到就由调用方留待测。
 */
export function runE2eGroup({ deps, dir, specs, reportPath, label, log = () => {} }) {
  const want = workerEnv(deps?.env);
  const seenWorkers = [];
  const run = (workers = '') => {
    seenWorkers.push(workers === '' ? want : String(workers));
    return deps.runTests({
      dir,
      specs,
      reportPath,
      workers: workers === '' ? want : String(workers),
    });
  };
  const outcomeOf = (outcome) => ({
    status: typeof outcome === 'number' ? outcome : (outcome.status ?? 1),
    tail: typeof outcome === 'number' ? '' : (outcome.tail ?? ''),
  });
  const readJsonl = () => {
    try {
      return resultsFromJsonl(readFileSync(ledgerJsonlPath(reportPath), 'utf8'));
    } catch {
      return new Map();
    }
  };
  const readReport = () => {
    const fromJsonl = readJsonl();
    try {
      const text = readFileSync(reportPath, 'utf8');
      const byFile = mergeResults(fromJsonl, resultsFromReport(JSON.parse(text)));
      return { text, byFile, source: fromJsonl.size > 0 ? '逐条' : 'JSON' };
    } catch (error) {
      // JSON 报告写不出来（收尾报错、工作进程崩了）时，逐条结果里跑完的那些照旧算数。
      if (fromJsonl.size > 0) return { text: '', byFile: fromJsonl, source: '逐条' };
      return { text: '', byFile: new Map(), error, source: '' };
    }
  };
  clearReports(reportPath);
  const first = outcomeOf(run());
  let report = readReport();
  const retry = needsSingleWorkerRetry({
    status: first.status,
    tail: first.tail,
    byFile: report.byFile,
    group: specs,
  });
  if (!retry.retry)
    return {
      ...first,
      report: report.text,
      byFile: report.byFile,
      source: report.source,
      retried: false,
    };
  const crashed =
    retry.crashed.length > 0
      ? retry.crashed
      : specs.filter((spec) => retry.missingFromReport.includes(spec));
  log(
    label +
      'Playwright 退出码 ' +
      first.status +
      '，报告里没有结果或工作进程崩了：' +
      crashed.join('、') +
      '；退出码 ' +
      first.status +
      '，最后 20 行输出：\n' +
      lastLines(first.tail, 20),
  );
  log(label + '用 1 个工作进程重跑一次：' + specs.join(' '));
  clearReports(reportPath);
  const second = outcomeOf(run(1));
  report = readReport();
  const stillMissing = specs.filter((spec) => {
    const got = report.byFile.get(spec);
    return got === undefined || got.count === 0 || got.incomplete === true;
  });
  const brokenAgain = report.error !== undefined || stillMissing.length > 0;
  if (report.error !== undefined) {
    log(
      label +
        '读不到重跑的测试报告：' +
        messageOf(report.error) +
        '；退出码 ' +
        second.status +
        '，最后 20 行输出：\n' +
        lastLines(second.tail, 20),
    );
  } else if (stillMissing.length > 0) {
    log(label + '重跑后仍没有结果：' + stillMissing.join('、') + '；退出码 ' + second.status);
  }
  const incomplete = specs.some((spec) => report.byFile.get(spec)?.incomplete === true);
  const allPassed =
    !brokenAgain &&
    !incomplete &&
    specs.every((spec) => {
      const got = report.byFile.get(spec);
      return got !== undefined && got.failed !== true;
    });
  return {
    status: brokenAgain ? second.status || 1 : allPassed ? 0 : second.status,
    tail: brokenAgain ? first.tail + '\n' + second.tail : second.tail,
    report: report.text,
    byFile: report.byFile,
    source: report.source,
    retried: true,
    workersSeen: seenWorkers,
    crashedSpecs: crashed,
    missingAfterRetry: stillMissing,
  };
}

/**
 * 把另一份账本并进本仓：现成的「并入」命令和「副本跑」每组并账共用这一套。
 */
export function mergeIntoMain(root, other, log = () => {}) {
  if (
    other === null ||
    typeof other !== 'object' ||
    Array.isArray(other) ||
    other.specs === null ||
    typeof other.specs !== 'object' ||
    Array.isArray(other.specs)
  ) {
    throw new Error('要并的账本不是合法的账本 JSON：缺 specs 对象');
  }
  const { ledger, merged } = mergeLedgerEntries(readLedger(root), other);
  if (merged.length === 0 && !hasPending(root)) {
    log('没有要并的');
    return { merged };
  }
  withLock(root, () => {
    applyPending(root, ledger);
    try {
      writeLedgerFile(root, ledger);
    } catch (error) {
      failedWithPending(root, { specs: ledger.specs, manual: ledger.manual }, error);
    }
    clearPending(root);
  });
  writeSummary(root, currentPrints(root));
  log(`并入 ${merged.length} 条：${merged.join('、')}`);
  return { merged };
}

/**
 * 在干净副本里跑待测：切到主仓 HEAD、装依赖、整仓编译，按组跑、每组记副本账本并回主仓。
 * 主仓工作区不编译、不跑测试；deps 注入便于单测。
 */
export async function runCopy({
  root = ROOT,
  dir,
  commit = '',
  names = [],
  groupSize = 11,
  deps,
} = {}) {
  if (!deps?.git || !deps?.install || !deps?.build || !deps?.runTests) {
    throw new Error('副本跑要注入 git、install、build 和 runTests');
  }
  const size = Number.isInteger(groupSize) && groupSize > 0 ? groupSize : 11;
  const started = deps.now?.() ?? Date.now();
  const target = dir ?? e2eDirOf(root);
  const log = deps.log ?? (() => {});
  const lockInfo = {
    pid: process.pid,
    startedAt: new Date(started).toISOString(),
    specs: [...names],
    specsText: names.length === 0 ? '全部待测' : names.join('、'),
  };
  const bootstrapLock = join(root, COPY_BOOTSTRAP_LOCK);
  const copyLock = join(target, COPY_LOCK_FILE);
  let releaseBootstrap = null;
  let releaseCopy = null;
  try {
    // 两把锁全程都拿着：bootstrap 锁串行化所有副本跑（连建副本那一下也护住），
    // 副本锁落在副本 .cache 里，供后来者按 pid 判活、接管死锁。
    // 锁被占时一句都不碰 git/install/build。
    releaseBootstrap = acquireCopyLock(bootstrapLock, lockInfo);
    if (existsSync(join(target, '.git'))) {
      releaseCopy = acquireCopyLock(copyLock, lockInfo);
    }
    const prepared = await ensureBuildDir({
      root,
      commit,
      dir: target,
      deps: {
        git: deps.git,
        install: deps.install,
        log,
        now: deps.now,
        // 副本里记账只写 docs/测试状态/ 下几份：先把内容备份出来、用 git 还原这一处，再写回去。
        restore: (target) => {
          const dir = join(target, LEDGER_DIR);
          if (!existsSync(dir)) return;
          const backupDir = join(target, '.cache', '副本跑账本备份');
          mkdirSync(backupDir, { recursive: true });
          for (const name of ['账本.json', '测试状态.md']) {
            const file = join(dir, name);
            if (existsSync(file)) copyFileSync(file, join(backupDir, name));
            else rmSync(join(backupDir, name), { force: true });
          }
          deps.git(['checkout', '--', LEDGER_DIR], target);
        },
        restoreAfter: (target) => {
          const backupDir = join(target, '.cache', '副本跑账本备份');
          const dir = join(target, LEDGER_DIR);
          if (!existsSync(backupDir)) return;
          mkdirSync(dir, { recursive: true });
          for (const name of ['账本.json', '测试状态.md']) {
            const backup = join(backupDir, name);
            if (existsSync(backup)) copyFileSync(backup, join(dir, name));
          }
          rmSync(backupDir, { recursive: true, force: true });
        },
      },
    });
    // 副本是新建的：等它建好、.cache 落定，再补上副本里的锁。
    if (!releaseCopy) releaseCopy = acquireCopyLock(copyLock, lockInfo);
    const head = prepared.commit;
    log(
      `副本目录 ${target}，提交 ${head.slice(0, 12)}${prepared.created ? '（新建）' : prepared.switched ? '（已切换）' : ''}`,
    );
    log('副本编译：npx pnpm run build');
    try {
      deps.build(target);
    } catch (error) {
      throw new Error(`副本编译失败（提交 ${head.slice(0, 12)}）：${messageOf(error)}`, {
        cause: error,
      });
    }
    // 指纹和测试声明都取副本里的：测的是主仓 HEAD 已提交的内容，不是别人没提交的半成品。
    const prints = currentPrints(target);
    const mainLedger = readLedger(root);
    const picked = pending(prints, mainLedger, {
      smokePassed: smokePassed(prints, mainLedger),
    }).filter((spec) => names.length === 0 || names.some((name) => spec.endsWith(name)));
    const groups = [];
    for (let i = 0; i < picked.length; i += size) groups.push(picked.slice(i, i + size));
    log(`副本待测 ${picked.length} 套，分 ${groups.length} 组（每组至多 ${size} 套）`);
    const recorded = [];
    const failed = [];
    let exitCode = 0;
    for (const [index, group] of groups.entries()) {
      const reportPath = join(
        target,
        '.cache',
        `e2e-报告-${process.pid}-${index}-${deps.now?.() ?? Date.now()}.json`,
      );
      mkdirSync(join(target, '.cache'), { recursive: true });
      log(`第 ${index + 1}/${groups.length} 组：${group.join(' ')}`);
      const ran = runE2eGroup({
        deps,
        dir: target,
        specs: group,
        reportPath,
        label: `第 ${index + 1} 组`,
        log,
      });
      const status = ran.status;
      const byFile = ran.byFile;
      const copyLogged = outputDirFromLog(ran.tail);
      log('这次的输出目录：' + (copyLogged !== '' ? copyLogged : outputDirOf(target)));
      // 这一组里没有「跑完且够数」的套才算读不到；逐条那条路在收尾报错时也留得住跑完的。
      const usable = (spec) => {
        const got = byFile.get(spec);
        return got !== undefined && got.count > 0 && got.incomplete !== true;
      };
      const reportMissing = group.every((spec) => !usable(spec));
      if (reportMissing) {
        log(
          `第 ${index + 1} 组读不到测试报告（Playwright 退出码 ${status}），这组照旧留在待测；最后 20 行输出：\n` +
            lastLines(ran.tail, 20),
        );
        exitCode = 1;
      }
      clearReports(reportPath);
      const results = {};
      const at = new Date().toISOString();
      for (const spec of group) {
        if (!usable(spec)) continue;
        const got = byFile.get(spec);
        results[spec] = {
          result: got.failed ? '没过' : '过',
          ownFingerprint: prints.own.get(spec),
          coreFingerprint: prints.core,
          at,
          commit: head.slice(0, 12),
        };
      }
      if (Object.keys(results).length === 0) {
        // 报告读到了、一个套名都对不上：这是账本套名和 reporter 的口径不一致，别当成「没跑」。
        const unmatched = [...byFile.keys()].filter((file) => !group.includes(file));
        log(
          unmatched.length > 0
            ? `第 ${index + 1} 组报告里的文件名和这组的套名对不上，例如 ${unmatched.slice(0, 3).join('、')}，这组照旧留在待测`
            : `第 ${index + 1} 组没有可记的结果，这组照旧留在待测`,
        );
        if (status !== 0 || reportMissing) exitCode = 1;
        continue;
      }
      record(target, results);
      const savedAt = stashCopyResult(root, results, head, index, deps.now?.() ?? Date.now());
      log('第 ' + (index + 1) + ' 组原始结果留在 ' + savedAt);
      let merged;
      try {
        ({ merged } = deps.mergeIntoMain
          ? deps.mergeIntoMain(root, readLedger(target), log)
          : mergeIntoMain(root, readLedger(target), log));
      } catch (error) {
        log(
          '第 ' +
            (index + 1) +
            ' 组并回失败，原始结果已留在 ' +
            savedAt +
            '；不用重跑，事后执行：node scripts/e2e-ledger.mjs 补并 ' +
            savedAt,
        );
        throw error;
      }
      recorded.push(...Object.keys(results));
      const groupFailed = Object.entries(results)
        .filter(([, entry]) => entry.result !== '过')
        .map(([spec]) => spec);
      failed.push(...groupFailed);
      log(
        `第 ${index + 1} 组并回 ${merged.length} 条：过 ${Object.keys(results).length - groupFailed.length}，没过 ${groupFailed.length}`,
      );
      if (status !== 0 || groupFailed.length > 0) exitCode = 1;
    }
    return {
      dir: target,
      commit: head,
      created: prepared.created,
      switched: prepared.switched,
      picked,
      groups: groups.length,
      recorded,
      failed,
      exitCode,
      elapsedMs: (deps.now?.() ?? Date.now()) - started,
    };
  } finally {
    releaseCopy?.();
    releaseBootstrap?.();
  }
}

export function summaryMarkdown(ledger, prints, options = {}) {
  const {
    manualPrints = new Map(),
    features = [],
    commit = '',
    generatedAt = '',
    smokePassed: smokeOk = false,
  } = options;
  let onlyCore = 0;
  let onlyCoreManual = 0;
  const rows = [...prints.own.keys()].sort().map((spec) => {
    const entry = ledger.specs[spec];
    let state;
    if (entry === undefined) state = '没跑过';
    else if (entry.result !== '过') state = '没过';
    else if (
      typeof entry.ownFingerprint !== 'string' ||
      entry.ownFingerprint !== prints.own.get(spec)
    )
      state = '过，代码已改，待重测';
    else if (entry.coreFingerprint !== prints.core) {
      if (smokeOk) {
        state = '过（代码没变）';
        onlyCore += 1;
      } else state = '过，共用代码已改，待冒烟组重测';
    } else state = '过（代码没变）';
    return `| ${spec.replace('tests/e2e/', '')} | ${state} | ${entry?.at?.slice(0, 16).replace('T', ' ') ?? ''} | ${entry?.commit ?? ''} |`;
  });
  const count = (word) => rows.filter((row) => row.includes(`| ${word}`)).length;
  const manualRows = Object.keys(ledger.manual ?? {})
    .sort()
    .map((id) => {
      const entry = ledger.manual[id];
      let state;
      if (entry === undefined) state = '没测过';
      else if (entry.结果 !== '过') state = '没过';
      else if (
        typeof entry.ownFingerprint !== 'string' ||
        entry.ownFingerprint !== manualPrints.own.get(id)
      )
        state = '过，代码已改，待重测';
      else if (entry.coreFingerprint !== manualPrints.core) {
        if (smokeOk) {
          state = '过（代码没变）';
          onlyCoreManual += 1;
        } else state = '过，共用代码已改，待冒烟组重测';
      } else state = '过（代码没变）';
      return `| ${id} | ${entry?.说明 ?? ''} | ${state} | ${entry?.结果 ?? ''} | ${entry?.commit ?? ''} | ${state === '过（代码没变）' ? '否' : '是'} |`;
    });
  const featureItems = features.map((feature) => ({
    feature,
    cov: featureCoverage(feature, prints, manualPrints, ledger, smokeOk),
    tier: featureTier(feature, prints, manualPrints, ledger, smokeOk),
  }));
  const tierCounts = FEATURE_TIERS.map(
    (tier) => `${tier} ${featureItems.filter((item) => item.tier === tier).length}`,
  ).join('、');
  const featureRows = featureItems
    .sort(
      (a, b) =>
        FEATURE_TIERS.indexOf(a.tier) - FEATURE_TIERS.indexOf(b.tier) ||
        a.cov.条数 - b.cov.条数 ||
        String(a.feature.功能).localeCompare(String(b.feature.功能)),
    )
    .map(
      ({ feature, cov, tier }) =>
        `| ${tier} | ${feature.功能 ?? ''} | ${feature.入口 ?? ''} | ${(feature.端到端 ?? []).join('、')} | ${(feature.手测 ?? []).join('、')} | ${cov.测试情况} |`,
    );
  return [
    '---',
    'title: 端到端测试状态',
    'keywords: [测试状态, 测过账本, 端到端, 手测, 功能覆盖, 哪些测过, 待重测]',
    '---',
    '',
    '# 端到端测试状态',
    '',
    '由 `node scripts/e2e-ledger.mjs 汇总` 按 `docs/测试状态/账本.json` 生成，别手改。',
    `生成于 ${generatedAt || '（未知时间）'}（UTC），提交 ${commit || '（未知提交）'}。`,
    '「过（代码没变）」的不用再测；要测就跑 `node scripts/e2e-ledger.mjs 跑`，它只跑其余几种；手测用 `node scripts/e2e-ledger.mjs 查` 查。',
    '',
    '## 端到端',
    '',
    `共 ${rows.length} 套：过且代码没变 ${count('过（代码没变）')}，待重测 ${count('过，代码已改，待重测')}，没过 ${count('没过')}，没跑过 ${count('没跑过')}；只动了共用代码、冒烟组已过 ${onlyCore} 套。`,
    '',
    '| 测试 | 状态 | 最近一次（UTC） | 提交 |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    '## 手测',
    '',
    `共 ${manualRows.length} 条（编号、说明、状态、结果、测时提交、要不要重测，按覆盖代码 own/core 指纹判）：其中只动了共用代码、冒烟组已过 ${onlyCoreManual} 条。`,
    '',
    '| 编号 | 说明 | 状态 | 结果 | 测时提交 | 要不要重测 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...manualRows,
    '',
    '## 功能覆盖',
    '',
    `共 ${featureRows.length} 个功能：${tierCounts}。「自动过」只说明脚本走一遍没报错，「真机过」才算在真应用里用真实数据点过、能用；「你认可」是用户用过点头的。没到真机过的排最前。`,
    '',
    '| 档 | 功能 | 入口 | 端到端 | 手测 | 测试情况 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...featureRows,
    '',
  ].join('\n');
}

function writeSummary(root, prints) {
  withLock(root, () => {
    mkdirSync(join(root, LEDGER_DIR), { recursive: true });
    const ledger = readLedger(root);
    atomicWriteFileSync(
      join(root, SUMMARY_FILE),
      summaryMarkdown(ledger, prints, {
        manualPrints: manualFingerprints(fileHashes(root), ledger.manual),
        features: readFeatures(root),
        commit: commitOf(root),
        generatedAt: new Date().toISOString(),
        smokePassed: smokePassed(prints, ledger),
      }),
      'utf8',
    );
  });
}

function currentPrints(root, rev = 'HEAD') {
  const { declarations, problems, skipped } = readCommittedDeclarations(root, rev);
  if (skipped.length > 0)
    console.log('跳过工作区未提交的 spec ' + skipped.length + ' 份：' + skipped.join('、'));
  for (const problem of problems) console.log('登记有误：' + problem);
  return splitFingerprints(fileHashes(root, rev), declarations);
}

/**
 * 直接跑 Playwright（没经「跑」、没给逐条结果文件）时，逐条 reporter 收尾把结果交到这里记账：
 * 指纹按 HEAD 算，和「跑」一个口径；没跑完、一条没跑、没登记覆盖的套不记。回记下的条目。
 * 以前直接 npx playwright test 跑过的一条不进账本，下一轮还得重测（2026-12-11 前端会话踩过）。
 */
export function recordDirectRun(root, jsonlText, options = {}) {
  const byFile = resultsFromJsonl(jsonlText);
  const results = {};
  if (byFile.size === 0) return results;
  const prints = options.prints ?? currentPrints(root);
  const at = options.at ?? new Date().toISOString();
  const commit = options.commit ?? commitOf(root);
  for (const [spec, got] of byFile) {
    if (got.count === 0 || got.incomplete === true) continue;
    const own = prints.own.get(spec);
    if (own === undefined) continue;
    results[spec] = {
      result: got.failed ? '没过' : '过',
      ownFingerprint: own,
      coreFingerprint: prints.core,
      at,
      commit,
      来源: '直接跑',
    };
  }
  if (Object.keys(results).length === 0) return results;
  record(root, results);
  if (options.summary !== false) writeSummary(root, prints);
  return results;
}

/**
 * 云端全量检查的逐条结果 → 账本条目：指纹按云端跑的那次提交（headSha）算，at 记云端跑的时间。
 * 没跑完、一条没跑的套不记，跟本机「跑」一个口径。
 */
export function cloudResults({ jsonlTexts, prints, headSha, at }) {
  const byFile = resultsFromJsonl(jsonlTexts.join('\n'));
  const results = {};
  for (const [spec, got] of byFile) {
    if (got.count === 0 || got.incomplete === true) continue;
    const own = prints.own.get(spec);
    if (own === undefined) continue;
    results[spec] = {
      result: got.failed ? '没过' : '过',
      ownFingerprint: own,
      coreFingerprint: prints.core,
      at,
      commit: String(headSha).slice(0, 12),
      来源: '云端',
    };
  }
  return results;
}

function ghJson(root, args) {
  return JSON.parse(
    execFileSync('gh', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }),
  );
}

/** 找最近一次跑完的云端全量检查（main 分支），或按 --运行 给的编号。 */
function cloudRunOf(root, runId) {
  const fields = 'databaseId,headSha,status,conclusion,createdAt';
  if (runId !== '') return ghJson(root, ['run', 'view', runId, '--json', fields]);
  const runs = ghJson(root, [
    'run',
    'list',
    '--workflow',
    'full-check.yml',
    '--branch',
    'main',
    '--status',
    'completed',
    '--limit',
    '1',
    '--json',
    fields,
  ]);
  return Array.isArray(runs) ? (runs[0] ?? null) : null;
}

/** 云端并入：下载云端全量检查留下的逐条结果，按那次提交算指纹记进账本。并过的编号记在 .cache 里，不重复并。 */
export function mergeCloudRun(root, runId = '', log = console.log) {
  const run = cloudRunOf(root, runId);
  if (run === null) {
    log('云端还没有跑完的全量检查，账本不动');
    return 0;
  }
  const id = String(run.databaseId);
  const doneFile = join(root, '.cache', '云端结果', '已并入.json');
  let done;
  try {
    done = JSON.parse(readFileSync(doneFile, 'utf8'));
  } catch {
    done = [];
  }
  if (!Array.isArray(done)) done = [];
  if (runId === '' && done.includes(id)) {
    log('云端全量检查 ' + id + ' 已经并过，账本不动');
    return 0;
  }
  try {
    execFileSync('git', ['cat-file', '-e', run.headSha + '^{commit}'], { cwd: root });
  } catch {
    log('本机没有云端跑的那次提交 ' + String(run.headSha).slice(0, 12) + '，先 git fetch 再并');
    return 0;
  }
  const dir = join(root, '.cache', '云端结果', id);
  rmSync(dir, { recursive: true, force: true });
  try {
    execFileSync('gh', ['run', 'download', id, '--pattern', 'e2e-ledger-*', '--dir', dir], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    log('下载云端结果没成（这次可能没留逐条结果）：' + messageOf(error));
    return 0;
  }
  const texts = [];
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.jsonl')) texts.push(readFileSync(path, 'utf8'));
    }
  };
  walk(dir);
  const results = cloudResults({
    jsonlTexts: texts,
    prints: currentPrints(root, run.headSha),
    headSha: run.headSha,
    at: String(run.createdAt ?? new Date().toISOString()),
  });
  // 只写本机没有、或本机记得比云端这次早的：本机后来跑过的不被云端旧提交的结果盖掉（复审 R20）。
  const written = record(root, results, { onlyNewer: true });
  writeSummary(root, currentPrints(root));
  mkdirSync(dirname(doneFile), { recursive: true });
  atomicWriteFileSync(doneFile, JSON.stringify([...done, id].slice(-50)) + '\n', 'utf8');
  const failed = written
    .filter((spec) => results[spec]?.result !== '过')
    .map((spec) => [spec, results[spec]]);
  const kept = Object.keys(results).length - written.length;
  log(
    '云端全量检查 ' +
      id +
      '（提交 ' +
      String(run.headSha).slice(0, 12) +
      '）并进账本 ' +
      written.length +
      ' 套：过 ' +
      (written.length - failed.length) +
      '，没过 ' +
      failed.length +
      (kept > 0 ? '；本机记得更晚的 ' + kept + ' 套没动' : ''),
  );
  for (const [spec] of failed) log('没过：' + spec);
  return written.length;
}

/**
 * 界面不在自己单元目录里的单元：界面写在 apps/ui 里，改了这些目录也算改到这个单元（复审 2026-12-15）。
 * 新把某个单元的界面放进 apps/ui 时在这里加一行。
 */
export const UNIT_UI_PATHS = {
  'plugins/settings': [
    'apps/ui/src/components/settings/',
    'apps/ui/src/components/SettingsForm.tsx',
  ],
  'plugins/model-services': [
    'apps/ui/src/components/settings/ModelServices.tsx',
    'apps/ui/src/components/settings/model-services',
  ],
  'plugins/dispatch-rules': [
    'apps/ui/src/components/settings/DispatchRules.tsx',
    'apps/ui/src/components/settings/DispatchMembers.tsx',
    'apps/ui/src/components/settings/dispatch-',
  ],
  'plugins/health': ['apps/ui/src/components/health/'],
};

/** 这条功能在这期间改到了没有：单元目录、单元写在 apps/ui 里的界面、它自己挂的端到端文件，任一改了都算。 */
export function featureTouched(feature, touched) {
  const unit = String(feature?.单元 ?? '');
  const prefixes = [unit + '/', ...(UNIT_UI_PATHS[unit] ?? [])];
  const specs = (Array.isArray(feature?.端到端) ? feature.端到端 : []).map(
    (name) => 'tests/e2e/' + String(name),
  );
  return touched.some(
    (path) => prefixes.some((prefix) => path.startsWith(prefix)) || specs.includes(path),
  );
}

/**
 * 手测单：这版要在界面上手测的功能。没有端到端、或端到端没过/要重测的功能，手测又没记过、没过或要重测的，列出来；
 * 给了 since（上一版的提交）就只列这期间改到的单元（含写在 apps/ui 里的界面和挂着的端到端文件）。
 * 出测试版收尾打出来，测完用「记手测」记账。
 */
export function manualChecklist({ features, ledger, prints, manualPrints, smokeOk, touched }) {
  const list = [];
  for (const feature of features) {
    if (touched !== null && !featureTouched(feature, touched)) continue;
    const tier = featureTier(feature, prints, manualPrints, ledger, smokeOk);
    if (FEATURE_TIERS.indexOf(tier) >= REAL_TIER_INDEX) continue;
    const manualIds = Array.isArray(feature.手测) ? feature.手测 : [];
    list.push({
      功能: feature.功能,
      入口: feature.入口,
      单元: feature.单元,
      手测: manualIds,
      档: tier,
    });
  }
  return list;
}

function shardOf(list, arg) {
  if (arg === undefined) return list;
  const match = /^(\d+)\/(\d+)$/u.exec(arg);
  if (match === null) throw new Error('--分片 写成 序号/总数，例如 2/5');
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (index < 1 || index > total) throw new Error('--分片 序号要在 1 到总数之间');
  return list.filter((_, i) => i % total === index - 1);
}

const MAX_PER_CARD = 4;
/**
 * 视觉基线对比：界面有意改了就会不过，要主会话看过截图、定了新样子才更新基线，不发自动修复卡
 * （卡片模板本就写着「不改 visual.spec.ts 和视觉基线」，把它放进写范围是自相矛盾）。
 */
const NO_AUTO_CARD_SPECS = new Set(['tests/e2e/visual.spec.ts']);
const IN_FLIGHT_STATUSES = ['open', 'claimed', 'submitted', 'stuck', 'replan', 'lost'];
const STOP_WHEN = '根因在写范围外的产品代码';

function groupKeyOf(spec, declarations) {
  const covers = declarations.get(spec);
  return covers === ALL || !Array.isArray(covers) ? ALL : (covers[0] ?? '');
}

function inFlightMentions(task, spec) {
  const title = typeof task?.title === 'string' ? task.title : '';
  const scope = task?.writeScope ?? task?.write_scope ?? task?.scope ?? [];
  const text = Array.isArray(scope) ? scope.join(' ') : typeof scope === 'string' ? scope : '';
  return title.includes(spec) || text.includes(spec);
}

function oneCard(specs, ledger, root) {
  const joined = specs.join('、');
  const spaced = specs.join(' ');
  const notes = [
    ...specs.map((spec) => {
      const entry = ledger.specs[spec] ?? {};
      return `账本记没过：${spec}，提交 ${entry.commit ?? ''}，时间 ${entry.at ?? ''}`;
    }),
    '不改 tests/e2e/visual.spec.ts 和视觉基线',
    '不用 git stash/reset/checkout',
  ].join('\n');
  return {
    title:
      `修端到端：${joined}`.length > 120
        ? `修端到端：${specs.length} 套端到端`
        : `修端到端：${joined}`,
    repoPath: root,
    writeScope: [...specs],
    verify: `npx playwright test --config config/playwright.config.ts ${spaced}`,
    goal: '这几套在当前主线单跑全过；先判失败是测试跟不上已有意改过的产品，还是产品坏了',
    steps: [
      '副本里没有编好的产物，先 npx pnpm build',
      `单跑复现：npx playwright test --config config/playwright.config.ts ${spaced}`,
      '对照产品代码和 git log 判断：是测试跟不上已有意改过的产品，还是产品坏了',
      '测试跟不上就改测试；产品坏了停下交回，写清文件、行号、怎么坏、建议怎么改',
      `全过后跑 node scripts/e2e-ledger.mjs 跑 ${spaced} 记账；按路径只提交改过的测试，docs/测试状态/ 两份不提交（在副本里做的，派活程序摘回时把账并进主仓）`,
    ],
    stopWhen: STOP_WHEN,
    pinnedMember: 'feng',
    taskType: '测试',
    heavy: true,
    notes,
  };
}

/**
 * 账本里没过、且任务中心没有在途修复卡的端到端，按覆盖范围第一条归组出卡。
 * 在途判断看在途卡的标题或写范围里有没有这套测试文件；每组最多 MAX_PER_CARD 套一张卡。
 */
export function cardsToPublish(ledger, declarations, root, existingTasks = []) {
  const ended = new Set(['accepted', 'cancelled']);
  const inFlight = (Array.isArray(existingTasks) ? existingTasks : []).filter(
    (task) => task && !ended.has(task.status),
  );
  const failed = Object.keys(ledger.specs ?? {})
    .filter((spec) => ledger.specs[spec]?.result === '没过' && !NO_AUTO_CARD_SPECS.has(spec))
    .sort();
  const free = failed.filter((spec) => !inFlight.some((task) => inFlightMentions(task, spec)));
  const groups = new Map();
  for (const spec of free) {
    const key = groupKeyOf(spec, declarations);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(spec);
  }
  const cards = [];
  for (const specs of groups.values()) {
    for (let i = 0; i < specs.length; i += MAX_PER_CARD) {
      cards.push(oneCard(specs.slice(i, i + MAX_PER_CARD), ledger, root));
    }
  }
  return cards;
}

/**
 * 从基座地址文件取任务中心的管道令牌；数据文件夹只认传进来的 dataRoot，不写死本机路径。
 * ensureBasePipeAddress 注入进来好让单测用假地址文件；真跑传 @feng/contracts 那份。
 */
export async function taskCenterToken({ dataRoot, repoRoot, env, ensureBasePipeAddress }) {
  const dir = (dataRoot ?? '').trim();
  if (dir === '') throw new Error('要连任务中心，给 FENG_DATA_DIR');
  if (typeof ensureBasePipeAddress !== 'function') throw new Error('拿不到基座地址助手');
  const access = await ensureBasePipeAddress({
    dataRoot: dir,
    repoRoot,
    env,
    timeoutMs: 15_000,
    // 只连正在跑的风，不自己拉起开发版后台：给一个当场退出的空进程。
    launch: () => ({ exitCode: 1, kill() {} }),
  });
  if (
    access === null ||
    typeof access?.address?.token !== 'string' ||
    access.address.token === ''
  ) {
    throw new Error('基座地址文件里没有令牌，连不上任务中心');
  }
  return access.address.token;
}

/**
 * 按在途状态查全任务中心：六种状态各查一次，detail full，按 nextCursor 翻完，按编号去重。
 * @param {(name: string, args: Record<string, unknown>) => Promise<any>} call
 * @returns {Promise<Array<{id: string, title: string, status: string, writeScope: string[] | string}>>}
 */
export async function listInFlightTasks(call) {
  const byId = new Map();
  for (const status of IN_FLIGHT_STATUSES) {
    const seenCursors = new Set();
    let cursor;
    for (;;) {
      const out = await call('task_list', {
        status,
        detail: 'full',
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const task of Array.isArray(out?.tasks) ? out.tasks : []) {
        if (task === null || typeof task !== 'object') continue;
        const id = task.id ?? task.taskId;
        const key = id === undefined || id === null ? JSON.stringify(task) : String(id);
        if (byId.has(key)) continue;
        byId.set(key, {
          id: key,
          title: typeof task.title === 'string' ? task.title : '',
          status: typeof task.status === 'string' ? task.status : status,
          writeScope: task.writeScope ?? task.write_scope ?? task.scope ?? [],
        });
      }
      const next = out?.nextCursor;
      if (typeof next !== 'string' && typeof next !== 'number') break;
      const nextText = String(next);
      if (nextText === '' || seenCursors.has(nextText)) break;
      seenCursors.add(nextText);
      cursor = nextText;
    }
  }
  return [...byId.values()];
}

/** 连任务中心管道，包成 list/publish 客户端：协议和命令构造都复用现成的 MCP 服务。 */
async function taskCenterClient(dataRoot, root) {
  const [{ createMcpServer }, { connectPipeBridge }, { ensureBasePipeAddress }] = await Promise.all(
    [
      import('../plugins/dispatch/mcp/core.mjs'),
      import('../plugins/dispatch/mcp/server.mjs'),
      import('@feng/contracts'),
    ],
  );
  const token = await taskCenterToken({
    dataRoot,
    repoRoot: root,
    env: process.env,
    ensureBasePipeAddress,
  });
  const bridge = await connectPipeBridge(undefined, null, token);
  const server = createMcpServer({ sendCommand: (command) => bridge.sendCommand(command) });
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  let id = 1;
  const call = async (name, args) => {
    const reply = await server.handleMessage({
      jsonrpc: '2.0',
      id: ++id,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    const text = reply?.result?.content?.[0]?.text;
    if (reply?.error !== undefined || reply?.result?.isError === true || text === undefined) {
      throw new Error(
        `任务中心 ${name} 失败：${text ?? JSON.stringify(reply?.error ?? reply?.result)}`,
      );
    }
    return JSON.parse(text);
  };
  return {
    async list() {
      return listInFlightTasks(call);
    },
    async publish(card) {
      await call('task_publish', card);
    },
    close: () => bridge.close(),
  };
}

/** 出卡：listOnly 只列不发；客户端为 null 时不查在途（只列且连不上管道时）。 */
export async function runChuKa({
  root,
  ledger,
  declarations,
  client,
  listOnly = false,
  log = console.log,
}) {
  const existing = client === null ? [] : await client.list();
  const all = cardsToPublish(ledger, declarations, root);
  const cards = cardsToPublish(ledger, declarations, root, existing);
  const blocked = all.length - cards.length;
  log(
    `账本没过 ${all.length} 套：在途修复卡挡掉 ${blocked} 套，${listOnly ? '只列不发' : '要发'} ${cards.length} 张`,
  );
  for (const card of cards) {
    log(`${card.title}｜verify: ${card.verify}｜writeScope: ${card.writeScope.join(', ')}`);
  }
  const published = [];
  if (!listOnly) {
    for (const card of cards) {
      try {
        await client.publish(card);
        published.push(card.title);
      } catch (error) {
        log(
          `出卡失败，接着发下一张：${card.title}｜${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  return { cards, published, blocked };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const root = ROOT;
  // 测试结果只留最近一次运行的：这一趟分几轮起 Playwright 时，各轮的全局准备只清这一趟以前的，
  // 同一趟里先跑完的几轮留着（见 tests/e2e/helpers/e2eOutputDir.mjs）。
  process.env[KEEP_OUTPUT_SINCE_ENV] ??= String(Date.now());
  if (command === '出卡') {
    const listOnly = rest.includes('--只列');
    const dataAt = rest.indexOf('--数据');
    const dataRoot = (
      (dataAt >= 0 ? rest[dataAt + 1] : undefined) ??
      process.env.FENG_DATA_DIR ??
      ''
    ).trim();
    const ledger = readLedger(root);
    const { declarations } = readCommittedDeclarations(root);
    let client = null;
    try {
      client = await taskCenterClient(dataRoot, root);
    } catch (error) {
      if (!listOnly) throw error;
      console.error(
        `连不上任务中心，只列账本候选（没查在途）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      const { published, blocked } = await runChuKa({
        root,
        ledger,
        declarations,
        client,
        listOnly,
      });
      if (!listOnly) console.log(`出了 ${published.length} 张修复卡，挡掉 ${blocked} 套`);
      return;
    } finally {
      client?.close?.();
    }
  }
  if (command === '副本跑') {
    let result;
    try {
      result = await runCopy({
        root,
        names: rest.filter((arg) => !arg.startsWith('--')),
        deps: {
          git: (args, cwd) =>
            execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
              cwd,
              encoding: 'utf8',
              maxBuffer: 64 * 1024 * 1024,
            }).trim(),
          install: (target) => {
            const args = ['install', '--frozen-lockfile', '--prefer-offline'];
            const cmd = process.platform === 'win32' ? 'npx' : 'pnpm';
            const argv = process.platform === 'win32' ? ['pnpm', ...args] : args;
            const outcome = spawnSync(cmd, argv, {
              cwd: target,
              stdio: 'inherit',
              shell: process.platform === 'win32',
              windowsHide: true,
            });
            if (outcome.status !== 0) throw new Error(`副本装依赖失败：${cmd} ${argv.join(' ')}`);
          },
          build: (target) => {
            const outcome = spawnSync('npx', ['pnpm', 'run', 'build'], {
              cwd: target,
              stdio: 'inherit',
              shell: process.platform === 'win32',
              windowsHide: true,
            });
            if (outcome.status !== 0) throw new Error('副本编译失败：npx pnpm run build');
          },
          env: process.env,
          runTests: ({ dir: target, specs, reportPath, workers }) => {
            // 测试文件名只有字母、数字、横线和点，拼成一条命令交给 shell 不用另做转义。
            // JSON 报告的绝对路径要给 OUTPUT_FILE，塞进 OUTPUT_NAME 副本里落不到指定位置。
            // reporter 全在配置里（line + json + 逐条），命令行不传 --reporter：传了会整片替掉配置里的数组。
            // 工作进程崩过就单 worker 重跑，和主仓「跑」同一条兜底路。
            const env = {
              ...process.env,
              ...jsonReportEnv(reportPath),
              ...ledgerReporterEnv(reportPath),
              ...(workers === '' ? {} : { FENG_E2E_WORKERS: workers }),
            };
            const outcome = spawnSync(playwrightArgs(specs).join(' '), {
              cwd: target,
              stdio: ['ignore', 'pipe', 'pipe'],
              shell: process.platform === 'win32',
              windowsHide: true,
              env,
            });
            const tail = String(outcome.stdout ?? '') + String(outcome.stderr ?? '');
            process.stdout.write(tail);
            return { status: outcome.status ?? 1, tail };
          },
          log: console.log,
        },
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'CopyBusyError') {
        console.error(error.message);
        process.exitCode = 1;
        return;
      }
      throw error;
    }
    console.log(
      `副本跑完：提交 ${result.commit.slice(0, 12)}，副本 ${result.dir}，${result.recorded.length} 套记进账本，没过 ${result.failed.length} 套，用时 ${result.elapsedMs} 毫秒`,
    );
    for (const spec of result.failed) console.log(`没过：${spec}`);
    process.exitCode = result.exitCode;
    return;
  }
  if (command === '并入') {
    const otherPath = (rest[0] ?? '').trim();
    if (otherPath === '') throw new Error('并入要给出另一份账本.json 的路径');
    let raw;
    try {
      raw = readFileSync(otherPath, 'utf8');
    } catch (error) {
      throw new Error(
        `读不到另一份账本 ${otherPath}：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    let other;
    try {
      other = JSON.parse(raw);
    } catch (error) {
      throw new Error(
        `另一份账本 ${otherPath} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (
      other === null ||
      typeof other !== 'object' ||
      Array.isArray(other) ||
      other.specs === null ||
      typeof other.specs !== 'object' ||
      Array.isArray(other.specs)
    ) {
      throw new Error(`另一份账本 ${otherPath} 不是合法的账本 JSON：缺 specs 对象`);
    }
    mergeIntoMain(root, other, console.log);
    return;
  }
  if (command === '云端并入') {
    const at = rest.indexOf('--运行');
    mergeCloudRun(root, at >= 0 ? String(rest[at + 1] ?? '').trim() : '', console.log);
    return;
  }
  if (command === '手测单') {
    const at = rest.indexOf('--自');
    const since = at >= 0 ? String(rest[at + 1] ?? '').trim() : '';
    let touched = null;
    if (since !== '') {
      touched = execFileSync(
        'git',
        ['-c', 'core.quotepath=false', 'diff', '--name-only', since, 'HEAD'],
        {
          cwd: root,
          encoding: 'utf8',
        },
      )
        .split(/\r?\n/u)
        .filter((line) => line !== '');
    }
    const ledger = readLedger(root);
    const prints = currentPrints(root);
    const list = manualChecklist({
      features: readFeatures(root),
      ledger,
      prints,
      manualPrints: manualFingerprints(fileHashes(root), ledger.manual),
      smokeOk: smokePassed(prints, ledger),
      touched,
    });
    console.log(
      '手测单' +
        (since === '' ? '' : '（' + since.slice(0, 12) + ' 以来改到的单元）') +
        '：' +
        list.length +
        ' 条',
    );
    for (const item of list) {
      console.log(
        '- 〔' +
          item.档 +
          '〕' +
          item.功能 +
          '｜入口 ' +
          item.入口 +
          '｜' +
          item.单元 +
          (item.手测.length > 0 ? '｜手测编号 ' + item.手测.join('、') : ''),
      );
    }
    if (list.length > 0) {
      console.log(
        '测完逐条记：node scripts/e2e-ledger.mjs 记手测 <编号> --说明 <测了什么> --覆盖 <文件或目录> --结果 过|没过 --证据 <一句话>，并把编号写进 docs/功能/ 对应条目的「手测」',
      );
    }
    return;
  }
  if (command === '补并') {
    const path = (rest[0] ?? '').trim();
    if (path === '') throw new Error('补并要给出副本跑留下的原始结果路径：补并 <路径>');
    restoreCopyResult(root, path, console.log);
    return;
  }
  if (command === '记手测') {
    const id = (rest[0] ?? '').trim();
    if (id === '') throw new Error('记手测要给编号：记手测 <编号> --说明 ...');
    const flags = {};
    for (let i = 1; i < rest.length; i += 2) {
      const key = rest[i];
      if (key === undefined || !key.startsWith('--')) {
        throw new Error(`记手测的参数要成对的 --标志 值，收到 ${key}`);
      }
      flags[key] = rest[i + 1] ?? '';
    }
    const 说明 = (flags['--说明'] ?? '').trim();
    const 覆盖 = (flags['--覆盖'] ?? '')
      .split(/[,，\s]+/u)
      .map((x) => x.trim())
      .filter((x) => x !== '');
    const 结果 = (flags['--结果'] ?? '').trim();
    const 证据 = (flags['--证据'] ?? '').trim();
    if (说明 === '') throw new Error('记手测要给 --说明 <测了什么>');
    if (覆盖.length === 0) throw new Error('记手测要给 --覆盖 <文件或目录,…>');
    if (结果 !== '过' && 结果 !== '没过') throw new Error('记手测的 --结果 只能写 过 或 没过');
    for (const path of 覆盖) {
      if (!existsSync(join(root, path))) throw new Error(`记手测的覆盖 ${path} 不存在`);
    }
    const hashes = fileHashes(root);
    const split = manualFingerprints(hashes, { [id]: { 覆盖 } });
    const own = split.own.get(id) ?? '';
    const core = split.core;
    const print = fingerprints(hashes, new Map([[id, 覆盖]])).get(id) ?? '';
    const entry = {
      说明,
      覆盖,
      fingerprint: print,
      ownFingerprint: own,
      coreFingerprint: core,
      结果,
      ...(证据 === '' ? {} : { 证据 }),
      at: new Date().toISOString(),
      commit: commitOf(root),
    };
    recordManual(root, id, entry);
    console.log(`记下手测 ${id}：${结果}，覆盖 ${覆盖.join('、')}，指纹 own ${own}、core ${core}`);
    return;
  }
  const prints = currentPrints(root);
  if (command === '查') {
    const keyword = (rest[0] ?? '').trim();
    if (keyword === '') throw new Error('查要给关键词：查 <关键词>');
    const ledger = readLedger(root);
    const { declarations } = readCommittedDeclarations(root);
    const rows = queryLedger({
      keyword,
      prints,
      manualPrints: manualFingerprints(fileHashes(root), ledger.manual),
      ledger,
      declarations,
      features: readFeatures(root),
    });
    console.log(`查「${keyword}」：${rows.length} 条`);
    for (const row of rows) console.log(`${row.类型}｜${row.名称}｜${row.状态}｜${row.依据}`);
    return;
  }
  if (command === '待测') {
    const ledger = readLedger(root);
    const smokeOk = smokePassed(prints, ledger);
    const list = pending(prints, ledger, {
      all: rest.includes('--全'),
      smokePassed: smokeOk,
    });
    const manualPrints = manualFingerprints(fileHashes(root), ledger.manual);
    const manualList = pendingManual(manualPrints, ledger, { smokePassed: smokeOk });
    // prints 是 splitFingerprints 拆出的 { own, core, smoke }，套数按 own 里登记的测试文件数（d3c88d8 拆分后这里还在读 Map 的 size，打出「共 undefined 套」）
    console.log(`待测 ${list.length} 套（共 ${prints.own.size} 套）`);
    for (const spec of list) console.log(spec);
    console.log(
      `待测手测 ${manualList.length} 条（共 ${Object.keys(ledger.manual ?? {}).length} 条）`,
    );
    for (const id of manualList) console.log(`手测：${id}｜${ledger.manual[id]?.说明 ?? ''}`);
    return;
  }
  if (command === '汇总') {
    writeSummary(root, prints);
    console.log(`写好 ${SUMMARY_FILE}`);
    return;
  }
  if (command === '跑') {
    const shardArg = rest[rest.indexOf('--分片') + 1];
    const names = rest.filter(
      (arg, i) => arg !== '--分片' && arg !== '--全' && rest[i - 1] !== '--分片',
    );
    const ledger = readLedger(root);
    const picked = pending(prints, ledger, {
      all: rest.includes('--全'),
      smokePassed: smokePassed(prints, ledger),
    }).filter((spec) => names.length === 0 || names.some((name) => spec.endsWith(name)));
    const list = shardOf(picked, rest.includes('--分片') ? shardArg : undefined);
    if (list.length === 0) {
      console.log('没有待测的：账本里都过了，代码也没变');
      return;
    }
    const tag = `${process.pid}-${Date.now()}`;
    const reportPath = join(root, '.cache', `e2e-报告-${tag}.json`);
    mkdirSync(join(root, '.cache'), { recursive: true });
    console.log(`跑 ${list.length} 套：\n${list.join('\n')}`);
    // 测试文件名只有字母、数字、横线和点，拼成一条命令交给 shell 不用另做转义。
    const run = runE2eGroup({
      deps: {
        env: process.env,
        runTests: ({ specs, reportPath: path, workers }) => {
          // reporter 全在配置里（line + json + 逐条），命令行不传 --reporter：传了会整片替掉配置里的数组。
          // 输出先接住再打出来：读不到报告时要带出退出码和最后 20 行。
          const env = {
            ...process.env,
            ...jsonReportEnv(path),
            ...ledgerReporterEnv(path),
            ...(workers === '' ? {} : { FENG_E2E_WORKERS: workers }),
          };
          const outcome = spawnSync(playwrightArgs(specs).join(' '), {
            cwd: root,
            stdio: ['ignore', 'pipe', 'pipe'],
            shell: process.platform === 'win32',
            env,
          });
          const tail = String(outcome.stdout ?? '') + String(outcome.stderr ?? '');
          process.stdout.write(tail);
          return { status: outcome.status ?? 1, tail };
        },
      },
      dir: root,
      specs: list,
      reportPath,
      label: '这次',
      log: console.log,
    });
    const byFile = run.byFile;
    const usable = (spec) => {
      const got = byFile.get(spec);
      return got !== undefined && got.count > 0 && got.incomplete !== true;
    };
    if (list.every((spec) => !usable(spec))) {
      console.error(
        `读不到这次的测试报告（Playwright 退出码 ${run.status}），账本不记；这些套照旧留在待测。最后 20 行输出：\n` +
          lastLines(run.tail, 20),
      );
    }
    clearReports(reportPath);
    const at = new Date().toISOString();
    const commit = commitOf(root);
    const results = {};
    for (const spec of list) {
      if (!usable(spec)) continue;
      const got = byFile.get(spec);
      results[spec] = {
        result: got.failed ? '没过' : '过',
        ownFingerprint: prints.own.get(spec),
        coreFingerprint: prints.core,
        at,
        commit,
      };
    }
    record(root, results);
    writeSummary(root, prints);
    const failed = Object.entries(results).filter(([, e]) => e.result !== '过');
    console.log(
      `\n记进账本 ${Object.keys(results).length} 套：过 ${Object.keys(results).length - failed.length}，没过 ${failed.length}`,
    );
    for (const [spec] of failed) console.log(`没过：${spec}`);
    const loggedOutput = outputDirFromLog(run.tail);
    console.log('这次的输出目录：' + (loggedOutput !== '' ? loggedOutput : outputDirOf(root)));
    process.exitCode = run.status === 0 && failed.length === 0 ? 0 : 1;
    return;
  }
  console.error(
    '用法：node scripts/e2e-ledger.mjs 待测 | 跑 [--分片 序号/总数] | 副本跑 [文件名…] | 汇总 | 记手测 <编号> --说明 <测了什么> --覆盖 <文件或目录,…> --结果 过|没过 [--证据 <截图或一句话>] | 查 <关键词> | 出卡 [--只列] | 并入 <账本路径> | 补并 <副本跑原始结果路径> | 云端并入 [--运行 <编号>] | 手测单 [--自 <提交>]',
  );
  process.exitCode = 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
