-- M7 审批对象绑定：原始命令、路径集合、工作副本的 SHA-256 随审批对象一起落库。
-- 审批对象需要可追溯；这张表只由审批服务写入，执行前重算哈希不一致就打回待批。
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL,
  command TEXT NOT NULL,
  paths TEXT NOT NULL,
  work_copy TEXT NOT NULL,
  command_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS approvals_task_id_idx ON approvals (task_id);
