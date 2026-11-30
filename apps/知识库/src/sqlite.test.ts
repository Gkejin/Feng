import { describe, expect, it } from 'vitest';
import { 打开索引数据库, 查询关键词, 写入块索引 } from './sqlite.ts';

describe('SQLite FTS5 trigram', () => {
  it('建表、写入中文块，并用 trigram 查到连续中文片段', () => {
    const { db, 建表结果 } = 打开索引数据库(':memory:');
    try {
      expect(建表结果.扩展已加载).toBe(false);
      写入块索引(db, {
        块标识: 'test.md:1-2',
        文件路径: 'test.md',
        相对路径: 'test.md',
        范围: '测试',
        标题: '知识库',
        标题层级: 1,
        标题路径: '["知识库"]',
        起始行: 1,
        结束行: 2,
        内容: '本地知识库用 trigram 检索中文。',
        修改时间毫秒: 1000,
        修改时间: '2026-11-23T00:00:00.000Z',
        文件大小: 100,
      });
      const 命中 = 查询关键词(db, '知识库');
      expect(命中).toHaveLength(1);
      expect(命中[0]?.内容).toContain('知识库');
    } finally {
      db.close();
    }
  });

  it('能开启扩展加载能力，可选扩展不存在时回退到内置 FTS5', () => {
    const { db, 建表结果 } = 打开索引数据库(':memory:', '不存在的扩展.so');
    try {
      expect(建表结果.扩展已加载).toBe(false);
      expect(db.isOpen).toBe(true);
    } finally {
      db.close();
    }
  });
});
