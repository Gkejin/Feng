#!/usr/bin/env node
/**
 * 测过账本：端到端测过什么、在什么代码内容上过没过，记在盘上，换会话、换成员都认。
 *
 * 每套端到端的「指纹」= 测试文件本身 + 它第一行「// 覆盖：」登记的各块代码 + 人人都用的那部分代码
 * （按 affected-checks.mjs 的 e2eUnitOf 归成 all 的文件），都取 git 的文件内容哈希，没提交的改动现算。
 * 指纹和账本里上次通过时一样就不用再跑；变了、上次没过、从没跑过的才跑。
 *
 * 用法：
 *   node scripts/e2e-ledger.mjs 待测              列出要跑的（指纹变了、没过、没跑过）
 *   node scripts/e2e-ledger.mjs 跑 [--分片 2/5] [文件名…]   只跑待测的那些（给了文件名就只在这几个里挑），跑完记进账本
 *   node scripts/e2e-ledger.mjs 汇总              按账本重写 docs/测试状态/测试状态.md
 *   node scripts/e2e-ledger.mjs 并入 <账本路径>   把副本账本里更新的条目并进本仓账本、重写汇总
 *   node scripts/e2e-ledger.mjs 出卡 [--只列] [--数据 数据文件夹]
 *                                              给没过、又没在途修复卡的端到端发修复卡（--只列 只列不发）；
 *                                              在途按六种状态用 detail: full 翻页查全；
 *                                              连任务中心认 FENG_DATA_DIR 或 --数据，从那里读基座令牌
 *
 * 账本放 docs/测试状态/账本.json，跟着仓库走；docs/ 的改动不算进任何指纹，记账不会让别的测试失效。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { e2eUnitOf, readDeclarations } from './affected-checks.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LEDGER_DIR = 'docs/测试状态';
const LEDGER_FILE = `${LEDGER_DIR}/账本.json`;
const SUMMARY_FILE = `${LEDGER_DIR}/测试状态.md`;
const LOCK_FILE = '.cache/测过账本.lock';
const ALL = '全部';

/** 仓库里每个文件的内容哈希：已跟踪的取索引里的，工作区改过的和新加的现算。 */
export function fileHashes(root = ROOT) {
  const git = (args) =>
    execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  const hashes = new Map();
  for (const line of git(['ls-files', '-s']).split('\n')) {
    const match = /^\d+ ([0-9a-f]+) \d+\t(.+)$/u.exec(line);
    if (match !== null) hashes.set(match[2], match[1]);
  }
  const dirty = git(['ls-files', '-m', '-o', '--exclude-standard'])
    .split('\n')
    .filter((file) => file !== '');
  for (const file of dirty) {
    if (!existsSync(join(root, file))) {
      hashes.delete(file);
      continue;
    }
    hashes.set(file, git(['hash-object', '--', file]).trim());
  }
  return hashes;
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

export function readLedger(root = ROOT) {
  try {
    const parsed = JSON.parse(readFileSync(join(root, LEDGER_FILE), 'utf8'));
    return parsed && typeof parsed === 'object' && parsed.specs ? parsed : { specs: {} };
  } catch {
    return { specs: {} };
  }
}

/** 把副本账本里新套或更晚的条目并进本仓账本；不改入参，at 解析不了的按最早算。 */
export function mergeLedgerEntries(mine, other) {
  const specs = {};
  for (const [spec, entry] of Object.entries(mine.specs ?? {})) specs[spec] = { ...entry };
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
  return { ledger: { ...mine, specs }, merged: merged.sort() };
}

/** 要跑的：没记过、上次没过、指纹变了。 */
export function pending(prints, ledger) {
  return [...prints]
    .filter(([spec, print]) => {
      const entry = ledger.specs[spec];
      return entry === undefined || entry.result !== '过' || entry.fingerprint !== print;
    })
    .map(([spec]) => spec)
    .sort();
}

function withLock(root, fn) {
  const lock = join(root, LOCK_FILE);
  mkdirSync(join(root, '.cache'), { recursive: true });
  const deadline = Date.now() + 60_000;
  let fd = null;
  while (fd === null) {
    try {
      fd = openSync(lock, 'wx');
    } catch {
      if (Date.now() > deadline) throw new Error(`账本锁 ${LOCK_FILE} 一分钟没放开`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
  try {
    return fn();
  } finally {
    closeSync(fd);
    rmSync(lock, { force: true });
  }
}

/** 把一次跑的结果并进账本（别的分片同时在记也不会互相盖掉）。 */
export function record(root, results) {
  withLock(root, () => {
    const ledger = readLedger(root);
    for (const [spec, entry] of Object.entries(results)) ledger.specs[spec] = entry;
    mkdirSync(join(root, LEDGER_DIR), { recursive: true });
    writeFileSync(join(root, LEDGER_FILE), `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  });
}

/** 从 Playwright 的 JSON 报告里按测试文件归出过没过：文件里有一条失败或超时就算没过。 */
export function resultsFromReport(report) {
  const byFile = new Map();
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      const file = `tests/e2e/${String(spec.file ?? suite.file ?? '').replaceAll('\\', '/')}`;
      const statuses = (spec.tests ?? []).flatMap((test) =>
        (test.results ?? []).map((r) => r.status),
      );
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

export function summaryMarkdown(ledger, prints) {
  const rows = [...prints.keys()].sort().map((spec) => {
    const entry = ledger.specs[spec];
    const state =
      entry === undefined
        ? '没跑过'
        : entry.result !== '过'
          ? '没过'
          : entry.fingerprint === prints.get(spec)
            ? '过（代码没变）'
            : '过过，代码已改，待重测';
    return `| ${spec.replace('tests/e2e/', '')} | ${state} | ${entry?.at?.slice(0, 16).replace('T', ' ') ?? ''} | ${entry?.commit ?? ''} |`;
  });
  const count = (word) => rows.filter((row) => row.includes(`| ${word}`)).length;
  return [
    '---',
    'title: 端到端测试状态',
    'keywords: [测试状态, 测过账本, 端到端, 哪些测过, 待重测]',
    '---',
    '',
    '# 端到端测试状态',
    '',
    '由 `node scripts/e2e-ledger.mjs 汇总` 按 `docs/测试状态/账本.json` 生成，别手改。',
    '「过（代码没变）」的不用再测；要测就跑 `node scripts/e2e-ledger.mjs 跑`，它只跑其余几种。',
    '',
    `共 ${rows.length} 套：过且代码没变 ${count('过（代码没变）')}，待重测 ${count('过过')}，没过 ${count('没过')}，没跑过 ${count('没跑过')}。`,
    '',
    '| 测试 | 状态 | 最近一次（UTC） | 提交 |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

function writeSummary(root, prints) {
  withLock(root, () => {
    mkdirSync(join(root, LEDGER_DIR), { recursive: true });
    writeFileSync(join(root, SUMMARY_FILE), summaryMarkdown(readLedger(root), prints), 'utf8');
  });
}

function currentPrints(root) {
  const { declarations, problems } = readDeclarations(root);
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return fingerprints(fileHashes(root), declarations);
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
    title: `修端到端：${joined}`,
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
      await client.publish(card);
      published.push(card.title);
    }
  }
  return { cards, published, blocked };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const root = ROOT;
  if (command === '出卡') {
    const listOnly = rest.includes('--只列');
    const dataAt = rest.indexOf('--数据');
    const dataRoot = (
      (dataAt >= 0 ? rest[dataAt + 1] : undefined) ??
      process.env.FENG_DATA_DIR ??
      ''
    ).trim();
    const ledger = readLedger(root);
    const { declarations } = readDeclarations(root);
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
    const { ledger, merged } = mergeLedgerEntries(readLedger(root), other);
    if (merged.length === 0) {
      console.log('没有要并的');
      return;
    }
    withLock(root, () => {
      mkdirSync(join(root, LEDGER_DIR), { recursive: true });
      writeFileSync(join(root, LEDGER_FILE), `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    });
    writeSummary(root, currentPrints(root));
    console.log(`并入 ${merged.length} 套：${merged.join('、')}`);
    return;
  }
  const prints = currentPrints(root);
  if (command === '待测') {
    const list = pending(prints, readLedger(root));
    console.log(`待测 ${list.length} 套（共 ${prints.size} 套）`);
    for (const spec of list) console.log(spec);
    return;
  }
  if (command === '汇总') {
    writeSummary(root, prints);
    console.log(`写好 ${SUMMARY_FILE}`);
    return;
  }
  if (command === '跑') {
    const shardArg = rest[rest.indexOf('--分片') + 1];
    const names = rest.filter((arg, i) => arg !== '--分片' && rest[i - 1] !== '--分片');
    const picked = pending(prints, readLedger(root)).filter(
      (spec) => names.length === 0 || names.some((name) => spec.endsWith(name)),
    );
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
    const run = spawnSync(
      [
        'npx playwright test --config config/playwright.config.ts --reporter=line,json',
        ...list,
      ].join(' '),
      {
        cwd: root,
        stdio: 'inherit',
        shell: process.platform === 'win32',
        env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath },
      },
    );
    let byFile = new Map();
    try {
      byFile = resultsFromReport(JSON.parse(readFileSync(reportPath, 'utf8')));
    } catch {
      console.error('读不到这次的测试报告，账本不记');
    }
    rmSync(reportPath, { force: true });
    const at = new Date().toISOString();
    const commit = commitOf(root);
    const results = {};
    for (const spec of list) {
      const got = byFile.get(spec);
      if (got === undefined || got.count === 0) continue;
      results[spec] = {
        result: got.failed ? '没过' : '过',
        fingerprint: prints.get(spec),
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
    process.exitCode = run.status === 0 && failed.length === 0 ? 0 : 1;
    return;
  }
  console.error(
    '用法：node scripts/e2e-ledger.mjs 待测 | 跑 [--分片 序号/总数] | 汇总 | 出卡 [--只列] | 并入 <账本路径>',
  );
  process.exitCode = 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
