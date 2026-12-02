-- 任务中心直写第 1 轮：记下哪些请求已经应用过，同一个请求重放时不再做第二遍。
CREATE TABLE IF NOT EXISTS task_center_applied (
  request_id TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
) STRICT;
