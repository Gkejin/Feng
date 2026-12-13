import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { 取向量扩展路径 } from './嵌入.ts';
import {
  打开索引数据库,
  查询关键词,
  写入块索引,
  问句词项,
  写入索引状态,
  读取索引状态,
  清除当前向量规格,
  登记当前向量规格,
  搜索块,
  统计块数,
  统计文件数,
  向量模型状态键,
  向量维度状态键,
} from './sqlite.ts';
import type { 索引行 } from './sqlite.ts';

const 扩展路径 = await 取向量扩展路径();
afterEach(() => {
  清除当前向量规格();
});

function 写块(db: ReturnType<typeof 打开索引数据库>['db'], 覆盖: Partial<索引行> = {}): void {
  写入块索引(db, {
    块标识: 'a.md:1-2',
    文件路径: '数据/我的/a.md',
    相对路径: '数据/我的/a.md',
    范围: '测试',
    标题: '额度上限',
    标题层级: 1,
    标题路径: '["额度上限"]',
    起始行: 1,
    结束行: 2,
    内容: '额度上限的细则说明。',
    修改时间毫秒: 1000,
    修改时间: '2026-11-23T00:00:00.000Z',
    文件大小: 100,
    ...覆盖,
  });
}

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
      expect(命中[0]?.弱命中).not.toBe(true);
    } finally {
      db.close();
    }
  });

  it('查询词带括号、未闭合引号和星号时不抛 FTS5 语法错，仍能命中', () => {
    const { db } = 打开索引数据库(':memory:');
    try {
      写块(db, {
        块标识: '括号:1-2',
        相对路径: '数据/括号.md',
        文件路径: '数据/括号.md',
        标题: '提醒 (foo)',
        内容: '什么 (foo) 是什么意思？提醒事项 (foo) 的处理办法。',
      });
      写块(db, {
        块标识: '引号:1-2',
        相对路径: '数据/引号.md',
        文件路径: '数据/引号.md',
        标题: '"引号 要成对',
        内容: '他说"引号 必须成对出现。',
      });
      写块(db, {
        块标识: '记忆:1-2',
        相对路径: '数据/记忆.md',
        文件路径: '数据/记忆.md',
        标题: '记忆规则',
        内容: '第 (一) 记忆规则：别忘了。',
      });
      写块(db, {
        块标识: '星号:1-2',
        相对路径: '数据/星号.md',
        文件路径: '数据/星号.md',
        标题: '通配写法',
        内容: '通配用星*号 表示任意字符。',
      });

      // 长词走 FTS5 MATCH，进 MATCH 前已包装成短语，不再抛 fts5: syntax error。
      expect(查询关键词(db, '(一) 记忆规则').map((行) => 行.块标识)).toEqual(['记忆:1-2']);
      expect(查询关键词(db, '星*号').map((行) => 行.块标识)).toEqual(['星号:1-2']);
      expect(() => 查询关键词(db, '引号 成对')).not.toThrow();
      expect(() => 查询关键词(db, '什么 (foo)')).not.toThrow();
      expect(() => 查询关键词(db, '"引号')).not.toThrow();

      // 短词走 LIKE 兜底，同样不抛错且能命中。
      expect(() => 搜索块(db, '什么 (foo)')).not.toThrow();
      expect(搜索块(db, '什么 (foo)').map((行) => 行.块标识)).toEqual(['括号:1-2']);
      expect(() => 搜索块(db, '"引号')).not.toThrow();
      expect(搜索块(db, '"引号').map((行) => 行.块标识)).toEqual(['引号:1-2']);
      expect(搜索块(db, '(一) 记忆规则').map((行) => 行.块标识)).toEqual(['记忆:1-2']);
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

  it('写入时补齐目录、标题路径文本和标签，读回时带标签数组', () => {
    const { db } = 打开索引数据库(':memory:');
    try {
      写块(db, {
        相对路径: '项目/归档/旧额度.md',
        文件路径: '项目/归档/旧额度.md',
        标题路径: '["额度上限","细则"]',
        标签: '["财务","额度"]',
      });
      const 命中 = 查询关键词(db, '额度上限');
      expect(命中).toHaveLength(1);
      expect(命中[0]?.相对目录).toBe('项目/归档');
      expect(命中[0]?.标题路径文本).toBe('额度上限 > 细则');
      expect(命中[0]?.标签).toBe('["财务","额度"]');
      expect(命中[0]?.标签列表).toEqual(['财务', '额度']);
    } finally {
      db.close();
    }
  });

  it('按目录前缀、标题路径关键词、标签筛选，组合时取交集', () => {
    const { db } = 打开索引数据库(':memory:');
    try {
      写块(db, {
        块标识: '正常:1-2',
        相对路径: '数据/我的/a.md',
        文件路径: '数据/我的/a.md',
        标题路径文本: '额度上限 > 细则',
        标签: '["财务","额度"]',
        标签列表: ['财务', '额度'],
        内容: '额度上限说明',
      });
      写块(db, {
        块标识: '归档:1-2',
        相对路径: '数据/归档/b.md',
        文件路径: '数据/归档/b.md',
        标题: '额度上限（作废）',
        标题路径文本: '旧额度',
        标签: '["财务"]',
        标签列表: ['财务'],
        内容: '额度上限说明',
      });
      写块(db, {
        块标识: '其它:1-2',
        相对路径: '其它/c.md',
        文件路径: '其它/c.md',
        标题路径文本: '额度上限',
        标签: '["人事"]',
        标签列表: ['人事'],
        内容: '额度上限说明',
      });
      const 全部 = 搜索块(db, '额度', 20).map((行) => 行.块标识);
      expect(全部).toHaveLength(3);
      expect(搜索块(db, '额度', 20, { 目录前缀: '数据' }).map((行) => 行.块标识)).toEqual([
        '正常:1-2',
        '归档:1-2',
      ]);
      expect(搜索块(db, '额度', 20, { 标题关键词: '细则' }).map((行) => 行.块标识)).toEqual([
        '正常:1-2',
      ]);
      expect(搜索块(db, '额度', 20, { 标签名: '财务' }).map((行) => 行.块标识)).toEqual([
        '正常:1-2',
        '归档:1-2',
      ]);
      expect(
        搜索块(db, '额度', 20, {
          目录前缀: '数据',
          标题关键词: '细则',
          标签名: '财务',
        }).map((行) => 行.块标识),
      ).toEqual(['正常:1-2']);
    } finally {
      db.close();
    }
  });

  it('长中文问句整句短语为 0 时按词项召回，标题命中的换版那节排最前', () => {
    const { db } = 打开索引数据库(':memory:');
    try {
      写块(db, {
        块标识: '方案',
        相对路径: '经验/方案库/便携版一键更新怎么做.md',
        文件路径: '经验/方案库/便携版一键更新怎么做.md',
        标题: '六、换版本与退回',
        内容: '正常换版本走命令行，更新时准备差量包',
      });
      写块(db, {
        块标识: '换版',
        相对路径: '记忆/验收/测试与挑刺.md',
        文件路径: '记忆/验收/测试与挑刺.md',
        标题: '什么时候测、什么时候打包',
        标题路径文本: '测试与挑刺 > 什么时候测、什么时候打包',
        内容: '换版一律走命令行 <便携根>风.exe --更新：查新版、备好、交启动器换版一步做完；换版不等用户点头，换完照常自己验收。',
      });
      const 命中 = 搜索块(db, '风换版时风没开怎么办，风.exe --更新 的步骤和要等多久', 5);
      expect(命中.length).toBeGreaterThan(0);
      expect(命中.map((行) => 行.块标识)).toContain('换版');
      // 兜底召回的命中带弱标记，和短语原样命中的强命中区分开。
      expect(命中.every((行) => 行.弱命中 === true)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('搜不存在的词回 0 条，不拿无关块凑数', () => {
    const { db } = 打开索引数据库(':memory:');
    try {
      写块(db, {
        块标识: '甲:1-2',
        相对路径: '甲.md',
        文件路径: '甲.md',
        标题: '随手记',
        内容: '今天天气不错。',
      });
      写块(db, {
        块标识: '乙:1-2',
        相对路径: '乙.md',
        文件路径: '乙.md',
        标题: '另一条',
        内容: '别的内容。',
      });
      expect(搜索块(db, 'xyzzy_nonexistent')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('库里没有的词：只剩词内碎片对得上时也回 0 条，不拿碎片凑几段不相干的', () => {
    const { db } = 打开索引数据库(':memory:');
    try {
      写块(db, {
        块标识: '交付核验:1-2',
        相对路径: '记忆/验收/交付核验.md',
        文件路径: '记忆/验收/交付核验.md',
        标题: '交付核验',
        内容: '这条规则不存在例外，存在就按交付核验走。',
      });
      写块(db, {
        块标识: '规则细则:1-2',
        相对路径: '记忆/规则/规则细则.md',
        文件路径: '记忆/规则/规则细则.md',
        标题: '规则细则',
        内容: '不存在的写法一律拒收，存在争议的写进细则。',
      });
      // 「词不存在」里的「不存在」「不存」库里都有，可这句问句本身库里没有：回 0 条。
      expect(搜索块(db, 'xyzzy_nonexistent_词不存在qq', 200)).toEqual([]);
      expect(搜索块(db, 'zzqqxxyyww', 200)).toEqual([]);
      // 库里有的话照样命中，不是把短问句一起掐掉。
      expect(
        搜索块(db, '不存在', 200)
          .map((行) => 行.块标识)
          .sort(),
      ).toEqual(['交付核验:1-2', '规则细则:1-2']);
    } finally {
      db.close();
    }
  });

  it('几万块的库：一句库里没有的词在截止时间内回 0 条，到点就停手', () => {
    const { db } = 打开索引数据库(':memory:');
    try {
      db.exec('BEGIN');
      for (let 序 = 0; 序 < 20000; 序 += 1) {
        写块(db, {
          块标识: '块' + 序 + ':1-2',
          相对路径: '资料/笔记' + (序 % 500) + '.md',
          文件路径: '资料/笔记' + (序 % 500) + '.md',
          标题: '笔记 ' + (序 % 500),
          内容: '这条规则不存在例外，存在就按流程走；派活、验收和复审都记在这一段里，交接时照抄。',
        });
      }
      db.exec('COMMIT');
      const 起 = Date.now();
      expect(搜索块(db, 'xyzzy_nonexistent_词不存在qq')).toEqual([]);
      expect(Date.now() - 起).toBeLessThan(3000);
      // 截止时间已经过了就当场回空，不在超时之后接着扫库。
      expect(搜索块(db, '派活 验收 复审', 20, {}, Date.now() - 1)).toEqual([]);
    } finally {
      db.close();
    }
  }, 120_000);

  it('短词加长词混搜：不含短词的块不当强命中，滤空落回按词召回', () => {
    const { db } = 打开索引数据库(':memory:');
    try {
      写块(db, {
        块标识: '只有长词',
        相对路径: '甲.md',
        文件路径: '甲.md',
        标题: '任务中心',
        内容: 'taskcenter dispatch',
      });
      写块(db, {
        块标识: '两个都有',
        相对路径: '乙.md',
        文件路径: '乙.md',
        标题: '任务中心',
        内容: 'ab taskcenter 派活',
      });
      // 短词 ab 在 trigram 里没有三字组，MATCH 会静默忽略它；补验后只剩真含 ab 的块。
      const 强命中 = 搜索块(db, 'ab taskcenter', 10);
      expect(强命中.map((行) => 行.块标识)).toEqual(['两个都有']);
      expect(强命中[0]?.弱命中).not.toBe(true);
      // 补验滤完为空就落回按词召回，落回的命中带弱标记，插件扩词补搜不会被跳过。
      const 落回 = 搜索块(db, 'zz taskcenter', 10);
      expect(new Set(落回.map((行) => 行.块标识))).toEqual(new Set(['只有长词', '两个都有']));
      expect(落回.every((行) => 行.弱命中 === true)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('长问句按词项召回时高频单字不占满前几条', () => {
    const { db } = 打开索引数据库(':memory:');
    try {
      写块(db, {
        块标识: '高频',
        相对路径: '高频.md',
        文件路径: '高频.md',
        标题: '随手记',
        内容: '风 '.repeat(200),
      });
      写块(db, {
        块标识: '看门狗',
        相对路径: '方案/看门狗.md',
        文件路径: '方案/看门狗.md',
        标题: '看门狗首包超时重发',
        内容: '命令行看门狗首包超时重发怎么配置',
      });
      const 命中 = 搜索块(db, '风命令行 看门狗 首包超时 重发 方案', 2);
      expect(命中.map((行) => 行.块标识)).toContain('看门狗');
      expect(命中[0]?.块标识).toBe('看门狗');
    } finally {
      db.close();
    }
  });

  it('问句切词留代码标识和二字词、去套话', () => {
    const { 检索词, 短词, 短语 } = 问句词项('风换版时风没开怎么办，风.exe --更新 的步骤和要等多久');
    expect(短语).toContain('风.exe--更新');
    expect(检索词).toContain('update'.replace('update', 'exe'));
    expect(短词).toContain('换版');
    expect(短词.some((词) => 词.includes('怎么'))).toBe(false);
  });
  it('作废和归档路径的块排在正常结果后面', () => {
    const { db } = 打开索引数据库(':memory:');
    try {
      写块(db, {
        块标识: '正常',
        文件路径: '数据/我的/a.md',
        标题: '额度上限',
        内容: '额度上限说明',
      });
      写块(db, {
        块标识: '归档',
        文件路径: '数据/归档/b.md',
        标题: '额度上限',
        内容: '额度上限说明',
      });
      写块(db, {
        块标识: '作废',
        文件路径: '数据/我的/c.md',
        标题: '额度上限（作废）',
        内容: '额度上限说明',
      });
      const 命中 = 搜索块(db, '额度', 20);
      expect(命中.map((行) => 行.块标识)).toEqual(['正常', '归档', '作废']);
    } finally {
      db.close();
    }
  });

  it('长问句按词项召回时高频单字不占满前几条', () => {
    const { db } = 打开索引数据库(':memory:');
    try {
      写块(db, {
        块标识: '高频',
        相对路径: '高频.md',
        文件路径: '高频.md',
        标题: '随手记',
        内容: '风 '.repeat(200),
      });
      写块(db, {
        块标识: '看门狗',
        相对路径: '方案/看门狗.md',
        文件路径: '方案/看门狗.md',
        标题: '看门狗首包超时重发',
        内容: '命令行看门狗首包超时重发怎么配置',
      });
      const 命中 = 搜索块(db, '风命令行 看门狗 首包超时 重发 方案', 2);
      expect(命中.map((行) => 行.块标识)).toContain('看门狗');
      expect(命中[0]?.块标识).toBe('看门狗');
    } finally {
      db.close();
    }
  });

  it('旧库打开时自动补齐新列，并清空块与文件让增量索引重建', () => {
    const 目录 = mkdtempSync(join(tmpdir(), 'pa-sqlite-'));
    try {
      const 数据库路径 = join(目录, 'index.sqlite');
      {
        const { db } = 打开索引数据库(数据库路径);
        db.exec('DROP TABLE 块');
        db.exec(
          [
            'CREATE VIRTUAL TABLE 块 USING fts5(',
            '  块标识 UNINDEXED, 文件路径 UNINDEXED, 相对路径 UNINDEXED, 范围 UNINDEXED,',
            '  标题, 标题层级 UNINDEXED, 标题路径 UNINDEXED, 起始行 UNINDEXED, 结束行 UNINDEXED,',
            "  内容, 修改时间毫秒 UNINDEXED, 修改时间 UNINDEXED, 文件大小 UNINDEXED, tokenize='trigram'",
            ');',
          ].join('\n'),
        );
        db.exec(
          "INSERT INTO 块(块标识, 文件路径, 相对路径, 范围, 标题, 内容) VALUES('old:1-2','old.md','old.md','测试','旧块','旧内容')",
        );
        db.close();
      }
      {
        const { db } = 打开索引数据库(数据库路径);
        try {
          const 列 = db
            .prepare('PRAGMA table_info(块)')
            .all()
            .map((行) => String(行.name));
          expect(列).toContain('相对目录');
          expect(列).toContain('标题路径文本');
          expect(列).toContain('标签');
          expect(统计块数(db)).toBe(0);
          expect(统计文件数(db)).toBe(0);
        } finally {
          db.close();
        }
      }
    } finally {
      rmSync(目录, { recursive: true, force: true });
    }
  });

  it('别的连接持写锁建索引时开库等锁，不直接报忙，并读到它写下的行', async () => {
    const 目录 = mkdtempSync(join(tmpdir(), 'pa-sqlite-锁-'));
    const 数据库路径 = join(目录, 'index.sqlite');
    // 同一线程里同步开库会把释放锁的回调也堵住，所以持锁方放 Worker：它建好文件表、
    // BEGIN IMMEDIATE 写一行，通知主线程已拿锁，等主线程放行再 COMMIT。
    // 放锁时机听主线程的信号，不靠「等 300 毫秒」这种墙钟时间：全量单测并发时持锁线程会被拖慢，
    // 它晚提交几百毫秒，开库这边 3 秒等锁就用满，偶发 database is locked。
    const 通知 = new Int32Array(new SharedArrayBuffer(8));
    const worker = new Worker(
      `
      const { DatabaseSync } = require('node:sqlite');
      const { workerData } = require('node:worker_threads');
      const db = new DatabaseSync(workerData.数据库路径);
      db.exec('PRAGMA journal_mode = WAL');
      db.exec(
        'CREATE TABLE IF NOT EXISTS 文件 (路径 TEXT PRIMARY KEY, 相对路径 TEXT NOT NULL,' +
          ' 范围 TEXT NOT NULL, 修改时间毫秒 REAL NOT NULL, 修改时间 TEXT NOT NULL, 大小 INTEGER NOT NULL)',
      );
      db.exec('BEGIN IMMEDIATE');
      db.prepare(
        'INSERT INTO 文件(路径, 相对路径, 范围, 修改时间毫秒, 修改时间, 大小) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('数据/持锁方.md', '数据/持锁方.md', '测试', 1000, '2026-11-23T00:00:00.000Z', 100);
      Atomics.store(workerData.通知, 0, 1);
      Atomics.notify(workerData.通知, 0);
      Atomics.wait(workerData.通知, 1, 0, 60000);
      db.exec('COMMIT');
      db.close();
      `,
      { eval: true, workerData: { 数据库路径, 通知 } },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        const 轮询 = setInterval(() => {
          if (Atomics.load(通知, 0) === 1) {
            clearInterval(轮询);
            resolve();
          }
        }, 5);
        worker.once('error', (错误: unknown) => {
          clearInterval(轮询);
          reject(错误 instanceof Error ? 错误 : new Error(String(错误)));
        });
      });
      // 第一步：锁一直被持着，开库要等满等锁时长（sqlite.ts 里 3 秒）才报忙，不能一碰锁就抛。
      const 开始 = Date.now();
      let 报错: unknown;
      try {
        打开索引数据库(数据库路径);
      } catch (错误) {
        报错 = 错误;
      }
      const 等锁毫秒 = Date.now() - 开始;
      expect(报错 instanceof Error ? 报错.message : String(报错)).toContain('database is locked');
      // 3 秒等锁留 500 毫秒余量；并发下只会等得更久，不会更短。
      expect(等锁毫秒).toBeGreaterThanOrEqual(2500);

      // 第二步：放行提交、锁放开后再开库，要成功并读到持锁方写下的行。
      Atomics.store(通知, 1, 1);
      Atomics.notify(通知, 1);
      await new Promise<void>((resolve, reject) => {
        worker.once('exit', () => resolve());
        worker.once('error', (错误: unknown) => {
          reject(错误 instanceof Error ? 错误 : new Error(String(错误)));
        });
      });
      const { db } = 打开索引数据库(数据库路径);
      try {
        expect(
          db
            .prepare('SELECT 路径 FROM 文件')
            .all()
            .map((行) => String(行['路径'])),
        ).toEqual(['数据/持锁方.md']);
      } finally {
        db.close();
      }
    } finally {
      await worker.terminate();
      try {
        rmSync(目录, { recursive: true, force: true });
      } catch {
        // 持锁方的连接还没关干净时 Windows 上删不掉；别让清理盖住真正的报错，留系统清理临时目录。
      }
    }
  }, 30_000);

  it.skipIf(扩展路径 === undefined)('模型名或维度变化时开库重建 vec0 表，维度不变时不重建', () => {
    const 目录 = mkdtempSync(join(tmpdir(), 'pa-sqlite-vec-'));
    try {
      const 数据库路径 = join(目录, 'index.sqlite');
      登记当前向量规格('模型甲', 512);
      {
        const { db } = 打开索引数据库(数据库路径, 扩展路径);
        写入索引状态(db, 向量模型状态键, '模型甲');
        db.close();
      }
      {
        const { db, 建表结果 } = 打开索引数据库(数据库路径, 扩展路径);
        expect(建表结果.向量表已重建).toBe(false);
        db.close();
      }

      登记当前向量规格('模型甲', 384);
      {
        const { db, 建表结果 } = 打开索引数据库(数据库路径, 扩展路径);
        expect(建表结果.向量表已重建).toBe(true);
        const 行 = db
          .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = '块向量'")
          .get();
        expect(String(行?.sql ?? '')).toContain('FLOAT[384]');
        expect(读取索引状态(db, 向量维度状态键)).toBe('384');
        expect(读取索引状态(db, 向量模型状态键)).toBe('模型甲（待重建）');
        写入索引状态(db, 向量模型状态键, '模型甲');
        expect(读取索引状态(db, 向量模型状态键)).toBe('模型甲');
        db.close();
      }
      {
        const { db, 建表结果 } = 打开索引数据库(数据库路径, 扩展路径);
        expect(建表结果.向量表已重建).toBe(false);
        db.close();
      }

      登记当前向量规格('模型乙', 384);
      {
        const { db, 建表结果 } = 打开索引数据库(数据库路径, 扩展路径);
        expect(建表结果.向量表已重建).toBe(true);
        db.close();
      }
    } finally {
      rmSync(目录, { recursive: true, force: true });
    }
  });
});
