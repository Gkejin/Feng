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
 *   node scripts/e2e-ledger.mjs 出卡 [--只列]     给没过、又没在途修复卡的端到端发修复卡（--只列 只列不发）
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

/**
 * 账本里没过、且任务中心没有在途修复卡的端到端，各出一张修复卡。
 * existingTasks 是 task_list 回的任务：同标题、状态非 accepted/cancelled 的算在途，挡住不重复发。
 */
export function cardsToPublish(ledger, declarations, root, existingTasks = []) {
  const ended = new Set(['accepted', 'cancelled']);
  const busy = new Set(
    (Array.isArray(existingTasks) ? existingTasks : [])
      .filter((task) => typeof task?.title === 'string' && !ended.has(task.status))
      .map((task) => task.title),
  );
  const cards = [];
  for (const spec of Object.keys(ledger.specs ?? {}).sort()) {
    const entry = ledger.specs[spec];
    if (entry === undefined || entry.result !== '没过') continue;
    const title = `修端到端：${spec}`;
    if (busy.has(title)) continue;
    const covers = declarations.get(spec);
    const all = covers === ALL;
    cards.push({
      title,
      repoPath: root,
      writeScope: [spec, ...(all || !Array.isArray(covers) ? [] : covers)],
      verify: `npx playwright test --config config/playwright.config.ts ${spec}`,
      heavy: true,
      notes: `账本记没过：提交 ${entry.commit ?? ''}，时间 ${entry.at ?? ''}`,
      ...(all ? { stopWhen: '根因在写范围外就停下交回写明在哪' } : {}),
    });
  }
  return cards;
}

/** 连任务中心管道，包成 list/publish 客户端：协议和命令构造都复用现成的 MCP 服务。 */
async function taskCenterClient() {
  const [{ createMcpServer }, { connectPipeBridge, defaultTaskMcpPipePath }] = await Promise.all([
    import('../plugins/dispatch/mcp/core.mjs'),
    import('../plugins/dispatch/mcp/server.mjs'),
  ]);
  const bridge = await connectPipeBridge(await defaultTaskMcpPipePath());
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
      const out = await call('task_list', {});
      return Array.isArray(out.tasks) ? out.tasks : [];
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
    const ledger = readLedger(root);
    const { declarations } = readDeclarations(root);
    let client = null;
    try {
      client = await taskCenterClient();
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
    '用法：node scripts/e2e-ledger.mjs 待测 | 跑 [--分片 序号/总数] | 汇总 | 出卡 [--只列]',
  );
  process.exitCode = 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
