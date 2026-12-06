import { readFileSync } from 'node:fs';
import type { 文件记录, 文本块 } from './类型.ts';

const 标题正则 = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

function 字数(文本: string): number {
  return [...文本].length;
}

function 是空行(行: string): boolean {
  return /^\s*$/u.test(行);
}

function 标题层级(标题路径: string[]): number {
  return 标题路径.length;
}

function 生成块(
  文件: 文件记录,
  标题路径: string[],
  标题: string,
  层级: number,
  区起始行: number,
  起始偏移: number,
  结束偏移: number,
  行数组: string[],
): 文本块 {
  const 内容 = 行数组.join('\n').trim();
  const 起始行 = 区起始行 + 起始偏移 + 1;
  const 结束行 = 区起始行 + 结束偏移 + 1;
  return {
    块标识: 文件.路径 + ':' + 起始行 + '-' + 结束行,
    文件路径: 文件.路径,
    相对路径: 文件.相对路径,
    范围: 文件.范围,
    标题,
    标题层级: 层级,
    标题路径: [...标题路径],
    起始行,
    结束行,
    内容,
    修改时间毫秒: 文件.修改时间毫秒,
    修改时间: 文件.修改时间,
    文件大小: 文件.大小,
  };
}

function 收集区(
  文件: 文件记录,
  标题路径: string[],
  当前标题: string,
  当前层级: number,
  区起始行: number,
  区行: string[],
  块: 文本块[],
  单块最多字数: number,
): void {
  if (区行.length === 0) return;
  let 段起始 = 0;
  let 段字数 = 0;
  let 末次非空行 = 区行.length - 1;
  while (末次非空行 >= 0 && 是空行(区行[末次非空行] ?? '')) 末次非空行 -= 1;
  if (末次非空行 < 0) return;

  for (let 序号 = 0; 序号 <= 末次非空行; 序号 += 1) {
    const 行 = 区行[序号] ?? '';
    const 本行字数 = 字数(行) + 1;
    const 候选字数 = 段字数 + 本行字数;
    const 空行可切 = 是空行(行) && 序号 > 段起始;
    if (候选字数 > 单块最多字数 || (空行可切 && 段字数 >= Math.ceil(单块最多字数 * 0.6))) {
      let 段结束 = 序号 - 1;
      while (段结束 >= 段起始 && 是空行(区行[段结束] ?? '')) 段结束 -= 1;
      if (段结束 >= 段起始) {
        块.push(
          生成块(
            文件,
            标题路径,
            当前标题,
            当前层级,
            区起始行,
            段起始,
            段结束,
            区行.slice(段起始, 段结束 + 1),
          ),
        );
      }
      段起始 = 序号 + 1;
      段字数 = 0;
    }
    段字数 += 本行字数;
  }
  if (段起始 <= 末次非空行) {
    块.push(
      生成块(
        文件,
        标题路径,
        当前标题,
        当前层级,
        区起始行,
        段起始,
        末次非空行,
        区行.slice(段起始, 末次非空行 + 1),
      ),
    );
  }
}

export function 切分文件(文件: 文件记录, 单块最多字数: number): 文本块[] {
  let 原文: string;
  try {
    原文 = readFileSync(文件.路径, 'utf8');
  } catch (错误) {
    throw new Error('读不了文件：' + 文件.路径, { cause: 错误 });
  }
  const 行数组 = 原文.replace(/^\uFEFF/, '').split(/\r?\n/u);
  const 块: 文本块[] = [];
  const 标题路径: string[] = [];
  let 当前标题 = '';
  let 当前层级 = 0;
  let 区起始行 = 0;
  let 区行: string[] = [];

  for (let 序号 = 0; 序号 < 行数组.length; 序号 += 1) {
    const 行 = 行数组[序号] ?? '';
    const 匹配 = 标题正则.exec(行);
    if (匹配 === null) {
      区行.push(行);
      continue;
    }
    收集区(文件, 标题路径, 当前标题, 当前层级, 区起始行, 区行, 块, 单块最多字数);
    const 井号数 = (匹配[1] ?? '').length;
    const 标题文本 = (匹配[2] ?? '').trim();
    while (标题路径.length > 0 && 标题层级(标题路径) >= 井号数) 标题路径.pop();
    标题路径.push(标题文本);
    当前标题 = 标题文本;
    当前层级 = 井号数;
    区起始行 = 序号;
    区行 = [行];
  }
  收集区(文件, 标题路径, 当前标题, 当前层级, 区起始行, 区行, 块, 单块最多字数);
  return 块;
}
