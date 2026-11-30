import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { 切分文件 } from './切块.ts';
import { 收集配置标记, 枚举待索引文件 } from './范围.ts';
import {
  打开索引数据库,
  读取文件记录,
  读取索引状态,
  删除文件索引,
  清空索引,
  统计块数,
  写入块索引,
  写入索引状态,
} from './sqlite.ts';
import type { 索引结果, 范围配置, 文件记录 } from './类型.ts';

export interface 索引选项 {
  数据库路径: string;
  配置: 范围配置;
  vec扩展路径?: string;
  全量?: boolean;
}

function 文件已变(
  当前: 文件记录,
  旧记录: { 修改时间毫秒: number; 大小: number } | undefined,
): boolean {
  return 旧记录?.修改时间毫秒 !== 当前.修改时间毫秒 || 旧记录?.大小 !== 当前.大小;
}

const 写文件语句 = [
  'INSERT INTO 文件(路径, 相对路径, 范围, 修改时间毫秒, 修改时间, 大小)',
  'VALUES (?, ?, ?, ?, ?, ?)',
].join('\n');

export function 建立索引(选项: 索引选项): 索引结果 {
  mkdirSync(dirname(选项.数据库路径), { recursive: true });
  const { db } = 打开索引数据库(选项.数据库路径, 选项.vec扩展路径);
  if (选项.全量 === true) 清空索引(db);
  const 结果: 索引结果 = {
    扫描文件数: 0,
    新增文件数: 0,
    更新文件数: 0,
    未变文件数: 0,
    删除文件数: 0,
    索引块数: 0,
  };
  try {
    const 配置标记 = 收集配置标记(选项.配置);
    const 范围已变 = 读取索引状态(db, '范围配置') !== 配置标记;
    const 当前文件表 = new Map<string, 文件记录>();
    const 待索引: 文件记录[] = [];
    for (const 文件 of 枚举待索引文件(选项.配置)) {
      结果.扫描文件数 += 1;
      当前文件表.set(文件.路径, 文件);
      待索引.push(文件);
    }
    const 旧文件表 = 读取文件记录(db);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [路径] of 旧文件表) {
        if (!当前文件表.has(路径)) {
          删除文件索引(db, 路径);
          结果.删除文件数 += 1;
        }
      }
      for (const 文件 of 待索引) {
        const 旧记录 = 旧文件表.get(文件.路径);
        if (范围已变 || 文件已变(文件, 旧记录)) {
          if (旧记录 !== undefined) 结果.更新文件数 += 1;
          else 结果.新增文件数 += 1;
          删除文件索引(db, 文件.路径);
          db.prepare(写文件语句).run(
            文件.路径,
            文件.相对路径,
            文件.范围,
            文件.修改时间毫秒,
            文件.修改时间,
            文件.大小,
          );
          for (const 块 of 切分文件(文件, 选项.配置.单块最多字数)) {
            写入块索引(db, {
              ...块,
              标题路径: JSON.stringify(块.标题路径),
            });
          }
        } else {
          结果.未变文件数 += 1;
        }
      }
      写入索引状态(db, '范围配置', 配置标记);
      db.exec('COMMIT');
    } catch (错误) {
      db.exec('ROLLBACK');
      throw 错误;
    }
    结果.索引块数 = 统计块数(db);
    return 结果;
  } finally {
    db.close();
  }
}
