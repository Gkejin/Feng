-- 审批卡和计划落盘：重启后还看得到最近定下的，没来得及批的标成已失效（提它的成员那一轮已经断了）。
-- 002 的 approvals 表本来就是给审批卡留的：补上卡在哪个成员会话里、整张卡；计划另放一张表。
ALTER TABLE approvals ADD COLUMN session_id TEXT NOT NULL DEFAULT '';
ALTER TABLE approvals ADD COLUMN card TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS approvals_updated_idx ON approvals (updated_at);

CREATE TABLE IF NOT EXISTS approval_plans (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  plan TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS approval_plans_updated_idx ON approval_plans (updated_at);
