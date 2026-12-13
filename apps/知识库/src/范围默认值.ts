import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { 范围配置 } from './类型.ts';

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

// 仓库里有三份讲风的文档：代码结构由 scripts/gen-code-docs.mjs 从代码生成，落在 docs/代码结构/；
// 机制手册由人写在 docs/机制/，一页讲一条机制现在怎么跑；
// 测试状态由 scripts/e2e-ledger.mjs 按 docs/测试状态/账本.json 汇总，落在 docs/测试状态/，
// 问「哪些测过、测试状态」时该搜得到（keywords 里就写了这几个词）。
// 只有开发时的仓库里才有这三份；打包后的程序里没有某个目录时那一项跳过，不列一个扫不到东西的范围。
// 文档根目录默认跟程序根目录走（开发时就是仓库根）；打包后程序根目录在 app.asar 里，
// 由设置项 knowledge.repoRoot 指到风的源码仓库，这里就按那个位置收这三份。
export function 加文档范围(
  索引范围: 范围配置['索引范围'],
  程序根目录: string,
  文档根目录: string = 程序根目录,
): void {
  const 文档表 = [
    { 名称: '风的代码说明', 子目录: '/docs/代码结构' },
    { 名称: '风的机制手册', 子目录: '/docs/机制' },
    { 名称: '风的测试状态', 子目录: '/docs/测试状态' },
  ];
  for (const 文档 of 文档表) {
    const 根目录 = 正斜杠(resolve(文档根目录)) + 文档.子目录;
    if (!existsSync(根目录)) continue;
    索引范围.push({ 名称: 文档.名称, 根目录, 遍历: '递归' });
  }
}

// 文档根目录：给了就用它，不给就跟程序根目录走；给了空串按没有处理。
export function 创建默认范围配置(程序根目录: string, 文档根目录?: string): 范围配置 {
  const 根 = 正斜杠(resolve(程序根目录));
  const 索引范围: 范围配置['索引范围'] = [
    { 名称: '记忆仓库', 根目录: 根 + '/数据/我的', 遍历: '递归' },
    { 名称: '术语表', 根目录: 根 + '/术语表', 遍历: '递归' },
  ];
  加文档范围(
    索引范围,
    根,
    typeof 文档根目录 === 'string' && 文档根目录.trim() !== '' ? 文档根目录 : 根,
  );
  加用户资料范围(索引范围);
  return {
    索引范围,
    排除目录名: 默认排除目录名,
    文件扩展名: ['.md'],
    单块最多字数: 800,
    嵌入模型: '',
  };
}
