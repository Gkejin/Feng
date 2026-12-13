import { describe, expect, it } from 'vitest';

import * as sqliteModule from '../../apps/知识库/src/sqlite.ts';

const sqlite = sqliteModule;

function 索引(
  条目: { id: string; path: string; title: string; text: string; headings?: string[] }[],
) {
  const { db } = sqlite.打开索引数据库(':memory:');
  for (const item of 条目) {
    sqlite.写入块索引(db, {
      块标识: item.id,
      文件路径: item.path,
      相对路径: item.path,
      范围: '测试',
      标题: item.title,
      标题层级: 2,
      标题路径: JSON.stringify(item.headings ?? [item.title]),
      标题路径文本: (item.headings ?? [item.title]).join(' > '),
      起始行: 1,
      结束行: 5,
      内容: item.text,
      修改时间毫秒: 0,
      修改时间: '',
      文件大小: 0,
    });
  }
  return db;
}

describe('资料库长问句字面检索（SQLite 索引层）', () => {
  it('没有空格的长中文问句整句短语为 0 时，词项 OR 召回并命中目标', () => {
    const db = 索引([
      {
        id: '无关',
        path: '调研/其它.md',
        title: '随手记',
        text: '换版偶尔提到风.exe，等待时间说得很长',
      },
      {
        id: '目标',
        path: '记忆/验收/测试与挑刺.md',
        title: '什么时候测、什么时候打包',
        headings: ['测试与挑刺', '什么时候测、什么时候打包'],
        text: '换版一律走命令行 <便携根>风.exe --更新：查新版、备好、交启动器换版一步做完；换版不等用户点头，换完照常自己验收。',
      },
    ]);
    try {
      const rows = sqlite.搜索块(db, '风换版时风没开怎么办，风.exe --更新 的步骤和要等多久', 5);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0]?.块标识).toBe('目标');
      // 按词兜底召回的命中要带弱标记，插件扩词只数强命中。
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.弱命中 === true)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('短语原样命中是强命中，不带弱标记', () => {
    const db = 索引([
      { id: '中', path: '甲.md', title: '任务中心', text: '任务中心派活机制写在任务中心这一节' },
      { id: '不中', path: '乙.md', title: '无关', text: '这里是别的内容' },
    ]);
    try {
      const rows = sqlite.搜索块(db, '任务中心', 5);
      expect(rows.map((row) => row.块标识)).toEqual(['中']);
      expect(rows[0]?.弱命中).not.toBe(true);
    } finally {
      db.close();
    }
  });

  it('短词查询精确度不降，仍是 instr 包含语义', () => {
    const db = 索引([
      { id: '中', path: '甲.md', title: '额度上限', text: '额度超限说明' },
      { id: '不中', path: '乙.md', title: '无关', text: '这里是别的内容' },
    ]);
    try {
      expect(sqlite.搜索块(db, '额度', 10).map((row) => row.块标识)).toEqual(['中']);
    } finally {
      db.close();
    }
  });

  it('搜不存在的词回 0 条，不把无关块当弱命中塞回来', () => {
    const db = 索引([
      { id: '甲', path: '甲.md', title: '随手记', text: '今天天气不错。' },
      { id: '乙', path: '乙.md', title: '另一条', text: '别的内容。' },
    ]);
    try {
      expect(sqlite.搜索块(db, 'xyzzy_nonexistent', 200)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('库里没有的词：只沾上词内碎片也回 0 条', () => {
    const db = 索引([
      {
        id: '交付',
        path: '记忆/验收/交付核验.md',
        title: '交付核验',
        text: '这条规则不存在例外，存在就按交付核验走。',
      },
      {
        id: '规则',
        path: '记忆/规则/规则细则.md',
        title: '规则细则',
        text: '不存在的写法一律拒收，存在争议的写进细则。',
      },
    ]);
    try {
      // 「不存在」「不存」库里都有，但这句问句本身库里没有：回 0 条，不凑无关段。
      expect(sqlite.搜索块(db, 'xyzzy_nonexistent_词不存在qq', 200)).toEqual([]);
      expect(sqlite.搜索块(db, 'zzqqxxyyww', 200)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('几万块的库：一句库里没有的词 3 秒内回 0 条', () => {
    const 条目 = [];
    for (let 序 = 0; 序 < 20000; 序 += 1) {
      条目.push({
        id: '块' + 序,
        path: '资料/笔记' + (序 % 500) + '.md',
        title: '笔记 ' + (序 % 500),
        text: '这条规则不存在例外，存在就按流程走；派活、验收和复审都记在这一段里，交接时照抄。',
      });
    }
    const db = 索引(条目);
    try {
      const 起 = Date.now();
      expect(sqlite.搜索块(db, 'xyzzy_nonexistent_词不存在qq', 200)).toEqual([]);
      expect(Date.now() - 起).toBeLessThan(3000);
      // 截止时间已经过了就当场回空。
      expect(sqlite.搜索块(db, '派活 验收 复审', 20, {}, Date.now() - 1)).toEqual([]);
    } finally {
      db.close();
    }
  }, 120_000);

  it('短词加长词混搜：不含短词的块不算强命中', () => {
    const db = 索引([
      { id: '只有长词', path: '甲.md', title: '任务中心', text: 'taskcenter dispatch' },
      { id: '两个都有', path: '乙.md', title: '任务中心', text: 'ab taskcenter 派活' },
    ]);
    try {
      const 强命中 = sqlite.搜索块(db, 'ab taskcenter', 10);
      expect(强命中.map((row) => row.块标识)).toEqual(['两个都有']);
      expect(强命中[0]?.弱命中).not.toBe(true);
      // 短词补验滤完为空就落回按词召回，落回的命中带弱标记，插件照样走扩词补搜。
      const 落回 = sqlite.搜索块(db, 'zz taskcenter', 10);
      expect(new Set(落回.map((row) => row.块标识))).toEqual(new Set(['只有长词', '两个都有']));
      expect(落回.every((row) => row.弱命中 === true)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('高频字不占满前几条，标题命中词多的段排前', () => {
    const db = 索引([
      { id: '高频', path: '甲.md', title: '无关', text: '风 '.repeat(200) },
      {
        id: '目标',
        path: '方案/派活/任务中心.md',
        title: '任务中心派活机制',
        headings: ['任务中心', '派活机制'],
        text: '任务中心怎么派活，机制写在派活这一节',
      },
    ]);
    try {
      const rows = sqlite.搜索块(db, '任务中心怎么派活 机制', 2);
      expect(rows[0]?.块标识).toBe('目标');
      expect(rows.map((row) => row.块标识)).not.toContain('高频');
    } finally {
      db.close();
    }
  });
});
