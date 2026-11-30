-- M18 工作副本备注：给每个工作副本写一句状态备注。
ALTER TABLE worktrees ADD COLUMN note TEXT NOT NULL DEFAULT '';
