-- M13 安全补项 1：审计表加哈希链（prev_hash / row_hash），让「改掉或删掉中间一条」能被查出来。
-- 做法参照 AWS CloudTrail 的日志完整性校验与 Crosby & Wallach 的哈希链，
-- 出处见 项目知识库/调研资料/M8到M14风险预读.md M13-A4 的做法出处。
--
-- 本次迁移做三件事：加两列、把已有旧记录按 id 顺序补算出哈希、review 完把 M7 的防改触发器原样建回。
--
-- 为什么要先删触发器：M7 的 audit_no_update / audit_no_delete 是 BEFORE UPDATE/DELETE 无条件 RAISE(ABORT)，
-- 补算旧记录的哈希必须 UPDATE audit，不先删就一行都补不了。删触发器 + 补算 + 建回触发器
-- 都在 openStore 的同一个事务里（packages/store/src/db.ts 的 BEGIN IMMEDIATE / COMMIT），
-- 补算失败会整段回滚，不会留下「触发器没了、哈希也没补上」的中间态。
--
-- 为什么补算要调 audit_row_hash()：SQLite 没有内置 SHA-256，纯 SQL 算不出来。
-- openStore 在跑迁移前用 node:crypto 注册了这个 SQL 函数，算法唯一实现在
-- packages/store/audit-chain.cjs（与写入路径、audit:verify/audit:export 共用同一份）。
--
-- 注意：row_hash 的口径由 audit-chain.cjs 定义，这里只是把同样的口径喂进 SQL，
-- 改口径必须三处一起改，否则 audit:verify 会把正常记录判成断链。

ALTER TABLE audit ADD COLUMN prev_hash TEXT NOT NULL DEFAULT '0000000000000000000000000000000000000000000000000000000000000000';
ALTER TABLE audit ADD COLUMN row_hash TEXT NOT NULL DEFAULT '';

DROP TRIGGER IF EXISTS audit_no_update;
DROP TRIGGER IF EXISTS audit_no_delete;

-- 按 id 顺序补算：第一条的 prev_hash 是 64 个 0，之后每条取上一条算出的 row_hash。
-- 递归 CTE 用 ROW_NUMBER() 当链条序号，逐级把「上一条的哈希」带下来，
-- 最后一次性 UPDATE ... FROM 写回，避免逐行子查询反复扫全表。
WITH RECURSIVE legacy AS (
  SELECT id, task_id, approval_id, kind, actor, payload, created_at,
         ROW_NUMBER() OVER (ORDER BY id) AS seq
  FROM audit
),
sealed(seq, id, prev_hash, row_hash) AS (
  SELECT seq, id, '0000000000000000000000000000000000000000000000000000000000000000',
         audit_row_hash(
           '0000000000000000000000000000000000000000000000000000000000000000',
           id, created_at, task_id, approval_id, kind, actor, payload
         )
  FROM legacy WHERE seq = 1
  UNION ALL
  SELECT l.seq, l.id, s.row_hash,
         audit_row_hash(s.row_hash, l.id, l.created_at, l.task_id, l.approval_id, l.kind, l.actor, l.payload)
  FROM sealed s JOIN legacy l ON l.seq = s.seq + 1
)
UPDATE audit SET prev_hash = sealed.prev_hash, row_hash = sealed.row_hash
FROM sealed WHERE audit.id = sealed.id;

-- 原样建回 M7 的两个触发器（定义与 003-audit.sql 完全一致）。
CREATE TRIGGER IF NOT EXISTS audit_no_update
BEFORE UPDATE ON audit
BEGIN
  SELECT RAISE(ABORT, 'audit is append-only');
END;

CREATE TRIGGER IF NOT EXISTS audit_no_delete
BEFORE DELETE ON audit
BEGIN
  SELECT RAISE(ABORT, 'audit is append-only');
END;
