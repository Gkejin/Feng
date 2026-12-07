/**
 * 体检行的修法能直达设置里某一节的，给一个直达按钮：
 * 管家或风的模型连不上时，修法写着「去设置 > 模型服务看看」，就给「去设置 > 模型服务」，
 * 点了打开设置并定位到模型服务一节，跟时间线出错行的按钮同一个说法、同一个落点。
 */
import type { HealthRowView } from '../../host/contracts/health';

export interface HealthFixTarget {
  readonly label: string;
  readonly targetId: string;
}

const MODEL_SERVICES: HealthFixTarget = { label: '去设置 > 模型服务', targetId: 'models.services' };

/** 只认有问题、修法里写着「模型服务」的行；别的行回 null，照旧只有原来的按钮。 */
export function fixTargetOf(row: HealthRowView): HealthFixTarget | null {
  if (row.status !== '有问题') return null;
  const fixes = [row.fix ?? '', ...row.checks.map((check) => check.fix ?? '')];
  return fixes.some((fix) => fix.includes('模型服务')) ? MODEL_SERVICES : null;
}
