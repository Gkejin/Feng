-- 任务中心探测只看活跃件（走查 55）：
-- 1. 任务行的 rev 列是 019 后加的，排在 data 大字段后面；不建索引时取轻量戳（SUM(rev)）、按件重读
--    （SELECT id, rev）每一行都要顺着溢出页读完 data 才拿得到 rev，两千多件时一次几秒。
--    建 (id, rev) 覆盖索引后这两条只扫索引，不碰 data。
-- 2. 已结束的件挪进归档表：活跃表只剩没结束的和近期结束的，探测、重读、出视图都不再随历史件数涨。
--    data 原样搬（找回时原样搬回），view 存挪走那一刻给界面看的那份（已结束件是终态，不会再变）。
-- 3. 删对话、删小组要按会话、按小组删的几张表补上索引：外键检查和按会话删不再整表扫。
-- 旧库无损升级：只加索引和空表，不动已有的行；挪不挪由任务中心按规则分批做。
CREATE INDEX IF NOT EXISTS task_center_tasks_rev ON task_center_tasks (id, rev);

-- 小列在前、两个大字段放最后：只读状态、排序、戳的查询不用顺着溢出页读大字段。
CREATE TABLE IF NOT EXISTS task_center_archive (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  finished_at INTEGER NOT NULL,
  ord INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER NOT NULL,
  data TEXT NOT NULL,
  view TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS task_center_archive_finished
  ON task_center_archive (finished_at DESC, ord DESC);

CREATE INDEX IF NOT EXISTS messages_group_id_idx ON messages (group_id);
CREATE INDEX IF NOT EXISTS approvals_session_id_idx ON approvals (session_id);
CREATE INDEX IF NOT EXISTS approval_plans_session_id_idx ON approval_plans (session_id);
CREATE INDEX IF NOT EXISTS schedules_session_id_idx ON schedules (session_id);
