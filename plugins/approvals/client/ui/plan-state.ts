import type { PlanCardData } from '@host';

/**
 * 计划定了以后留在时间线上的那一行：批了的要看得出成员已经回到能改文件、跑命令的状态；
 * 「接着改」退回的写成员在重拆；「不做了」的写这个计划不做。
 */
export function planSettledHead(plan: PlanCardData): string {
  if (plan.approved) return '已批准 · 成员按计划做，可以改文件、跑命令了';
  if (plan.dropped === true) return '没批 · 这个计划不做了';
  if (plan.revised) return '已退回 · 成员按你的意见重拆计划';
  if (plan.expired === true) return '已失效 · 风重启过，这个计划没执行';
  return '计划等你点头';
}
