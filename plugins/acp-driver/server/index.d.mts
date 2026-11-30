import type { CreateAcpDriverOptions, AcpDriverContext, AcpDriverResources } from '../driver.mjs';

export default function apply(
  ctx: AcpDriverContext,
  resources: AcpDriverResources,
  options?: CreateAcpDriverOptions,
): Promise<() => Promise<void>>;
