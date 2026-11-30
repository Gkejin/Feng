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
    if (storedPrev !== expectedPrev) {
      failBroken(Number(row.id), stored, computed, storedPrev, expectedPrev);
    }
    if (stored !== computed) {
      failBroken(Number(row.id), stored, computed, storedPrev, expectedPrev);
    }
    expectedPrev = stored;
  }

  console.log(`哈希链校验通过：核了 ${rows.length} 条审计记录`);
  process.exit(0);
}

main();
