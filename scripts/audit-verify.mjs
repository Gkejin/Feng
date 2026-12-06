/**
 * M13 安全补项 1：audit:verify —— 按 id 顺序把审计表的哈希链重算一遍。
 *
 * 做法参照 AWS CloudTrail 的日志完整性校验：每条记录带自己的哈希，哈希里含上一条的哈希，
 * 所以「改掉中间一条」会让那一条的 row_hash 对不上，「删掉中间一条」会让后一条的 prev_hash
 * 指不回前一条。
 *
 * 用法：node scripts/audit-verify.mjs [--db <数据库路径>]
 *   不传 --db 就用应用默认的设置库（规则见 scripts/lib/audit-cli.mjs）。
 * 退出码：0 = 整条链对得上；1 = 断链、库打不开或参数不对。
 */
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { GENESIS_PREV_HASH, auditRowHash } from '../packages/store/audit-chain.cjs';
import { parseArgs, resolveDefaultDbPath } from './lib/audit-cli.mjs';

/**
 * 链断标记：写入端 apps/base/src/audit.ts 写标记用的 kind / prev_hash，改这里必须同步改那边。
 */
const CHAIN_BREAK_KIND = 'chain_break_marker';
const CHAIN_RESTART_PREV_HASH = 'chain-restart';

function isRestartMarker(row) {
  return String(row.kind) === CHAIN_BREAK_KIND && String(row.prev_hash) === CHAIN_RESTART_PREV_HASH;
}

/** 标记里记下了断在哪一条，取出来报给使用者。 */
function brokenIdOf(row) {
  try {
    const payload = JSON.parse(String(row.payload));
    const id = payload?.brokenAtId;
    return typeof id === 'number' ? id : Number(row.id);
  } catch {
    return Number(row.id);
  }
}

const SELECT_CHAIN =
  'SELECT id, task_id, approval_id, kind, actor, payload, created_at, prev_hash, row_hash FROM audit ORDER BY id ASC';

/**
 * 报一处断链并退出 1。
 * @param {number} id
 * @param {string} stored
 * @param {string} computed
 * @param {string} storedPrev
 * @param {string} expectedPrev
 */
function failBroken(id, stored, computed, storedPrev, expectedPrev) {
  console.error(`断链：id=${id}`);
  console.error(`存的 row_hash：${stored}`);
  console.error(`实算的 row_hash：${computed}`);
  console.error(`存的 prev_hash：${storedPrev}`);
  console.error(`应为的 prev_hash：${expectedPrev}`);
  process.exit(1);
}

function main() {
  let dbPath;
  try {
    const args = parseArgs(process.argv.slice(2), ['db'], 'verify');
    dbPath = args['db'] ?? resolveDefaultDbPath();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  if (!existsSync(dbPath)) {
    console.error(`找不到数据库：${dbPath}`);
    process.exit(1);
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  let rows;
  try {
    rows = db.prepare(SELECT_CHAIN).all();
  } finally {
    db.close();
  }

  let expectedPrev = GENESIS_PREV_HASH;
  const hasMarker = rows.some(isRestartMarker);
  let breakpoints = 0;
  let afterBreak = 0;
  let seenMarker = false;
  for (const row of rows) {
    const stored = String(row.row_hash);
    const storedPrev = String(row.prev_hash);
    const computed = auditRowHash({
      prevHash: storedPrev,
      id: Number(row.id),
      createdAt: Number(row.created_at),
      taskId: String(row.task_id),
      approvalId: String(row.approval_id),
      kind: String(row.kind),
      actor: String(row.actor),
      payload: String(row.payload),
    });
    if (isRestartMarker(row)) {
      // 标记本身就是断点：报出来，链条从它重新起头；它自己的 row_hash 仍要照常算对。
      if (stored !== computed) {
        failBroken(Number(row.id), stored, computed, storedPrev, expectedPrev);
      }
      console.error(
        `断点：id=${Number(row.id)}，链在这里重新起头（上一断裂记录 id=${brokenIdOf(row)}）`,
      );
      console.error(`存的 prev_hash：${storedPrev}`);
      console.error(`新链起点 row_hash：${stored}`);
      breakpoints += 1;
      seenMarker = true;
      expectedPrev = stored;
      continue;
    }
    if (hasMarker && !seenMarker) {
      // 第一个标记之前是已作废的旧链：断点由标记指认，这里不再逐条报错。
      expectedPrev = stored;
      continue;
    }
    if (storedPrev !== expectedPrev) {
      failBroken(Number(row.id), stored, computed, storedPrev, expectedPrev);
    }
    if (stored !== computed) {
      failBroken(Number(row.id), stored, computed, storedPrev, expectedPrev);
    }
    expectedPrev = stored;
    if (seenMarker) afterBreak += 1;
  }

  if (breakpoints > 0) {
    console.error(`共发现 ${breakpoints} 处断点，审计链校验不通过`);
    console.log(`断点之后的记录校验通过：${afterBreak} 条`);
    process.exit(1);
  }
  console.log(`哈希链校验通过：核了 ${rows.length} 条审计记录`);
  process.exit(0);
}

main();
