/**
 * M13 安全补项 1：audit:export —— 把审计表导成 JSON Lines 只读文件，并给出文件级校验和。
 *
 * 每行一条记录，带上 prev_hash / row_hash 两个链上哈希，拿去别处能自己重算复核；
 * 导出文件本身设成只读，旁边再写一个同名 .sha256 放着整个文件的 SHA-256，
 * 这样「拿去之后被改过」也能查出来（思路同 CloudTrail 把日志和摘要文件分开存）。
 *
 * 用法：node scripts/audit-export.mjs [--db <数据库路径>] [--out <导出文件>]
 *   不传 --db 就用应用默认的设置库（规则见 scripts/lib/audit-cli.mjs）；
 *   不传 --out 则导出到 <数据库同目录>/audit-export.jsonl。
 * 退出码：0 = 导出成功；1 = 库打不开、参数不对或写文件失败。
 */
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs, resolveDefaultDbPath } from './lib/audit-cli.mjs';

const SELECT_ROWS =
  'SELECT id, task_id, approval_id, kind, actor, payload, created_at, prev_hash, row_hash FROM audit ORDER BY id ASC';

/** 只读位：Windows 上 chmod 只认写位，去掉 0o222 就是只读文件。 */
const READ_ONLY_MODE = 0o444;

/**
 * 把库里的一行转成导出对象：payload 还原成对象，哈希两列原样带上。
 * @param {Record<string, unknown>} row
 * @returns {Record<string, unknown>}
 */
function toExportLine(row) {
  let payload = {};
  try {
    const parsed = JSON.parse(String(row.payload));
    payload = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    // payload 不是合法 JSON 时按空对象导出，正文已经没法还原，哈希列仍能验出被改过。
  }
  return {
    id: Number(row.id),
    task_id: String(row.task_id),
    approval_id: String(row.approval_id),
    kind: String(row.kind),
    actor: String(row.actor),
    payload,
    created_at: Number(row.created_at),
    prev_hash: String(row.prev_hash),
    row_hash: String(row.row_hash),
  };
}

function main() {
  let dbPath;
  let outPath;
  try {
    const args = parseArgs(process.argv.slice(2), ['db', 'out'], 'export');
    dbPath = args['db'] ?? resolveDefaultDbPath();
    outPath = args['out'] ?? join(dirname(dbPath), 'audit-export.jsonl');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  if (!existsSync(dbPath)) {
    console.error(`找不到数据库：${dbPath}`);
    process.exit(1);
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  let lines;
  try {
    lines = db
      .prepare(SELECT_ROWS)
      .all()
      .map((row) => JSON.stringify(toExportLine(row)));
  } finally {
    db.close();
  }

  const body = lines.length === 0 ? '' : `${lines.join('\n')}\n`;
  // 上一轮导出是只读的，直接 writeFile 会失败，先放开写位再删掉。
  if (existsSync(outPath)) {
    chmodSync(outPath, 0o666);
    rmSync(outPath);
  }
  writeFileSync(outPath, body, 'utf8');
  chmodSync(outPath, READ_ONLY_MODE);

  // 校验和跟着导出文件走：单独一个 .sha256，内容就是导出文件的 SHA-256。
  const checksumPath = `${outPath}.sha256`;
  const digest = createHash('sha256').update(readFileSync(outPath)).digest('hex');
  if (existsSync(checksumPath)) {
    chmodSync(checksumPath, 0o666);
    rmSync(checksumPath);
  }
  writeFileSync(checksumPath, `${digest}\n`, 'utf8');

  console.log(`导出 ${lines.length} 条审计记录到 ${outPath}（只读）`);
  console.log(`文件 SHA-256 ${digest}`);
  console.log(`校验和写到 ${checksumPath}`);
  process.exit(0);
}

main();
