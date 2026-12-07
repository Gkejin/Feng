import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, relative, resolve } from 'node:path';
import type { 范围配置, 文件记录 } from './类型.ts';

function 规范路径(路径: string): string {
  return normalize(路径).split(String.fromCharCode(92)).join('/');
}

function 排除此目录(名称: string, 配置: 范围配置): boolean {
  return 配置.排除目录名.includes(名称);
}

// 和扫描图的 MAX_KNOWLEDGE_BYTES（plugins/knowledge/server/knowledge-search.mjs）同口径：单份 1 MB，不跨包引用。
const 索引文件大小上限 = 1024 * 1024;

function 扩展名合用(名称: string, 配置: 范围配置): boolean {
  const 点号 = 名称.lastIndexOf('.');
  const 扩展名 = 点号 > 0 ? 名称.slice(点号).toLowerCase() : '';
  return 配置.文件扩展名.some((项) => 项.toLowerCase() === 扩展名);
}

function 收集递归文件(根目录: string, 配置: 范围配置, 目标: string[]): void {
  let 条目;
  try {
    条目 = readdirSync(根目录, { withFileTypes: true });
  } catch {
    return;
  }
  for (const 条目项 of 条目) {
    const 完整路径 = join(根目录, 条目项.name);
    if (条目项.isDirectory()) {
      if (!排除此目录(条目项.name, 配置)) 收集递归文件(完整路径, 配置, 目标);
      continue;
    }
    if (条目项.isFile() && 扩展名合用(条目项.name, 配置)) {
      目标.push(完整路径);
    }
  }
}

function 收集一层子目录文件(根目录: string, 配置: 范围配置, 目标: string[]): void {
  let 项目目录;
  try {
    项目目录 = readdirSync(根目录, { withFileTypes: true });
  } catch {
    console.warn('这个范围目录读不到：' + 根目录);
    return;
  }
  for (const 项目 of 项目目录) {
    if (!项目.isDirectory() || 排除此目录(项目.name, 配置)) continue;
    const 知识库目录 = join(根目录, 项目.name, '项目知识库');
    try {
      if (!statSync(知识库目录).isDirectory()) continue;
    } catch {
      continue;
    }
    收集递归文件(知识库目录, 配置, 目标);
  }
}

export function 收集配置标记(配置: 范围配置): string {
  return JSON.stringify(配置);
}

export function 读取范围配置(配置路径: string): 范围配置 {
  const 原文 = readFileSync(配置路径, 'utf8');
  const 数据 = JSON.parse(原文) as Record<string, unknown>;
  const 索引范围 = 数据['索引范围'];
  const 排除目录名 = 数据['排除目录名'];
  const 文件扩展名 = 数据['文件扩展名'];
  const 单块最多字数 = 数据['单块最多字数'];
  const 嵌入模型 = 数据['嵌入模型'];
  const 范围合法 =
    Array.isArray(索引范围) &&
    索引范围.every((项) => {
      const 记录 = 项 as Record<string, unknown>;
      return (
        typeof 记录['名称'] === 'string' &&
        typeof 记录['根目录'] === 'string' &&
        (记录['遍历'] === '递归' || 记录['遍历'] === '一层子目录')
      );
    });
  if (
    !范围合法 ||
    !Array.isArray(排除目录名) ||
    !排除目录名.every((项) => typeof 项 === 'string') ||
    !Array.isArray(文件扩展名) ||
    !文件扩展名.every((项) => typeof 项 === 'string') ||
    typeof 单块最多字数 !== 'number' ||
    单块最多字数 < 100 ||
    (嵌入模型 !== undefined && typeof 嵌入模型 !== 'string')
  ) {
    throw new Error('范围配置格式不合法：' + 配置路径);
  }
  return 数据 as unknown as 范围配置;
}

export function 枚举待索引文件(配置: 范围配置, 跳过清单?: string[]): 文件记录[] {
  const 结果: 文件记录[] = [];
  const 已收录 = new Set<string>();
  for (const 范围 of 配置.索引范围) {
    const 根目录 = resolve(范围.根目录);
    const 路径表: string[] = [];
    if (范围.遍历 === '递归') {
      收集递归文件(根目录, 配置, 路径表);
    } else {
      收集一层子目录文件(根目录, 配置, 路径表);
    }
    for (const 文件路径 of 路径表) {
      const 规范路径值 = 规范路径(resolve(文件路径));
      if (已收录.has(规范路径值)) continue;
      已收录.add(规范路径值);
      let 状态;
      try {
        状态 = statSync(文件路径);
      } catch {
        if (跳过清单 !== undefined) 跳过清单.push(文件路径);
        console.warn('跳过读不到的文件：' + 文件路径);
        continue;
      }
      if (状态.size > 索引文件大小上限) {
        if (跳过清单 !== undefined) 跳过清单.push(文件路径);
        continue;
      }
      结果.push({
        路径: 规范路径值,
        相对路径: 规范路径(relative(根目录, 文件路径)),
        范围: 范围.名称,
        修改时间毫秒: 状态.mtimeMs,
        修改时间: new Date(状态.mtimeMs).toISOString(),
        大小: 状态.size,
      });
    }
  }
  return 结果;
}

export function 路径属于范围(路径: string, 配置: 范围配置): boolean {
  const 规范路径值 = 规范路径(resolve(路径));
  return 配置.索引范围.some((范围) => {
    const 根路径 = 规范路径(resolve(范围.根目录));
    if (!规范路径值.startsWith(根路径 + '/')) return false;
    const 尾段 = 规范路径值.slice(根路径.length + 1).split('/');
    if (尾段.some((段) => 配置.排除目录名.includes(段))) return false;
    if (范围.遍历 === '递归') return true;
    return 尾段.length >= 2 && 尾段[1] === '项目知识库';
  });
}
