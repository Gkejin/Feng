export interface DispatchPluginResources {
  readonly pluginDir: string;
  readonly dataDir?: string;
}

/** 派活插件登记的服务（dispatch:service）：体检经它问管家用的模型连没连上。 */
export interface DispatchService {
  /**
   * 管家走本机 Magpie 时探那个地址，回地址和连没连上；
   * 管家改用自建模型服务时回 magpie: false，由调用方去模型服务插件测连通。
   */
  probeButlerModel(): Promise<
    | { readonly magpie: false }
    | { readonly magpie: true; readonly address: string; readonly up: boolean }
  >;
}

/** 这台会话在任务中心认什么角色：执行件、调度（指挥），或没角色。 */
export function taskMcpRoleOf(payload: unknown): 'executor' | 'scheduler' | '';

/** 装载后登记 dispatch:service；体检等插件经它问派出模型和会话的事。 */
export default function apply(
  ctx: Record<string, unknown>,
  resources: DispatchPluginResources,
): Promise<void>;
