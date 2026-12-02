import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { 范围配置 } from './类型.ts';
import { 默认嵌入模型名 } from './嵌入.ts';

export const 默认排除目录名 = ['交接', '.git', '参考源码', 'node_modules'];

const 正斜杠 = (路径: string): string => 路径.split(String.fromCharCode(92)).join('/');

// FENG_USER_DATA_DIR 指本项目的用户资料文件夹（方案、调研、设计稿这些）。
// 它已在某个递归范围里时不再加，免得同一份资料走两遍。
export function 加用户资料范围(
  索引范围: 范围配置['索引范围'],
  用户目录 = process.env.FENG_USER_DATA_DIR,
): void {
  const 目录 = 用户目录?.trim();
  if (目录 === undefined || 目录 === '') return;
  const 绝对 = 正斜杠(resolve(目录));
  const 已覆盖 = 索引范围.some((项) => {
    if (项.遍历 !== '递归') return false;
    const 范围根 = 正斜杠(resolve(项.根目录));
    return 绝对 === 范围根 || 绝对.startsWith(范围根 + '/');
  });
  if (!已覆盖) 索引范围.push({ 名称: '用户资料', 根目录: 正斜杠(目录), 遍历: '递归' });
}

// 代码结构文档由 scripts/gen-code-docs.mjs 从代码生成，落在仓库的 docs/代码结构/。
// 只有开发时的仓库里才有；打包后的程序里没有这个目录时整项跳过，不列一个扫不到东西的范围。
function 加代码说明范围(索引范围: 范围配置['索引范围'], 程序根目录: string): void {
  const 根目录 = 程序根目录 + '/docs/代码结构';
  if (!existsSync(根目录)) return;
  索引范围.push({ 名称: '风的代码说明', 根目录, 遍历: '递归' });
}

export function 创建默认范围配置(程序根目录: string): 范围配置 {
  const 索引范围: 范围配置['索引范围'] = [
    { 名称: '记忆仓库', 根目录: 程序根目录 + '/数据/我的', 遍历: '递归' },
    { 名称: '术语表', 根目录: 程序根目录 + '/术语表', 遍历: '递归' },
  ];
  加代码说明范围(索引范围, 程序根目录);
  加用户资料范围(索引范围);
  return {
    索引范围,
    排除目录名: 默认排除目录名,
    文件扩展名: ['.md'],
    单块最多字数: 800,
    嵌入模型: 默认嵌入模型名,
  };
}
