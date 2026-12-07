import { readFileSync } from 'node:fs';
import type { 文件记录, 文本块 } from './类型.ts';

const 标题正则 = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

interface 围栏 {
  符号: string;
  长度: number;
}

function 认开围栏(行: string): 围栏 | null {
  const 标记 = /^\s{0,3}(`{3,}|~{3,})/.exec(行)?.[1];
  return 标记 === undefined ? null : { 符号: 标记.slice(0, 1), 长度: 标记.length };
}

function 是收围栏(行: string, 围栏: 围栏): boolean {
  const 标记 = /^\s{0,3}(`{3,}|~{3,})[ \t]*$/.exec(行)?.[1];
  return 标记 !== undefined && 标记.startsWith(围栏.符号) && 标记.length >= 围栏.长度;
}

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
  标识后缀 = '',
  修剪 = true,
): 文本块 {
  const 内容 = 修剪 ? 行数组.join('\n').trim() : 行数组.join('\n');
  const 起始行 = 区起始行 + 起始偏移 + 1;
  const 结束行 = 区起始行 + 结束偏移 + 1;
  return {
    块标识: 文件.路径 + ':' + 起始行 + '-' + 结束行 + 标识后缀,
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
  let 末次非空行 = 区行.length - 1;
  while (末次非空行 >= 0 && 是空行(区行[末次非空行] ?? '')) 末次非空行 -= 1;
  if (末次非空行 < 0) return;

  // 开头空行不算正文：段从第一行非空行起，行号才对得上原文。
  let 段起始 = 0;
  while (段起始 <= 末次非空行 && 是空行(区行[段起始] ?? '')) 段起始 += 1;
  if (段起始 > 末次非空行) return;

  const 收段 = (起: number, 止: number): void => {
    let 结束 = 止;
    while (结束 >= 起 && 是空行(区行[结束] ?? '')) 结束 -= 1;
    if (结束 < 起) return;
    块.push(
      生成块(文件, 标题路径, 当前标题, 当前层级, 区起始行, 起, 结束, 区行.slice(起, 结束 + 1)),
    );
  };

  let 段字数 = 0;
  let 序号 = 段起始;
  while (序号 <= 末次非空行) {
    const 行 = 区行[序号] ?? '';
    const 本行字数 = 字数(行) + 1;
    const 空行可切 = 是空行(行) && 序号 > 段起始;
    const 超上限 = 段字数 + 本行字数 > 单块最多字数;
    if (!超上限 && !(空行可切 && 段字数 >= Math.ceil(单块最多字数 * 0.6))) {
      段字数 += 本行字数;
      序号 += 1;
      continue;
    }
    收段(段起始, 序号 - 1);
    段起始 = 序号 + 1;
    // 单行自己就超过上限、又没有空行可切：按字数切片，每片的行号都记这一行。
    if (!是空行(行) && 本行字数 > 单块最多字数) {
      const 字符 = [...行];
      const 每片字数 = Math.max(1, 单块最多字数);
      const 片数 = Math.ceil(字符.length / 每片字数);
      for (let 片序 = 0; 片序 < 片数; 片序 += 1) {
        const 片 = 字符.slice(片序 * 每片字数, (片序 + 1) * 每片字数).join('');
        块.push(
          生成块(
            文件,
            标题路径,
            当前标题,
            当前层级,
            区起始行,
            序号,
            序号,
            [片],
            片数 > 1 ? '#' + String(片序 + 1) : '',
            false,
          ),
        );
      }
    }
    while (段起始 <= 末次非空行 && 是空行(区行[段起始] ?? '')) 段起始 += 1;
    段字数 = 0;
    序号 = 段起始;
  }
  if (段起始 <= 末次非空行) 收段(段起始, 末次非空行);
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

  let 围栏: 围栏 | null = null;
  for (let 序号 = 0; 序号 < 行数组.length; 序号 += 1) {
    const 行 = 行数组[序号] ?? '';
    if (围栏 !== null) {
      区行.push(行);
      if (是收围栏(行, 围栏)) 围栏 = null;
      continue;
    }
    围栏 = 认开围栏(行);
    if (围栏 !== null) {
      区行.push(行);
      continue;
    }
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
