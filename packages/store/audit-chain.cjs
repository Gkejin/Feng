'use strict';
/**
 * 审计哈希链的唯一算法实现（M13 安全补项 1）。
 *
 * 做法参照 AWS CloudTrail 的日志完整性校验（每条记录带自己的哈希，哈希里含上一条的哈希，
 * 改动或删除中间一条都会让后面第一条对不上）与 Crosby & Wallach 的防篡改日志哈希链，
 * 逐条串起审计事件；
 *
 * 为什么单独抽成 .cjs：写入路径（apps/base/src/audit.ts，CommonJS）、迁移补算要用的
 * SQLite 函数（packages/store/src/db.ts，CommonJS）和两条命令行脚本（scripts/*.mjs，ESM）
 * 必须算同一个值，任何一处漂移都会让校验把正常记录判成断链，所以只留这一份实现。
 *
 * 哈希口径（改动即等于改变历史，必须同步改迁移与两条脚本）：
 *   canonical = JSON.stringify({ prev_hash, id, created_at, task_id, approval_id, kind, actor, payload })
 *   字段顺序固定为上面这个顺序；payload 用库里的原文（它本身就是一段 JSON 文本）。
 *   row_hash = SHA-256(canonical) 的 64 位小写十六进制。
 */
const { createHash } = require('node:crypto');

/** 第一条审计记录的 prev_hash：64 个 0，表示链的起点。 */
const GENESIS_PREV_HASH = '0'.repeat(64);

/**
 * 算一条审计记录的 row_hash。
 * @param {{ prevHash: string, id: number, createdAt: number, taskId: string,
 *   approvalId: string, kind: string, actor: string, payload: string }} input
 * @returns {string} 64 位小写十六进制 SHA-256
 */
function auditRowHash(input) {
  const canonical = JSON.stringify({
    prev_hash: input.prevHash,
    id: Number(input.id),
    created_at: Number(input.createdAt),
    task_id: input.taskId,
    approval_id: input.approvalId,
    kind: input.kind,
    actor: input.actor,
    payload: input.payload,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

module.exports = { GENESIS_PREV_HASH, auditRowHash };
