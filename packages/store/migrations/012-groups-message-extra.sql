-- 群时间线落盘：固定列之外的字段（轮次、工具调用细节、计划、发给谁、回的是哪张审批卡）整份存成 JSON。
ALTER TABLE messages ADD COLUMN extra TEXT NOT NULL DEFAULT '{}';
