-- 任务中心存档层：任务行和 meta 行加单调行版本 rev，按 rev 条件写（CAS），后写不覆盖先写；
-- 另加一行只增不减的序列号，发布时在事务里原子取号，两个进程同时发布不撞号。
-- 旧库无损升级：老行 rev 一律补 1。
ALTER TABLE task_center_tasks ADD COLUMN rev INTEGER NOT NULL DEFAULT 1;
ALTER TABLE task_center_meta ADD COLUMN rev INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS task_center_seq (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  value INTEGER NOT NULL DEFAULT 0
) STRICT;

INSERT OR IGNORE INTO task_center_seq (id, value) VALUES (1, 0);
